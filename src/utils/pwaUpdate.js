import { registerSW } from 'virtual:pwa-register';
import { hasPhase2InFlight } from '../services/offlineStorage';
import { safeLocalSet } from './safeStorage';
import {
    PWA_UPDATE_STATE_KEY,
    MAX_AUTO_UPDATE_ATTEMPTS,
    VERSION_CHECK_COOLDOWN_MS,
    shouldPurgeCacheName,
    shouldShowUpdatePrompt,
    buildCacheBustedUrl,
    stripCacheBusterFromUrl,
    evaluatePendingUpdateState
} from './pwaUpdateState';

let updateSWFn = null;
let isUpdateAvailable = false;
let serverDetectedVersion = null;
let lastVersionCheckMs = 0;
let isApplyingUpdate = false;
const listeners = new Set();

const _pwaChannel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('cf_pwa_update_v1')
    : null;

/**
 * Notifica a todos los suscriptores registrados que hay una actualización lista.
 */
function notifyListeners() {
    listeners.forEach((cb) => {
        try {
            cb(isUpdateAvailable);
        } catch (e) {
            console.error('[PWA] Error notificando listener:', e);
        }
    });
}

function readPendingUpdateStateRaw() {
    try {
        return sessionStorage.getItem(PWA_UPDATE_STATE_KEY);
    } catch {
        return null;
    }
}

function writePendingUpdateState(state) {
    try {
        sessionStorage.setItem(PWA_UPDATE_STATE_KEY, JSON.stringify(state));
    } catch {
        // Silencioso si sessionStorage está restringido
    }
}

function clearPendingUpdateState() {
    try {
        sessionStorage.removeItem(PWA_UPDATE_STATE_KEY);
    } catch {
        // Silencioso
    }
}

function cleanUrlCacheBuster() {
    try {
        if (typeof window === 'undefined' || !window.history?.replaceState) return;
        const { changed, url } = stripCacheBusterFromUrl(window.location.href);
        if (changed) {
            window.history.replaceState(window.history.state, '', url);
        }
    } catch {
        // Silencioso
    }
}

async function fetchServerVersion(timeoutMs = 2500) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const res = await fetch('/version.json?t=' + Date.now(), {
            cache: 'no-store',
            signal: controller ? controller.signal : undefined
        });
        if (!res || !res.ok) return null;
        const data = await res.json();
        return data && data.version ? String(data.version).trim() : null;
    } catch {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function checkServerVersion({ force = false } = {}) {
    const now = Date.now();
    if (!force && (now - lastVersionCheckMs) < VERSION_CHECK_COOLDOWN_MS) {
        return serverDetectedVersion;
    }
    lastVersionCheckMs = now;

    const currentVersion = import.meta.env.VITE_APP_VERSION || '1.0.0';
    const remoteVersion = await fetchServerVersion();

    if (shouldShowUpdatePrompt({ currentVersion, remoteVersion })) {
        console.log(`✨ [PWA] Nueva versión en servidor detectada: ${remoteVersion} (instalada: ${currentVersion})`);
        serverDetectedVersion = remoteVersion;
        isUpdateAvailable = true;
        notifyListeners();
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.getRegistration().then(r => r?.update()).catch(() => {});
        }
    } else if (remoteVersion && remoteVersion === currentVersion) {
        safeLocalSet('app_version', currentVersion);
        if (isUpdateAvailable) {
            isUpdateAvailable = false;
            serverDetectedVersion = currentVersion;
            notifyListeners();
        }
    }

    return remoteVersion;
}

async function purgeStaleCachesAndUnregisterSW() {
    if (typeof caches !== 'undefined') {
        const cacheNames = await caches.keys().catch(() => []);
        await Promise.all(
            cacheNames
                .filter((name) => shouldPurgeCacheName(name))
                .map((name) => caches.delete(name).catch(() => {}))
        );
    }
    if ('serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations().catch(() => []);
        await Promise.all(registrations.map((reg) => reg.unregister().catch(() => {})));
    }
}

/**
 * Registra el Service Worker de forma silenciosa y verifica si quedó un reintento
 * automático de actualización pendiente del intento anterior.
 * NUNCA recarga la página automáticamente en uso normal para no interrumpir la cámara ni la marcación.
 */
export function initPwaUpdate() {
    try {
        cleanUrlCacheBuster();

        const currentVersion = import.meta.env.VITE_APP_VERSION || '1.0.0';
        safeLocalSet('app_version', currentVersion);

        // 1. Verificar si venimos de una recarga de actualización recién disparada por el usuario
        const pendingEval = evaluatePendingUpdateState({
            currentVersion,
            rawState: readPendingUpdateStateRaw(),
            nowMs: Date.now()
        });

        if (pendingEval.action === 'completed') {
            clearPendingUpdateState();
            safeLocalSet('app_version', currentVersion);
            console.log(`✅ [PWA] Actualización confirmada en versión ${currentVersion}.`);
        } else if (pendingEval.action === 'retry' && navigator.onLine !== false) {
            console.log(`🔄 [PWA] El navegador conservó caché anterior (${currentVersion} != ${pendingEval.targetVersion}). Reintento automático #${pendingEval.nextAttempt}...`);
            serverDetectedVersion = pendingEval.targetVersion;
            isUpdateAvailable = true;
            setTimeout(() => {
                applyPwaUpdate({
                    forceHardPurge: true,
                    overrideTargetVersion: pendingEval.targetVersion,
                    attemptNumber: pendingEval.nextAttempt,
                    broadcastToPeers: false
                }).catch(() => {});
            }, 50);
            return;
        } else if (pendingEval.action === 'exhausted') {
            clearPendingUpdateState();
            console.warn(`⚠️ [PWA] Se alcanzó el límite de ${MAX_AUTO_UPDATE_ATTEMPTS} intentos de actualización automática.`);
        }

        // 2. Registrar Service Worker en modo prompt (sin interrumpir cámara ni envíos)
        updateSWFn = registerSW({
            immediate: true,
            async onNeedRefresh() {
                const remoteVersion = await fetchServerVersion(2000);
                // Si el servidor confirma que ya estamos ejecutando la última versión real,
                // activar el Service Worker en silencio sin bloquear el Login con una falsa alerta.
                if (remoteVersion && !shouldShowUpdatePrompt({ currentVersion, remoteVersion })) {
                    console.log(`✅ [PWA] Service Worker alineado silenciosamente en versión actual (${currentVersion}).`);
                    if ('serviceWorker' in navigator) {
                        navigator.serviceWorker.getRegistration()
                            .then((r) => r?.waiting?.postMessage({ type: 'SKIP_WAITING' }))
                            .catch(() => {});
                    }
                    return;
                }
                console.log('✨ [PWA] Nueva versión disponible en segundo plano.');
                if (remoteVersion) serverDetectedVersion = remoteVersion;
                isUpdateAvailable = true;
                notifyListeners();
            },
            onOfflineReady() {
                console.log('⚡ [PWA] Aplicación lista para operar sin conexión.');
            },
        });

        // 3. Revisar versión en servidor al arrancar
        checkServerVersion({ force: true }).catch(() => {});

        // 4. Revisar silenciosamente cuando el usuario vuelve a la app o recupera internet
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') {
                    checkServerVersion({ force: false }).catch(() => {});
                }
            });
        }
        if (typeof window !== 'undefined') {
            window.addEventListener('online', () => {
                checkServerVersion({ force: false }).catch(() => {});
            });
        }

        // 5. Coordinación multi-pestaña en PC: si otra pestaña aplicó actualización, recargar al quedar libre
        if (_pwaChannel) {
            _pwaChannel.onmessage = (event) => {
                const msg = event?.data;
                if (!msg || msg.type !== 'pwa_updated' || !msg.targetVersion) return;
                if (msg.targetVersion === currentVersion) return;
                if (hasPhase2InFlight()) return;
                isUpdateAvailable = true;
                serverDetectedVersion = msg.targetVersion;
                notifyListeners();
                // Si la pestaña está en Login o en segundo plano, recargar limpiamente para liberar el SW viejo
                const isLoginPath = typeof window !== 'undefined' && (window.location.pathname === '/' || window.location.pathname === '/login');
                const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
                if (isLoginPath || isHidden) {
                    const nextUrl = buildCacheBustedUrl(window.location.href, msg.targetVersion, 1);
                    window.location.replace(nextUrl);
                }
            };
        }
    } catch (err) {
        console.warn('⚠️ [PWA] Error inicializando Service Worker:', err);
    }
}

/**
 * Suscribe un componente para saber si hay una actualización lista.
 * Retorna una función para desuscribirse.
 * @param {(hasUpdate: boolean) => void} callback
 * @returns {() => void}
 */
export function onPwaUpdateAvailable(callback) {
    listeners.add(callback);
    // Ejecutar inmediatamente con el estado actual
    callback(isUpdateAvailable);
    return () => listeners.delete(callback);
}

/**
 * Retorna true si hay una actualización pendiente detectada.
 */
export function getIsUpdateAvailable() {
    return isUpdateAvailable;
}

/**
 * Aplica la actualización de forma garantizada en un solo clic:
 * 1. Espera brevemente si hay una foto subiendo en Fase 2.
 * 2. Verifica la versión objetivo del servidor y registra estado para auto-verificación tras recargar.
 * 3. Intenta activación limpia del nuevo Service Worker (SKIP_WAITING + controllerchange).
 * 4. Si el navegador se resiste (o es un auto-reintento), realiza purga quirúrgica preservando
 *    modelos faciales offline (`faceapi-models-v1`), IndexedDB y claves de sesión/turno.
 * 5. Navega con parámetro anti-caché `_cfv` para vencer el caché HTTP de Safari/Chrome/Edge.
 */
export async function applyPwaUpdate({
    forceHardPurge = false,
    overrideTargetVersion = null,
    attemptNumber = 1,
    broadcastToPeers = true
} = {}) {
    if (isApplyingUpdate) return;
    isApplyingUpdate = true;

    try {
        // Esperar brevemente si hay una foto subiendo en Fase 2 para evitar abortar la carga activa
        let waitedMs = 0;
        while (hasPhase2InFlight() && waitedMs < 6000) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            waitedMs += 300;
        }

        const currentVersion = import.meta.env.VITE_APP_VERSION || '1.0.0';
        const freshRemoteVersion = overrideTargetVersion || serverDetectedVersion || await fetchServerVersion(2500);
        const targetVersion = freshRemoteVersion || currentVersion;

        safeLocalSet('app_version', targetVersion);

        // Registrar objetivo en sessionStorage para verificar al volver a cargar si el navegador realmente actualizó
        const prevStateRaw = readPendingUpdateStateRaw();
        let prevStartedAt = Date.now();
        if (prevStateRaw) {
            try {
                const parsed = JSON.parse(prevStateRaw);
                if (parsed?.targetVersion === targetVersion && parsed?.startedAt) {
                    prevStartedAt = parsed.startedAt;
                }
            } catch {
                // usar ahora
            }
        }
        writePendingUpdateState({
            targetVersion,
            attempts: attemptNumber,
            startedAt: prevStartedAt
        });

        let swActivated = false;

        if (forceHardPurge && navigator.onLine !== false) {
            // Confirmar red real antes de purgar cachés para no romper nunca el modo offline
            const probe = await fetch('/?t=' + Date.now(), { cache: 'no-store' }).catch(() => null);
            if (probe && probe.ok) {
                await purgeStaleCachesAndUnregisterSW();
                swActivated = true;
            }
        } else if ('serviceWorker' in navigator) {
            try {
                const registration = await navigator.serviceWorker.getRegistration();
                if (registration) {
                    await registration.update().catch(() => {});

                    // Si el nuevo SW todavía está descargando assets, esperar hasta 12s a que termine de instalar
                    if (!registration.waiting && registration.installing) {
                        await new Promise((resolve) => {
                            const inst = registration.installing;
                            if (!inst || inst.state === 'installed' || inst.state === 'activated' || inst.state === 'redundant') {
                                resolve();
                                return;
                            }
                            const t = setTimeout(resolve, 12000);
                            const onStateChange = () => {
                                if (inst.state === 'installed' || inst.state === 'activated' || inst.state === 'redundant') {
                                    clearTimeout(t);
                                    inst.removeEventListener('statechange', onStateChange);
                                    resolve();
                                }
                            };
                            inst.addEventListener('statechange', onStateChange);
                        });
                    }

                    if (registration.waiting) {
                        const waitController = new Promise((resolve) => {
                            const t = setTimeout(resolve, 3500);
                            navigator.serviceWorker.addEventListener('controllerchange', () => {
                                clearTimeout(t);
                                resolve();
                            }, { once: true });
                        });
                        if (updateSWFn) {
                            updateSWFn(true).catch(() => {});
                        }
                        registration.waiting.postMessage({ type: 'SKIP_WAITING' });
                        await waitController;
                        swActivated = true;
                    } else if (targetVersion !== currentVersion && navigator.onLine !== false) {
                        // Si el SW nuevo no llegó a 'waiting' pero confirmamos red real y versión distinta,
                        // purgar cachés obsoletos (preservando modelos faciales) y desregistrar el SW viejo
                        const probe = await fetch('/?t=' + Date.now(), { cache: 'no-store' }).catch(() => null);
                        if (probe && probe.ok) {
                            await purgeStaleCachesAndUnregisterSW();
                            swActivated = true;
                        }
                    }
                }
            } catch (e) {
                console.warn('[PWA] Error activando actualización de Service Worker:', e);
            }
        }

        if (!swActivated && updateSWFn) {
            try {
                await updateSWFn(true);
            } catch (e) {
                console.warn('[PWA] Error al llamar updateSWFn:', e);
            }
        }

        // Avisar a otras pestañas abiertas en el mismo computador para que liberen el SW viejo
        if (broadcastToPeers && _pwaChannel && targetVersion !== currentVersion) {
            try {
                _pwaChannel.postMessage({ type: 'pwa_updated', targetVersion });
            } catch {
                // Silencioso
            }
        }

        // Navegar con parámetro anti-caché en lugar de reload() simple para forzar HTML fresco en iOS/Android/PC
        const nextUrl = buildCacheBustedUrl(window.location.href, targetVersion, attemptNumber);
        window.location.replace(nextUrl);
    } finally {
        isApplyingUpdate = false;
    }
}
