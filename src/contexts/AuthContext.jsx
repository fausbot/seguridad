import React, { createContext, useContext, useState, useEffect } from 'react';
import { auth } from '../firebaseConfig';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { clearOfflineCredentials } from '../services/offlineAuth';

const AuthContext = createContext();

export function useAuth() {
    return useContext(AuthContext);
}

export function AuthProvider({ children }) {
    const [currentUser, setCurrentUser] = useState(null);
    const [loading, setLoading] = useState(true);

    // isOfflineUser = true cuando el login se realizó sin red usando credenciales locales PBKDF2
    const [isOfflineUser, setIsOfflineUser] = useState(false);

    const [adminAccess, setAdminAccess] = useState({
        '/registro': false,
        '/datos': false,
        '/informes': false,
        '/configuracion': false
    });

    // Mantenemos esto temporalmente por retrocompatibilidad mientras migramos otras páginas
    const isAdminAuthenticated = Object.values(adminAccess).some(val => val === true);

    function grantAccess(route) {
        setAdminAccess(prev => ({ ...prev, [route]: true }));
    }

    function revokeAllAccess() {
        setAdminAccess({ '/registro': false, '/datos': false, '/informes': false, '/configuracion': false });
    }

    function login(email, password) {
        return signInWithEmailAndPassword(auth, email, password);
    }

    async function logout() {
        revokeAllAccess();

        // Si era una sesión offline, limpiar el usuario virtual del contexto
        if (isOfflineUser && currentUser?.email) {
            // NO borramos las credenciales PBKDF2 al salir en offline —
            // se necesitan para el próximo inicio sin red.
            setCurrentUser(null);
            setIsOfflineUser(false);
            return;
        }

        // Logout normal de Firebase
        return signOut(auth);
    }

    /**
     * Establece un usuario virtual cuando el login se realiza en modo offline.
     * @param {{ email: string, displayName: string }} offlineUserData
     */
    function setOfflineUser(offlineUserData) {
        // Creamos un objeto compatible con el currentUser de Firebase Auth
        const virtualUser = {
            email: offlineUserData.email,
            displayName: offlineUserData.displayName || offlineUserData.email.split('@')[0],
            uid: `offline_${offlineUserData.email}`,
            isOffline: true
        };
        setCurrentUser(virtualUser);
        setIsOfflineUser(true);
    }

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, (user) => {
            // Solo actualizamos el currentUser si NO estamos en modo offline manual
            // para no sobrescribir el usuario virtual que creamos
            if (!isOfflineUser) {
                setCurrentUser(user);
            }
            setLoading(false);
        });

        return unsubscribe;
    }, [isOfflineUser]);

    const value = {
        currentUser,
        isOfflineUser,       // ← NUEVO: indica si la sesión es offline
        login,
        logout,
        setOfflineUser,      // ← NUEVO: para inyectar usuario offline desde Login.jsx
        adminAccess,
        grantAccess,
        revokeAllAccess,
        isAdminAuthenticated // deprecated soon
    };

    return (
        <AuthContext.Provider value={value}>
            {!loading && children}
        </AuthContext.Provider>
    );
}
