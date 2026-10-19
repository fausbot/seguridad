// src/services/attendanceService.js
// Toda la lógica de Firestore relacionada con registros de asistencia.
// Admin.jsx (y cualquier otro componente) debe importar desde aquí.

import { db } from '../firebaseConfig';
import {
    collection,
    getDocs,
    deleteDoc,
    doc,
    writeBatch,
    onSnapshot,
    query,
    orderBy,
    limit,
    startAfter,
    where,
    Timestamp
} from 'firebase/firestore';
import { getMillisFromDateTime } from '../utils/timezone';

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


// ─────────────────────────────────────────────
// Escucha en TIEMPO REAL registros según ventana móvil de días (3d, 7d, 15d, 30d)
// Consulta directa a la colección y filtrado en memoria por fecha/timestamp (Opción 1):
// - Inmune a errores de índices compuestos en Firestore.
// - Cero omisión de registros: contempla Timestamps, Dates, milisegundos y fecha/hora string.
// - Ordenamiento descendente estricto (más reciente primero).
// ─────────────────────────────────────────────
export const subscribeToAttendanceByDays = (callback, days = 3) => {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);
    cutoffDate.setHours(0, 0, 0, 0);
    const cutoffMs = cutoffDate.getTime();

    const q = query(collection(db, COLLECTION));

    return onSnapshot(q, (snapshot) => {
        const inRangeData = [];

        snapshot.docs.forEach(docSnap => {
            const data = docSnap.data();

            // Resolver tiempo exacto con todas las fuentes posibles:
            // 1) fecha + hora string (fuente principal de verdad)
            // 2) timestamp nativo Firestore, Date, string o milisegundos numéricos
            let time = getMillisFromDateTime(data.fecha, data.hora);
            if (time === 0) time = getMillis(data.timestamp);

            // Filtrar dentro de la ventana móvil continua solicitada
            if (time >= cutoffMs) {
                inRangeData.push({
                    id: docSnap.id,
                    _docSnap: docSnap,
                    ...data,
                    _computedTime: time
                });
            }
        });

        // Ordenamiento descendente garantizado (más reciente arriba)
        inRangeData.sort((a, b) => b._computedTime - a._computedTime);

        callback(inRangeData);
    }, (error) => {
        console.error("Error en suscripción de asistencia por días (Opción 1):", error);
    });
};

// ─────────────────────────────────────────────
// Escucha en TIEMPO REAL los registros más recientes (Página 1, por defecto 100)
// Optimizado para no descargar toda la base de datos a memoria
// ─────────────────────────────────────────────
export const subscribeToRecentAttendanceLogs = (callback, pageSize = 100) => {
    const q = query(
        collection(db, COLLECTION),
        orderBy('timestamp', 'desc'),
        limit(pageSize)
    );

    return onSnapshot(q, (snapshot) => {
        const allData = snapshot.docs.map(d => ({
            id: d.id,
            _docSnap: d,
            ...d.data()
        }));

        allData.sort((a, b) => {
            let timeA = getMillisFromDateTime(a.fecha, a.hora);
            let timeB = getMillisFromDateTime(b.fecha, b.hora);
            if (timeA === 0) timeA = getMillis(a.timestamp);
            if (timeB === 0) timeB = getMillis(b.timestamp);
            if (timeA !== timeB) return timeB - timeA;
            return 0;
        });

        const lastDocSnap = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
        callback(allData, lastDocSnap, snapshot.docs.length === pageSize);
    }, (error) => {
        console.error("Error en suscripción de asistencia reciente:", error);
    });
};

// ─────────────────────────────────────────────
// Obtiene una página de registros bajo demanda usando cursores startAfter
// Permite paginar miles de registros sin sobrecargar la red ni la memoria
// ─────────────────────────────────────────────
export const getAttendanceLogsPage = async ({ lastDocSnapshot = null, pageSize = 100, userEmail = null } = {}) => {
    try {
        let constraints = [];
        if (userEmail) {
            constraints.push(where('usuario', '==', userEmail.toLowerCase().trim()));
        }
        constraints.push(orderBy('timestamp', 'desc'));
        if (lastDocSnapshot) {
            constraints.push(startAfter(lastDocSnapshot));
        }
        constraints.push(limit(pageSize));

        const q = query(collection(db, COLLECTION), ...constraints);
        const snapshot = await getDocs(q);
        const allData = snapshot.docs.map(d => ({
            id: d.id,
            _docSnap: d,
            ...d.data()
        }));

        allData.sort((a, b) => {
            let timeA = getMillisFromDateTime(a.fecha, a.hora);
            let timeB = getMillisFromDateTime(b.fecha, b.hora);
            if (timeA === 0) timeA = getMillis(a.timestamp);
            if (timeB === 0) timeB = getMillis(b.timestamp);
            if (timeA !== timeB) return timeB - timeA;
            return 0;
        });

        const newLastDoc = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
        return {
            data: allData,
            lastDocSnapshot: newLastDoc,
            hasMore: snapshot.docs.length === pageSize
        };
    } catch (err) {
        if (userEmail && err?.code === 'failed-precondition') {
            console.warn("⚠️ Consulta con usuario + timestamp requiere índice compuesto, usando fallback defensivo:", err.message);
            const qFallback = query(
                collection(db, COLLECTION),
                where('usuario', '==', userEmail.toLowerCase().trim()),
                limit(pageSize * 2)
            );
            const snapshot = await getDocs(qFallback);
            const allData = snapshot.docs.map(d => ({
                id: d.id,
                _docSnap: d,
                ...d.data()
            }));
            allData.sort((a, b) => {
                let timeA = getMillisFromDateTime(a.fecha, a.hora);
                let timeB = getMillisFromDateTime(b.fecha, b.hora);
                if (timeA === 0) timeA = getMillis(a.timestamp);
                if (timeB === 0) timeB = getMillis(b.timestamp);
                if (timeA !== timeB) return timeB - timeA;
                return 0;
            });
            return {
                data: allData.slice(0, pageSize),
                lastDocSnapshot: null,
                hasMore: allData.length > pageSize
            };
        }
        throw err;
    }
};

// ─────────────────────────────────────────────
// Escucha cambios en TIEMPO REAL de la colección attendance (compatibilidad histórica)
// ─────────────────────────────────────────────
export const subscribeToAttendanceLogs = (callback) => {
    // Redirige a subscribeToRecentAttendanceLogs con 200 registros para evitar colapso de memoria
    return subscribeToRecentAttendanceLogs(callback, 200);
};

// ─────────────────────────────────────────────
// Convierte "6/2/2026" → objeto Date
// ─────────────────────────────────────────────
export const parseSpanishDate = (dateStr) => {
    if (!dateStr) return null;
    if (dateStr instanceof Date) return dateStr;
    if (typeof dateStr.toDate === 'function') return dateStr.toDate();

    const str = String(dateStr).trim();

    // Probar formato ISO YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        const parts = str.split('T')[0].split('-');
        const year = parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10) - 1;
        const day = parseInt(parts[2], 10);
        const d = new Date(year, month, day);
        return isNaN(d.getTime()) ? null : d;
    }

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
        return isNaN(d.getTime()) ? null : d;
    }

    // Fallback final
    const parsed = new Date(str);
    return isNaN(parsed.getTime()) ? null : parsed;
};

// ─────────────────────────────────────────────
// Trae TODOS los registros de asistencia,
// los ordena en cliente (timestamp > fecha/hora string)
// y devuelve el array completo ya ordenado.
// ─────────────────────────────────────────────
export const getAllAttendanceLogs = async () => {
    const snapshot = await getDocs(collection(db, COLLECTION));

    const allData = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    // Ordenar por fecha/hora DESC (más reciente primero)
    allData.sort((a, b) => {
        // 1. Usar fecha + hora como fuente principal de verdad
        let timeA = getMillisFromDateTime(a.fecha, a.hora);
        let timeB = getMillisFromDateTime(b.fecha, b.hora);

        // Fallback inmediato al timestamp nativo de Firestore si falla el parseo
        if (timeA === 0) timeA = getMillis(a.timestamp);
        if (timeB === 0) timeB = getMillis(b.timestamp);

        if (timeA !== timeB) return timeB - timeA;
        return 0;
    });

    return allData;
};

// ─────────────────────────────────────────────
// Pagina un array ya ordenado en cliente.
// Devuelve { data, hasMore }
// ─────────────────────────────────────────────
export const paginateLogs = (allLogs, pageNumber, pageSize = 100) => {
    const startIndex = (pageNumber - 1) * pageSize;
    const endIndex = startIndex + pageSize;
    return {
        data: allLogs.slice(startIndex, endIndex),
        hasMore: endIndex < allLogs.length
    };
};

// ─────────────────────────────────────────────
// Elimina un único registro de asistencia
// ─────────────────────────────────────────────
export const deleteAttendanceLog = async (id) => {
    await deleteDoc(doc(db, COLLECTION, id));
};

// ─────────────────────────────────────────────
// Elimina en lote todos los registros dentro
// del rango [startDate, endDate] (strings YYYY-MM-DD)
// Devuelve la cantidad de registros borrados.
// ─────────────────────────────────────────────
export const bulkDeleteByDateRange = async (startDate, endDate) => {
    const snapshot = await getDocs(collection(db, COLLECTION));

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

    const batch = writeBatch(db);
    toDelete.forEach(docSnap => batch.delete(docSnap.ref));
    await batch.commit();

    return toDelete.length;
};

// ─────────────────────────────────────────────
// Filtra un array de logs por rango de fechas
// (útil para el export CSV sin ir a Firestore otra vez)
// ─────────────────────────────────────────────
export const filterLogsByDateRange = (logs, startDate, endDate) => {
    const parseISOToLocal = (isoStr) => {
        if (!isoStr) return null;
        const [y, m, d] = isoStr.split('-').map(Number);
        return new Date(y, m - 1, d);
    };

    const start = startDate ? parseISOToLocal(startDate) : null;
    const end = endDate ? parseISOToLocal(endDate) : null;

    return logs.filter(log => {
        const logDate = parseSpanishDate(log.fecha);
        if (!logDate) return false;

        if (start && logDate < start) return false;
        if (end && logDate > end) return false;
        return true;
    });
};

// ─────────────────────────────────────────────
// Elimina en lote todos los registros de INCIDENTES dentro
// del rango [startDate, endDate] (strings YYYY-MM-DD)
// Devuelve la cantidad de registros borrados.
// ─────────────────────────────────────────────
export const bulkDeleteIncidentsByDateRange = async (startDate, endDate) => {
    const snapshot = await getDocs(collection(db, 'incidents'));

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

    const batch = writeBatch(db);
    toDelete.forEach(docSnap => batch.delete(docSnap.ref));
    await batch.commit();

    return toDelete.length;
};

// ─────────────────────────────────────────────
// Trae TODOS los registros de VISITAS,
// ordenados por fecha/hora DESC.
// ─────────────────────────────────────────────
export const getAllVisitLogs = async () => {
    const snapshot = await getDocs(collection(db, 'visitas'));
    const allData = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    allData.sort((a, b) => {
        const timeA = getMillisFromDateTime(a.fecha, a.hora);
        const timeB = getMillisFromDateTime(b.fecha, b.hora);
        if (timeA !== timeB) return timeB - timeA;
        return 0;
    });

    return allData;
};

// ─────────────────────────────────────────────
// Elimina en lote todos los registros de VISITAS dentro
// del rango [startDate, endDate] (strings YYYY-MM-DD)
// Devuelve la cantidad de registros borrados.
// ─────────────────────────────────────────────
export const bulkDeleteVisitasByDateRange = async (startDate, endDate) => {
    const snapshot = await getDocs(collection(db, 'visitas'));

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

    const batch = writeBatch(db);
    toDelete.forEach(docSnap => {
        batch.delete(docSnap.ref);
        // Eliminar también el registro espejo en 'attendance' para evitar huérfanos
        batch.delete(doc(db, 'attendance', docSnap.id));
    });
    await batch.commit();

    return toDelete.length;
};
