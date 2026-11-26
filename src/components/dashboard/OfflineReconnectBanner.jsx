import { useState, useEffect } from 'react';
import { Eye, EyeOff, Loader2, Wifi, Lock, X } from 'lucide-react';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { auth } from '../../firebaseConfig';
import { getPendingCount } from '../../services/offlineStorage';
import { saveOfflineCredentials } from '../../services/offlineAuth';

/**
 * Banner y modal liviano para re-autenticar en sitio cuando el empleado
 * inició sesión offline, cerró la app (borrando sessionStorage) y ya recuperó red.
 * Evita hacer logout destructivo y sube la cola pendiente de inmediato.
 */
export default function OfflineReconnectBanner({ userEmail, displayName = '', isVisible }) {
    const [pendingCount, setPendingCount] = useState(0);
    const [showModal, setShowModal] = useState(false);
    const [password, setPassword] = useState('');
    const [showPwd, setShowPwd] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');

    useEffect(() => {
        if (!isVisible) return;
        let active = true;
        getPendingCount()
            .then((n) => {
                if (active) setPendingCount(n || 0);
            })
            .catch(() => {});
        return () => { active = false; };
    }, [isVisible]);

    if (!isVisible || !userEmail) return null;

    const handleReconnect = async (e) => {
        e.preventDefault();
        if (!password || submitting) return;
        setSubmitting(true);
        setErrorMsg('');
        try {
            const normEmail = userEmail.trim().toLowerCase();
            await signInWithEmailAndPassword(auth, normEmail, password);
            try {
                localStorage.removeItem('offline_session_user');
                sessionStorage.removeItem('_offline_pending_auth');
            } catch { /* ignore */ }
            saveOfflineCredentials(normEmail, password, displayName || normEmail).catch(() => {});
            setPassword('');
            setShowModal(false);
            window.dispatchEvent(new CustomEvent('cf_trigger_sync'));
        } catch (err) {
            const code = err?.code || '';
            if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
                setErrorMsg('Contraseña incorrecta. Intenta de nuevo.');
            } else if (code === 'auth/network-request-failed') {
                setErrorMsg('La señal aún es débil. Intenta en un momento.');
            } else {
                setErrorMsg('No se pudo reconectar. Verifica tu contraseña.');
            }
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <>
            <div className="w-full bg-amber-50 border border-amber-300 rounded-2xl p-4 shadow-md flex flex-col gap-2 text-left">
                <p className="text-amber-800 text-xs font-semibold leading-snug flex items-center gap-1.5">
                    <Wifi size={14} className="shrink-0 text-amber-600" />
                    <span>
                        Ya tienes internet. Toca &quot;Reconectar ahora&quot; para subir
                        {pendingCount > 0 ? ` ${pendingCount} registro(s) pendiente(s)` : ' registros pendientes en tu teléfono'}.
                    </span>
                </p>
                <button
                    type="button"
                    onClick={() => { setErrorMsg(''); setShowModal(true); }}
                    className="w-full py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-xl transition cursor-pointer"
                >
                    Reconectar ahora
                </button>
            </div>

            {showModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden">
                        <div className="bg-amber-50 px-5 py-4 flex justify-between items-center border-b border-amber-100">
                            <h3 className="text-base font-bold text-gray-800 flex items-center gap-2">
                                <Lock className="text-amber-600" size={18} />
                                Reconectar sesión
                            </h3>
                            <button
                                type="button"
                                onClick={() => setShowModal(false)}
                                className="text-gray-400 hover:text-gray-600 p-1 rounded-full"
                            >
                                <X size={18} />
                            </button>
                        </div>
                        <form onSubmit={handleReconnect} className="p-5 space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Usuario</label>
                                <input
                                    type="email"
                                    readOnly
                                    value={userEmail}
                                    className="w-full px-3 py-2 bg-gray-100 border border-gray-200 rounded-xl text-sm text-gray-700"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Contraseña</label>
                                <div className="relative">
                                    <input
                                        type={showPwd ? 'text' : 'password'}
                                        required
                                        autoFocus
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        placeholder="Ingresa tu contraseña"
                                        className="w-full px-3 py-2.5 pr-10 border border-gray-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none text-sm"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPwd((v) => !v)}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                                    >
                                        {showPwd ? <EyeOff size={18} /> : <Eye size={18} />}
                                    </button>
                                </div>
                            </div>
                            {errorMsg && (
                                <p className="text-xs font-medium text-red-600">{errorMsg}</p>
                            )}
                            <div className="flex justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setShowModal(false)}
                                    className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-xl font-medium"
                                >
                                    Cancelar
                                </button>
                                <button
                                    type="submit"
                                    disabled={submitting || !password}
                                    className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white text-sm font-bold rounded-xl flex items-center gap-2 disabled:opacity-50"
                                >
                                    {submitting && <Loader2 size={15} className="animate-spin" />}
                                    Sincronizar
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </>
    );
}

