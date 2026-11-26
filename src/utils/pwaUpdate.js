import { registerSW } from 'virtual:pwa-register';
import { hasPhase2InFlight } from '../services/offlineStorage';
import { safeLocalSet } from './safeStorage';

let updateSWFn = null;
let isUpdateAvailable = false;
let serverDetectedVersion = null;
const listeners = new Set();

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

/**
 * Registra el Service Worker de forma silenciosa.
 * NUNCA recarga la página automáticamente para no interrumpir la cámara ni el flujo de marcación.
 */
export function initPwaUpdate() {
    try {
        updateSWFn = registerSW({
            immediate: true,
            onNeedRefresh() {
                console.log('✨ [PWA] Nueva versión disponible en segundo plano.');
                isUpdateAvailable = true;
                notifyListeners();
            },
            onOfflineReady() {
                console.log('⚡ [PWA] Aplicación lista para operar sin conexión.');
            },
        });

        // Sincronizar la versión instalada en localStorage
        const currentVersion = import.meta.env.VITE_APP_VERSION || '1.0.0';
        const savedVersion = localStorage.getItem('app_version') || currentVersion;

        // Consultar version.json del servidor con timestamp anti-caché y no-store
        fetch('/version.json?t=' + Date.now(), { cache: 'no-store' })
            .then(res => res.ok ? res.json() : null)
            .then(data => {
                if (data && data.version && (data.version !== currentVersion || data.version !== savedVersion)) {
                    console.log(`✨ [PWA] Nueva versión en servidor detectada: ${data.version} (instalada: ${currentVersion})`);
                    serverDetectedVersion = data.version;
                    isUpdateAvailable = true;
                    notifyListeners();
                    if ('serviceWorker' in navigator) {
                        navigator.serviceWorker.getRegistration().then(r => r?.update()).catch(() => {});
                    }
                } else if (data && data.version === currentVersion) {
                    safeLocalSet('app_version', currentVersion);
                }
            })
            .catch(() => {
                // Silencioso si está offline
            });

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
 * Aplica la actualización de forma limpia:
 * 1. Envía SKIP_WAITING al Service Worker esperando si existe.
 * 2. Actualiza el número de versión en localStorage.
 * 3. Recarga la página manteniendo la sesión activa.
 */
export async function applyPwaUpdate() {
    // Esperar brevemente si hay una foto subiendo en Fase 2 para evitar abortar la carga activa
    let waitedMs = 0;
    while (hasPhase2InFlight() && waitedMs < 6000) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        waitedMs += 300;
    }

    const currentVersion = import.meta.env.VITE_APP_VERSION || '1.0.0';
    safeLocalSet('app_version', serverDetectedVersion || currentVersion);

    let swActivated = false;

    if ('serviceWorker' in navigator) {
        try {
            const registration = await navigator.serviceWorker.getRegistration();
            if (registration) {
                await registration.update().catch(() => {});

                // Si el nuevo SW todavía está descargando modelos (~7MB), esperar hasta 8s a que termine de instalar
                if (!registration.waiting && registration.installing) {
                    await new Promise((resolve) => {
                        const inst = registration.installing;
                        if (!inst || inst.state === 'installed' || inst.state === 'activated' || inst.state === 'redundant') {
                            resolve();
                            return;
                        }
                        const t = setTimeout(resolve, 8000);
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
                } else if (serverDetectedVersion && serverDetectedVersion !== currentVersion && navigator.onLine && !registration.installing) {
                    // Solo purgar caché obsoleto si NO hay un worker instalándose y confirmamos red real;
                    // siempre preservar faceapi-models-v1 para no perder reconocimiento facial offline.
                    const probe = await fetch('/?t=' + Date.now(), { cache: 'no-store' }).catch(() => null);
                    if (probe && probe.ok) {
                        const cacheNames = await caches.keys().catch(() => []);
                        await Promise.all(
                            cacheNames
                                .filter((n) => n !== 'faceapi-models-v1')
                                .map((n) => caches.delete(n).catch(() => {}))
                        );
                        await registration.unregister().catch(() => {});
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

    // Recargar limpiamente
    window.location.reload();
}
