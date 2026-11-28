// src/services/reportVault.js
// Contenedor acelerador oculto y cifrado (60 días) exclusivo para computadores de escritorio.
// - Firebase Firestore es SIEMPRE la base de datos principal (Master DB).
// - Ventana móvil almacenada: últimos 60 días (2 meses).
// - Renovación completa automática: cada 15 días O inmediatamente cuando el centinela
//   en Firebase (`settings/employeeFields`) detecta que se eliminó algún registro.
// - Datos cifrados en reposo en IndexedDB mediante Web Crypto API (PBKDF2 SHA-256 + AES-256-GCM)
//   con clave no exportable mantenida exclusivamente en memoria RAM vinculada a la clave de administrador.

import { db } from '../firebaseConfig';
import {
    collection,
    getDocs,
    getDoc,
    setDoc,
    doc,
    query,
    where,
    Timestamp,
    serverTimestamp,
    runTransaction
} from 'firebase/firestore';
import { getMillisFromDateTime } from '../utils/timezone';
import {
    DAY_MS,
    VAULT_RETENTION_DAYS,
    VAULT_BUFFER_DAYS,
    FULL_SYNC_TTL_MS,
    DELTA_OVERLAP_MS,
    EXPORT_SAFETY_LOOKBACK_MS,
    ADMIN_EDIT_LOOKBACK_MS,
    VAULT_SCHEMA_VERSION,
    MAX_RECENT_EDITS,
    getVaultMillis,
    extractSentinelToken,
    extractSentinelState,
    computeSafeDeltaFromMs,
    mergeRecentEdits,
    resolvePendingEditIds,
    shouldTriggerFullVaultResync
} from '../utils/vaultSyncHelpers';

export {
    VAULT_SCHEMA_VERSION,
    extractSentinelToken,
    extractSentinelState,
    computeSafeDeltaFromMs,
    mergeRecentEdits,
    resolvePendingEditIds,
    shouldTriggerFullVaultResync
};

// Purgar silenciosamente cualquier base de datos antigua en texto plano si existiera
const LEGACY_DB_NAME = 'ControlAsistencia_SysCache_v1';
if (typeof indexedDB !== 'undefined') {
    try {
        indexedDB.deleteDatabase(LEGACY_DB_NAME);
    } catch {
        // Ignorar
    }
}

// Identificadores opacos de sistema para que en F12 -> IndexedDB no sea identificable
const DB_NAME = '_cf_sys_rt_0x7a';
const DB_VERSION = 1;
const STORE_MAP = {
    attendance: '_s0',
    visitas: '_s1',
    incidents: '_s2',
    employees: '_s3'
};
const STORE_META = '_m';

const DELTA_COOLDOWN_MS = 1500;         // Deduplicación de ráfagas simultáneas (1.5s)

// Estado de desbloqueo vinculado a las claves de acceso de administrador
let _isAdminSessionUnlocked = false;
let _aesKeyPromise = null;
let _activeSecretDigest = '';

const clearMemoryVault = () => {
    memoryVault.attendance = null;
    memoryVault.visitas = null;
    memoryVault.incidents = null;
    memoryVault.employees = null;
    memoryMeta.attendance = null;
    memoryMeta.visitas = null;
    memoryMeta.incidents = null;
    memoryMeta.employees = null;
};

// Memoria RAM volátil (se vacía automáticamente al cerrar sesión o revocar claves)
const memoryVault = {
    attendance: null, // Map<id, record>
    visitas: null,    // Map<id, record>
    incidents: null,  // Map<id, record>
    employees: null   // Map<id, record>
};

const memoryMeta = {
    attendance: null,
    visitas: null,
    incidents: null,
    employees: null
};

const inflightSync = {
    attendance: null,
    visitas: null,
    incidents: null,
    employees: null
};

const inflightLoadIDB = {
    attendance: null,
    visitas: null,
    incidents: null,
    employees: null
};

// Caché de lectura del centinela remoto `settings/employeeFields` para deduplicar lecturas en ráfaga
const _sentinelCache = {
    checkedAtMs: 0,
    lastToken: '',
    lastEditToken: '',
    lastEmpToken: '',
    state: null,
    rawData: null,
    promise: null
};
let _notifyDebounceTimer = null;
let _pendingSentinelPayload = null;
let _lastSentinelWriteMs = 0;
let _mutationWriteChain = Promise.resolve();
let _lastKnownRecentEdits = [];
const _ownEditTokens = new Set();
const _ownDeleteTokens = new Set();
let _serverClockOffsetMs = 0;
let _clockSyncStarted = false;

const _vaultCrossTabListeners = new Set();

const refreshServerClockOffsetOnce = () => {
    if (_clockSyncStarted || typeof window === 'undefined' || typeof fetch !== 'function') return;
    _clockSyncStarted = true;
    try {
        const host = String(window.location?.hostname || '');
        if (!host || host === 'localhost' || host === '127.0.0.1') return;
        const reqSentMs = Date.now();
        fetch('/manifest.webmanifest?t=' + reqSentMs, { method: 'HEAD', cache: 'no-store' })
            .then((res) => {
                const dateHdr = res?.headers?.get?.('date');
                if (!dateHdr) return;
                const serverMs = Date.parse(dateHdr);
                if (!Number.isFinite(serverMs) || serverMs <= 0) return;
                const rttHalf = Math.max(0, Math.floor((Date.now() - reqSentMs) / 2));
                const offset = (serverMs + rttHalf) - Date.now();
                // Aplicar solo si el reloj local difiere > 20s respecto al servidor HTTPS de Hosting
                if (Math.abs(offset) > 20000 && Math.abs(offset) < 365 * DAY_MS) {
                    _serverClockOffsetMs = offset;
                }
            })
            .catch(() => {});
    } catch {
        // Silencioso
    }
};

export const getApproxServerNowMs = () => {
    refreshServerClockOffsetOnce();
    return Date.now() + _serverClockOffsetMs;
};

export const onVaultCrossTabSync = (listener) => {
    if (typeof listener !== 'function') return () => {};
    _vaultCrossTabListeners.add(listener);
    return () => _vaultCrossTabListeners.delete(listener);
};

const _vaultChannel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('cf_vault_sync_v1')
    : null;

if (_vaultChannel) {
    _vaultChannel.onmessage = (event) => {
        const msg = event?.data;
        if (!msg || !msg.collectionName) return;
        const col = msg.collectionName;
        if (msg.type === 'delete' && Array.isArray(msg.ids)) {
            if (memoryVault[col]) {
                msg.ids.forEach((id) => memoryVault[col].delete(id));
            }
            _vaultCrossTabListeners.forEach((cb) => {
                try { cb({ type: 'delete', collectionName: col, ids: msg.ids }); } catch { /* ignorar */ }
            });
        } else if (msg.type === 'upsert' && msg.id) {
            // Invalidar RAM para forzar lectura fresca de IDB o actualizar de inmediato si viene el registro
            if (msg.record && memoryVault[col]) {
                const hydrated = col === 'employees' ? msg.record : hydrateRecord(msg.record);
                memoryVault[col].set(msg.id, hydrated);
            } else {
                memoryVault[col] = null;
            }
            _vaultCrossTabListeners.forEach((cb) => {
                try { cb({ type: 'upsert', collectionName: col, id: msg.id }); } catch { /* ignorar */ }
            });
        }
    };
}

const broadcastVaultEvent = (payload) => {
    try {
        if (_vaultChannel) _vaultChannel.postMessage(payload);
    } catch { /* ignorar si canal cerrado */ }
};

const getStoreName = (collectionName) => STORE_MAP[collectionName] || STORE_MAP.attendance;

// Detector estricto de computador de escritorio (Windows, Mac o Linux de escritorio).
// Excluye 100% celulares y tablets (Android, iPhone, iPad, iPod, incluyendo iPads con firma MacIntel).
let _isDesktopCached = null;
export const isDesktopComputer = () => {
    if (_isDesktopCached !== null) return _isDesktopCached;
    if (typeof navigator === 'undefined') {
        _isDesktopCached = false;
        return false;
    }
    const ua = String(navigator.userAgent || '');
    const platform = String(navigator.userAgentData?.platform || navigator.platform || '');
    const maxTouch = Number(navigator.maxTouchPoints || 0);

    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet/i.test(ua)) {
        _isDesktopCached = false;
        return false;
    }
    if (navigator.userAgentData?.mobile === true) {
        _isDesktopCached = false;
        return false;
    }
    if (/Mac/i.test(platform) && maxTouch > 2) {
        _isDesktopCached = false;
        return false;
    }

    const isWin = /Win/i.test(platform) || /Windows NT/i.test(ua);
    const isMac = /Mac/i.test(platform) || /Macintosh/i.test(ua);
    const isLinuxDesktop = (/Linux|X11/i.test(platform) || /X11;.*Linux/i.test(ua)) && !/Android/i.test(ua);

    _isDesktopCached = Boolean(isWin || isMac || isLinuxDesktop);
    return _isDesktopCached;
};

const _textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const _textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
const VAULT_CRYPTO_BATCH_SIZE = 350;

const hasWebCrypto = () => typeof crypto !== 'undefined' && Boolean(crypto.subtle) && Boolean(_textEncoder) && Boolean(_textDecoder);

const getProjectSaltBytes = () => {
    const proj = String(db?.app?.options?.projectId || 'cf_default_proj');
    const appId = String(db?.app?.options?.appId || 'cf_default_app');
    return _textEncoder.encode(`cf_vault_aes256_gcm_v2::${proj}::${appId}`);
};

const deriveAesKeyFromSecret = async (secret) => {
    if (!hasWebCrypto() || !secret) return null;
    const rawKeyMaterial = await crypto.subtle.importKey(
        'raw',
        _textEncoder.encode(String(secret)),
        { name: 'PBKDF2' },
        false,
        ['deriveKey']
    );
    return crypto.subtle.deriveKey(
        {
            name: 'PBKDF2',
            salt: getProjectSaltBytes(),
            iterations: 100000,
            hash: 'SHA-256'
        },
        rawKeyMaterial,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
    );
};

const computeSecretDigest = async (secret) => {
    if (!hasWebCrypto() || !secret) return '';
    try {
        const hashBuf = await crypto.subtle.digest('SHA-256', _textEncoder.encode(`tag::${secret}`));
        return Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
        return '';
    }
};

/**
 * Activa o bloquea el acceso al contenedor según el estado de autenticación de administrador.
 * Deriva en memoria RAM una CryptoKey AES-256-GCM no exportable a partir del secreto maestro único de la empresa
 * entregado por Cloud Functions (`verifyAdminPassword`), permitiendo compartir la bóveda aunque cada módulo tenga su propia clave.
 * Al bloquearse (cierre de sesión), destruye inmediatamente la clave y toda la memoria RAM.
 */
export const setVaultAdminUnlocked = async (unlocked, adminSecret = '') => {
    const nextUnlocked = Boolean(unlocked);
    if (!nextUnlocked) {
        _isAdminSessionUnlocked = false;
        _aesKeyPromise = null;
        _activeSecretDigest = '';
        clearMemoryVault();
        return;
    }

    _isAdminSessionUnlocked = true;
    if (!isDesktopComputer() || !hasWebCrypto()) {
        return;
    }

    const normalizedSecret = typeof adminSecret === 'string' ? adminSecret.trim() : '';
    if (!normalizedSecret) {
        return;
    }

    const nextDigest = await computeSecretDigest(normalizedSecret);
    if (nextDigest && nextDigest === _activeSecretDigest && _aesKeyPromise) {
        return;
    }

    _activeSecretDigest = nextDigest;
    // Si cambió la credencial de administrador en esta sesión, limpiar caché RAM para re-validar contra IDB
    clearMemoryVault();
    _aesKeyPromise = deriveAesKeyFromSecret(normalizedSecret).catch(() => null);
    await _aesKeyPromise;
};

export const isVaultUnlocked = () => {
    return Boolean(_isAdminSessionUnlocked && _aesKeyPromise && hasWebCrypto());
};

// ─────────────────────────────────────────────────────────────────────────────
// MOTOR CRIPTOGRÁFICO AES-256-GCM EN REPOSO (Web Crypto API)
// Transforma llaves e información en bloques autenticados e ilegibles sin clave en RAM.
// ─────────────────────────────────────────────────────────────────────────────

// Genera un hash hexadecimal opaco de 80 bits para ocultar el ID del documento en IndexedDB
const obfuscateKey = (rawId) => {
    const proj = String(db?.app?.options?.projectId || 'cf');
    const str = `${proj}::${String(rawId || '')}`;
    let h1 = 0x811c9dc5;
    let h2 = 0x85ebca6b;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 ^= ch;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= ch ^ (i & 0xff);
        h2 = Math.imul(h2, 0xc2b2ae35);
    }
    const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
    const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
    const hex3 = (str.length ^ 0x5a).toString(16).padStart(4, '0');
    return `_${hex1}${hex2}${hex3}`;
};

const bytesToBase64 = (bytes) => {
    let binary = '';
    const len = bytes.byteLength;
    const chunkSize = 0x8000;
    for (let i = 0; i < len; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunkSize, len)));
    }
    return btoa(binary);
};

const base64ToBytes = (b64) => {
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
};

// Cifra un objeto JSON usando AES-256-GCM real con IV aleatorio de 12 bytes
const encryptRecordForIDB = async (id, plainObj) => {
    const aesKey = _aesKeyPromise ? await _aesKeyPromise : null;
    if (!aesKey || !hasWebCrypto()) {
        throw new Error('Clave criptográfica AES de bóveda no disponible');
    }
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);

    const jsonStr = JSON.stringify(plainObj);
    const plainBytes = _textEncoder.encode(jsonStr);
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBytes);
    const cipherBytes = new Uint8Array(cipherBuf);

    const out = new Uint8Array(12 + cipherBytes.length);
    out.set(iv, 0);
    out.set(cipherBytes, 12);

    return {
        k: obfuscateKey(id),
        v: 2,
        p: bytesToBase64(out)
    };
};

// Descifra y verifica autenticidad GCM de un registro opaco { k, v: 2, p }
const decryptRecordFromIDB = async (encryptedRow) => {
    if (!encryptedRow || encryptedRow.v !== 2 || typeof encryptedRow.p !== 'string') return null;
    try {
        const aesKey = _aesKeyPromise ? await _aesKeyPromise : null;
        if (!aesKey || !hasWebCrypto()) return null;

        const data = base64ToBytes(encryptedRow.p);
        // Mínimo 12 bytes IV + 16 bytes AuthTag GCM = 28 bytes
        if (data.length < 28) return null;

        const iv = data.subarray(0, 12);
        const cipherBytes = data.subarray(12);
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, cipherBytes);
        const jsonStr = _textDecoder.decode(plainBuf);
        return JSON.parse(jsonStr);
    } catch {
        return null;
    }
};

const runInCryptoBatches = async (items, worker) => {
    const results = new Array(items.length);
    for (let i = 0; i < items.length; i += VAULT_CRYPTO_BATCH_SIZE) {
        const end = Math.min(i + VAULT_CRYPTO_BATCH_SIZE, items.length);
        const slicePromises = [];
        for (let j = i; j < end; j++) {
            slicePromises.push(worker(items[j], j));
        }
        const batchOut = await Promise.all(slicePromises);
        for (let k = 0; k < batchOut.length; k++) {
            results[i + k] = batchOut[k];
        }
    }
    return results;
};

// ─────────────────────────────────────────────────────────────────────────────

const getMillis = getVaultMillis;

// Rehidrata objetos Timestamp serializados para mantener compatibilidad 100% con .toDate() y .toMillis()
const hydrateRecord = (rec) => {
    if (!rec) return rec;
    const copy = { ...rec };
    if (copy.timestamp && typeof copy.timestamp === 'object' && typeof copy.timestamp.toDate !== 'function') {
        if (typeof copy.timestamp.seconds === 'number') {
            try {
                copy.timestamp = new Timestamp(copy.timestamp.seconds, copy.timestamp.nanoseconds || 0);
            } catch {
                copy.timestamp = new Date(copy.timestamp.seconds * 1000);
            }
        } else if (copy.timestamp instanceof Date) {
            try {
                copy.timestamp = Timestamp.fromDate(copy.timestamp);
            } catch {
                // conservar Date
            }
        }
    }
    if (typeof copy._computedTime !== 'number' || copy._computedTime === 0) {
        let ms = getMillisFromDateTime(copy.fecha, copy.hora);
        if (ms === 0) ms = getMillis(copy.timestamp);
        copy._computedTime = ms;
    }
    return copy;
};

// Prepara un documento para ser cifrado y almacenado de forma segura
const normalizeForStorage = (id, data, collectionName = '') => {
    const clean = { ...data, id };
    delete clean._docSnap;
    // No almacenar vectores biométricos faciales en el contenedor administrativo de PC
    if (collectionName === 'employees') {
        delete clean.faceDescriptor;
    }
    let ms = getMillisFromDateTime(clean.fecha, clean.hora);
    if (ms === 0) ms = getMillis(clean.timestamp);
    clean._computedTime = ms;

    if (clean.timestamp) {
        if (typeof clean.timestamp.seconds === 'number') {
            clean.timestamp = {
                seconds: clean.timestamp.seconds,
                nanoseconds: clean.timestamp.nanoseconds || 0
            };
        } else if (clean.timestamp instanceof Date && !isNaN(clean.timestamp.getTime())) {
            clean.timestamp = {
                seconds: Math.floor(clean.timestamp.getTime() / 1000),
                nanoseconds: (clean.timestamp.getTime() % 1000) * 1e6
            };
        }
    }
    if (clean.updatedAt && typeof clean.updatedAt.seconds === 'number') {
        clean.updatedAt = {
            seconds: clean.updatedAt.seconds,
            nanoseconds: clean.updatedAt.nanoseconds || 0
        };
    }
    if (clean.adminEditedAt && typeof clean.adminEditedAt.seconds === 'number') {
        clean.adminEditedAt = {
            seconds: clean.adminEditedAt.seconds,
            nanoseconds: clean.adminEditedAt.nanoseconds || 0
        };
    }
    if (clean.sincronizadoAt && typeof clean.sincronizadoAt.seconds === 'number') {
        clean.sincronizadoAt = {
            seconds: clean.sincronizadoAt.seconds,
            nanoseconds: clean.sincronizadoAt.nanoseconds || 0
        };
    }
    if (clean.createdAt && typeof clean.createdAt.seconds === 'number') {
        clean.createdAt = {
            seconds: clean.createdAt.seconds,
            nanoseconds: clean.createdAt.nanoseconds || 0
        };
    }
    return clean;
};

let dbPromise = null;
const openVaultDB = () => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('IndexedDB no disponible'));
            return;
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
            const idb = e.target.result;
            Object.values(STORE_MAP).forEach((storeName) => {
                if (!idb.objectStoreNames.contains(storeName)) {
                    idb.createObjectStore(storeName, { keyPath: 'k' });
                }
            });
            if (!idb.objectStoreNames.contains(STORE_META)) {
                idb.createObjectStore(STORE_META, { keyPath: 'k' });
            }
        };
        req.onsuccess = (e) => resolve(e.target.result);
        req.onerror = (e) => {
            dbPromise = null;
            reject(e.target.error);
        };
    });
    return dbPromise;
};

const loadVaultFromIDB = async (collectionName, forceReloadIDB = false) => {
    if (!forceReloadIDB && memoryVault[collectionName] && memoryMeta[collectionName]) {
        return { map: memoryVault[collectionName], meta: memoryMeta[collectionName] };
    }
    if (inflightLoadIDB[collectionName]) {
        if (!forceReloadIDB) {
            return inflightLoadIDB[collectionName];
        }
        await inflightLoadIDB[collectionName].catch(() => {});
    }

    inflightLoadIDB[collectionName] = (async () => {
        try {
            const idb = await openVaultDB();
            const storeName = getStoreName(collectionName);
            const metaKey = obfuscateKey(`meta_${collectionName}`);

            const { encryptedRows, rawMeta } = await new Promise((resolve, reject) => {
                const tx = idb.transaction([storeName, STORE_META], 'readonly');
                const store = tx.objectStore(storeName);
                const metaStore = tx.objectStore(STORE_META);

                const getAllReq = store.getAll();
                const getMetaReq = metaStore.get(metaKey);

                tx.oncomplete = () => {
                    resolve({
                        encryptedRows: getAllReq.result || [],
                        rawMeta: getMetaReq.result || null
                    });
                };
                tx.onerror = (e) => reject(e.target.error);
            });

            // Si otra operación paralela ya pobló memoryVault con datos válidos (y no se pidió recarga forzada de IDB), respetarla
            if (!forceReloadIDB && memoryVault[collectionName] && memoryVault[collectionName].size > 0 && memoryMeta[collectionName]?.lastFullSyncMs > 0) {
                return { map: memoryVault[collectionName], meta: memoryMeta[collectionName] };
            }

            const decryptedRows = await runInCryptoBatches(encryptedRows, (row) => decryptRecordFromIDB(row));
            const map = new Map();
            let corruptedCount = 0;

            for (let i = 0; i < decryptedRows.length; i++) {
                const dec = decryptedRows[i];
                if (dec && dec.id) {
                    const hydrated = collectionName === 'employees' ? dec : hydrateRecord(dec);
                    map.set(hydrated.id, hydrated);
                } else {
                    corruptedCount++;
                }
            }

            let meta = { collection: collectionName, lastFullSyncMs: 0, lastDeltaSyncMs: 0 };
            if (rawMeta) {
                const decMeta = await decryptRecordFromIDB(rawMeta);
                if (decMeta && typeof decMeta.lastFullSyncMs === 'number') {
                    meta = decMeta;
                } else if (encryptedRows.length > 0) {
                    // Clave distinta o registro legado v1: forzar reconstrucción limpia con AES-GCM
                    corruptedCount++;
                }
            }

            // Si se detectó corrupción o migración desde versión/clave anterior, reconstruir limpio desde Firebase
            if (corruptedCount > 0) {
                map.clear();
                meta.lastFullSyncMs = 0;
            }

            memoryVault[collectionName] = map;
            memoryMeta[collectionName] = meta;
            return { map, meta };
        } finally {
            inflightLoadIDB[collectionName] = null;
        }
    })();

    return inflightLoadIDB[collectionName];
};

const saveFullVaultToIDB = async (collectionName, recordsArray, nowMs, sentinelOrState = '') => {
    const idb = await openVaultDB();
    const storeName = getStoreName(collectionName);
    const isEmployees = collectionName === 'employees';
    const cutoffMs = nowMs - (VAULT_RETENTION_DAYS + VAULT_BUFFER_DAYS) * DAY_MS;

    const sentinelObj = (sentinelOrState && typeof sentinelOrState === 'object')
        ? sentinelOrState
        : { deleteToken: String(sentinelOrState || ''), editToken: '', empToken: '' };

    const map = new Map();
    const pendingToEncrypt = [];

    for (let i = 0; i < recordsArray.length; i++) {
        const raw = recordsArray[i];
        const norm = normalizeForStorage(raw.id, raw, collectionName);
        if (isEmployees || norm._computedTime >= cutoffMs) {
            pendingToEncrypt.push(norm);
            map.set(norm.id, isEmployees ? norm : hydrateRecord(norm));
        }
    }

    const meta = {
        collection: collectionName,
        schemaVersion: VAULT_SCHEMA_VERSION,
        lastFullSyncMs: nowMs,
        lastDeltaSyncMs: nowMs,
        lastSyncedCount: recordsArray.length,
        lastSentinelToken: String(sentinelObj.deleteToken || ''),
        lastEditToken: String(sentinelObj.editToken || ''),
        lastEmpToken: String(sentinelObj.empToken || '')
    };

    const [toStore, encryptedMeta] = await Promise.all([
        runInCryptoBatches(pendingToEncrypt, (norm) => encryptRecordForIDB(norm.id, norm)),
        encryptRecordForIDB(`meta_${collectionName}`, meta)
    ]);

    memoryVault[collectionName] = map;
    memoryMeta[collectionName] = meta;

    return new Promise((resolve, reject) => {
        const tx = idb.transaction([storeName, STORE_META], 'readwrite');
        const store = tx.objectStore(storeName);
        const metaStore = tx.objectStore(STORE_META);

        store.clear();
        for (let i = 0; i < toStore.length; i++) {
            store.put(toStore[i]);
        }
        metaStore.put(encryptedMeta);

        tx.oncomplete = () => resolve(map);
        tx.onerror = (e) => reject(e.target.error);
    });
};

const persistMetaFieldsInIDB = async (collectionName, partialFields = {}) => {
    try {
        // Si memoryMeta aún no está cargado (ej. el admin operó desde otra pestaña/vista antes de abrir /datos),
        // cargarlo desde IndexedDB para no perder los tokens locales en bóvedas existentes.
        if (!memoryMeta[collectionName]) {
            await loadVaultFromIDB(collectionName);
        }
        const currentMeta = memoryMeta[collectionName];
        if (!currentMeta || !currentMeta.lastFullSyncMs) return;

        memoryMeta[collectionName] = {
            ...currentMeta,
            ...partialFields
        };
        const idb = await openVaultDB();
        const encryptedMeta = await encryptRecordForIDB(`meta_${collectionName}`, memoryMeta[collectionName]);
        await new Promise((resolve) => {
            const tx = idb.transaction([STORE_META], 'readwrite');
            tx.objectStore(STORE_META).put(encryptedMeta);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    } catch {
        // Silencioso
    }
};

const persistMetaTokenInIDB = (collectionName, newToken) => {
    return persistMetaFieldsInIDB(collectionName, { lastSentinelToken: String(newToken || '') });
};

const applyDeltaToVaultIDB = async (collectionName, deltaDocs, nowMs, advanceCursor = true, extraMeta = {}, deletedIds = []) => {
    const idb = await openVaultDB();
    const storeName = getStoreName(collectionName);
    const isEmployees = collectionName === 'employees';
    const cutoffMs = nowMs - (VAULT_RETENTION_DAYS + VAULT_BUFFER_DAYS) * DAY_MS;

    const map = memoryVault[collectionName] || new Map();
    const prevMeta = memoryMeta[collectionName] || { collection: collectionName, lastFullSyncMs: nowMs, lastDeltaSyncMs: nowMs };

    const pendingToEncrypt = [];
    const toDeleteKeys = [];

    for (let i = 0; i < deltaDocs.length; i++) {
        const raw = deltaDocs[i];
        const norm = normalizeForStorage(raw.id, raw, collectionName);
        if (isEmployees || norm._computedTime >= cutoffMs) {
            pendingToEncrypt.push(norm);
            map.set(norm.id, isEmployees ? norm : hydrateRecord(norm));
        } else {
            map.delete(norm.id);
            toDeleteKeys.push(obfuscateKey(norm.id));
        }
    }

    if (Array.isArray(deletedIds) && deletedIds.length > 0) {
        for (let i = 0; i < deletedIds.length; i++) {
            const delId = deletedIds[i];
            if (!delId) continue;
            map.delete(delId);
            toDeleteKeys.push(obfuscateKey(delId));
        }
    }

    // Purgar automáticamente registros que hayan superado los 60 días
    if (!isEmployees) {
        for (const [id, rec] of map.entries()) {
            if ((rec._computedTime || 0) < cutoffMs) {
                map.delete(id);
                toDeleteKeys.push(obfuscateKey(id));
            }
        }
    }

    const updatedMeta = {
        ...prevMeta,
        ...extraMeta,
        collection: collectionName,
        schemaVersion: VAULT_SCHEMA_VERSION,
        lastDeltaSyncMs: advanceCursor ? nowMs : (prevMeta.lastDeltaSyncMs || prevMeta.lastFullSyncMs || 0)
    };
    const [toPut, encryptedMeta] = await Promise.all([
        runInCryptoBatches(pendingToEncrypt, (norm) => encryptRecordForIDB(norm.id, norm)),
        encryptRecordForIDB(`meta_${collectionName}`, updatedMeta)
    ]);
    memoryVault[collectionName] = map;
    memoryMeta[collectionName] = updatedMeta;

    return new Promise((resolve, reject) => {
        const tx = idb.transaction([storeName, STORE_META], 'readwrite');
        const store = tx.objectStore(storeName);
        const metaStore = tx.objectStore(STORE_META);

        for (let i = 0; i < toPut.length; i++) {
            store.put(toPut[i]);
        }
        for (let i = 0; i < toDeleteKeys.length; i++) {
            store.delete(toDeleteKeys[i]);
        }
        metaStore.put(encryptedMeta);

        tx.oncomplete = () => resolve(map);
        tx.onerror = (e) => reject(e.target.error);
    });
};

export const getLastKnownLocalSentinelToken = () => _sentinelCache.lastToken || '';
export const getLastKnownLocalEditToken = () => _sentinelCache.lastEditToken || '';
export const isOwnEditToken = (tk) => Boolean(tk && _ownEditTokens.has(tk));
export const isOwnDeleteToken = (tk) => Boolean(tk && _ownDeleteTokens.has(tk));
export const getCachedSettingsData = () => _sentinelCache.rawData || null;

export const onRemoteSentinelTokenDetected = (newToken) => {
    _sentinelCache.lastToken = String(newToken || '');
    _sentinelCache.checkedAtMs = Date.now();
};

export const onRemoteEditTokenDetected = (newToken) => {
    _sentinelCache.lastEditToken = String(newToken || '');
    _sentinelCache.checkedAtMs = Date.now();
};

export const getCloudSentinelState = async (forceRefresh = false) => {
    const now = Date.now();
    const cacheAge = now - _sentinelCache.checkedAtMs;
    if (_sentinelCache.state && cacheAge < (forceRefresh ? 800 : 1500)) {
        return _sentinelCache.state;
    }
    if (_sentinelCache.promise) {
        if (!forceRefresh || cacheAge < 800) return _sentinelCache.promise;
        await _sentinelCache.promise.catch(() => {});
    }

    _sentinelCache.promise = (async () => {
        try {
            const snap = await getDoc(doc(db, 'settings', 'employeeFields'));
            const data = snap.exists() ? snap.data() : null;
            const state = extractSentinelState(data);
            _sentinelCache.checkedAtMs = Date.now();
            _sentinelCache.lastToken = state.deleteToken;
            _sentinelCache.lastEditToken = state.editToken;
            _sentinelCache.lastEmpToken = state.empToken;
            _sentinelCache.state = state;
            _sentinelCache.rawData = data;
            if (state.recentEdits.length > 0) {
                _lastKnownRecentEdits = state.recentEdits;
            }
            return state;
        } catch {
            return _sentinelCache.state || {
                deleteToken: _sentinelCache.lastToken || '',
                editToken: _sentinelCache.lastEditToken || '',
                empToken: _sentinelCache.lastEmpToken || '',
                recentEdits: _lastKnownRecentEdits || [],
                serverAtMs: 0
            };
        } finally {
            _sentinelCache.promise = null;
        }
    })();

    return _sentinelCache.promise;
};

export const checkCloudVaultSentinel = async (forceRefresh = false) => {
    const state = await getCloudSentinelState(forceRefresh);
    return state.deleteToken || '';
};

/**
 * Estampa en Firebase (`settings/employeeFields`) el ID puntual modificado o borrado (lápiz, almuerzo, comentario, manual o caneca)
 * para que cualquier otro computador lo detecte al instante sin depender del reloj de Windows y actualice
 * únicamente ese documento (O(1)) sin redescargar los 60 días completos.
 */
export const notifyVaultMutationInCloud = async (collectionName, docId, reason = 'record_edited', op = 'upsert') => {
    if (!collectionName || !docId) return;
    const nowMs = Date.now();
    const newToken = `${nowMs}_${Math.random().toString(36).slice(2, 8)}`;

    _ownEditTokens.add(newToken);
    if (_ownEditTokens.size > 120) {
        const first = _ownEditTokens.values().next().value;
        _ownEditTokens.delete(first);
    }
    _sentinelCache.checkedAtMs = nowMs;
    _sentinelCache.lastEditToken = newToken;
    if (_sentinelCache.state) {
        _sentinelCache.state = {
            ..._sentinelCache.state,
            editToken: newToken
        };
    }

    persistMetaFieldsInIDB(collectionName, { lastEditToken: newToken });

    const entry = {
        col: String(collectionName),
        id: String(docId),
        tk: newToken,
        ...(op === 'del' ? { op: 'del' } : {})
    };

    _mutationWriteChain = _mutationWriteChain
        .then(async () => {
            const settingsRef = doc(db, 'settings', 'employeeFields');
            let committedEdits = null;
            try {
                // Transacción atómica para evitar que 2 computadores editando simultáneamente se pisen `_vRecentEdits`
                committedEdits = await runTransaction(db, async (tx) => {
                    const snap = await tx.get(settingsRef);
                    const data = snap.exists() ? snap.data() : {};
                    const baseEdits = Array.isArray(data?._vRecentEdits)
                        ? data._vRecentEdits
                        : _lastKnownRecentEdits;
                    const mergedEdits = mergeRecentEdits(baseEdits, [entry], MAX_RECENT_EDITS);
                    tx.set(settingsRef, {
                        _vEditAt: serverTimestamp(),
                        _vEditMs: Date.now(),
                        _vEditToken: newToken,
                        _vEditReason: reason,
                        _vRecentEdits: mergedEdits
                    }, { merge: true });
                    return mergedEdits;
                });
            } catch {
                // Fallback seguro si el entorno/red rechaza transacciones concurrentes
                let baseEdits = _lastKnownRecentEdits;
                try {
                    const snap = await Promise.race([
                        getDoc(settingsRef),
                        new Promise((resolve) => setTimeout(() => resolve(null), 2500))
                    ]);
                    if (snap && snap.exists()) {
                        const data = snap.data();
                        _sentinelCache.rawData = data;
                        if (Array.isArray(data?._vRecentEdits)) {
                            baseEdits = data._vRecentEdits;
                        }
                    }
                } catch {
                    // Continuar con caché local de ediciones
                }
                committedEdits = mergeRecentEdits(baseEdits, [entry], MAX_RECENT_EDITS);
                await setDoc(settingsRef, {
                    _vEditAt: serverTimestamp(),
                    _vEditMs: Date.now(),
                    _vEditToken: newToken,
                    _vEditReason: reason,
                    _vRecentEdits: committedEdits
                }, { merge: true });
            }

            if (Array.isArray(committedEdits)) {
                _lastKnownRecentEdits = committedEdits;
                if (_sentinelCache.state) {
                    _sentinelCache.state = {
                        ..._sentinelCache.state,
                        editToken: newToken,
                        recentEdits: committedEdits
                    };
                }
            }
        })
        .catch(() => {
            // Silencioso ante microcortes de red o permisos restringidos
        });

    await _mutationWriteChain;
};

/**
 * Estampa en Firebase (`settings/employeeFields`) que cambió la lista de empleados (alta, edición o baja)
 * para invalidar inmediatamente el caché de empleados en otros computadores.
 */
export const notifyVaultEmployeesMutationInCloud = async (reason = 'employees_mutated') => {
    const nowMs = Date.now();
    const newToken = `${nowMs}_${Math.random().toString(36).slice(2, 8)}`;

    _sentinelCache.checkedAtMs = nowMs;
    _sentinelCache.lastEmpToken = newToken;
    if (_sentinelCache.state) {
        _sentinelCache.state = {
            ..._sentinelCache.state,
            empToken: newToken
        };
    }

    persistMetaFieldsInIDB('employees', { lastEmpToken: newToken });

    try {
        await setDoc(doc(db, 'settings', 'employeeFields'), {
            _vEmpAt: serverTimestamp(),
            _vEmpToken: newToken,
            _vEmpReason: reason
        }, { merge: true });
    } catch {
        // Silencioso si no hay red o sin permisos de administrador
    }
};

/**
 * Estampa en Firebase (`settings/employeeFields`) que hubo una eliminación de registros,
 * forzando que cualquier OTRO computador actualice su contenedor automáticamente,
 * sin obligar al computador que originó el borrado a re-descargar sus 60 días
 * y agrupando borrados consecutivos en una sola escritura (debounce de 1.8s).
 */
export const notifyVaultDeletionInCloud = async (reason = 'record_deleted', collectionsToAdvance = ['attendance']) => {
    const nowMs = Date.now();
    const newToken = `${nowMs}_${Math.random().toString(36).slice(2, 8)}`;

    _ownDeleteTokens.add(newToken);
    if (_ownDeleteTokens.size > 120) {
        const first = _ownDeleteTokens.values().next().value;
        _ownDeleteTokens.delete(first);
    }
    _sentinelCache.checkedAtMs = nowMs;
    _sentinelCache.lastToken = newToken;

    // Este computador solo avanza el token local en las colecciones efectivamente purgadas aquí;
    // así no oculta borrados previos hechos por otros PCs en colecciones aún no sincronizadas (ej: visitas/incidents).
    const cols = Array.isArray(collectionsToAdvance) ? collectionsToAdvance : [collectionsToAdvance];
    cols.filter(Boolean).forEach((col) => {
        persistMetaTokenInIDB(col, newToken);
    });

    _pendingSentinelPayload = {
        _vSyncAt: serverTimestamp(),
        _vSyncMs: nowMs,
        _vSyncToken: newToken,
        _vSyncReason: reason
    };

    // Enviar de inmediato si no hubo otra notificación muy reciente (<350ms);
    // evita perder el centinela si el admin cambia o cierra de pestaña rápidamente tras borrar.
    if (_notifyDebounceTimer) {
        clearTimeout(_notifyDebounceTimer);
        _notifyDebounceTimer = null;
    }

    const flushSentinel = async () => {
        const payload = _pendingSentinelPayload;
        _pendingSentinelPayload = null;
        if (!payload) return;
        _lastSentinelWriteMs = Date.now();
        try {
            await setDoc(doc(db, 'settings', 'employeeFields'), payload, { merge: true });
        } catch {
            // Silencioso si ocurre desconexión momentánea
        }
    };

    if ((nowMs - _lastSentinelWriteMs) >= 350) {
        await flushSentinel();
    } else {
        _notifyDebounceTimer = setTimeout(() => {
            _notifyDebounceTimer = null;
            flushSentinel();
        }, 350);
    }
};

/**
 * Sincroniza la bóveda de una colección ('attendance', 'visitas', 'incidents') aplicando:
 * - Redescarga completa si nunca se ha cargado, si cambió `VAULT_SCHEMA_VERSION`, si han pasado >= 15 días,
 *   si se borró algún registro (`_vSyncToken`) o si rotó la cola de ediciones recientes.
 * - Descarga puntual O(1) (`getDoc`) de los IDs tocados con el lápiz / almuerzo / comentario (`_vRecentEdits`)
 *   100% inmune a relojes locales adelantados o atrasados entre computadores.
 * - Descarga incremental (delta) de nuevos (`timestamp`), editados (`updatedAt`) y sincronizados (`sincronizadoAt`).
 */
export const syncVaultCollection = async (collectionName, forceFreshDelta = false) => {
    if (!isDesktopComputer() || !isVaultUnlocked()) {
        return new Map();
    }
    if (inflightSync[collectionName]) {
        if (!forceFreshDelta) {
            return inflightSync[collectionName];
        }
        // Esperar al sync en vuelo para no duplicar descargas paralelas antes del delta fresco
        await inflightSync[collectionName].catch(() => {});
    }

    inflightSync[collectionName] = (async () => {
        try {
            const localNowMs = Date.now();
            const [{ map, meta }, sentinel] = await Promise.all([
                loadVaultFromIDB(collectionName, forceFreshDelta),
                getCloudSentinelState(forceFreshDelta)
            ]);
            const approxServerNow = getApproxServerNowMs();
            // Si aún no calibramos el reloj contra Hosting pero Firestore nos dio serverAtMs reciente,
            // acotamos contra el mínimo si el reloj local estuviera adelantado más de 20s respecto al servidor.
            const serverNowMs = (_serverClockOffsetMs === 0 && sentinel.serverAtMs > 0 && (localNowMs - sentinel.serverAtMs) > 20000 && (localNowMs - sentinel.serverAtMs) < 12 * 60 * 60 * 1000)
                ? sentinel.serverAtMs
                : approxServerNow;
            const effectiveNowMs = Math.min(localNowMs, serverNowMs);

            const ageSinceDeltaSync = effectiveNowMs - Math.min(meta.lastDeltaSyncMs || 0, effectiveNowMs);
            const editResolution = resolvePendingEditIds({
                collectionName,
                localEditToken: meta.lastEditToken || '',
                remoteEditToken: sentinel.editToken,
                recentEdits: sentinel.recentEdits
            });

            const needsFullResync = shouldTriggerFullVaultResync({
                meta,
                mapSize: map.size,
                nowMs: localNowMs,
                remoteDeleteToken: sentinel.deleteToken,
                needsEditFullResync: editResolution.needsFullResync
            });

            if (needsFullResync) {
                const startWindowMs = effectiveNowMs - (VAULT_RETENTION_DAYS + VAULT_BUFFER_DAYS) * DAY_MS;
                const qFull = query(
                    collection(db, collectionName),
                    where('timestamp', '>=', Timestamp.fromMillis(startWindowMs))
                );
                const snap = await getDocs(qFull);
                const records = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                await saveFullVaultToIDB(collectionName, records, getApproxServerNowMs(), sentinel);
                return memoryVault[collectionName];
            }

            if (!forceFreshDelta && ageSinceDeltaSync < DELTA_COOLDOWN_MS && editResolution.ids.length === 0) {
                return map;
            }

            // Sincronización Incremental (Delta) con margen de 15m inmune al bug de Math.max(lastFullSyncMs)
            // + Red de seguridad de 24h en updatedAt/sincronizadoAt y 15 días en adminEditedAt al exportar
            //   (solo lee registros realmente tocados por un admin: 0 lecturas si nadie editó, ~30-150 en quincena)
            // + Descarga puntual por ID de cualquier registro editado en otro computador.
            const deltaFromMs = computeSafeDeltaFromMs({
                lastFullSyncMs: meta.lastFullSyncMs,
                lastDeltaSyncMs: meta.lastDeltaSyncMs,
                nowMs: localNowMs,
                serverNowMs,
                overlapMs: DELTA_OVERLAP_MS
            });
            const updatedDeltaFromMs = forceFreshDelta
                ? computeSafeDeltaFromMs({
                    lastFullSyncMs: meta.lastFullSyncMs,
                    lastDeltaSyncMs: meta.lastDeltaSyncMs,
                    nowMs: localNowMs,
                    serverNowMs,
                    overlapMs: DELTA_OVERLAP_MS,
                    minLookbackMs: EXPORT_SAFETY_LOOKBACK_MS
                })
                : deltaFromMs;
            const adminEditFromMs = forceFreshDelta
                ? computeSafeDeltaFromMs({
                    lastFullSyncMs: meta.lastFullSyncMs,
                    lastDeltaSyncMs: meta.lastDeltaSyncMs,
                    nowMs: localNowMs,
                    serverNowMs,
                    overlapMs: DELTA_OVERLAP_MS,
                    minLookbackMs: ADMIN_EDIT_LOOKBACK_MS
                })
                : deltaFromMs;
            const deltaTimestamp = Timestamp.fromMillis(deltaFromMs);
            const updatedDeltaTimestamp = Timestamp.fromMillis(updatedDeltaFromMs);
            const adminEditTimestamp = Timestamp.fromMillis(adminEditFromMs);
            const colRef = collection(db, collectionName);

            const deltaQueries = [
                getDocs(query(colRef, where('timestamp', '>=', deltaTimestamp))),
                getDocs(query(colRef, where('updatedAt', '>=', updatedDeltaTimestamp))),
                getDocs(query(colRef, where('sincronizadoAt', '>=', updatedDeltaTimestamp)))
            ];
            if (forceFreshDelta && (collectionName === 'attendance' || collectionName === 'visitas')) {
                deltaQueries.push(
                    getDocs(query(colRef, where('adminEditedAt', '>=', adminEditTimestamp)))
                );
            }

            const [deltaResults, editResults] = await Promise.all([
                Promise.allSettled(deltaQueries),
                editResolution.ids.length > 0
                    ? Promise.allSettled(editResolution.ids.map((id) => getDoc(doc(db, collectionName, id))))
                    : Promise.resolve([])
            ]);

            const [resNew, resUpdated, resSynced, resAdminEdited] = deltaResults;
            const allDeltaSucceeded =
                resNew.status === 'fulfilled' &&
                resUpdated.status === 'fulfilled' &&
                resSynced.status === 'fulfilled' &&
                (!resAdminEdited || resAdminEdited.status === 'fulfilled');

            const mergedDeltaMap = new Map();
            const collectDocs = (settled) => {
                if (!settled || settled.status !== 'fulfilled' || !settled.value || !settled.value.docs) return;
                const docs = settled.value.docs;
                for (let i = 0; i < docs.length; i++) {
                    const d = docs[i];
                    mergedDeltaMap.set(d.id, { id: d.id, ...d.data() });
                }
            };
            collectDocs(resNew);
            collectDocs(resUpdated);
            collectDocs(resSynced);
            if (resAdminEdited) collectDocs(resAdminEdited);

            // Incorporar descargas puntuales por ID y borrados puntuales O(1) (op: 'del')
            let allEditsSucceeded = true;
            const deletedFromEdits = Array.isArray(editResolution.deletedIds)
                ? editResolution.deletedIds.slice()
                : [];
            for (let i = 0; i < editResults.length; i++) {
                const res = editResults[i];
                const targetId = editResolution.ids[i];
                if (res.status !== 'fulfilled') {
                    allEditsSucceeded = false;
                    continue;
                }
                const snap = res.value;
                if (snap && snap.exists()) {
                    mergedDeltaMap.set(snap.id, { id: snap.id, ...snap.data() });
                } else if (targetId) {
                    deletedFromEdits.push(targetId);
                }
            }

            const extraMeta = (allEditsSucceeded && sentinel.editToken && sentinel.editToken !== (meta.lastEditToken || ''))
                ? { lastEditToken: sentinel.editToken }
                : {};

            if (mergedDeltaMap.size > 0 || deletedFromEdits.length > 0 || allDeltaSucceeded || Object.keys(extraMeta).length > 0) {
                const updatedMap = await applyDeltaToVaultIDB(
                    collectionName,
                    Array.from(mergedDeltaMap.values()),
                    serverNowMs,
                    allDeltaSucceeded && allEditsSucceeded,
                    extraMeta,
                    deletedFromEdits
                );
                return updatedMap || memoryVault[collectionName] || map;
            }
            return memoryVault[collectionName] || map;
        } finally {
            inflightSync[collectionName] = null;
        }
    })();

    return inflightSync[collectionName];
};

/**
 * Refresco ligero bajo demanda (botón "Refrescar página"):
 * NO descarga los 60 días completos; consulta en Firebase únicamente la ventana reciente
 * (últimas 48h o los últimos días del período visible) más las ediciones puntuales del centinela
 * y fusiona todo en la bóveda.
 */
export const refreshRecentVaultWindow = async (collectionName, fromMs, toMs, recentHours = 48) => {
    if (!isDesktopComputer() || !isVaultUnlocked()) return null;
    try {
        const [{ map, meta }, sentinel] = await Promise.all([
            loadVaultFromIDB(collectionName),
            getCloudSentinelState(true)
        ]);
        if (!meta.lastFullSyncMs || (meta.schemaVersion || 0) < VAULT_SCHEMA_VERSION) {
            return await getLogsFromVault(collectionName, fromMs, toMs, true);
        }

        // Si otro PC eliminó registros en Firebase, forzar re-sincronización completa para purgarlos aquí también
        const localSentinelToken = String(meta.lastSentinelToken || '');
        if (sentinel.deleteToken && localSentinelToken !== sentinel.deleteToken) {
            return await getLogsFromVault(collectionName, fromMs, toMs, true);
        }

        const editResolution = resolvePendingEditIds({
            collectionName,
            localEditToken: meta.lastEditToken || '',
            remoteEditToken: sentinel.editToken,
            recentEdits: sentinel.recentEdits
        });
        if (editResolution.needsFullResync) {
            return await getLogsFromVault(collectionName, fromMs, toMs, true);
        }

        const nowMs = getApproxServerNowMs();
        const recentWindowMs = recentHours * 60 * 60 * 1000;
        const effectiveToMs = (toMs !== null && toMs !== undefined) ? Math.min(toMs, nowMs + DAY_MS) : nowMs;
        const recentStartMs = Math.max(
            fromMs || (nowMs - recentWindowMs),
            effectiveToMs - recentWindowMs
        );
        const recentStartTs = Timestamp.fromMillis(recentStartMs);
        const recentEndTs = Timestamp.fromMillis(effectiveToMs + DAY_MS);
        const activitySinceTs = Timestamp.fromMillis(nowMs - recentWindowMs);
        const colRef = collection(db, collectionName);

        const [deltaResults, editResults] = await Promise.all([
            Promise.allSettled([
                getDocs(query(colRef, where('timestamp', '>=', recentStartTs), where('timestamp', '<=', recentEndTs))),
                getDocs(query(colRef, where('updatedAt', '>=', activitySinceTs))),
                getDocs(query(colRef, where('sincronizadoAt', '>=', activitySinceTs)))
            ]),
            editResolution.ids.length > 0
                ? Promise.allSettled(editResolution.ids.map((id) => getDoc(doc(db, collectionName, id))))
                : Promise.resolve([])
        ]);

        const [resRange, resUpdated, resSynced] = deltaResults;
        const allSucceeded =
            resRange.status === 'fulfilled' &&
            resUpdated.status === 'fulfilled' &&
            resSynced.status === 'fulfilled';

        const mergedDeltaMap = new Map();
        const collectDocs = (settled) => {
            if (settled.status !== 'fulfilled' || !settled.value || !settled.value.docs) return;
            const docs = settled.value.docs;
            for (let i = 0; i < docs.length; i++) {
                const d = docs[i];
                mergedDeltaMap.set(d.id, { id: d.id, ...d.data() });
            }
        };
        collectDocs(resRange);
        collectDocs(resUpdated);
        collectDocs(resSynced);

        let allEditsSucceeded = true;
        const deletedFromEdits = Array.isArray(editResolution.deletedIds)
            ? editResolution.deletedIds.slice()
            : [];
        for (let i = 0; i < editResults.length; i++) {
            const res = editResults[i];
            const targetId = editResolution.ids[i];
            if (res.status !== 'fulfilled') {
                allEditsSucceeded = false;
                continue;
            }
            const snap = res.value;
            if (snap && snap.exists()) {
                mergedDeltaMap.set(snap.id, { id: snap.id, ...snap.data() });
            } else if (targetId) {
                deletedFromEdits.push(targetId);
            }
        }

        const canAdvanceCursor =
            allSucceeded &&
            (nowMs - (meta.lastDeltaSyncMs || 0)) <= recentWindowMs &&
            (toMs === null || toMs === undefined || toMs >= nowMs - 60000);

        const extraMeta = (allEditsSucceeded && sentinel.editToken && sentinel.editToken !== (meta.lastEditToken || ''))
            ? { lastEditToken: sentinel.editToken }
            : {};

        if (mergedDeltaMap.size > 0 || deletedFromEdits.length > 0 || allSucceeded || Object.keys(extraMeta).length > 0) {
            await applyDeltaToVaultIDB(
                collectionName,
                Array.from(mergedDeltaMap.values()),
                getApproxServerNowMs(),
                canAdvanceCursor,
                extraMeta,
                deletedFromEdits
            );
        }

        const activeMap = memoryVault[collectionName] || map;
        const result = [];
        const upper = toMs !== null && toMs !== undefined ? toMs : Infinity;
        const lower = fromMs !== null && fromMs !== undefined ? fromMs : 0;

        for (const rec of activeMap.values()) {
            const t = rec._computedTime || 0;
            if (t >= lower && t <= upper) {
                result.push(rec);
            }
        }
        result.sort((a, b) => b._computedTime - a._computedTime);
        return result;
    } catch {
        return null;
    }
};

/**
 * Aplica inmediatamente en RAM e IndexedDB un push del centinela en En Vivo (/datos)
 * sin re-descargar ni re-descifrar los 60 días completos.
 */
export const applyRealtimeSentinelState = async (collectionName, rawSettingsData) => {
    if (!isDesktopComputer() || !isVaultUnlocked()) return null;
    if (!rawSettingsData || typeof rawSettingsData !== 'object') {
        return await syncVaultCollection(collectionName, true);
    }

    const sentinel = extractSentinelState(rawSettingsData);
    _sentinelCache.checkedAtMs = Date.now();
    _sentinelCache.lastToken = sentinel.deleteToken;
    _sentinelCache.lastEditToken = sentinel.editToken;
    _sentinelCache.lastEmpToken = sentinel.empToken;
    _sentinelCache.state = sentinel;
    _sentinelCache.rawData = rawSettingsData;
    if (sentinel.recentEdits.length > 0) {
        _lastKnownRecentEdits = sentinel.recentEdits;
    }

    const { map, meta } = await loadVaultFromIDB(collectionName, false);
    const editResolution = resolvePendingEditIds({
        collectionName,
        localEditToken: meta.lastEditToken || '',
        remoteEditToken: sentinel.editToken,
        recentEdits: sentinel.recentEdits
    });

    const needsFullResync = shouldTriggerFullVaultResync({
        meta,
        mapSize: map.size,
        nowMs: Date.now(),
        remoteDeleteToken: sentinel.deleteToken,
        needsEditFullResync: editResolution.needsFullResync
    });

    if (needsFullResync) {
        return await syncVaultCollection(collectionName, true);
    }

    const fetchedDocs = [];
    const deletedFromEdits = Array.isArray(editResolution.deletedIds)
        ? editResolution.deletedIds.slice()
        : [];
    let allEditsSucceeded = true;

    if (editResolution.ids.length > 0) {
        const editResults = await Promise.allSettled(
            editResolution.ids.map((id) => getDoc(doc(db, collectionName, id)))
        );
        for (let i = 0; i < editResults.length; i++) {
            const res = editResults[i];
            const targetId = editResolution.ids[i];
            if (res.status !== 'fulfilled') {
                allEditsSucceeded = false;
                continue;
            }
            const snap = res.value;
            if (snap && snap.exists()) {
                fetchedDocs.push({ id: snap.id, ...snap.data() });
            } else if (targetId) {
                deletedFromEdits.push(targetId);
            }
        }
    }

    const extraMeta = (allEditsSucceeded && sentinel.editToken && sentinel.editToken !== (meta.lastEditToken || ''))
        ? { lastEditToken: sentinel.editToken }
        : {};

    if (fetchedDocs.length > 0 || deletedFromEdits.length > 0 || Object.keys(extraMeta).length > 0) {
        await applyDeltaToVaultIDB(
            collectionName,
            fetchedDocs,
            getApproxServerNowMs(),
            false,
            extraMeta,
            deletedFromEdits
        );
    }

    return memoryVault[collectionName] || map;
};

/**
 * Obtiene los registros ya presentes en memoria/IndexedDB en 0ms sin esperar red (Fast-Path para En Vivo).
 */
export const peekLogsFromVault = async (collectionName, fromMs, toMs) => {
    if (!isDesktopComputer() || !isVaultUnlocked()) return null;
    try {
        const { map, meta } = await loadVaultFromIDB(collectionName);
        if (!meta.lastFullSyncMs || (map.size === 0 && (meta.lastSyncedCount || 0) > 0)) return null;
        const result = [];
        const upper = toMs !== null && toMs !== undefined ? toMs : Infinity;
        const lower = fromMs !== null && fromMs !== undefined ? fromMs : 0;

        for (const rec of map.values()) {
            const t = rec._computedTime || 0;
            if (t >= lower && t <= upper) {
                result.push(rec);
            }
        }
        result.sort((a, b) => b._computedTime - a._computedTime);
        return result;
    } catch {
        return null;
    }
};

/**
 * Verifica si un rango { fromMs } cae dentro de la ventana de 60 días del contenedor
 * y el contenedor se encuentra desbloqueado con las claves de acceso.
 */
export const isRangeWithinVaultWindow = (fromMs) => {
    if (!isDesktopComputer() || !isVaultUnlocked()) return false;
    if (fromMs === null || fromMs === undefined) return false;
    const oldestVaultMs = Date.now() - (VAULT_RETENTION_DAYS + VAULT_BUFFER_DAYS) * DAY_MS;
    return fromMs >= oldestVaultMs;
};

export const isVaultCollectionReady = (collectionName) => {
    if (!isDesktopComputer() || !isVaultUnlocked()) return false;
    return Boolean(memoryMeta[collectionName]?.lastFullSyncMs > 0);
};

/**
 * Obtiene los registros del contenedor sincronizados con los últimos deltas y filtrados por [fromMs, toMs].
 */
export const getLogsFromVault = async (collectionName, fromMs, toMs, forceFreshDelta = false) => {
    const map = await syncVaultCollection(collectionName, forceFreshDelta);
    const result = [];
    const upper = toMs !== null && toMs !== undefined ? toMs : Infinity;
    const lower = fromMs !== null && fromMs !== undefined ? fromMs : 0;

    for (const rec of map.values()) {
        const t = rec._computedTime || 0;
        if (t >= lower && t <= upper) {
            result.push(rec);
        }
    }

    result.sort((a, b) => b._computedTime - a._computedTime);
    return result;
};

/**
 * Inserta o actualiza inmediatamente un registro en el contenedor cifrado.
 */
export const upsertVaultRecord = async (collectionName, id, partialOrFullData, replaceFull = false) => {
    if (!isDesktopComputer() || !isVaultUnlocked()) return;
    try {
        const { map } = await loadVaultFromIDB(collectionName);
        const existing = replaceFull ? { id } : (map.get(id) || { id });
        const merged = { ...existing, ...partialOrFullData, id };
        Object.keys(merged).forEach((k) => {
            if (merged[k] === undefined) delete merged[k];
        });
        const norm = normalizeForStorage(id, merged, collectionName);
        const isEmployees = collectionName === 'employees';
        const cutoffMs = Date.now() - (VAULT_RETENTION_DAYS + VAULT_BUFFER_DAYS) * DAY_MS;

        if (isEmployees || norm._computedTime >= cutoffMs) {
            map.set(id, isEmployees ? norm : hydrateRecord(norm));
            const encryptedRow = await encryptRecordForIDB(id, norm);
            const idb = await openVaultDB();
            const storeName = getStoreName(collectionName);
            await new Promise((resolve) => {
                const tx = idb.transaction([storeName], 'readwrite');
                tx.objectStore(storeName).put(encryptedRow);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            });
            broadcastVaultEvent({ type: 'upsert', collectionName, id, record: norm });
        }
    } catch {
        // Silencioso
    }
};

/**
 * Elimina inmediatamente uno o varios registros del contenedor local y dispara
 * el centinela en Firebase para obligar a actualizar el contenedor completo.
 */
export const deleteVaultRecords = async (collectionName, ids = [], notifyCloud = true, collectionsToAdvance = null) => {
    if (notifyCloud) {
        const cols = Array.isArray(collectionsToAdvance) && collectionsToAdvance.length > 0
            ? collectionsToAdvance
            : [collectionName];
        await notifyVaultDeletionInCloud(`delete_${collectionName}`, cols).catch(() => {});
    }
    if (!isDesktopComputer()) return;
    if (!ids || ids.length === 0) return;
    try {
        if (memoryVault[collectionName]) {
            for (let i = 0; i < ids.length; i++) {
                memoryVault[collectionName].delete(ids[i]);
            }
        }
        const idb = await openVaultDB();
        const storeName = getStoreName(collectionName);
        await new Promise((resolve) => {
            const tx = idb.transaction([storeName], 'readwrite');
            const store = tx.objectStore(storeName);
            for (let i = 0; i < ids.length; i++) {
                store.delete(obfuscateKey(ids[i]));
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
        broadcastVaultEvent({ type: 'delete', collectionName, ids });
    } catch {
        // Silencioso
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// CONTENEDOR DE EMPLEADOS CON AUTO-DESCUBRIMIENTO Y REFRESCO DE ELIMINADOS/EDITADOS
// ─────────────────────────────────────────────────────────────────────────────

const EMP_BACKGROUND_REFRESH_MS = 3 * 60 * 1000; // 3 min: refresca ediciones/bajas en segundo plano

export const syncVaultEmployees = async (forceFull = false) => {
    if (!isDesktopComputer() || !isVaultUnlocked()) return null;
    if (inflightSync.employees && !forceFull) return inflightSync.employees;

    const refreshFromFirestore = async (sentinelState = null) => {
        const snap = await getDocs(collection(db, 'employees'));
        const records = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        const state = sentinelState || await getCloudSentinelState(false).catch(() => ({}));
        await saveFullVaultToIDB('employees', records, Date.now(), state);
        return memoryVault.employees;
    };

    inflightSync.employees = (async () => {
        try {
            const nowMs = Date.now();
            const [{ map, meta }, sentinel] = await Promise.all([
                loadVaultFromIDB('employees'),
                getCloudSentinelState(forceFull).catch(() => ({ empToken: '' }))
            ]);
            const ageSinceFull = nowMs - (meta.lastFullSyncMs || 0);
            const empTokenChanged = Boolean(sentinel?.empToken && sentinel.empToken !== (meta.lastEmpToken || ''));

            if (forceFull || !meta.lastFullSyncMs || (meta.schemaVersion || 0) < VAULT_SCHEMA_VERSION || empTokenChanged || (map.size === 0 && (meta.lastSyncedCount || 0) > 0) || ageSinceFull >= FULL_SYNC_TTL_MS) {
                return await refreshFromFirestore(sentinel);
            }

            // Si pasaron más de 3 minutos, devolver en 0ms desde la bóveda y actualizar en segundo plano
            // para reflejar empleados editados o eliminados sin esperar 15 días.
            if (ageSinceFull >= EMP_BACKGROUND_REFRESH_MS) {
                refreshFromFirestore(sentinel).catch(() => {});
            }

            return map;
        } catch {
            return null;
        } finally {
            inflightSync.employees = null;
        }
    })();

    return inflightSync.employees;
};
