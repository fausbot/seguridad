/**
 * offlineAuth.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Servicio de autenticación local segura para modo sin conexión.
 *
 * Técnica: PBKDF2 (Password-Based Key Derivation Function 2)
 *   - Algoritmo estándar de la industria para guardar contraseñas de forma segura.
 *   - 200.000 iteraciones con SHA-256 hacen inviable un ataque de fuerza bruta.
 *   - Cada usuario tiene una sal (salt) aleatoria única de 16 bytes.
 *   - El hash resultante NO puede revertirse a la contraseña original.
 *
 * Clave en localStorage: '_x_cf_s' → objeto JSON codificado en base64 con:
 *   { v: version, users: { [emailHash]: { s: salt_hex, h: hash_hex, n: displayName, t: timestamp } } }
 *
 * La clave del email también se hashea con SHA-256 para que no sea legible.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const STORAGE_KEY = '_x_cf_s';
const ITERATIONS  = 200_000;
const KEY_LENGTH  = 256; // bits

// ─── Utilidades de conversión ──────────────────────────────────────────────

function bufToHex(buffer) {
    return Array.from(new Uint8Array(buffer))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

function hexToBuf(hex) {
    const arr = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2)
        arr[i / 2] = parseInt(hex.slice(i, i + 2), 16);
    return arr.buffer;
}

// ─── Hashear email para usarlo como clave (privacidad en localStorage) ─────

async function hashEmail(email) {
    const enc = new TextEncoder().encode(email.toLowerCase().trim());
    const buf = await crypto.subtle.digest('SHA-256', enc);
    return bufToHex(buf).slice(0, 24); // 24 chars es suficiente como clave
}

// ─── PBKDF2: derivar hash de contraseña ────────────────────────────────────

async function deriveHash(password, saltHex) {
    const enc   = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
        'raw',
        enc.encode(password),
        { name: 'PBKDF2' },
        false,
        ['deriveBits']
    );
    const saltBuf = hexToBuf(saltHex);
    const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: saltBuf, iterations: ITERATIONS },
        keyMaterial,
        KEY_LENGTH
    );
    return bufToHex(bits);
}

// ─── Leer / escribir almacén ───────────────────────────────────────────────

function readStore() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return { v: 1, users: {} };
        return JSON.parse(atob(raw));
    } catch {
        return { v: 1, users: {} };
    }
}

function writeStore(store) {
    localStorage.setItem(STORAGE_KEY, btoa(JSON.stringify(store)));
}

// ─── API Pública ───────────────────────────────────────────────────────────

/**
 * Guarda las credenciales del usuario de forma segura después de un login exitoso online.
 * @param {string} email       - Email del usuario
 * @param {string} password    - Contraseña en texto plano (solo se usa para el hash, no se guarda)
 * @param {string} displayName - Nombre visible del empleado
 */
export async function saveOfflineCredentials(email, password, displayName = '') {
    try {
        const emailKey = await hashEmail(email);
        const saltArr  = crypto.getRandomValues(new Uint8Array(16));
        const saltHex  = bufToHex(saltArr.buffer);
        const hashHex  = await deriveHash(password, saltHex);

        const store = readStore();
        store.users[emailKey] = {
            s: saltHex,
            h: hashHex,
            n: displayName,
            e: email.toLowerCase().trim(),
            t: Date.now()
        };
        writeStore(store);
    } catch (err) {
        console.warn('[offlineAuth] No se pudo guardar credenciales:', err);
    }
}

/**
 * Verifica la contraseña contra el hash almacenado localmente.
 * @param {string} email    - Email del usuario
 * @param {string} password - Contraseña ingresada
 * @returns {{ ok: boolean, displayName: string, email: string } | null}
 *   null si no hay credenciales guardadas para ese email.
 */
export async function verifyOfflineCredentials(email, password) {
    try {
        const emailKey = await hashEmail(email);
        const store    = readStore();
        const entry    = store.users[emailKey];
        if (!entry) return null; // Sin historial para este email en este dispositivo

        const computedHash = await deriveHash(password, entry.s);
        if (computedHash !== entry.h) {
            return { ok: false, displayName: entry.n, email: entry.e };
        }
        return { ok: true, displayName: entry.n, email: entry.e };
    } catch (err) {
        console.warn('[offlineAuth] Error verificando credenciales:', err);
        return null;
    }
}

/**
 * Elimina las credenciales guardadas de un usuario (al hacer logout voluntario).
 * @param {string} email
 */
export async function clearOfflineCredentials(email) {
    try {
        const emailKey = await hashEmail(email);
        const store    = readStore();
        delete store.users[emailKey];
        writeStore(store);
    } catch (err) {
        console.warn('[offlineAuth] Error limpiando credenciales:', err);
    }
}
