// src/utils/safeStorage.js
// Helpers seguros para localStorage y sessionStorage evitando excepciones por QuotaExceededError

/**
 * Escribe en localStorage de forma segura. Si la cuota (5MB) se llena,
 * purga claves prescindibles (fotos en caché de otros empleados o listas temporales)
 * y reintenta una vez sin propagar excepciones que rompan el flujo principal.
 */
export const safeLocalSet = (key, value) => {
    try {
        localStorage.setItem(key, value);
        return true;
    } catch (err) {
        const isQuota = err?.name === 'QuotaExceededError' || err?.code === 22 || err?.code === 1014;
        if (isQuota) {
            try {
                const keysToRemove = [];
                for (let i = 0; i < localStorage.length; i++) {
                    const k = localStorage.key(i);
                    if (!k) continue;
                    if (k === 'cf_admin_deleted_doc_ids' || (k.startsWith('employee_photo_') && k !== key)) {
                        keysToRemove.push(k);
                    }
                }
                keysToRemove.forEach((k) => {
                    try { localStorage.removeItem(k); } catch { /* ignore */ }
                });
                localStorage.setItem(key, value);
                return true;
            } catch {
                return false;
            }
        }
        return false;
    }
};

export const safeLocalRemove = (key) => {
    try {
        localStorage.removeItem(key);
        return true;
    } catch {
        return false;
    }
};

export const safeSessionSet = (key, value) => {
    try {
        sessionStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
};

/**
 * Almacena la foto de perfil/referencia en localStorage solo si es URL o Base64 liviano (<= 120KB),
 * limpiando previamente cachés de fotos de otros correos en dispositivos compartidos.
 */
export const cacheEmployeePhoto = (email, photoStr) => {
    if (!email || !photoStr || typeof photoStr !== 'string') return false;
    const normEmail = email.trim().toLowerCase();
    const targetKey = `employee_photo_${normEmail}`;

    try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith('employee_photo_') && k !== targetKey) {
                try { localStorage.removeItem(k); } catch { /* ignore */ }
            }
        }
    } catch { /* ignore */ }

    const isHttpUrl = photoStr.startsWith('http://') || photoStr.startsWith('https://');
    if (!isHttpUrl && photoStr.length > 120000) {
        // Evita saturar la cuota de 5MB de localStorage con Base64 pesados
        return false;
    }

    return safeLocalSet(targetKey, photoStr);
};

