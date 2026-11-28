// Helpers puros de sincronización multi-PC y validación de ventana/centinelas de bóveda.
// Libres de dependencias del navegador o Firebase SDK para permitir pruebas unitarias directas en Node.

export const DAY_MS = 24 * 60 * 60 * 1000;
export const VAULT_RETENTION_DAYS = 60;
export const VAULT_BUFFER_DAYS = 2;
export const FULL_SYNC_TTL_MS = 15 * DAY_MS;
export const DELTA_OVERLAP_MS = 15 * 60 * 1000;
export const EXPORT_SAFETY_LOOKBACK_MS = 24 * 60 * 60 * 1000;
export const ADMIN_EDIT_LOOKBACK_MS = 15 * DAY_MS;
export const VAULT_SCHEMA_VERSION = 3;
export const MAX_RECENT_EDITS = 80;

export const getVaultMillis = (ts) => {
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (ts instanceof Date) return ts.getTime();
    if (typeof ts === 'number') return ts;
    if (typeof ts === 'object' && typeof ts.seconds === 'number') {
        return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
    }
    if (typeof ts === 'string') {
        const parsed = new Date(ts).getTime();
        return isNaN(parsed) ? 0 : parsed;
    }
    return 0;
};

export const extractSentinelToken = (data) => {
    if (!data) return '';
    if (data._vSyncToken) return String(data._vSyncToken);
    const ms = getVaultMillis(data._vSyncAt) || Number(data._vSyncMs || 0);
    return ms > 0 ? String(ms) : '';
};

export const extractSentinelState = (data) => {
    if (!data || typeof data !== 'object') {
        return { deleteToken: '', editToken: '', empToken: '', recentEdits: [], serverAtMs: 0 };
    }
    const recentEdits = Array.isArray(data._vRecentEdits)
        ? data._vRecentEdits.filter((e) => e && typeof e.col === 'string' && typeof e.id === 'string' && typeof e.tk === 'string' && e.col && e.id && e.tk)
        : [];
    const serverAtMs = Math.max(
        getVaultMillis(data._vEditAt),
        getVaultMillis(data._vSyncAt),
        getVaultMillis(data._vEmpAt),
        0
    );
    return {
        deleteToken: extractSentinelToken(data),
        editToken: data._vEditToken ? String(data._vEditToken) : '',
        empToken: data._vEmpToken ? String(data._vEmpToken) : '',
        recentEdits,
        serverAtMs
    };
};

export const computeSafeDeltaFromMs = ({
    lastFullSyncMs = 0,
    lastDeltaSyncMs = 0,
    nowMs = Date.now(),
    serverNowMs = null,
    overlapMs = DELTA_OVERLAP_MS,
    minLookbackMs = 0
} = {}) => {
    const effectiveNow = (typeof serverNowMs === 'number' && serverNowMs > 0)
        ? Math.min(nowMs, serverNowMs)
        : nowMs;
    const rawCursor = lastDeltaSyncMs || lastFullSyncMs || effectiveNow;
    const clampedCursor = Math.min(rawCursor, effectiveNow);
    const byCursor = Math.max(0, clampedCursor - Math.max(0, overlapMs));
    if (typeof minLookbackMs === 'number' && minLookbackMs > 0) {
        const bySafetyWindow = Math.max(0, effectiveNow - minLookbackMs);
        return Math.min(byCursor, bySafetyWindow);
    }
    return byCursor;
};

export const mergeRecentEdits = (existingEdits = [], incomingEntries = [], maxItems = MAX_RECENT_EDITS) => {
    const base = Array.isArray(existingEdits)
        ? existingEdits
            .filter((e) => e && typeof e.col === 'string' && typeof e.id === 'string' && typeof e.tk === 'string' && e.col && e.id && e.tk)
            .map((e) => (e.op === 'del' ? { col: e.col, id: e.id, tk: e.tk, op: 'del' } : { col: e.col, id: e.id, tk: e.tk }))
        : [];
    const incoming = Array.isArray(incomingEntries) ? incomingEntries : [incomingEntries];
    const result = base.slice();
    for (let i = 0; i < incoming.length; i++) {
        const entry = incoming[i];
        if (!entry || !entry.col || !entry.id || !entry.tk) continue;
        const idx = result.findIndex((item) => item.col === entry.col && item.id === entry.id);
        if (idx >= 0) result.splice(idx, 1);
        const normalized = { col: String(entry.col), id: String(entry.id), tk: String(entry.tk) };
        if (entry.op === 'del') normalized.op = 'del';
        result.push(normalized);
    }
    return result.length > maxItems ? result.slice(result.length - maxItems) : result;
};

export const resolvePendingEditIds = ({
    collectionName,
    localEditToken = '',
    remoteEditToken = '',
    recentEdits = [],
    maxItems = MAX_RECENT_EDITS
} = {}) => {
    if (!remoteEditToken || remoteEditToken === localEditToken) {
        return { ids: [], deletedIds: [], needsFullResync: false };
    }
    if (!Array.isArray(recentEdits) || recentEdits.length === 0) {
        return { ids: [], deletedIds: [], needsFullResync: true };
    }

    let deltaSlice = [];
    if (localEditToken) {
        const idx = recentEdits.findIndex((e) => e && e.tk === localEditToken);
        if (idx >= 0) {
            deltaSlice = recentEdits.slice(idx + 1);
        } else {
            if (recentEdits.length >= maxItems) {
                return { ids: [], deletedIds: [], needsFullResync: true };
            }
            deltaSlice = recentEdits;
        }
    } else {
        if (recentEdits.length >= maxItems) {
            return { ids: [], deletedIds: [], needsFullResync: true };
        }
        deltaSlice = recentEdits;
    }

    // Procesar en orden cronológico para que siempre gane la última operación sobre el mismo ID
    const opById = new Map();
    for (let i = 0; i < deltaSlice.length; i++) {
        const e = deltaSlice[i];
        if (e && e.col === collectionName && e.id) {
            opById.set(String(e.id), e.op === 'del' ? 'del' : 'upsert');
        }
    }

    const ids = [];
    const deletedIds = [];
    for (const [id, op] of opById.entries()) {
        if (op === 'del') {
            deletedIds.push(id);
        } else {
            ids.push(id);
        }
    }
    return { ids, deletedIds, needsFullResync: false };
};

export const shouldTriggerFullVaultResync = ({
    meta = {},
    mapSize = 0,
    nowMs = Date.now(),
    remoteDeleteToken = '',
    needsEditFullResync = false
} = {}) => {
    if (!meta || !meta.lastFullSyncMs) return true;
    if ((meta.schemaVersion || 0) < VAULT_SCHEMA_VERSION) return true;
    if (mapSize === 0 && (meta.lastSyncedCount || 0) > 0) return true;
    if ((nowMs - (meta.lastFullSyncMs || 0)) >= FULL_SYNC_TTL_MS) return true;
    if (remoteDeleteToken && String(meta.lastSentinelToken || '') !== remoteDeleteToken) return true;
    if (needsEditFullResync) return true;
    return false;
};

