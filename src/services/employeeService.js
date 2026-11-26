// src/services/employeeService.js
// Toda la lógica de Firestore relacionada con empleados, integrada con el contenedor
// cifrado de escritorio y auto-descubrimiento reactivo de nuevos empleados en 0ms.

import { db } from '../firebaseConfig';
import {
    collection,
    getDocs,
    query,
    where
} from 'firebase/firestore';
import {
    isDesktopComputer,
    isVaultUnlocked,
    syncVaultEmployees,
    upsertVaultRecord,
    getCloudSentinelState,
    notifyVaultEmployeesMutationInCloud
} from './reportVault';

const COLLECTION = 'employees';

// Caché en memoria + deduplicación de petición en vuelo
let cachedEmployeesMap = null;
let cacheTimestamp = 0;
let cachedEmpToken = '';
let inflightPromise = null;
const CACHE_TTL_MS = 3 * 60 * 1000;

// Registro de correos ya verificados contra Firebase recientemente que no tenían ficha en `employees`
// (evita hacer consultas repetidas por un correo huérfano o de prueba, pero descubre empleados nuevos al instante)
const recentlyCheckedMissingEmails = new Map(); // email -> timestampMs
const MISSING_EMAIL_RETRY_TTL_MS = 10 * 60 * 1000; // 10 minutos para correos sin ficha confirmados

export const invalidateEmployeesCache = (notifyCloud = true) => {
    cachedEmployeesMap = null;
    cacheTimestamp = 0;
    recentlyCheckedMissingEmails.clear();
    if (notifyCloud) {
        notifyVaultEmployeesMutationInCloud('employees_mutated').catch(() => {});
    }
    if (isDesktopComputer() && isVaultUnlocked()) {
        syncVaultEmployees(true).catch(() => {});
    }
};

const buildMapFromDocs = (docsIterable) => {
    const map = {};
    docsIterable.forEach((d) => {
        const data = typeof d.data === 'function' ? d.data() : d;
        const id = d.id || data.id || data.email;
        if (data && data.email) {
            const normEmail = data.email.toLowerCase().trim();
            map[normEmail] = {
                ...data,
                id,
                firstName: data.firstName || '',
                lastName: data.lastName || ''
            };
        }
    });
    return map;
};

// ─────────────────────────────────────────────
// Trae todos los empleados y los devuelve
// como un objeto email → { firstName, lastName, ... }
// ─────────────────────────────────────────────
export const getEmployeesMap = async (forceRefresh = false) => {
    const now = Date.now();
    let effectiveForce = Boolean(forceRefresh);
    let sentinelEmpToken = '';

    if (isDesktopComputer() && isVaultUnlocked()) {
        try {
            const sentinel = await getCloudSentinelState(effectiveForce);
            sentinelEmpToken = sentinel?.empToken || '';
            if (sentinelEmpToken && sentinelEmpToken !== cachedEmpToken) {
                effectiveForce = true;
            }
        } catch {
            // Continuar con TTL local si falla consulta de centinela
        }
    }

    if (!effectiveForce && cachedEmployeesMap && (now - cacheTimestamp) < CACHE_TTL_MS) {
        return cachedEmployeesMap;
    }
    if (!effectiveForce && inflightPromise) {
        return inflightPromise;
    }

    inflightPromise = (async () => {
        try {
            // 1. Si estamos en computador de escritorio, sincronizar a través del contenedor cifrado
            //    (si effectiveForce === true, reemplaza el contenedor eliminando bajas y actualizando ediciones)
            if (isDesktopComputer() && isVaultUnlocked()) {
                const vaultEmpMap = await syncVaultEmployees(effectiveForce);
                if (vaultEmpMap && (vaultEmpMap.size > 0 || effectiveForce)) {
                    const map = buildMapFromDocs(Array.from(vaultEmpMap.values()));
                    cachedEmployeesMap = map;
                    cacheTimestamp = Date.now();
                    if (sentinelEmpToken) cachedEmpToken = sentinelEmpToken;
                    return map;
                }
            }

            // 2. Consulta directa a Firebase Firestore (móviles o fallback)
            const snapshot = await getDocs(collection(db, COLLECTION));
            const map = buildMapFromDocs(snapshot.docs);
            cachedEmployeesMap = map;
            cacheTimestamp = Date.now();
            if (sentinelEmpToken) cachedEmpToken = sentinelEmpToken;

            return map;
        } finally {
            inflightPromise = null;
        }
    })();

    return inflightPromise;
};

/**
 * Auto-descubrimiento puntual de nuevos empleados:
 * Verifica si entre los registros recién recibidos existe algún correo ausente en el mapa local.
 * Consulta en Firestore ÚNICAMENTE los correos desconocidos (`where('email', 'in', batch)`),
 * evitando descargar toda la colección `employees` cuando hay correos de prueba o eliminados.
 */
export const ensureEmployeesForLogs = async (logsArray, currentMap = {}) => {
    if (!Array.isArray(logsArray) || logsArray.length === 0) return cachedEmployeesMap || currentMap;
    const now = Date.now();
    const baseMap = cachedEmployeesMap || currentMap || {};
    const unknownSet = new Set();

    for (let i = 0; i < logsArray.length; i++) {
        const rawEmail = logsArray[i]?.usuario;
        if (!rawEmail) continue;
        const email = String(rawEmail).toLowerCase().trim();
        if (!email) continue;

        if (!baseMap[email] && !currentMap[email]) {
            const lastChecked = recentlyCheckedMissingEmails.get(email) || 0;
            if ((now - lastChecked) > MISSING_EMAIL_RETRY_TTL_MS) {
                unknownSet.add(email);
            }
        }
    }

    if (unknownSet.size === 0) {
        return baseMap;
    }

    const unknownList = Array.from(unknownSet);
    unknownList.forEach(em => recentlyCheckedMissingEmails.set(em, now));

    try {
        const mergedMap = { ...currentMap, ...baseMap };
        let foundAny = false;

        // Consultar únicamente los correos faltantes en bloques de hasta 30 (límite de 'in' en Firestore)
        for (let i = 0; i < unknownList.length; i += 30) {
            const batch = unknownList.slice(i, i + 30);
            const q = query(collection(db, COLLECTION), where('email', 'in', batch));
            const snap = await getDocs(q);
            snap.docs.forEach((d) => {
                const data = d.data();
                if (data && data.email) {
                    const normEmail = data.email.toLowerCase().trim();
                    const empObj = {
                        ...data,
                        id: d.id,
                        firstName: data.firstName || '',
                        lastName: data.lastName || ''
                    };
                    mergedMap[normEmail] = empObj;
                    recentlyCheckedMissingEmails.delete(normEmail);
                    foundAny = true;

                    if (isDesktopComputer() && isVaultUnlocked()) {
                        upsertVaultRecord(COLLECTION, d.id, empObj).catch(() => {});
                    }
                }
            });
        }

        if (foundAny) {
            cachedEmployeesMap = mergedMap;
            cacheTimestamp = Date.now();
        }
        return mergedMap;
    } catch {
        return baseMap;
    }
};
