import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { auth } from '../firebaseConfig';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { setVaultAdminUnlocked } from '../services/reportVault';

const AuthContext = createContext();

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
    return useContext(AuthContext);
}

const isAdminSessionUser = (u) => Boolean(u) && (
    u.uid === 'admin_session_user' ||
    u.email?.includes('admin_session_user') ||
    u.email?.includes('@controlface.internal')
);

const readSavedOfflineUser = () => {
    try {
        const savedOffline = localStorage.getItem('offline_session_user');
        if (savedOffline) {
            const parsed = JSON.parse(savedOffline);
            if (parsed && parsed.email) return parsed;
        }
    } catch { /* ignorar error de lectura offline */ }
    return null;
};

export function AuthProvider({ children }) {
    const [currentUser, setCurrentUser] = useState(() => readSavedOfflineUser());
    const [loading, setLoading] = useState(() => !readSavedOfflineUser());
    const [isOfflineUser, setIsOfflineUser] = useState(() => Boolean(readSavedOfflineUser()));
    const [isVerifyingLogin, setIsVerifyingLogin] = useState(false);
    const isOfflineUserRef = useRef(isOfflineUser);
    useEffect(() => {
        isOfflineUserRef.current = isOfflineUser;
    }, [isOfflineUser]);

    const [adminAccess, setAdminAccess] = useState({
        '/registro': false,
        '/datos': false,
        '/informes': false,
        '/configuracion': false,
        '/turnos': false
    });

    // Mantenemos esto temporalmente por retrocompatibilidad mientras migramos otras páginas
    const isAdminAuthenticated = Object.values(adminAccess).some(val => val === true);
    const isAdminAuthRef = useRef(isAdminAuthenticated);
    useEffect(() => {
        isAdminAuthRef.current = isAdminAuthenticated;
    }, [isAdminAuthenticated]);

    const grantAccess = useCallback(async (route, adminSecret = '') => {
        await setVaultAdminUnlocked(true, adminSecret);
        setAdminAccess(prev => ({ ...prev, [route]: true }));
    }, []);

    const revokeAllAccess = useCallback(() => {
        setVaultAdminUnlocked(false).catch(() => {});
        setAdminAccess({
            '/registro': false,
            '/datos': false,
            '/informes': false,
            '/configuracion': false,
            '/turnos': false
        });
        if (auth.currentUser && isAdminSessionUser(auth.currentUser)) {
            signOut(auth).catch(() => {});
        }
    }, []);

    const login = useCallback((email, password) => {
        return signInWithEmailAndPassword(auth, email, password);
    }, []);

    /**
     * Inyecta un usuario virtual offline compatible con currentUser de Firebase.
     * Llamar desde Login.jsx cuando verifyOfflineCredentials retorna { ok: true }.
     * @param {{ email: string, displayName: string }} userData
     */
    const setOfflineUser = useCallback(({ email, displayName }) => {
        if (auth.currentUser && isAdminSessionUser(auth.currentUser)) {
            signOut(auth).catch(() => {});
        }
        const virtualUser = {
            email,
            displayName: displayName || email,
            uid: `offline_${email.replace(/[^a-zA-Z0-9]/g, '_')}`,
            isOffline: true,
        };
        try {
            localStorage.setItem('offline_session_user', JSON.stringify(virtualUser));
        } catch (e) {
            console.warn('[Auth] No se pudo persistir sesión offline:', e);
        }
        setCurrentUser(virtualUser);
        setIsOfflineUser(true);
    }, []);

    const logout = useCallback(() => {
        revokeAllAccess();
        try {
            localStorage.removeItem('offline_session_user');
            localStorage.removeItem('lastKnownGps');
            sessionStorage.removeItem('_offline_pending_auth');
        } catch (e) {
            console.warn('[Auth] Error limpiando sesión offline:', e);
        }
        setCurrentUser(null);
        setIsOfflineUser(false);
        if (auth.currentUser) {
            return signOut(auth).catch(() => {});
        }
        return Promise.resolve();
    }, [revokeAllAccess]);

    /**
     * Intenta autenticar silenciosamente al usuario en Firebase Auth usando las credenciales
     * temporales guardadas en sessionStorage durante el inicio offline.
     */
    const attemptAutoOnlineAuth = useCallback(async () => {
        if (!navigator.onLine) return null;
        if (auth.currentUser && !isAdminSessionUser(auth.currentUser)) {
            setCurrentUser(auth.currentUser);
            setIsOfflineUser(false);
            try {
                localStorage.removeItem('offline_session_user');
                sessionStorage.removeItem('_offline_pending_auth');
            } catch { /* ignorar */ }
            return auth.currentUser;
        }
        try {
            const pendingAuthStr = sessionStorage.getItem('_offline_pending_auth');
            if (pendingAuthStr) {
                const { email, password } = JSON.parse(pendingAuthStr);
                if (email && password) {
                    console.log('🔄 [Auth] Red detectada. Re-autenticando silenciosamente en Firebase Auth...');
                    const cred = await signInWithEmailAndPassword(auth, email, password);
                    sessionStorage.removeItem('_offline_pending_auth');
                    setCurrentUser(cred.user);
                    setIsOfflineUser(false);
                    try {
                        localStorage.removeItem('offline_session_user');
                    } catch { /* ignorar */ }
                    console.log('✅ [Auth] Re-autenticación online exitosa en Firebase Auth.');
                    return cred.user;
                }
            }
        } catch (err) {
            console.warn('⚠️ [Auth] No se pudo re-autenticar automáticamente en Firebase:', err.message);
        }
        return null;
    }, []);

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, (user) => {
            if (user) {
                // Si el navegador conservó la sesión técnica de admin mientras había un empleado offline
                // y no hay vista administrativa activa, proteger la sesión offline del empleado.
                if (isAdminSessionUser(user) && !isAdminAuthRef.current) {
                    const savedOffline = readSavedOfflineUser();
                    if (savedOffline) {
                        setCurrentUser(savedOffline);
                        setIsOfflineUser(true);
                        setLoading(false);
                        return;
                    }
                }
                // Usuario autenticado por Firebase en línea
                setCurrentUser(user);
                setIsOfflineUser(false);
                try {
                    localStorage.removeItem('offline_session_user');
                    sessionStorage.removeItem('_offline_pending_auth');
                } catch { /* ignorar */ }
            } else {
                // Si Firebase da null pero teníamos sesión offline en localStorage, mantenerla
                const savedOffline = localStorage.getItem('offline_session_user');
                if (savedOffline) {
                    try {
                        const parsed = JSON.parse(savedOffline);
                        if (parsed && parsed.email) {
                            setCurrentUser(parsed);
                            setIsOfflineUser(true);
                        } else {
                            setCurrentUser(null);
                        }
                    } catch {
                        setCurrentUser(null);
                    }
                } else if (!isOfflineUserRef.current) {
                    setCurrentUser(null);
                }
            }
            setLoading(false);
        });

        // Al recuperar conexión a internet, intentar re-autenticación silenciosa si estamos en sesión offline
        const handleOnline = () => {
            if (!auth.currentUser || isAdminSessionUser(auth.currentUser)) {
                attemptAutoOnlineAuth();
            }
        };
        window.addEventListener('online', handleOnline);

        return () => {
            unsubscribe();
            window.removeEventListener('online', handleOnline);
        };
    }, [attemptAutoOnlineAuth]);


    const value = {
        currentUser,
        login,
        logout,
        adminAccess,
        grantAccess,
        revokeAllAccess,
        isAdminAuthenticated, // deprecated soon
        isOfflineUser,
        setOfflineUser,
        attemptAutoOnlineAuth,
        isVerifyingLogin,
        setIsVerifyingLogin,
    };

    return (
        <AuthContext.Provider value={value}>
            {!loading && children}
        </AuthContext.Provider>
    );
}
