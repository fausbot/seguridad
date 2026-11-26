import { openDB } from 'idb';

const DB_NAME = 'ControlAsistencia_OfflineDB';
const STORE_NAME = 'pendingAttendance';
const DB_VERSION = 1;

// Registro en memoria de los IDs cuya Fase 2 está subiendo activamente en la pestaña actual.
// Si el usuario cierra la app antes de que termine la subida, la memoria RAM se limpia pero el
// registro permanece en IndexedDB para que SyncManager lo suba en orden FIFO al reabrir.
const activePhase2RecordIds = new Set();
export const markPhase2InFlight = (id) => { if (id !== undefined && id !== null) activePhase2RecordIds.add(id); };
export const unmarkPhase2InFlight = (id) => { if (id !== undefined && id !== null) activePhase2RecordIds.delete(id); };
export const isPhase2InFlight = (id) => activePhase2RecordIds.has(id);
export const hasPhase2InFlight = () => activePhase2RecordIds.size > 0;

let dbPromise = null;
let lastIdbInstance = null;

/**
 * Inicializa la base de datos IndexedDB reutilizando un singleton de conexión
 * para evitar fugas de handles SQLite/IDB en iOS y Android tras días de uso continuo.
 */
export const initDB = async () => {
    const currentIdb = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
    if (dbPromise && currentIdb === lastIdbInstance) {
        return dbPromise;
    }

    lastIdbInstance = currentIdb;
    dbPromise = openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
            }
        },
        blocked() {
            dbPromise = null;
        },
        blocking() {
            dbPromise = null;
        },
        terminated() {
            dbPromise = null;
        }
    }).catch((err) => {
        dbPromise = null;
        throw err;
    });

    return dbPromise;
};

const isClosedDbError = (err) => {
    const name = (err?.name || '').toLowerCase();
    const msg = (err?.message || '').toLowerCase();
    return (
        name === 'invalidstateerror' ||
        name === 'transactioninactiveerror' ||
        name === 'unknownerror' ||
        msg.includes('closing') ||
        msg.includes('closed') ||
        msg.includes('terminated') ||
        msg.includes('connection')
    );
};

/**
 * Ejecuta una operación sobre IndexedDB y, si iOS Safari cerró silenciosamente
 * el handle tras suspensión profunda, resetea el singleton y reintenta una vez.
 */
const withDB = async (operation) => {
    try {
        const db = await initDB();
        return await operation(db);
    } catch (err) {
        if (!isClosedDbError(err)) throw err;
        console.warn('⚠️ [IndexedDB] Conexión invalidada en suspensión. Reabriendo handle...');
        dbPromise = null;
        const db = await initDB();
        return await operation(db);
    }
};

/**
 * Guarda un registro de asistencia localmente
 * @param {Object} data Objeto con imagen, metadatos y configuración de guardado
 */
export const saveOfflineRecord = async (data) => {
    return withDB(async (db) => {
        const id = await db.add(STORE_NAME, {
            ...data,
            capturedAt: data.capturedAt || data.metadata?.capturedAt || new Date().toISOString(),
            status: 'pending'
        });
        console.log(`📦 Registro guardado offline con ID: ${id}`);
        return id;
    });
};

/**
 * Obtiene todos los registros pendientes de sincronización en estricto orden FIFO
 * (los más antiguos primero, garantizando que nunca suba una foto nueva antes que una vieja).
 * Los registros en cuarentena (quarantined: true) tras 20 fallos no recuperables se colocan
 * al final de la cola para permitir el flujo normal de fotos nuevas, pero NUNCA se eliminan.
 */
export const getPendingRecords = async () => {
    return withDB(async (db) => {
        const all = await db.getAll(STORE_NAME);
        return all.sort((a, b) => {
            const qA = a.quarantined ? 1 : 0;
            const qB = b.quarantined ? 1 : 0;
            if (qA !== qB) return qA - qB;
            return (a.id || 0) - (b.id || 0);
        });
    });
};

/**
 * Borra un registro de la base de datos local (después de sincronizar con éxito)
 * @param {number} id ID del registro en IndexedDB
 */
export const deleteOfflineRecord = async (id) => {
    unmarkPhase2InFlight(id);
    return withDB(async (db) => {
        await db.delete(STORE_NAME, id);
        console.log(`🗑️ Registro offline ${id} eliminado tras sincronización.`);
    });
};

/**
 * Cuenta cuántos registros hay pendientes
 */
export const getPendingCount = async () => {
    return withDB(async (db) => {
        const count = await db.count(STORE_NAME);
        return count;
    });
};

/**
 * Actualiza las coordenadas GPS de un registro pendiente (modo latencia/bolsillo)
 * @param {number} id ID del registro en IndexedDB
 * @param {number} latitude Nueva latitud
 * @param {number} longitude Nueva longitud
 */
export const updateOfflineRecordGPS = async (id, latitude, longitude, gpsStatus = 'recuperado_90s') => {
    try {
        await withDB(async (db) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const record = await store.get(id);

            if (record) {
                record.latitude = latitude;
                record.longitude = longitude;
                if (record.metadata) {
                    record.metadata.latitud = latitude;
                    record.metadata.longitud = longitude;
                    record.metadata.gpsStatus = gpsStatus;
                }
                await store.put(record);
                console.log(`📍 Registro offline ${id} actualizado con nuevas coordenadas: ${latitude}, ${longitude} (${gpsStatus})`);
            } else {
                console.warn(`⚠️ [IndexedDB] Registro offline con ID ${id} no encontrado para actualizar GPS.`);
            }
            await tx.done;
        });
    } catch (error) {
        console.error(`Error actualizando coordenadas para registro ${id}:`, error);
    }
};

/**
 * Actualiza campos de un registro pendiente en IndexedDB (ej: marcar como photoOnly si falló storage)
 * @param {number} id ID del registro en IndexedDB
 * @param {Object} updates Campos a actualizar
 */
export const updateOfflineRecord = async (id, updates) => {
    try {
        await withDB(async (db) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const record = await store.get(id);
            if (record) {
                Object.assign(record, updates);
                await store.put(record);
                console.log(`📦 Registro offline ${id} actualizado:`, Object.keys(updates));
            } else {
                console.warn(`⚠️ [IndexedDB] Registro offline con ID ${id} no encontrado para actualizar.`);
            }
            await tx.done;
        });
    } catch (error) {
        console.error(`Error actualizando registro offline ${id}:`, error);
    }
};

