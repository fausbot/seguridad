// src/services/resilientFirestore.js
// Motor de escritura resiliente para Firestore con destrabe automático de WebChannel
// y fallback directo por HTTPS REST API (firestore.googleapis.com).
// Garantiza que si un celular tiene internet para subir una foto a Firebase Storage,
// el registro de asistencia/visita/novedad se escriba sí o sí en Firestore y aparezca
// inmediatamente en el Visor "En Vivo", incluso si el canal WebChannel o el bloqueo
// multi-pestaña de IndexedDB en Android Chrome quedaron congelados ("socket zombie").

import { db, auth, appCheckInstance } from '../firebaseConfig';
import {
    doc,
    setDoc,
    writeBatch,
    disableNetwork,
    enableNetwork
} from 'firebase/firestore';
import { getToken as getAppCheckToken } from 'firebase/app-check';

const PROJECT_ID = import.meta.env.VITE_FIREBASE_PROJECT_ID;

let lastNetworkResetMs = 0;
let isResettingNetwork = false;

/**
 * Reinicia en segundo plano el canal de red de Firestore cuando se detecta un socket zombie
 * (timeout de escritura mientras navigator.onLine === true).
 */
export const resetFirestoreNetworkChannel = async () => {
    const now = Date.now();
    if (isResettingNetwork || (now - lastNetworkResetMs) < 12000) return;
    isResettingNetwork = true;
    lastNetworkResetMs = now;
    try {
        console.warn('🔄 [ResilientFirestore] Destrabando canal WebChannel de Firestore (disableNetwork -> enableNetwork)...');
        await Promise.race([
            disableNetwork(db),
            new Promise(resolve => setTimeout(resolve, 1500))
        ]);
        await new Promise(resolve => setTimeout(resolve, 120));
        await Promise.race([
            enableNetwork(db),
            new Promise(resolve => setTimeout(resolve, 1500))
        ]);
        console.log('✅ [ResilientFirestore] Canal WebChannel de Firestore reconectado.');
    } catch (err) {
        console.warn('⚠️ [ResilientFirestore] Aviso al reciclar canal de Firestore:', err?.message || err);
        try { enableNetwork(db).catch(() => {}); } catch { /* ignorar */ }
    } finally {
        isResettingNetwork = false;
    }
};

const isServerTimestampSentinel = (val) =>
    Boolean(val && typeof val === 'object' && val._methodName === 'serverTimestamp');

const isDeleteFieldSentinel = (val) =>
    Boolean(val && typeof val === 'object' && val._methodName === 'deleteField');

/**
 * Convierte un valor JS o de Firebase SDK al formato JSON de Firestore REST API v1.
 */
const toFirestoreRestValue = (val) => {
    if (val === null || val === undefined) {
        return { nullValue: null };
    }
    if (isServerTimestampSentinel(val)) {
        return { timestampValue: new Date().toISOString() };
    }
    if (typeof val === 'boolean') {
        return { booleanValue: val };
    }
    if (typeof val === 'number') {
        if (!Number.isFinite(val)) return { nullValue: null };
        if (Number.isInteger(val) && Number.isSafeInteger(val)) {
            return { integerValue: String(val) };
        }
        return { doubleValue: val };
    }
    if (typeof val === 'string') {
        return { stringValue: val };
    }
    if (val instanceof Date) {
        const iso = isNaN(val.getTime()) ? new Date().toISOString() : val.toISOString();
        return { timestampValue: iso };
    }
    if (typeof val?.toDate === 'function') {
        try {
            const d = val.toDate();
            const iso = (d instanceof Date && !isNaN(d.getTime())) ? d.toISOString() : new Date().toISOString();
            return { timestampValue: iso };
        } catch {
            return { timestampValue: new Date().toISOString() };
        }
    }
    if (Array.isArray(val)) {
        return {
            arrayValue: {
                values: val.filter(v => v !== undefined).map(v => toFirestoreRestValue(v))
            }
        };
    }
    if (typeof val === 'object') {
        const { fields } = toFirestoreRestFields(val);
        return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
};

/**
 * Convierte un objeto plano de datos a { fields, fieldPaths } para Firestore REST API.
 */
const toFirestoreRestFields = (dataObj) => {
    const fields = {};
    const fieldPaths = [];
    if (!dataObj || typeof dataObj !== 'object') {
        return { fields, fieldPaths };
    }
    for (const [key, rawVal] of Object.entries(dataObj)) {
        if (rawVal === undefined) continue;
        fieldPaths.push(key);
        if (isDeleteFieldSentinel(rawVal)) {
            // Al incluir la llave en updateMask.fieldPaths pero NO en fields, Firestore elimina el campo
            continue;
        }
        fields[key] = toFirestoreRestValue(rawVal);
    }
    return { fields, fieldPaths };
};

/**
 * Ejecuta un commit atómico directo contra la API REST oficial de Firestore (HTTPS sin estado).
 * Salta cualquier bloqueo local de IndexedDB o socket WebChannel colgado en el navegador móvil.
 * @param {Array<{ collectionName: string, docId: string, data: Object, merge?: boolean }>} operations
 * @param {number} restTimeoutMs
 */
export const commitViaFirestoreRest = async (operations, restTimeoutMs = 7000) => {
    if (!PROJECT_ID) {
        throw new Error('VITE_FIREBASE_PROJECT_ID no configurado para fallback REST');
    }
    if (!auth.currentUser) {
        throw new Error('No hay usuario autenticado para fallback REST');
    }

    const idToken = await Promise.race([
        auth.currentUser.getIdToken(false),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout obteniendo ID Token')), 3000))
    ]);

    const headers = {
        'Authorization': `Bearer ${idToken}`,
        'Content-Type': 'application/json'
    };

    if (appCheckInstance) {
        try {
            const appCheckRes = await Promise.race([
                getAppCheckToken(appCheckInstance, false),
                new Promise(resolve => setTimeout(() => resolve(null), 1200))
            ]);
            if (appCheckRes?.token) {
                headers['X-Firebase-AppCheck'] = appCheckRes.token;
            }
        } catch {
            // Continuar si AppCheck no está forzado o falla localmente
        }
    }

    const writes = operations.map(({ collectionName, docId, data, merge = true }) => {
        const docName = `projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}/${docId}`;
        const { fields, fieldPaths } = toFirestoreRestFields(data);
        const writeOp = {
            update: {
                name: docName,
                fields
            }
        };
        if (merge) {
            writeOp.updateMask = { fieldPaths };
        }
        return writeOp;
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), restTimeoutMs);

    try {
        const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:commit`;
        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({ writes }),
            signal: controller.signal
        });

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            throw new Error(`Firestore REST HTTP ${response.status}: ${errText.slice(0, 200)}`);
        }

        console.log(`⚡ [ResilientFirestore REST] ${operations.length} documento(s) escrito(s) directamente por HTTPS REST: ${operations.map(o => `${o.collectionName}/${o.docId}`).join(', ')}`);
        return true;
    } finally {
        clearTimeout(timer);
    }
};

/**
 * Escritura resiliente de un documento en Firestore:
 * 1. Intenta primero por el SDK nativo (setDoc) dentro de `sdkTimeoutMs`.
 * 2. Si el SDK da timeout o falla por canal colgado mientras hay red, recicla el canal
 *    y escribe de inmediato por HTTPS REST directo para que aparezca al instante en En Vivo.
 */
export const resilientSetDoc = async (
    collectionName,
    docId,
    data,
    { merge = true, sdkTimeoutMs = 3500, restTimeoutMs = 7000, label = 'setDoc' } = {}
) => {
    let sdkTimer = null;
    try {
        await Promise.race([
            setDoc(doc(db, collectionName, docId), data, { merge }),
            new Promise((_, reject) => {
                sdkTimer = setTimeout(() => reject(new Error(`Timeout SDK ${label} (${sdkTimeoutMs}ms)`)), sdkTimeoutMs);
            })
        ]);
        return { via: 'sdk' };
    } catch (sdkErr) {
        if (!navigator.onLine || !auth.currentUser) {
            throw sdkErr;
        }
        console.warn(`⚠️ [ResilientFirestore] ${sdkErr.message} en ${collectionName}/${docId}. Activando vía directa HTTPS REST...`);
        // Destrabar el socket WebChannel en segundo plano sin bloquear el envío REST
        resetFirestoreNetworkChannel().catch(() => {});
        await commitViaFirestoreRest([{ collectionName, docId, data, merge }], restTimeoutMs);
        return { via: 'rest' };
    } finally {
        if (sdkTimer) clearTimeout(sdkTimer);
    }
};

/**
 * Escritura resiliente en lote atómico (ej: 'visitas' + 'attendance', o auto-cierre + salida):
 * 1. Intenta primero con `writeBatch(db)` del SDK dentro de `sdkTimeoutMs`.
 * 2. Si da timeout con conexión activa, ejecuta un `documents:commit` atómico vía HTTPS REST.
 * @param {Array<{ collectionName: string, docId: string, data: Object, merge?: boolean }>} operations
 */
export const resilientBatchSet = async (
    operations,
    { sdkTimeoutMs = 3500, restTimeoutMs = 7000, label = 'batchSet' } = {}
) => {
    if (!Array.isArray(operations) || operations.length === 0) return { via: 'none' };
    let sdkTimer = null;
    try {
        const batch = writeBatch(db);
        for (const op of operations) {
            const ref = doc(db, op.collectionName, op.docId);
            if (op.merge !== false) {
                batch.set(ref, op.data, { merge: true });
            } else {
                batch.set(ref, op.data);
            }
        }
        await Promise.race([
            batch.commit(),
            new Promise((_, reject) => {
                sdkTimer = setTimeout(() => reject(new Error(`Timeout SDK ${label} (${sdkTimeoutMs}ms)`)), sdkTimeoutMs);
            })
        ]);
        return { via: 'sdk' };
    } catch (sdkErr) {
        if (!navigator.onLine || !auth.currentUser) {
            throw sdkErr;
        }
        console.warn(`⚠️ [ResilientFirestore] ${sdkErr.message} en lote (${operations.length} docs). Activando vía directa HTTPS REST...`);
        resetFirestoreNetworkChannel().catch(() => {});
        await commitViaFirestoreRest(operations, restTimeoutMs);
        return { via: 'rest' };
    } finally {
        if (sdkTimer) clearTimeout(sdkTimer);
    }
};

