// src/services/resilientFirestore.js
// Motor de escritura resiliente para Firestore con destrabe automático de WebChannel
// y fallback directo por HTTPS REST API (firestore.googleapis.com).
// Garantiza que si un celular tiene internet para subir una foto a Firebase Storage,
// el registro de asistencia/visita/novedad se escriba sí o sí en Firestore y aparezca
// inmediatamente en el Visor "En Vivo", incluso si el canal WebChannel quedó congelado ("socket zombie").

import { db, auth, appCheckInstance } from '../firebaseConfig';
import {
    doc,
    setDoc,
    writeBatch,
    disableNetwork,
    enableNetwork
} from 'firebase/firestore';
import { getToken as getAppCheckToken } from 'firebase/app-check';
import {
    toFirestoreRestValue,
    buildFirestoreCommitWrite
} from '../utils/firestoreRestHelpers';

export {
    toFirestoreRestValue,
    buildFirestoreCommitWrite
};

const PROJECT_ID = import.meta.env?.VITE_FIREBASE_PROJECT_ID || '';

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

const getRestHeaders = async (forceTokenRefresh = false) => {
    const idToken = await Promise.race([
        auth.currentUser.getIdToken(forceTokenRefresh),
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
    return headers;
};

/**
 * Ejecuta un commit atómico directo contra la API REST oficial de Firestore (HTTPS sin estado).
 * Reintenta automáticamente una vez con token refrescado ante respuesta HTTP 401/403.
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

    const writes = operations.map((op) => buildFirestoreCommitWrite(op, PROJECT_ID));
    const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:commit`;
    const bodyStr = JSON.stringify({ writes });

    const executeFetch = async (forceRefresh) => {
        const headers = await getRestHeaders(forceRefresh);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), restTimeoutMs);
        try {
            return await fetch(url, {
                method: 'POST',
                headers,
                body: bodyStr,
                signal: controller.signal
            });
        } finally {
            clearTimeout(timer);
        }
    };

    let response = await executeFetch(false);
    if ((response.status === 401 || response.status === 403) && auth.currentUser) {
        console.warn(`🔑 [ResilientFirestore REST] HTTP ${response.status}; refrescando token de usuario y reintentando...`);
        response = await executeFetch(true);
    }

    if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`Firestore REST HTTP ${response.status}: ${errText.slice(0, 200)}`);
    }

    console.log(`⚡ [ResilientFirestore REST] ${operations.length} documento(s) escrito(s) directamente por HTTPS REST: ${operations.map(o => `${o.collectionName}/${o.docId}`).join(', ')}`);
    return true;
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
