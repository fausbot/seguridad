import React, { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import { auth } from '../firebaseConfig';

import { Settings, Shield, Eye, EyeOff, WifiOff, Calendar } from 'lucide-react';
import AdminPasswordModal from '../components/AdminPasswordModal';
import { fetchLicenseStatus } from '../services/licenseService';
import { saveOfflineCredentials, verifyOfflineCredentials, clearOfflineCredentials } from '../services/offlineAuth';
import UpdateBadge from '../components/common/UpdateBadge';
import { safeLocalSet, cacheEmployeePhoto } from '../utils/safeStorage';

export default function Login() {
    const [email, setEmail] = useState(() => localStorage.getItem('saved_email') || '');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const { login, logout, setOfflineUser, isVerifyingLogin, setIsVerifyingLogin, isAdminAuthenticated } = useAuth();
    const navigate = useNavigate();
    const [error, setError] = useState('');
    const [showAdminModal, setShowAdminModal] = useState(false);
    const [adminTarget, setAdminTarget] = useState(''); // '/registro' or '/admin'
    const [deferredPrompt, setDeferredPrompt] = useState(null);
    const [showInstallBtn, setShowInstallBtn] = useState(false);
    const [isIOS] = useState(() => {
        const ua = window.navigator.userAgent.toLowerCase();
        return ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod');
    });
    const [isAndroid] = useState(() => window.navigator.userAgent.toLowerCase().includes('android'));
    const [isStandalone] = useState(() =>
        window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true
    );
    const [isLicenseValid, setIsLicenseValid] = useState(true);
    const [isOffline, setIsOffline] = useState(!navigator.onLine);

    // Detectar cambios de conectividad
    useEffect(() => {
        const handleOnline = () => setIsOffline(false);
        const handleOffline = () => setIsOffline(true);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    useEffect(() => {
        if (!isAdminAuthenticated && auth.currentUser && (
            auth.currentUser.uid === 'admin_session_user' ||
            auth.currentUser.email?.includes('@controlface.internal')
        )) {
            signOut(auth).catch(() => {});
        }
    }, [isAdminAuthenticated]);

    useEffect(() => {
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            setDeferredPrompt(e);
            setShowInstallBtn(true);
        });

        // Verificar la licencia antes de permitir el ingreso (solo bloquear online con verificación real)
        const checkLicense = async () => {
            const status = await fetchLicenseStatus();
            if (navigator.onLine && !status?.fromCache && status?.decoded && (!status.decoded.isValid || status.decoded.isExpired)) {
                setIsLicenseValid(false);
            }
        };
        checkLicense();

        // Sincronización silenciosa de versión instalada
        const currentVersion = import.meta.env.VITE_APP_VERSION || '1.0.0';
        safeLocalSet('app_version', currentVersion);
    }, []);

    const handleInstallClick = async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') {
            console.log('App instalada');
            setShowInstallBtn(false);
        }
        setDeferredPrompt(null);
    };

    const clearAppCache = async () => {
        if (window.confirm("¿Deseas limpiar la memoria de la aplicación? Esto forzará la carga de la versión más reciente.")) {
            if ('serviceWorker' in navigator) {
                const registrations = await navigator.serviceWorker.getRegistrations();
                for (let registration of registrations) {
                    await registration.unregister();
                }
            }
            const names = await caches.keys();
            for (let name of names) {
                await caches.delete(name);
            }
            // Preservar claves cr�ticas de asistencia y sesi�n local
            const preserveKeys = {};
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && (
                    k.startsWith('lastAttendance') ||
                    k.startsWith('lastRuta') ||
                    k.startsWith('offline_') ||
                    k.startsWith('face_') ||
                    k.startsWith('employee_') ||
                    k.startsWith('company_storageSettings') ||
                    k === '_x_cf_s' ||
                    k === 'cf_cached_license_token'
                )) {
                    preserveKeys[k] = localStorage.getItem(k);
                }
            }
            localStorage.clear();
            Object.entries(preserveKeys).forEach(([k, v]) => {
                if (v !== null && v !== undefined) safeLocalSet(k, v);
            });
            window.location.reload(true);
        }
    };

    // Nota: el último email se inicializa directo en useState; la contraseña ya NO se precarga (seguridad PBKDF2)

    /** Códigos de error de Firebase que indican fallo de RED (no de credenciales) */
    const NETWORK_ERROR_CODES = [
        'auth/network-request-failed',
        'auth/timeout',
        'auth/internal-error',
    ];

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (isVerifyingLogin) return;

        if (!isLicenseValid) {
            setError('Acceso bloqueado: La licencia del sistema se encuentra caducada.');
            return;
        }

        setError('');
        const emailToUse = email.trim().toLowerCase();

        // ── CASO SIN RED: ir directo al fallback offline ───────────────────────
        if (!navigator.onLine) {
            await handleOfflineFallback(emailToUse);
            return;
        }

        // ── INTENTO ONLINE (con timeout de 4.5s contra "internet zombi" en sótanos) ──
        setIsVerifyingLogin(true);
        try {
            const withLoginTimeout = (promise, ms = 4500) => Promise.race([
                promise,
                new Promise((_, reject) => setTimeout(() => {
                    const timeoutErr = new Error('Tiempo de espera de red agotado');
                    timeoutErr.code = 'auth/timeout';
                    reject(timeoutErr);
                }, ms))
            ]);

            const userCredential = await withLoginTimeout(login(emailToUse, password), 4500);
            const user = userCredential.user;

            // Verificar lista blanca en Firestore (BLOQUEO DE COLA DE BORRADO) sin degradar a sesión offline si Auth ya tuvo éxito
            let empData = {};
            let employeeFetchSucceeded = false;
            try {
                const { db } = await import('../firebaseConfig');
                const { collection, query, where, getDocs, doc, getDoc } = await import('firebase/firestore');

                const q = query(collection(db, 'employees'), where('email', '==', emailToUse));
                const querySnapshot = await withLoginTimeout(getDocs(q), 4000);

                if (querySnapshot.empty) {
                    await clearOfflineCredentials(emailToUse);
                    await logout();
                    setError('Acceso denegado: Usuario no autorizado o dado de baja.');
                    return;
                }

                empData = querySnapshot.docs[0]?.data() || {};
                employeeFetchSucceeded = true;

                // Pre-cachear configuración de empresa en segundo plano sin bloquear navegación
                getDoc(doc(db, 'settings', 'employeeFields')).then((snapSet) => {
                    if (snapSet.exists()) {
                        const d = snapSet.data();
                        safeLocalSet('company_storageSettings', JSON.stringify({
                            ...d,
                            storage_saveAsistencia: d.storage_saveAsistencia !== false,
                            storage_saveIncidentes: d.storage_saveIncidentes !== false,
                            storage_saveRuta: d.storage_saveRuta !== false,
                            security_liveness: d.security_liveness === true,
                            security_faceRecognition: d.security_faceRecognition !== false,
                            security_requireFullFace: d.security_requireFullFace === true,
                            ruta_active: d.ruta_active === true,
                            calc_lunch: d.calc_lunch === true,
                            calc_lunchMode: d.calc_lunchMode || 'general',
                            calc_lunchMins: d.calc_lunchMins || 60,
                            entry: d.ui_labelEntry || 'Registrar Entrada',
                            exit: d.ui_labelExit || 'Registrar Salida',
                            incident: d.ui_labelIncident || 'Reportar Novedad',
                            security_faceThreshold: d.security_faceThreshold !== undefined ? d.security_faceThreshold : 0.63
                        }));
                    }
                }).catch(() => {});
            } catch (empErr) {
                console.warn('[Login] No se pudo verificar employees por red lenta; manteniendo sesión Firebase Auth online:', empErr.message);
            }

            // LOGIN ONLINE EXITOSO: Persistir credenciales PBKDF2 y biometría disponible manteniendo sesión online real
            safeLocalSet('saved_email', emailToUse);
            await saveOfflineCredentials(
                emailToUse,
                password,
                user.displayName || empData.nombre || `${empData.firstName || ''} ${empData.lastName || ''}`.trim() || emailToUse
            );

            if (employeeFetchSucceeded) {
                try {
                    if (empData.faceDescriptor) {
                        safeLocalSet(`face_descriptor_${emailToUse}`, JSON.stringify(Array.from(empData.faceDescriptor)));
                    }
                    const photoToCache = empData.fotoBase64_1 || empData.photoURL;
                    if (photoToCache) {
                        cacheEmployeePhoto(emailToUse, photoToCache);
                    }
                } catch (cacheBioErr) {
                    console.warn('[Login] No se pudo guardar descriptor facial en caché local:', cacheBioErr);
                }
            }

            setIsVerifyingLogin(false);
            navigate('/dashboard');
        } catch (err) {
            console.error('[Login] Error:', err);

            // ¿Es un error de RED? → intentar fallback offline
            const isNetworkError = NETWORK_ERROR_CODES.includes(err.code) || !navigator.onLine;
            if (isNetworkError) {
                await handleOfflineFallback(emailToUse);
            } else {
                // Error de credenciales u otro: mostrar mensaje específico
                if (err.code === 'auth/user-not-found' || err.code === 'auth/wrong-password' ||
                    err.code === 'auth/invalid-credential' || err.code === 'auth/invalid-email') {
                    setError('Correo o contraseña incorrectos.');
                } else if (err.code === 'auth/user-disabled') {
                    setError('Esta cuenta ha sido deshabilitada.');
                } else if (err.code === 'auth/too-many-requests') {
                    setError('Demasiados intentos fallidos. Intente más tarde.');
                } else {
                    setError('Error al ingresar. Verifique sus datos.');
                }
            }
        } finally {
            setIsVerifyingLogin(false);
        }
    };

    /**
     * Fallback offline: verifica contraseña contra hash PBKDF2 local.
     * Solo se llama cuando Firebase falla por red (nunca por credenciales incorrectas).
     */
    const handleOfflineFallback = async (emailToUse) => {
        const result = await verifyOfflineCredentials(emailToUse, password);

        if (result === null) {
            // Sin historial en este dispositivo
            setError('Sin conexión: el primer ingreso requiere internet.');
            return;
        }

        if (!result.ok) {
            // Hash encontrado pero contraseña incorrecta
            setError('Contraseña incorrecta. Verifique sus datos.');
            return;
        }

        // Verificación offline exitosa → guardar credenciales en sessionStorage para re-autenticación silenciosa
        try {
            sessionStorage.setItem('_offline_pending_auth', JSON.stringify({ email: emailToUse, password }));
        } catch (sessionErr) {
            console.warn('[Login] No se pudo guardar pending_auth en sessionStorage:', sessionErr);
        }

        // Inyectar usuario virtual
        setOfflineUser({ email: result.email, displayName: result.displayName });
        navigate('/dashboard');
    };

    return (
        <div className="min-h-[100dvh] flex flex-col items-center justify-between bg-gradient-to-b from-[#3C7DA6] to-[#6FAF6B] p-4 sm:p-6 overflow-y-auto">

            {/* Cabecera / Navegación */}
            <div className="w-full flex flex-col items-center gap-2 mb-2 z-10 shrink-0">
                <UpdateBadge className="mb-1" />
                <div className="w-full flex justify-center gap-1.5 sm:gap-4 flex-wrap">
                {isLicenseValid && (
                    <button
                        onClick={() => { setAdminTarget('/registro'); setShowAdminModal(true); }}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-lg border border-white/30 backdrop-blur-sm transition text-[10px] sm:text-xs font-bold whitespace-nowrap"
                    >
                        <Settings size={14} />
                        REGISTRO
                    </button>
                )}
                <button
                    onClick={() => { setAdminTarget('/datos'); setShowAdminModal(true); }}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-lg border border-white/30 backdrop-blur-sm transition text-[10px] sm:text-xs font-bold whitespace-nowrap"
                >
                    <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
                    </span>
                    EN VIVO
                </button>
                <button
                    onClick={() => { setAdminTarget('/informes'); setShowAdminModal(true); }}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-lg border border-white/30 backdrop-blur-sm transition text-[10px] sm:text-xs font-bold whitespace-nowrap"
                >
                    <Settings size={14} />
                    INFORMES
                </button>
                <button
                    onClick={() => { setAdminTarget('/configuracion'); setShowAdminModal(true); }}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 bg-purple-500/80 hover:bg-purple-600/80 text-white rounded-lg border border-purple-300/50 backdrop-blur-sm transition text-[10px] sm:text-xs font-bold whitespace-nowrap"
                >
                    <Settings size={14} />
                    CONFIG
                </button>
                <button
                    onClick={() => { setAdminTarget('/turnos'); setShowAdminModal(true); }}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-500/80 hover:bg-amber-600/80 text-white rounded-lg border border-amber-300/50 backdrop-blur-sm transition text-[10px] sm:text-xs font-bold whitespace-nowrap shadow-sm"
                >
                    <Calendar size={14} />
                    TURNOS
                </button>
                </div>
            </div>

            <AdminPasswordModal
                isOpen={showAdminModal}
                target={adminTarget}
                onClose={() => setShowAdminModal(false)}
                onSuccess={() => {
                    setShowAdminModal(false);
                    if (adminTarget === '/turnos') {
                        window.location.href = '/turnos/';
                    } else {
                        navigate(adminTarget);
                    }
                }}
            />

            {/* Tarjeta Principal */}
            <div className="w-full flex-1 flex items-center justify-center">
                <div className="bg-white p-6 sm:p-8 pt-16 sm:pt-20 rounded-2xl shadow-xl w-full max-w-md backdrop-blur-sm bg-opacity-90 flex flex-col items-center relative overflow-hidden z-20 my-auto">
                <img
                    src="/LogolFaceContro.jpg"
                    alt="ControlFace Logo"
                    className="absolute top-4 left-4 sm:top-5 sm:left-5 w-32 sm:w-36 object-contain opacity-80"
                />
                <img
                    src={import.meta.env.VITE_CLIENT_LOGO_URL || "/logo.jpg"}
                    alt="Logo"
                    className="w-auto max-w-[240px] max-h-32 mb-1 rounded-xl object-contain relative z-10"
                />
                <h2 className="text-3xl font-bold text-center mb-2 text-gray-800 w-full relative z-10 mt-1">
                    {import.meta.env.VITE_CLIENT_NAME || "Acceso Empleados"}
                </h2>
                <h3 className="text-sm text-gray-500 font-medium mb-6 uppercase tracking-wider">
                    Panel de Acceso
                </h3>
                {/* Banner sin conexión */}
                {isOffline && (
                    <div className="flex items-center gap-2 bg-orange-50 border border-orange-300 text-orange-800 text-xs font-medium p-3 rounded-lg mb-3 w-full">
                        <WifiOff size={14} className="shrink-0 text-orange-500" />
                        <span>Sin conexión — si ya ingresaste antes, puedes continuar.</span>
                    </div>
                )}
                {error && <div className="bg-red-100 text-red-700 p-3 rounded mb-4 w-full">{error}</div>}
                <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-gray-700">Usuario / ID</label>
                        <input
                            type="text"
                            required
                            className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="Ej: nuevo@usuario.com"
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700">Contraseña</label>
                        <div className="relative mt-1">
                            <input
                                type={showPassword ? "text" : "password"}
                                required
                                className="block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 pr-10"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                            />
                            <button
                                type="button"
                                className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600"
                                onClick={() => setShowPassword(!showPassword)}
                            >
                                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        </div>
                    </div>
                    {isLicenseValid ? (
                        <button
                            type="submit"
                            disabled={isVerifyingLogin}
                            className="w-full flex justify-center py-3 px-4 border border-transparent rounded-lg shadow-sm text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition duration-150 disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                            {isVerifyingLogin ? 'Ingresando...' : 'Ingresar'}
                        </button>
                    ) : (
                        <div className="w-full text-center py-3 px-4 border border-red-400 rounded-lg bg-red-50 text-red-700 text-sm font-bold">
                            ⚠️ ACCESO DESHABILITADO POR LICENCIA VENCIDA
                        </div>
                    )}
                </form>

                {(showInstallBtn && !isStandalone) && (
                    <div className="mt-6 w-full flex flex-col gap-3">
                        <button
                            onClick={handleInstallClick}
                            className="w-full flex items-center justify-center gap-2 py-3 px-4 bg-green-500 text-white rounded-xl font-bold hover:bg-green-600 transition shadow-lg border-b-4 border-green-700 animate-bounce active:translate-y-1 active:border-b-0"
                        >
                            + DESCARGAR APP EN CELULAR
                        </button>
                        
                        {isAndroid && (
                            <div className="bg-yellow-50 border border-yellow-200 p-3 rounded-lg text-[10px] text-yellow-800 leading-tight">
                                <p className="font-bold mb-1">⚠️ IMPORTANTE PARA XIAOMI / REDMI:</p>
                                <p>Si al tocar el botón no aparece nada en tu pantalla de inicio, debes ir a:</p>
                                <p className="mt-1 font-mono bg-yellow-100 p-1 rounded">Ajustes &gt; Aplicaciones &gt; Gestionar apps &gt; Chrome &gt; Otros permisos &gt; <span className="font-bold underline">Accesos directos en pantalla de inicio</span> &gt; Marcar "Siempre permitir".</p>
                            </div>
                        )}
                    </div>
                )}

                {(isIOS && !isStandalone && !showInstallBtn) && (
                    <div className="mt-6 p-4 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-800 flex flex-col items-center gap-2 shadow-sm">
                        <p className="font-bold text-center">Para descargar en iPhone:</p>
                        <p className="text-center italic">Toca el botón <span className="font-bold">Compartir</span> (cuadrado con flecha) y luego <span className="font-bold">'Añadir a pantalla de inicio'</span>.</p>
                    </div>
                )}
                </div>
            </div>

            {/* Pie de página */}
            <div className="w-full flex flex-col items-center gap-1 opacity-90 px-4 mt-6 z-10 shrink-0 text-center">
                <span className="text-[10px] sm:text-[11px] font-bold text-white tracking-widest uppercase mb-1 drop-shadow-md">
                    ControlFace - Tel: 3158059309 | 3138902908
                </span>
                <button onClick={clearAppCache} className="text-[10px] text-white font-bold bg-red-600 hover:bg-red-700 px-3 py-1 rounded-lg shadow-lg active:scale-95 transition-all duration-200 uppercase tracking-wider font-sans mb-1">Limpiar App si no se actualiza</button>
                <button
                    type="button"
                    onClick={() => navigate('/novedades')}
                    className="text-[9px] text-white/70 hover:text-white font-mono hover:underline transition-colors cursor-pointer"
                    title="Ver novedades del sistema"
                >
                    Versión: {import.meta.env.VITE_APP_VERSION || '1.9.1'}
                </button>
                <button
                    onClick={() => navigate('/privacidad', { state: { from: 'login' } })}
                    className="mt-3 mb-2 px-3 py-1.5 flex items-center gap-1.5 text-xs text-white/90 font-medium bg-black/20 rounded-full hover:bg-black/40 hover:text-white border border-white/10 hover:border-white/30 backdrop-blur-sm transition-all duration-300 shadow-sm"
                >
                    <Shield size={14} />
                    Privacidad y Tratamiento de Datos
                </button>
            </div>
        </div>
    );
}
