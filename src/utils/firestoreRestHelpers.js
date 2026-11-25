// src/utils/firestoreRestHelpers.js
// Helpers puros para construir operaciones de escritura compatibles con Firestore REST API v1 (`documents:commit`).
// Independientes de Firebase SDK y DOM para permitir validación directa en Node (--test).

const isServerTimestampSentinel = (val) =>
    Boolean(val && typeof val === 'object' && val._methodName === 'serverTimestamp');

const isDeleteFieldSentinel = (val) =>
    Boolean(val && typeof val === 'object' && val._methodName === 'deleteField');

/**
 * Convierte un objeto plano de datos a { fields, fieldPaths, serverTimestampFields } para Firestore REST API.
 * Los campos con serverTimestamp() en nivel raíz se extraen a serverTimestampFields para aplicar REQUEST_TIME del servidor.
 */
const toFirestoreRestFields = (dataObj, extractServerTimestamps = false) => {
    const fields = {};
    const fieldPaths = [];
    const serverTimestampFields = [];
    if (!dataObj || typeof dataObj !== 'object') {
        return { fields, fieldPaths, serverTimestampFields };
    }
    for (const [key, rawVal] of Object.entries(dataObj)) {
        if (rawVal === undefined) continue;
        if (extractServerTimestamps && isServerTimestampSentinel(rawVal)) {
            serverTimestampFields.push(key);
            continue;
        }
        fieldPaths.push(key);
        if (isDeleteFieldSentinel(rawVal)) {
            // Al incluir la llave en updateMask.fieldPaths pero NO en fields, Firestore elimina el campo
            continue;
        }
        fields[key] = toFirestoreRestValue(rawVal);
    }
    return { fields, fieldPaths, serverTimestampFields };
};

/**
 * Convierte un valor JS o de Firebase SDK al formato JSON de Firestore REST API v1.
 */
export const toFirestoreRestValue = (val) => {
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
 * Construye un objeto de escritura compatible con Firestore REST `documents:commit`.
 * Exportada como función pura para pruebas unitarias determinísticas.
 */
export const buildFirestoreCommitWrite = ({ collectionName, docId, data, merge = true }, projectId = '') => {
    const docName = `projects/${projectId}/databases/(default)/documents/${collectionName}/${docId}`;
    const { fields, fieldPaths, serverTimestampFields } = toFirestoreRestFields(data, true);
    const writeOp = {
        update: {
            name: docName,
            fields
        }
    };
    if (merge && fieldPaths.length > 0) {
        writeOp.updateMask = { fieldPaths };
    } else if (merge && fieldPaths.length === 0 && serverTimestampFields.length > 0) {
        writeOp.updateMask = { fieldPaths: [] };
    }
    if (serverTimestampFields.length > 0) {
        writeOp.updateTransforms = serverTimestampFields.map((fieldPath) => ({
            fieldPath,
            setToServerValue: 'REQUEST_TIME'
        }));
    }
    return writeOp;
};

