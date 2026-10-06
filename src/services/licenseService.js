import CryptoJS from 'crypto-js';
import * as ed from '@noble/ed25519';
import { db } from '../firebaseConfig';
import { doc, getDoc, setDoc } from 'firebase/firestore';

// ─── LICENCIAS: MODO DUAL (CF2 firmado + legado AES) ─────────────────────────
// CF2 → firma digital Ed25519. La app solo tiene la LLAVE PÚBLICA, que permite
//       verificar pero NO fabricar licencias. La llave privada vive únicamente
//       en el PC del proveedor (deploy-manager).
// Legado → AES con secreto compartido. Se mantiene temporalmente para que las
//       licencias ya instaladas sigan funcionando hasta ser reemitidas en CF2.
//       TODO (Fase 3): eliminar rama legado y VITE_LICENSE_SECRET.

const LICENSE_PUBLIC_KEY_HEX = '10cda9f3f0f652ad683fa5b101718c8a5cf66f55b3258be4869922256c372c51';
const CF2_PREFIX = 'CF2.';
const LEGACY_SECRET_KEY = import.meta.env.VITE_LICENSE_SECRET;
const CURRENT_PROJECT_ID = import.meta.env.VITE_FIREBASE_PROJECT_ID;

const hexToBytes = (hex) => Uint8Array.from(hex.match(/.{2}/g).map((b) => parseInt(b, 16)));

const b64urlToBytes = (s) => {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

/** Fecha actual 'YYYY-MM-DD' en America/Bogota. */
const todayBogota = () =>
    new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());

/**
 * La licencia es válida durante TODO el día de vencimiento (hora Colombia).
 * Antes se usaba new Date('YYYY-MM-DD') (medianoche UTC), que la vencía 5h antes.
 */
const isExpiredBogota = (expirationDate) => {
    if (!expirationDate || !/^\d{4}-\d{2}-\d{2}$/.test(expirationDate)) return true;
    return todayBogota() > expirationDate;
};

/** Construye el objeto estándar que consumen Login, Dashboard, Register, Configuración y SubscriptionGuard. */
const buildLicenseInfo = (payload, format) => {
    const maxEmp = parseInt(payload.maxEmployees, 10);
    const bufferPct = parseInt(payload.bufferPercentage || 0, 10);
    if (!Number.isFinite(maxEmp)) return null;
    const absoluteMax = maxEmp + Math.ceil(maxEmp * (bufferPct / 100));

    return {
        maxEmployees: maxEmp,
        bufferPercentage: bufferPct,
        absoluteMaxEmployees: absoluteMax,
        expirationDate: payload.expirationDate, // Formato YYYY-MM-DD
        providerName: payload.providerName,
        providerPhone: payload.providerPhone,
        issueDate: payload.issueDate,
        format, // 'CF2' | 'legacy'
        isValid: true,
        isExpired: isExpiredBogota(payload.expirationDate),
    };
};

/** Verifica un token CF2 firmado con Ed25519. */
const decodeCF2 = async (token) => {
    const parts = token.slice(CF2_PREFIX.length).split('.');
    if (parts.length !== 2) return null;
    const [bodyB64, sigB64] = parts;

    const ok = await ed.verifyAsync(
        b64urlToBytes(sigB64),
        new TextEncoder().encode(bodyB64),
        hexToBytes(LICENSE_PUBLIC_KEY_HEX)
    );
    if (!ok) return null;

    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(bodyB64)));

    // Licencia atada a un proyecto: impide copiarla de un cliente a otro.
    if (payload.projectId && CURRENT_PROJECT_ID && payload.projectId !== CURRENT_PROJECT_ID) {
        console.warn('Licencia emitida para otro proyecto.');
        return null;
    }
    return buildLicenseInfo(payload, 'CF2');
};

/** Descifra un token legado AES (compatibilidad temporal). */
const decodeLegacy = (token) => {
    if (!LEGACY_SECRET_KEY) return null;
    const bytes = CryptoJS.AES.decrypt(token, LEGACY_SECRET_KEY);
    const decryptedStr = bytes.toString(CryptoJS.enc.Utf8);
    if (!decryptedStr) return null;
    return buildLicenseInfo(JSON.parse(decryptedStr), 'legacy');
};

/**
 * Valida un token de licencia (CF2 o legado).
 * Retorna null si es inválido, está corrupto o pertenece a otro proyecto.
 */
export const decodeLicenseToken = async (token) => {
    if (!token || typeof token !== 'string') return null;
    const clean = token.trim();
    try {
        return clean.startsWith(CF2_PREFIX) ? await decodeCF2(clean) : decodeLegacy(clean);
    } catch (error) {
        console.error('Error validando la licencia:', error);
        return null;
    }
};

/**
 * Lee el documento settings/license directo desde Firestore.
 */
export const fetchLicenseStatus = async () => {
    try {
        const docSnap = await getDoc(doc(db, 'settings', 'license'));
        if (!docSnap.exists()) return { rawToken: null, decoded: null };

        const token = docSnap.data().token;
        if (!token) return { rawToken: null, decoded: null };

        const decoded = await decodeLicenseToken(token);
        return { rawToken: token, decoded };
    } catch (error) {
        console.error('Error cargando licencia de la BD:', error);
        return { rawToken: null, decoded: null, error };
    }
};

/**
 * Instala un nuevo token de licencia provisto por el proveedor en la BD.
 */
export const applyNewLicenseToken = async (newToken) => {
    const decoded = await decodeLicenseToken(newToken);
    if (!decoded) throw new Error('Token inválido o corrupto. Verifique copiado.');

    await setDoc(doc(db, 'settings', 'license'), { token: newToken.trim() }, { merge: true });
    return decoded;
};
