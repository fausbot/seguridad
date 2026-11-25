// src/utils/storagePathHelpers.js
// Helpers puros de normalización de correos, fechas y parseo de rutas en Firebase Storage.
// Independientes de Firebase SDK y DOM para permitir validación directa en Node (--test).

import { getMillisFromDateTime } from './timezone.js';

export const normalizeEmailKey = (email) =>
    String(email || '').trim().toLowerCase().replace(/[@._]/g, '-');

export const normalizeDateKey = (fecha) => {
    if (!fecha) return '';
    const str = String(fecha).trim();
    const parts = str.split(/[/-]/);
    if (parts.length !== 3) return '';
    let y, m, d;
    if (parts[0].length === 4) {
        [y, m, d] = parts;
    } else {
        [d, m, y] = parts;
    }
    const yNum = parseInt(y, 10);
    const mNum = parseInt(m, 10);
    const dNum = parseInt(d, 10);
    if (isNaN(yNum) || isNaN(mNum) || isNaN(dNum)) return '';
    return `${yNum}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
};

export const formatDateNoPad = (fecha) => {
    const iso = normalizeDateKey(fecha);
    if (!iso) return String(fecha || '').trim();
    const [y, m, d] = iso.split('-');
    return `${parseInt(d, 10)}/${parseInt(m, 10)}/${y}`;
};

/**
 * Parsea un nombre de archivo de Storage como:
 *   "Entrada_stiwarrodriguez_tkc-com_24-11-2026_13-40-40.jpg"
 *   "Visita_ana_maria_tkc-com_5-11-2026_07-49-10.jpg"
 */
export const parseStoragePhotoFileName = (fileName) => {
    if (!fileName || !fileName.toLowerCase().endsWith('.jpg')) return null;
    const base = fileName.slice(0, -4);
    const match = base.match(/^(Entrada|Salida|Visita|asistencia)_(.+)_(\d{1,2}-\d{1,2}-\d{4})_(\d{1,2}-\d{2}(?:-\d{2})?)$/i);
    if (!match) return null;

    const rawPrefix = match[1];
    const safeEmailStorage = match[2]; // ej: stiwarrodriguez_tkc-com o ana_maria_tkc-com
    const safeDate = match[3];         // ej: 24-11-2026 o 5-11-2026
    const safeTime = match[4];         // ej: 13-40-40

    const emailKey = normalizeEmailKey(safeEmailStorage);
    // ID histórico usado por Dashboard/SyncManager (solo @ y . pasaron a -, conservando _ en correos con guión bajo)
    const lastUnderscoreIdx = safeEmailStorage.lastIndexOf('_');
    const safeEmailRawStyle = lastUnderscoreIdx > 0
        ? `${safeEmailStorage.slice(0, lastUnderscoreIdx)}-${safeEmailStorage.slice(lastUnderscoreIdx + 1)}`
        : safeEmailStorage;

    const deterministicDocId = `${safeEmailRawStyle.toLowerCase()}_${safeDate}_${safeTime}`;
    const docIdNormalized = `${emailKey}_${safeDate}_${safeTime}`;

    const fecha = formatDateNoPad(safeDate);
    const dateKey = normalizeDateKey(safeDate);
    const timeParts = safeTime.split('-');
    const hora = timeParts.length === 3
        ? `${timeParts[0].padStart(2, '0')}:${timeParts[1].padStart(2, '0')}:${timeParts[2].padStart(2, '0')}`
        : `${timeParts[0].padStart(2, '0')}:${timeParts[1].padStart(2, '0')}:00`;

    const recordMs = getMillisFromDateTime(fecha, hora);
    const normPrefix = rawPrefix.charAt(0).toUpperCase() + rawPrefix.slice(1).toLowerCase();

    return {
        prefix: normPrefix, // 'Entrada' | 'Salida' | 'Visita' | 'Asistencia'
        emailKey,
        safeEmailDoc: emailKey,
        safeDate,
        safeTime,
        fecha,
        dateKey,
        hora,
        recordMs,
        deterministicDocId,
        docIdNormalized
    };
};

