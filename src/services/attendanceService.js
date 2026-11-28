// src/services/attendanceService.js
// Toda la lógica de Firestore relacionada con registros de asistencia.
// Admin.jsx (y cualquier otro componente) debe importar desde aquí.

import { db } from '../firebaseConfig';
import {
    collection,
    getDocs,
    getDoc,
    setDoc,
    deleteDoc,
    doc,
    writeBatch,
    onSnapshot,
    query,
    where,
    orderBy,
    limit,
    serverTimestamp,
    Timestamp
} from 'firebase/firestore';
import { getMillisFromDateTime } from '../utils/timezone';
import { markDocIdDeletedByAdmin, markDocIdsDeletedInCloud, markDeletedRangeInCloud } from './storageService';
import {
    getLogsFromVault,
    peekLogsFromVault,
    refreshRecentVaultWindow,
    isRangeWithinVaultWindow,
    isVaultCollectionReady,
    upsertVaultRecord,
    deleteVaultRecords,
    syncVaultCollection,
    extractSentinelState,
    onRemoteSentinelTokenDetected,
    isOwnDeleteToken,
    isOwnEditToken,
    onRemoteEditTokenDetected,
    notifyVaultMutationInCloud,
    applyRealtimeSentinelState,
    getApproxServerNowMs
} from './reportVault';

export { upsertVaultRecord, deleteVaultRecords, syncVaultCollection };

const COLLECTION = 'attendance';

// Helper robusto para obtener milisegundos de cualquier tipo de dato de tiempo
const getMillis = (ts) => {
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (ts instanceof Date) return ts.getTime();
    if (typeof ts === 'number') return ts;
    if (typeof ts === 'string') return new Date(ts).getTime();
    return Date.now();
};

// getMillisFromDateTime → importada desde '../utils/timezone' (fuente única de verdad)
// Re-exportada aquí para compatibilidad con Informes.jsx y otros consumidores existentes
export { getMillisFromDateTime } from '../utils/timezone';

const DAY_MS = 24 * 60 * 60 * 1000;

// ─────────────────────────────────────────────
// Construye los límites [desde, hasta] en ms a partir de strings ISO 'YYYY-MM-DD'
// aplicando un margen de seguridad en días (para emparejar turnos nocturnos,
// registros internacionales y sincronizaciones offline tardías).
// ─────────────────────────────────────────────
const buildRangeBounds = (startISO, endISO, bufferBeforeDays, bufferAfterDays) => {
    const parse = (iso, endOfDay) => {
        if (!iso || typeof iso !== 'string') return null;
        const [y, m, d] = iso.split('T')[0].split('-').map(Number);
        if (!y || !m || !d) return null;
        const dt = endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d, 0, 0, 0, 0);
        return isNaN(dt.getTime()) ? null : dt.getTime();
    };
    const startMs = parse(startISO, false);
    const endMs = parse(endISO, true);
    return {
        fromMs: startMs !== null ? startMs - bufferBeforeDays * DAY_MS : null,
        toMs: endMs !== null ? endMs + bufferAfterDays * DAY_MS : null
    };
};

// ─────────────────────────────────────────────
// Consulta una colección filtrando EN EL SERVIDOR por el campo `timestamp`.
// Si no se indica rango, descarga la colección completa (comportamiento histórico).
// Si la consulta por rango falla, cae a la descarga completa para no perder datos.
// ─────────────────────────────────────────────
export const getDocsInTimestampRange = async (collectionName, { startISO = null, endISO = null, bufferBeforeDays = 2, bufferAfterDays = 2 } = {}) => {
    const { fromMs, toMs } = buildRangeBounds(startISO, endISO, bufferBeforeDays, bufferAfterDays);
    if (fromMs === null && toMs === null) {
        return getDocs(collection(db, collectionName));
    }
    const constraints = [];
    if (fromMs !== null) constraints.push(where('timestamp', '>=', Timestamp.fromMillis(fromMs)));
    if (toMs !== null) constraints.push(where('timestamp', '<=', Timestamp.fromMillis(toMs)));
    try {
        return await getDocs(query(collection(db, collectionName), ...constraints));
    } catch (err) {
        console.warn(`⚠️ Consulta por rango en '${collectionName}' falló, usando descarga completa:`, err);
        return getDocs(collection(db, collectionName));
    }
};


// ─────────────────────────────────────────────
// Escucha en TIEMPO REAL registros según ventana móvil de días (3d, 7d, 15d, 30d)
// Soporta offset de períodos para navegación temporal hacia atrás (offset = 0 actual, 1 anterior, 2 hace 2 períodos...)
// Consulta filtrada EN EL SERVIDOR por `timestamp` (índice simple automático, sin índices compuestos)
// con margen de seguridad de 2 días a cada lado, y filtrado fino en memoria por fecha/hora:
// - Evita descargar la colección completa (en clientes grandes eran +25.000 documentos por apertura).
// - Cero omisión de registros: el margen cubre zonas horarias internacionales y horas editadas.
// - Ordenamiento descendente estricto (más reciente primero).
// ─────────────────────────────────────────────
export const subscribeToAttendanceByDays = (callback, days = 3, offset = 0, onError = null) => {
    const computeBounds = () => {
        const now = new Date();

        // Fin de la ventana continua
        const endDate = new Date(now);
        endDate.setDate(endDate.getDate() - (offset * days));
        endDate.setHours(23, 59, 59, 999);
        const endMs = endDate.getTime();

        // Inicio de la ventana continua (exactamente 'days' días antes)
        const startDate = new Date(now);
        startDate.setDate(startDate.getDate() - ((offset + 1) * days));
        startDate.setHours(0, 0, 0, 0);
        const startMs = startDate.getTime();

        return { startDate, endDate, startMs, endMs };
    };

    let activeBounds = computeBounds();
    const getActiveBounds = () => {
        // Si la vista quedó abierta de un día para otro en el presente (offset = 0),
        // deslizar automáticamente la ventana al nuevo día calendario.
        if (offset === 0 && Date.now() > activeBounds.endMs) {
            activeBounds = computeBounds();
        }
        return activeBounds;
    };

    // Descarga puntual directa desde Firebase para el rango en pantalla (usada como carga inmediata si el contenedor no existe aún)
    const fetchDirectRangeFromFirebase = async () => {
        const b = getActiveBounds();
        const qDirect = query(
            collection(db, COLLECTION),
            where('timestamp', '>=', Timestamp.fromMillis(b.startMs - 2 * DAY_MS)),
            where('timestamp', '<=', Timestamp.fromMillis(b.endMs + 2 * DAY_MS))
        );
        const snap = await getDocs(qDirect);
        const inRangeData = [];
        snap.docs.forEach(docSnap => {
            const data = docSnap.data();
            let time = getMillisFromDateTime(data.fecha, data.hora);
            if (time === 0) time = getMillis(data.timestamp);
            if (time >= b.startMs && time <= b.endMs) {
                inRangeData.push({
                    id: docSnap.id,
                    _docSnap: docSnap,
                    ...data,
                    _computedTime: time
                });
            }
        });
        inRangeData.sort((a, bItem) => bItem._computedTime - a._computedTime);
        return inRangeData;
    };

    // Oleada 1: Descarga ultrarrápida de los N registros más recientes del rango para pintar la tabla en <500ms
    const fetchInitialHeadFromFirebase = async (headLimit = 150) => {
        const b = getActiveBounds();
        try {
            const qHead = query(
                collection(db, COLLECTION),
                where('timestamp', '>=', Timestamp.fromMillis(b.startMs - 2 * DAY_MS)),
                where('timestamp', '<=', Timestamp.fromMillis(b.endMs + 2 * DAY_MS)),
                orderBy('timestamp', 'desc'),
                limit(headLimit)
            );
            const snap = await getDocs(qHead);
            const inRangeData = [];
            snap.docs.forEach(docSnap => {
                const data = docSnap.data();
                let time = getMillisFromDateTime(data.fecha, data.hora);
                if (time === 0) time = getMillis(data.timestamp);
                if (time >= b.startMs && time <= b.endMs) {
                    inRangeData.push({
                        id: docSnap.id,
                        _docSnap: docSnap,
                        ...data,
                        _computedTime: time
                    });
                }
            });
            inRangeData.sort((aItem, bItem) => bItem._computedTime - aItem._computedTime);
            return inRangeData;
        } catch {
            // Fallback silencioso si la consulta ordenada requiere índice o falla por red
            return [];
        }
    };

    // Función auxiliar de suscripción directa a Firebase (para móviles, rangos > 60d o fallback si IndexedDB falla)
    const startDirectFirebaseSubscription = () => {
        const initialBounds = getActiveBounds();
        let directSubDisposed = false;
        let fullSnapshotReceived = false;

        // Oleada 1 paralela: muestra las marcaciones más recientes al instante mientras descarga el período completo
        fetchInitialHeadFromFirebase(150).then((headLogs) => {
            if (directSubDisposed || fullSnapshotReceived) return;
            if (headLogs.length > 0) {
                callback(headLogs, getActiveBounds(), { isPartial: true, syncing: true });
            }
        }).catch(() => {});

        const q = query(
            collection(db, COLLECTION),
            where('timestamp', '>=', Timestamp.fromMillis(initialBounds.startMs - 2 * DAY_MS)),
            where('timestamp', '<=', Timestamp.fromMillis(initialBounds.endMs + 2 * DAY_MS))
        );

        const unsubSnapshot = onSnapshot(q, (snapshot) => {
            fullSnapshotReceived = true;
            const b = getActiveBounds();
            const inRangeData = [];

            snapshot.docs.forEach(docSnap => {
                const data = docSnap.data();

                let time = getMillisFromDateTime(data.fecha, data.hora);
                if (time === 0) time = getMillis(data.timestamp);

                if (time >= b.startMs && time <= b.endMs) {
                    inRangeData.push({
                        id: docSnap.id,
                        _docSnap: docSnap,
                        ...data,
                        _computedTime: time
                    });
                }
            });

            inRangeData.sort((a, bItem) => bItem._computedTime - a._computedTime);

            callback(inRangeData, b, { isPartial: false, syncing: false });
        }, (error) => {
            console.error("Error en suscripción de asistencia por días (Opción 1):", error);
            if (typeof onError === 'function') onError(error);
        });

        return () => {
            directSubDisposed = true;
            unsubSnapshot();
        };
    };

    // ── MODO ACELERADO POR CONTENEDOR EN COMPUTADOR DE ESCRITORIO (60 días) ──
    if (isRangeWithinVaultWindow(activeBounds.startMs)) {
        let isDisposed = false;
        let unsubLiveNew = null;
        let unsubLiveUpdated = null;
        let unsubLiveSynced = null;
        let unsubSentinel = null;
        let unsubFallback = null;
        let isInitialSentinelSnap = true;
        let lastKnownSentinelToken = '';
        let lastKnownEditToken = '';
        let latestSentinelData = null;
        let sentinelRefreshTimer = null;
        let vaultSynced = false;
        let lastDirectLogs = null;

        const emitCurrentVaultSlice = async () => {
            if (isDisposed) return;
            const b = getActiveBounds();
            const slice = await peekLogsFromVault(COLLECTION, b.startMs, b.endMs);
            if (!isDisposed && slice !== null && (slice.length > 0 || !lastDirectLogs || lastDirectLogs.length === 0)) {
                callback(slice, b, { isPartial: false, syncing: false });
            }
        };

        // 1. Pintado instantáneo en 0ms si el contenedor ya existe en memoria/IndexedDB;
        //    si es la PRIMERA VEZ (bóveda en frío), dispara Oleada 1 (últimos 150 registros)
        //    para mostrar contenido real al instante sin competir con la descarga única de la bóveda.
        peekLogsFromVault(COLLECTION, activeBounds.startMs, activeBounds.endMs).then((fastLogs) => {
            if (isDisposed) return;
            if (fastLogs !== null) {
                if (fastLogs.length > 0) {
                    callback(fastLogs, getActiveBounds(), { isPartial: false, syncing: false });
                }
            } else {
                fetchInitialHeadFromFirebase(150).then((headLogs) => {
                    if (isDisposed || vaultSynced) return;
                    if (headLogs.length > 0) {
                        lastDirectLogs = headLogs;
                        callback(headLogs, getActiveBounds(), { isPartial: true, syncing: true });
                    }
                }).catch(() => {});
            }
        }).catch(() => {});

        // 2. Oleada 2: Sincronización con centinela y deltas de Firebase + activación de canales En Vivo
        getLogsFromVault(COLLECTION, activeBounds.startMs, activeBounds.endMs, true).then(async (syncedLogs) => {
            vaultSynced = true;
            if (isDisposed) return;
            const b = getActiveBounds();

            if (syncedLogs && syncedLogs.length > 0) {
                lastDirectLogs = null;
                callback(syncedLogs, b, { isPartial: false, syncing: false });
            } else if (isVaultCollectionReady(COLLECTION)) {
                // La bóveda se sincronizó correctamente y confirmó 0 registros en este rango
                lastDirectLogs = null;
                callback(syncedLogs || [], b, { isPartial: false, syncing: false });
            } else {
                // Salvavidas anti-vacío si la bóveda aún no quedó lista: consultar rango directo completo de Firebase
                const directLogs = await fetchDirectRangeFromFirebase().catch(() => lastDirectLogs || []);
                if (isDisposed) return;
                lastDirectLogs = directLogs;
                callback(directLogs || [], b, { isPartial: false, syncing: false });
            }

            const liveStartMs = getApproxServerNowMs() - 15 * 60 * 1000;
            const liveTs = Timestamp.fromMillis(liveStartMs);

            const handleRealtimeSnapshot = async (snapshot) => {
                if (isDisposed) return;
                const changes = snapshot.docChanges();
                if (changes.length === 0) return;

                let mutated = false;
                for (let i = 0; i < changes.length; i++) {
                    const ch = changes[i];
                    const docSnap = ch.doc;
                    // No borrar de la bóveda ante 'removed' de queries acotadas por ventana deslizante (timestamp/updatedAt >= liveTs):
                    // editar la hora hacia atrás saca el doc de esa ventana temporal sin que haya sido eliminado.
                    // Los borrados reales se sincronizan vía unsubSentinel y BroadcastChannel.
                    if (ch.type !== 'removed') {
                        await upsertVaultRecord(COLLECTION, docSnap.id, docSnap.data(), true);
                        mutated = true;
                    }
                }
                if (mutated) {
                    await emitCurrentVaultSlice();
                }
            };

            const handleSubErr = (err) => {
                console.warn('⚠️ Error en listener en vivo de bóveda:', err?.code || err?.message || err);
                if (typeof onError === 'function') onError(err);
            };

            // Escucha en vivo de marcaciones nuevas (Fase 1 inmediata)
            unsubLiveNew = onSnapshot(
                query(collection(db, COLLECTION), where('timestamp', '>=', liveTs)),
                handleRealtimeSnapshot,
                handleSubErr
            );

            // Escucha en vivo de fotos subidas (Fase 2), ediciones de hora, almuerzos y comentarios
            unsubLiveUpdated = onSnapshot(
                query(collection(db, COLLECTION), where('updatedAt', '>=', liveTs)),
                handleRealtimeSnapshot,
                handleSubErr
            );

            // Escucha en vivo de marcaciones offline recién sincronizadas (incluso antes de que suba la foto)
            unsubLiveSynced = onSnapshot(
                query(collection(db, COLLECTION), where('sincronizadoAt', '>=', liveTs)),
                handleRealtimeSnapshot,
                handleSubErr
            );

            // Escucha en vivo de centinelas de borrado y ediciones en Firebase (`settings/employeeFields`)
            unsubSentinel = onSnapshot(
                doc(db, 'settings', 'employeeFields'),
                (docSnap) => {
                    if (isDisposed || !docSnap.exists()) return;
                    const rawData = docSnap.data();
                    const sentinelState = extractSentinelState(rawData);
                    const remoteToken = sentinelState.deleteToken;
                    const remoteEditToken = sentinelState.editToken;

                    // Capturar estado inicial al abrir la vista (incluso si era '')
                    if (isInitialSentinelSnap) {
                        isInitialSentinelSnap = false;
                        lastKnownSentinelToken = remoteToken;
                        lastKnownEditToken = remoteEditToken;
                        return;
                    }

                    const deleteChanged = Boolean(
                        remoteToken &&
                        remoteToken !== lastKnownSentinelToken &&
                        !isOwnDeleteToken(remoteToken)
                    );
                    const editChanged = Boolean(
                        remoteEditToken &&
                        remoteEditToken !== lastKnownEditToken &&
                        !isOwnEditToken(remoteEditToken)
                    );

                    if (remoteToken) lastKnownSentinelToken = remoteToken;
                    if (remoteEditToken) lastKnownEditToken = remoteEditToken;

                    if (!deleteChanged && !editChanged) return;

                    latestSentinelData = rawData;
                    if (deleteChanged) onRemoteSentinelTokenDetected(remoteToken);
                    if (editChanged) onRemoteEditTokenDetected(remoteEditToken);

                    // Ediciones/borrados puntuales (lápiz, almuerzo, comentario, caneca individual) casi instantáneos (150ms);
                    // borrados masivos por rango se agrupan 1.2s para evitar múltiples descargas.
                    const delayMs = deleteChanged ? 1200 : 150;
                    if (sentinelRefreshTimer) clearTimeout(sentinelRefreshTimer);
                    sentinelRefreshTimer = setTimeout(async () => {
                        sentinelRefreshTimer = null;
                        if (isDisposed) return;
                        try {
                            await applyRealtimeSentinelState(COLLECTION, latestSentinelData);
                            await emitCurrentVaultSlice();
                        } catch {
                            // Silencioso
                        }
                    }, delayMs);
                },
                handleSubErr
            );
        }).catch((err) => {
            console.warn('⚠️ Fallback a suscripción directa en attendance:', err);
            if (!isDisposed) {
                unsubFallback = startDirectFirebaseSubscription();
            }
        });

        return () => {
            isDisposed = true;
            if (sentinelRefreshTimer) clearTimeout(sentinelRefreshTimer);
            if (unsubLiveNew) unsubLiveNew();
            if (unsubLiveUpdated) unsubLiveUpdated();
            if (unsubLiveSynced) unsubLiveSynced();
            if (unsubSentinel) unsubSentinel();
            if (unsubFallback) unsubFallback();
        };
    }

    // ── MODO DIRECTO FIREBASE (Rango > 60 días o dispositivos móviles) ──
    return startDirectFirebaseSubscription();
};


// ─────────────────────────────────────────────
// Convierte "6/2/2026" → objeto Date (Memoizado O(1) para reportes masivos)
// ─────────────────────────────────────────────
const _spanishDateCache = new Map();

export const parseSpanishDate = (dateStr) => {
    if (!dateStr) return null;
    if (dateStr instanceof Date) return dateStr;
    if (typeof dateStr.toDate === 'function') return dateStr.toDate();

    const str = String(dateStr).trim();
    if (_spanishDateCache.has(str)) {
        return _spanishDateCache.get(str);
    }

    let result = null;

    // Probar formato ISO YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        const parts = str.split('T')[0].split('-');
        const year = parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10) - 1;
        const day = parseInt(parts[2], 10);
        const d = new Date(year, month, day);
        result = isNaN(d.getTime()) ? null : d;
    } else {
        // Probar formato DD/MM/YYYY o DD-MM-YYYY
        const parts = str.split(/[/-]/);
        if (parts.length === 3) {
            let day, month, year;
            if (parts[0].length === 4) {
                // YYYY/MM/DD
                year = parseInt(parts[0], 10);
                month = parseInt(parts[1], 10) - 1;
                day = parseInt(parts[2], 10);
            } else {
                // DD/MM/YYYY o DD-MM-YYYY
                day = parseInt(parts[0], 10);
                month = parseInt(parts[1], 10) - 1;
                year = parseInt(parts[2], 10);
            }

            const d = new Date(year, month, day);
            result = isNaN(d.getTime()) ? null : d;
        } else {
            // Fallback final
            const parsed = new Date(str);
            result = isNaN(parsed.getTime()) ? null : parsed;
        }
    }

    if (_spanishDateCache.size > 4000) _spanishDateCache.clear();
    _spanishDateCache.set(str, result);
    return result;
};

// ─────────────────────────────────────────────
// Trae los registros de asistencia (todos, o solo el rango indicado
// { startISO, endISO } filtrado en servidor con margen de seguridad),
// usando la bóveda incremental oculta de 60 días cuando aplica.
// ─────────────────────────────────────────────
export const getAllAttendanceLogs = async (range = null) => {
    const { fromMs, toMs } = buildRangeBounds(range?.startISO || null, range?.endISO || null, 2, 2);

    if (fromMs !== null && isRangeWithinVaultWindow(fromMs)) {
        try {
            const vaultLogs = await getLogsFromVault(COLLECTION, fromMs, toMs, true);
            if (isVaultCollectionReady(COLLECTION)) {
                return vaultLogs;
            }
        } catch (vaultErr) {
            console.warn('⚠️ Fallback de bóveda local en attendance:', vaultErr);
        }
    }

    const snapshot = await getDocsInTimestampRange(COLLECTION, range || {});

    const allData = snapshot.docs.map(d => {
        const data = d.data();
        let ms = getMillisFromDateTime(data.fecha, data.hora);
        if (ms === 0) ms = getMillis(data.timestamp);
        return { id: d.id, ...data, _computedTime: ms };
    });

    // Ordenar por fecha/hora DESC pre-calculado en O(N)
    allData.sort((a, b) => b._computedTime - a._computedTime);

    return allData;
};

// ─────────────────────────────────────────────
// Elimina un único registro de asistencia (caneca individual O(1) en todos los PCs)
// ─────────────────────────────────────────────
export const deleteAttendanceLog = async (id) => {
    markDocIdDeletedByAdmin(id);
    await deleteDoc(doc(db, COLLECTION, id));

    let hadVisitaMirror = false;
    try {
        const visitaRef = doc(db, 'visitas', id);
        const visitaSnap = await getDoc(visitaRef);
        if (visitaSnap.exists()) {
            hadVisitaMirror = true;
            await deleteDoc(visitaRef);
        }
    } catch {
        // Silencioso si no existe visita espejo
    }

    await markDocIdsDeletedInCloud([id]).catch(() => {});
    // Eliminar localmente en ambos contenedores sin disparar full resync (_vSyncToken) en otros PCs;
    // en su lugar propagamos un evento O(1) de caneca vía `_vRecentEdits` (`op: 'del'`).
    await deleteVaultRecords(COLLECTION, [id], false);
    await deleteVaultRecords('visitas', [id], false);

    await notifyVaultMutationInCloud(COLLECTION, id, 'delete_record', 'del');
    if (hadVisitaMirror) {
        await notifyVaultMutationInCloud('visitas', id, 'delete_record', 'del');
    }
};

// Helper interno para ejecutar borrados en lotes seguros (máx 400 ops por writeBatch, límite Firestore = 500)
const executeBatchDeletes = async (refsToDelete) => {
    const CHUNK_SIZE = 400;
    for (let i = 0; i < refsToDelete.length; i += CHUNK_SIZE) {
        const chunk = refsToDelete.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        chunk.forEach(ref => batch.delete(ref));
        await batch.commit();
    }
};

// ─────────────────────────────────────────────
// Elimina en lote todos los registros dentro
// del rango [startDate, endDate] (strings YYYY-MM-DD)
// Devuelve la cantidad de registros borrados.
// ─────────────────────────────────────────────
export const bulkDeleteByDateRange = async (startDate, endDate) => {
    const snapshot = await getDocsInTimestampRange(COLLECTION, {
        startISO: startDate || null,
        endISO: endDate || null,
        bufferBeforeDays: 7,
        bufferAfterDays: 7
    });

    const parseISOToLocalStart = (isoStr) => {
        if (!isoStr) return null;
        const [y, m, d] = isoStr.split('-').map(Number);
        return new Date(y, m - 1, d, 0, 0, 0, 0);
    };
    const parseISOToLocalEnd = (isoStr) => {
        if (!isoStr) return null;
        const [y, m, d] = isoStr.split('-').map(Number);
        return new Date(y, m - 1, d, 23, 59, 59, 999);
    };

    const start = parseISOToLocalStart(startDate);
    const end = parseISOToLocalEnd(endDate);

    const toDelete = snapshot.docs.filter(d => {
        const data = d.data();
        let logDate = null;

        if (data.fecha) {
            logDate = parseSpanishDate(data.fecha);
        } else if (data.timestamp) {
            logDate = typeof data.timestamp.toDate === 'function'
                ? data.timestamp.toDate()
                : (data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp));
        }

        if (!logDate) return false;
        return logDate >= start && logDate <= end;
    });

    // También eliminar visitas correspondientes en la colección 'visitas' para mantener paridad en la nube
    const visitasSnap = await getDocsInTimestampRange('visitas', {
        startISO: startDate || null,
        endISO: endDate || null,
        bufferBeforeDays: 7,
        bufferAfterDays: 7
    }).catch(() => ({ docs: [] }));

    const visitasToDelete = (visitasSnap.docs || []).filter(d => {
        const data = d.data();
        let logDate = null;
        if (data.fecha) {
            logDate = parseSpanishDate(data.fecha);
        } else if (data.timestamp) {
            logDate = typeof data.timestamp.toDate === 'function'
                ? data.timestamp.toDate()
                : (data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp));
        }
        if (!logDate) return false;
        return logDate >= start && logDate <= end;
    });

    if (toDelete.length === 0 && visitasToDelete.length === 0) return 0;

    const deletedIds = toDelete.map(docSnap => docSnap.id);
    const deletedVisitIds = visitasToDelete.map(docSnap => docSnap.id);
    const allDeletedIds = Array.from(new Set([...deletedIds, ...deletedVisitIds]));

    if (toDelete.length > 0) {
        await executeBatchDeletes(toDelete.map(docSnap => docSnap.ref));
    }
    if (visitasToDelete.length > 0) {
        await executeBatchDeletes(visitasToDelete.map(docSnap => docSnap.ref));
    }

    markDocIdsDeletedInCloud(allDeletedIds).catch(() => {});
    if (allDeletedIds.length > 150 && start && end) {
        markDeletedRangeInCloud(start.getTime(), end.getTime()).catch(() => {});
    }
    if (deletedIds.length > 0) {
        await deleteVaultRecords(COLLECTION, deletedIds, true, allDeletedIds.length > 0 ? [COLLECTION, 'visitas'] : [COLLECTION]);
    }
    if (allDeletedIds.length > 0) {
        await deleteVaultRecords('visitas', allDeletedIds, deletedIds.length === 0, ['visitas']);
    }

    return toDelete.length || visitasToDelete.length;
};


// ─────────────────────────────────────────────
// Elimina en lote todos los registros de INCIDENTES dentro
// del rango [startDate, endDate] (strings YYYY-MM-DD)
// Devuelve la cantidad de registros borrados.
// ─────────────────────────────────────────────
export const bulkDeleteIncidentsByDateRange = async (startDate, endDate) => {
    const snapshot = await getDocsInTimestampRange('incidents', {
        startISO: startDate || null,
        endISO: endDate || null,
        bufferBeforeDays: 7,
        bufferAfterDays: 7
    });

    const parseISOToLocalStart = (isoStr) => {
        if (!isoStr) return null;
        const [y, m, d] = isoStr.split('-').map(Number);
        return new Date(y, m - 1, d, 0, 0, 0, 0);
    };
    const parseISOToLocalEnd = (isoStr) => {
        if (!isoStr) return null;
        const [y, m, d] = isoStr.split('-').map(Number);
        return new Date(y, m - 1, d, 23, 59, 59, 999);
    };

    const start = parseISOToLocalStart(startDate);
    const end = parseISOToLocalEnd(endDate);

    const toDelete = snapshot.docs.filter(d => {
        const data = d.data();
        let logDate = null;

        if (data.fecha) {
            logDate = parseSpanishDate(data.fecha);
        } else if (data.timestamp) {
            logDate = typeof data.timestamp.toDate === 'function'
                ? data.timestamp.toDate()
                : (data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp));
        }

        if (!logDate) return false;
        return logDate >= start && logDate <= end;
    });

    if (toDelete.length === 0) return 0;

    await executeBatchDeletes(toDelete.map(docSnap => docSnap.ref));
    await deleteVaultRecords('incidents', toDelete.map(docSnap => docSnap.id));

    return toDelete.length;
};

// ─────────────────────────────────────────────
// Trae los registros de INCIDENTES / NOVEDADES (todos, o el rango { startISO, endISO }),
// usando el contenedor cifrado de 60 días cuando aplica, ordenados por fecha/hora DESC.
// ─────────────────────────────────────────────
export const getAllIncidentLogs = async (range = null) => {
    const { fromMs, toMs } = buildRangeBounds(range?.startISO || null, range?.endISO || null, 2, 2);

    if (fromMs !== null && isRangeWithinVaultWindow(fromMs)) {
        try {
            const vaultLogs = await getLogsFromVault('incidents', fromMs, toMs, true);
            if (isVaultCollectionReady('incidents')) {
                return vaultLogs;
            }
        } catch (vaultErr) {
            console.warn('⚠️ Fallback de bóveda local en incidents:', vaultErr);
        }
    }

    const snapshot = await getDocsInTimestampRange('incidents', range || {});
    const allData = snapshot.docs.map(d => {
        const data = d.data();
        let ms = getMillisFromDateTime(data.fecha, data.hora);
        if (ms === 0) ms = getMillis(data.timestamp);
        return { id: d.id, ...data, _computedTime: ms };
    });

    allData.sort((a, b) => b._computedTime - a._computedTime);

    return allData;
};

// ─────────────────────────────────────────────
// Trae los registros de VISITAS (todos, o solo el rango { startISO, endISO }
// filtrado en servidor con margen de seguridad), usando la bóveda incremental
// oculta de 60 días cuando aplica, ordenados por fecha/hora DESC.
// ─────────────────────────────────────────────
export const getAllVisitLogs = async (range = null) => {
    const { fromMs, toMs } = buildRangeBounds(range?.startISO || null, range?.endISO || null, 2, 2);

    if (fromMs !== null && isRangeWithinVaultWindow(fromMs)) {
        try {
            const vaultLogs = await getLogsFromVault('visitas', fromMs, toMs, true);
            if (isVaultCollectionReady('visitas')) {
                return vaultLogs;
            }
        } catch (vaultErr) {
            console.warn('⚠️ Fallback de bóveda local en visitas:', vaultErr);
        }
    }

    const snapshot = await getDocsInTimestampRange('visitas', range || {});
    const allData = snapshot.docs.map(d => {
        const data = d.data();
        let ms = getMillisFromDateTime(data.fecha, data.hora);
        if (ms === 0) ms = getMillis(data.timestamp);
        return { id: d.id, ...data, _computedTime: ms };
    });

    allData.sort((a, b) => b._computedTime - a._computedTime);

    return allData;
};

// ─────────────────────────────────────────────
// Elimina en lote todos los registros de VISITAS dentro
// del rango [startDate, endDate] (strings YYYY-MM-DD)
// Devuelve la cantidad de registros borrados.
// ─────────────────────────────────────────────
export const bulkDeleteVisitasByDateRange = async (startDate, endDate) => {
    const snapshot = await getDocsInTimestampRange('visitas', {
        startISO: startDate || null,
        endISO: endDate || null,
        bufferBeforeDays: 7,
        bufferAfterDays: 7
    });

    const parseISOToLocalStart = (isoStr) => {
        if (!isoStr) return null;
        const [y, m, d] = isoStr.split('-').map(Number);
        return new Date(y, m - 1, d, 0, 0, 0, 0);
    };
    const parseISOToLocalEnd = (isoStr) => {
        if (!isoStr) return null;
        const [y, m, d] = isoStr.split('-').map(Number);
        return new Date(y, m - 1, d, 23, 59, 59, 999);
    };

    const start = parseISOToLocalStart(startDate);
    const end = parseISOToLocalEnd(endDate);

    const toDelete = snapshot.docs.filter(d => {
        const data = d.data();
        let logDate = null;

        if (data.fecha) {
            logDate = parseSpanishDate(data.fecha);
        } else if (data.timestamp) {
            logDate = typeof data.timestamp.toDate === 'function'
                ? data.timestamp.toDate()
                : (data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp));
        }

        if (!logDate) return false;
        return logDate >= start && logDate <= end;
    });

    if (toDelete.length === 0) return 0;

    const refs = [];
    const deletedIds = [];
    toDelete.forEach(docSnap => {
        refs.push(docSnap.ref);
        deletedIds.push(docSnap.id);
        // Eliminar también el registro espejo en 'attendance' para evitar huérfanos
        refs.push(doc(db, 'attendance', docSnap.id));
    });
    await executeBatchDeletes(refs);
    await deleteVaultRecords('visitas', deletedIds, true, ['visitas', COLLECTION]);
    await deleteVaultRecords(COLLECTION, deletedIds, false);

    return toDelete.length;
};

// ─────────────────────────────────────────────
// Actualiza la hora de un registro de asistencia (y visita si aplica)
// Preserva la hora original y registra la trazabilidad administrativa
// ─────────────────────────────────────────────
export const updateAttendanceTime = async ({ id, newTime, reason = '', adminEmail = 'admin', originalTime = null, log = null }) => {
    const docRef = doc(db, COLLECTION, id);
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
        throw new Error('El registro no existe en la base de datos.');
    }
    const currentData = snap.data();
    
    // Determinar la fecha para calcular timestamp y recordMs
    const fecha = currentData.fecha || log?.fecha;
    const computedMs = getMillisFromDateTime(fecha, newTime);
    if (!computedMs || computedMs <= 0) {
        throw new Error('Fecha u hora inválida para actualizar el registro.');
    }

    // Preservar la hora original: si ya tenía horaOriginal previa, mantenerla intacta
    const prevOriginal = currentData.horaOriginal || originalTime || currentData.hora || log?.hora;
    const localUpdatedTs = Timestamp.now();

    const updatePayload = {
        hora: newTime,
        horaOriginal: prevOriginal,
        isHoraEditada: true,
        horaEditadaAt: new Date().toISOString(),
        horaEditadaBy: adminEmail || 'admin',
        recordMs: computedMs,
        timestamp: new Date(computedMs),
        updatedAt: serverTimestamp(),
        adminEditedAt: serverTimestamp()
    };

    if (reason && reason.trim()) {
        updatePayload.motivoEdicionHora = reason.trim();
    }

    await setDoc(docRef, updatePayload, { merge: true });
    const vaultPayload = { ...updatePayload, updatedAt: localUpdatedTs, adminEditedAt: localUpdatedTs };
    await upsertVaultRecord(COLLECTION, id, { ...currentData, ...vaultPayload }, true);
    await notifyVaultMutationInCloud(COLLECTION, id, 'edit_time');

    // Si es modo visita, sincronizar también en la colección 'visitas' preservando el tipo original de visita
    const isVisita = currentData.tipo === 'En Cliente' || currentData.tipo === 'En Tránsito' || currentData.mode === 'visita' || log?.tipo === 'En Cliente' || log?.tipo === 'En Tránsito' || log?.mode === 'visita';
    if (isVisita) {
        try {
            const visitaRef = doc(db, 'visitas', id);
            const visitaSnap = await getDoc(visitaRef);
            const visitaTipo = currentData.tipo === 'En Cliente'
                ? 'Llegada Cliente'
                : (currentData.tipo === 'En Tránsito' ? 'Salida Cliente' : currentData.tipo);

            if (visitaSnap.exists()) {
                await setDoc(visitaRef, updatePayload, { merge: true });
                await upsertVaultRecord('visitas', id, { ...visitaSnap.data(), ...vaultPayload }, true);
                await notifyVaultMutationInCloud('visitas', id, 'edit_time');
            } else if (currentData.usuario && fecha) {
                const fullVisitaDoc = {
                    ...currentData,
                    ...updatePayload,
                    tipo: visitaTipo || 'Llegada Cliente',
                    mode: 'visita'
                };
                await setDoc(visitaRef, fullVisitaDoc, { merge: true });
                await upsertVaultRecord('visitas', id, { ...fullVisitaDoc, updatedAt: localUpdatedTs }, true);
                await notifyVaultMutationInCloud('visitas', id, 'edit_time');
            }
        } catch (err) {
            console.warn('No se pudo actualizar registro espejo en visitas:', err);
        }
    }

    return vaultPayload;
};

// ─────────────────────────────────────────────
// Refresco ligero bajo demanda (botón "Refrescar página" en /datos):
// NO descarga toda la base de datos ni los 60 días; revisa únicamente las últimas 48h
// (o el extremo reciente del período visible) y repara fotos de visita ya subidas en 'visitas'.
// ─────────────────────────────────────────────
export const refreshRecentAttendance = async (days = 3, periodOffset = 0, existingLogs = []) => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const now = new Date();
    const endDate = new Date(now);
    endDate.setDate(endDate.getDate() - (periodOffset * days));
    endDate.setHours(23, 59, 59, 999);
    const startDate = new Date(now);
    startDate.setDate(startDate.getDate() - ((periodOffset + 1) * days));
    startDate.setHours(0, 0, 0, 0);

    const startMs = startDate.getTime();
    const endMs = endDate.getTime();

    let updatedLogs = null;

    if (isRangeWithinVaultWindow(startMs)) {
        updatedLogs = await refreshRecentVaultWindow(COLLECTION, startMs, endMs, 48);
    }

    if (!updatedLogs) {
        // Fallback ligero sin descargar el mes completo: solo las últimas 48h del rango visible
        const recentStartMs = Math.max(startMs, Math.min(endMs, Date.now()) - 48 * 60 * 60 * 1000);
        const qRecent = query(
            collection(db, COLLECTION),
            where('timestamp', '>=', Timestamp.fromMillis(recentStartMs - DAY_MS)),
            where('timestamp', '<=', Timestamp.fromMillis(endMs + DAY_MS))
        );
        const snap = await getDocs(qRecent);
        const mergedMap = new Map();
        (existingLogs || []).forEach(item => {
            if (!item || !item.id) return;
            // Excluir registros dentro de la ventana recién consultada para que borrados remotos se purguen al refrescar
            const t = item._computedTime || getMillisFromDateTime(item.fecha, item.hora) || getMillis(item.timestamp);
            if (t < recentStartMs || t > endMs) {
                mergedMap.set(item.id, item);
            }
        });
        snap.docs.forEach(docSnap => {
            const data = docSnap.data();
            let time = getMillisFromDateTime(data.fecha, data.hora);
            if (time === 0) time = getMillis(data.timestamp);
            if (time >= startMs && time <= endMs) {
                mergedMap.set(docSnap.id, {
                    id: docSnap.id,
                    _docSnap: docSnap,
                    ...data,
                    _computedTime: time
                });
            }
        });
        updatedLogs = Array.from(mergedMap.values()).sort((a, b) => (b._computedTime || 0) - (a._computedTime || 0));
    }

    // Auto-reparación ultraliviana: si hay visitas en pantalla con photoPending sin fotoURL,
    // comprobar si la foto ya fue vinculada en la colección 'visitas' y sincronizarla a 'attendance'.
    const pendingVisits = updatedLogs
        .filter(r => r && r.id && !r.fotoURL && r.photoPending && (r.tipo === 'En Cliente' || r.tipo === 'En Tránsito'))
        .slice(0, 10);

    if (pendingVisits.length > 0) {
        await Promise.allSettled(pendingVisits.map(async (rec) => {
            try {
                const vSnap = await getDoc(doc(db, 'visitas', rec.id));
                if (!vSnap.exists()) return;
                const vData = vSnap.data();
                const recoveredUrl = vData.fotoURL || vData.imageUrl || vData.foto_url || null;
                if (!recoveredUrl) return;

                const repairPayload = {
                    fotoURL: recoveredUrl,
                    photoPending: false,
                    updatedAt: serverTimestamp()
                };
                await setDoc(doc(db, COLLECTION, rec.id), repairPayload, { merge: true }).catch(() => {});
                rec.fotoURL = recoveredUrl;
                rec.photoPending = false;
                await upsertVaultRecord(COLLECTION, rec.id, { ...rec, fotoURL: recoveredUrl, photoPending: false }, true);
                notifyVaultMutationInCloud(COLLECTION, rec.id, 'repair_photo').catch(() => {});
            } catch {
                // Silencioso
            }
        }));
    }

    return updatedLogs;
};
