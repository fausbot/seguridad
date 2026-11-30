// src/utils/biometricModelLoader.js
// Cargador centralizado, deduplicado y auto-reparable de modelos biométricos de face-api.
// - Evita descargas duplicadas simultáneas entre montaje inicial y captura bajo demanda.
// - Si un archivo .bin quedó truncado/dañado en caché local (ej. cambio de Wi-Fi/VoWiFi a datos),
//   purga selectivamente solo las cachés de modelos biométricos (sin tocar sesión, turnos ni cola offline)
//   y vuelve a descargar limpio automáticamente.

const DEFAULT_MODEL_URL = '/models/';
const DEFAULT_LOAD_TIMEOUT_MS = 20000;

let _inflightLoadPromise = null;
let _gpuWarmedUp = false;

/**
 * Verifica si los 3 modelos faciales requeridos ya están cargados en memoria.
 */
export function isBiometricModelsReady(faceapiInstance) {
    const nets = faceapiInstance?.nets;
    if (!nets) return false;
    return Boolean(
        nets.tinyFaceDetector?.isLoaded &&
        nets.faceLandmark68Net?.isLoaded &&
        nets.faceRecognitionNet?.isLoaded
    );
}

/**
 * Purga selectivamente la caché biométrica corrupta (`faceapi-models-v1`) y cualquier entrada `/models/`
 * en cachés Workbox del navegador, preservando el resto de la PWA, IndexedDB offline y localStorage.
 */
export async function purgeCorruptedBiometricCaches(cacheStorage = (typeof caches !== 'undefined' ? caches : null)) {
    if (!cacheStorage || typeof cacheStorage.keys !== 'function') return false;
    let purged = false;
    try {
        const names = await cacheStorage.keys();
        for (const name of names) {
            if (name === 'faceapi-models-v1') {
                await cacheStorage.delete(name).catch(() => {});
                purged = true;
                continue;
            }
            // Limpiar únicamente URLs de /models/ en precaches de Workbox para forzar descarga limpia de .bin/.json
            if (/workbox-precache/i.test(name) && typeof cacheStorage.open === 'function') {
                try {
                    const cache = await cacheStorage.open(name);
                    const reqs = await cache.keys();
                    const modelReqs = reqs.filter((r) => {
                        const u = typeof r === 'string' ? r : (r?.url || '');
                        return u.includes('/models/');
                    });
                    if (modelReqs.length > 0) {
                        await Promise.all(modelReqs.map((r) => cache.delete(r).catch(() => {})));
                        purged = true;
                    }
                } catch {
                    // Silencioso
                }
            }
        }
    } catch {
        // Silencioso
    }
    return purged;
}

function withTimeout(promise, ms, label) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(label || 'Timeout cargando modelos biométricos')), ms))
    ]);
}

async function loadAllThreeNets(faceapiInstance, modelUrl, timeoutMs) {
    if (!faceapiInstance?.nets) {
        throw new Error('Motor facial no disponible');
    }
    if (!faceapiInstance.nets.tinyFaceDetector.isLoaded) {
        await withTimeout(
            faceapiInstance.nets.tinyFaceDetector.loadFromUri(modelUrl),
            timeoutMs,
            'Timeout cargando detector facial'
        );
    }
    if (!faceapiInstance.nets.faceLandmark68Net.isLoaded) {
        await withTimeout(
            faceapiInstance.nets.faceLandmark68Net.loadFromUri(modelUrl),
            timeoutMs,
            'Timeout cargando puntos faciales'
        );
    }
    if (!faceapiInstance.nets.faceRecognitionNet.isLoaded) {
        await withTimeout(
            faceapiInstance.nets.faceRecognitionNet.loadFromUri(modelUrl),
            timeoutMs,
            'Timeout cargando reconocimiento facial'
        );
    }
}

async function runGpuWarmupOnce(faceapiInstance) {
    if (_gpuWarmedUp) return;
    if (typeof document === 'undefined' || typeof faceapiInstance?.detectSingleFace !== 'function') return;
    try {
        const dummyCanvas = document.createElement('canvas');
        dummyCanvas.width = 112;
        dummyCanvas.height = 112;
        const ctx = dummyCanvas.getContext('2d');
        if (ctx) {
            ctx.fillStyle = '#808080';
            ctx.fillRect(0, 0, 112, 112);
            await faceapiInstance.detectSingleFace(
                dummyCanvas,
                new faceapiInstance.TinyFaceDetectorOptions({ inputSize: 128, scoreThreshold: 0.5 })
            );
            _gpuWarmedUp = true;
            console.log('⚡ [face-api] WebGL Shaders precompilados exitosamente.');
        }
    } catch (gpuErr) {
        console.warn('⚡ [face-api] Warmup de GPU omitido:', gpuErr);
    }
}

/**
 * Garantiza que los 3 modelos biométricos estén cargados en memoria.
 * - Deduplica llamadas concurrentes.
 * - Ante fallo estando online, purga selectivamente la caché biométrica dañada y reintenta automáticamente.
 * - Nunca borra cachés si el dispositivo está realmente offline.
 */
export async function ensureBiometricModelsLoaded(faceapiInstance, {
    modelUrl = DEFAULT_MODEL_URL,
    timeoutMs = DEFAULT_LOAD_TIMEOUT_MS,
    isOnlineFn = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    cacheStorage = (typeof caches !== 'undefined' ? caches : null),
    delayMs = 400,
    warmupGpu = true
} = {}) {
    if (isBiometricModelsReady(faceapiInstance)) {
        if (warmupGpu) await runGpuWarmupOnce(faceapiInstance);
        return { loaded: true, repaired: false };
    }

    if (_inflightLoadPromise) {
        return _inflightLoadPromise;
    }

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    _inflightLoadPromise = (async () => {
        let repaired = false;
        let lastErr = null;

        // Intento 1: carga normal (caché local o red)
        try {
            await loadAllThreeNets(faceapiInstance, modelUrl, timeoutMs);
            if (warmupGpu) await runGpuWarmupOnce(faceapiInstance);
            return { loaded: true, repaired: false };
        } catch (err1) {
            lastErr = err1;
            console.warn('⚠️ [Biometría] Fallo en carga inicial de modelos faciales:', err1?.message || err1);
        }

        // Si estamos realmente sin conexión, no purgar cachés ni insistir innecesariamente
        if (!isOnlineFn()) {
            throw lastErr || new Error('Sin conexión para descargar los modelos biométricos.');
        }

        // Intento 2 (Auto-reparación): purgar únicamente caché biométrica posiblemente truncada y reintentar
        try {
            const didPurge = await purgeCorruptedBiometricCaches(cacheStorage);
            if (didPurge) {
                repaired = true;
                console.log('🔧 [Biometría] Caché de modelos biométricos reparada; reintentando descarga limpia...');
            }
            if (delayMs > 0) await sleep(delayMs);
            await loadAllThreeNets(faceapiInstance, modelUrl, timeoutMs);
            if (warmupGpu) await runGpuWarmupOnce(faceapiInstance);
            return { loaded: true, repaired };
        } catch (err2) {
            lastErr = err2;
            console.warn('⚠️ [Biometría] Segundo intento de carga fallido:', err2?.message || err2);
        }

        // Intento 3 (Resiliencia ante microcorte móvil al cambiar Wi-Fi/4G)
        if (isOnlineFn()) {
            try {
                if (delayMs > 0) await sleep(delayMs * 2);
                await loadAllThreeNets(faceapiInstance, modelUrl, timeoutMs);
                if (warmupGpu) await runGpuWarmupOnce(faceapiInstance);
                return { loaded: true, repaired };
            } catch (err3) {
                lastErr = err3;
                console.error('❌ [Biometría] No se pudieron cargar los modelos tras auto-reparación:', err3);
            }
        }

        throw lastErr || new Error('No se pudieron cargar los modelos biométricos.');
    })();

    try {
        return await _inflightLoadPromise;
    } finally {
        _inflightLoadPromise = null;
    }
}

/**
 * Solo para pruebas unitarias: reinicia el estado interno en memoria del cargador.
 */
export function _resetBiometricLoaderForTests() {
    _inflightLoadPromise = null;
    _gpuWarmedUp = false;
}

