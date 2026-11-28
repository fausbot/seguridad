// Helpers puros para la máquina de estados de actualización garantizada PWA.
// Sin dependencias de Vite/DOM para permitir pruebas unitarias directas en Node.

export const PWA_UPDATE_STATE_KEY = '_cf_pwa_update_state_v1';
export const MAX_AUTO_UPDATE_ATTEMPTS = 3;
export const UPDATE_WINDOW_MS = 45 * 1000;
export const VERSION_CHECK_COOLDOWN_MS = 60 * 1000;

/**
 * Determina si realmente existe una versión más nueva en el servidor respecto
 * a la versión compilada actualmente en ejecución (nunca depende de localStorage).
 */
export function shouldShowUpdatePrompt({ currentVersion = '', remoteVersion = '' } = {}) {
    const cur = String(currentVersion || '').trim();
    const rem = String(remoteVersion || '').trim();
    if (!cur || !rem) return false;
    return rem !== cur;
}

/**
 * Determina si una caché del navegador puede purgarse durante una actualización forzada.
 * Siempre preserva los modelos biométricos faciales para mantener el modo offline.
 */
export function shouldPurgeCacheName(cacheName) {
    if (!cacheName || typeof cacheName !== 'string') return false;
    return cacheName !== 'faceapi-models-v1';
}

/**
 * Construye una URL con parámetros anti-caché (_cfv y _cfr) preservando ruta, query params y hash.
 */
export function buildCacheBustedUrl(currentHref, targetVersion = '', attempt = 1) {
    try {
        const url = new URL(String(currentHref || '/'), 'https://controlface.local');
        const safeVer = String(targetVersion || Date.now()).replace(/[^a-zA-Z0-9._-]/g, '');
        url.searchParams.set('_cfv', safeVer);
        url.searchParams.set('_cfr', String(Math.max(1, Number(attempt) || 1)));
        if (String(currentHref || '').startsWith('http://') || String(currentHref || '').startsWith('https://')) {
            return url.toString();
        }
        return `${url.pathname}${url.search}${url.hash}`;
    } catch {
        return currentHref || '/';
    }
}

/**
 * Elimina los parámetros temporales anti-caché (_cfv y _cfr) de la URL tras completar la recarga.
 */
export function stripCacheBusterFromUrl(currentHref) {
    try {
        const isAbsolute = String(currentHref || '').startsWith('http://') || String(currentHref || '').startsWith('https://');
        const url = new URL(String(currentHref || '/'), 'https://controlface.local');
        const hadParams = url.searchParams.has('_cfv') || url.searchParams.has('_cfr');
        if (!hadParams) return { changed: false, url: currentHref || '/' };
        url.searchParams.delete('_cfv');
        url.searchParams.delete('_cfr');
        const cleaned = isAbsolute ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
        return { changed: true, url: cleaned };
    } catch {
        return { changed: false, url: currentHref || '/' };
    }
}

/**
 * Evalúa el estado persistido de una actualización en curso al arrancar la app:
 * - 'completed': la versión activa ya coincide con la del servidor.
 * - 'retry': el navegador devolvió caché vieja; dispara auto-reintento inmediato con purga quirúrgica.
 * - 'exhausted': se alcanzó el máximo de intentos; se detiene para evitar bucles infinitos.
 * - 'none': no hay actualización pendiente o expiró la ventana temporal.
 */
export function evaluatePendingUpdateState({
    currentVersion = '',
    rawState = null,
    nowMs = Date.now(),
    maxAttempts = MAX_AUTO_UPDATE_ATTEMPTS,
    windowMs = UPDATE_WINDOW_MS
} = {}) {
    if (!rawState) return { action: 'none' };

    let parsed = rawState;
    if (typeof rawState === 'string') {
        try {
            parsed = JSON.parse(rawState);
        } catch {
            return { action: 'none' };
        }
    }

    if (!parsed || typeof parsed !== 'object') return { action: 'none' };

    const targetVersion = String(parsed.targetVersion || '').trim();
    const attempts = Number(parsed.attempts || 0);
    const startedAt = Number(parsed.startedAt || 0);

    if (!targetVersion || !startedAt || (nowMs - startedAt) > windowMs || (nowMs - startedAt) < -60000) {
        return { action: 'none' };
    }

    if (String(currentVersion || '').trim() === targetVersion) {
        return { action: 'completed', targetVersion };
    }

    if (attempts < maxAttempts) {
        return {
            action: 'retry',
            targetVersion,
            nextAttempt: attempts + 1,
            forceHardPurge: true
        };
    }

    return { action: 'exhausted', targetVersion };
}

