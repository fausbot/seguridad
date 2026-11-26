// src/services/storageService.js
// Maneja subida y descarga de fotos en Firebase Storage.
// • Las fotos se comprimen antes de subir (Canvas, configurable vía .env)
// • Los metadatos se guardan en Firestore colección 'fotos' (Modo Rápido / Sin CORS)
// • Búsqueda Híbrida: Busca en Firestore y hace fallback a listAll() para fotos antiguas.
// • Descarga vía getBlob() del SDK (sin CORS) para máxima compatibilidad.

import { storage, db } from '../firebaseConfig';
import {
    ref,
    uploadBytes,
    getDownloadURL,
    getMetadata,
    listAll,
    deleteObject,
    getBlob,
} from 'firebase/storage';
import {
    collection,
    doc,
    getDoc,
    getDocs,
    query,
    setDoc,
    where,
    serverTimestamp,
    Timestamp,
    deleteDoc
} from 'firebase/firestore';
import JSZip from 'jszip';
import { resilientSetDoc, resilientBatchSet } from './resilientFirestore';
import { upsertVaultRecord, deleteVaultRecords } from './reportVault';
import {
    normalizeEmailKey,
    normalizeDateKey,
    formatDateNoPad,
    parseStoragePhotoFileName
} from '../utils/storagePathHelpers';

export {
    normalizeEmailKey,
    normalizeDateKey,
    formatDateNoPad,
    parseStoragePhotoFileName
};

// ─── Configuración (ajustable desde .env) ────────────────────────────────────
const MAX_PHOTO_WIDTH = parseInt(import.meta.env.VITE_PHOTO_MAX_WIDTH || '640');
const PHOTO_QUALITY = parseFloat(import.meta.env.VITE_PHOTO_QUALITY || '0.58');

// ─── Helpers ──────────────────────────────────────────────────────────────────
const sanitizeEmail = (email) =>
    (email || 'sin-email').replace('@', '_').replace(/\./g, '-');

export const buildPath = (tipo, year, month, email, fecha, hora) => {
    // Normalizar carpeta: Entrada/Salida/asistencia van a 'asistencia', Visita a 'visitas'
    const isAsistencia = tipo === 'asistencia' || tipo === 'Entrada' || tipo === 'Salida';
    const isVisita = tipo === 'Visita';
    const folder = isAsistencia ? 'asistencia' : (isVisita ? 'visitas' : 'incidentes');

    const safeEmail = sanitizeEmail(email);
    const safeDate = (fecha || '').replace(/\//g, '-');
    const safeTime = (hora || '').replace(/:/g, '-').replace(/\s/g, '');
    return `${folder}/${year}/${month}/${tipo}_${safeEmail}_${safeDate}_${safeTime}.jpg`;
};

// ─── Conversión Directa DataURL -> Blob (0 ms, sin doble Canvas) ──────────────
const dataUrlToBlob = (dataUrl) => {
    const parts = dataUrl.split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(parts[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
        u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
};

// ─── Compresión Canvas (con Fast-Path si watermark.js ya escaló a <= MAX_PHOTO_WIDTH) ─
export const compressImage = (imageDataUrl) =>
    new Promise((resolve, reject) => {
        if (imageDataUrl instanceof Blob) {
            resolve(imageDataUrl);
            return;
        }
        const img = new Image();
        img.onload = () => {
            let { width, height } = img;
            // Si la imagen ya viene redimensionada y comprimida desde watermark.js,
            // evitar crear un segundo <canvas> y convertir directamente el Base64 a Blob.
            if (width <= MAX_PHOTO_WIDTH && typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:image/jpeg')) {
                try {
                    resolve(dataUrlToBlob(imageDataUrl));
                    return;
                } catch {
                    // Fallback al canvas si falla la decodificación directa
                }
            }
            if (width > MAX_PHOTO_WIDTH) {
                height = Math.round((height * MAX_PHOTO_WIDTH) / width);
                width = MAX_PHOTO_WIDTH;
            }
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            canvas.getContext('2d').drawImage(img, 0, 0, width, height);
            canvas.toBlob(
                (blob) => blob ? resolve(blob) : reject(new Error('Compresión fallida')),
                'image/jpeg',
                PHOTO_QUALITY,
            );
        };
        img.onerror = reject;
        img.src = imageDataUrl;
    });

// ─── Subir foto + guardar metadatos en Firestore ──────────────────────────────
// ─── Deduplicación y Bloqueo de Subidas Concurrentes (Anti-Token Revocation) ──
const activeUploadsMap = new Map();

/**
 * Obtiene una URL fresca y vigente para un archivo en Storage o resuelve
 * una URL existente si el token fue revocado por sobreescritura (Error 403).
 */
export const resolveFreshPhotoUrl = async (pathOrUrl) => {
    if (!pathOrUrl) return null;
    try {
        let storageRef = null;
        if (typeof pathOrUrl === 'string' && (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://'))) {
            try {
                storageRef = ref(storage, pathOrUrl);
            } catch {
                const match = pathOrUrl.match(/\/o\/([^?]+)/);
                if (match && match[1]) {
                    const decodedPath = decodeURIComponent(match[1]);
                    storageRef = ref(storage, decodedPath);
                }
            }
        } else if (typeof pathOrUrl === 'string') {
            storageRef = ref(storage, pathOrUrl);
        }

        if (storageRef) {
            const freshUrl = await getDownloadURL(storageRef);
            return freshUrl;
        }
    } catch (e) {
        console.warn("⚠️ No se pudo resolver URL fresca de Storage:", e.message);
    }
    return typeof pathOrUrl === 'string' ? pathOrUrl : null;
};

// ─── Subir foto + garantizar fila en Firestore (SDK + Fallback HTTPS REST) ───
export const uploadPhoto = async (imageDataUrl, tipo, email, fecha, hora, extraContext = null) => {
    const uploadKey = `${tipo}_${email}_${fecha}_${hora}`.toLowerCase();
    
    // Si ya hay una subida en curso exactamente para este mismo registro, nos enganchamos a ella
    // Evita carreras concurrentes entre la Fase 2 y SyncManager que invaliden el token en Firebase
    if (activeUploadsMap.has(uploadKey)) {
        console.log(`🔒 [Upload Deduplication] Enganchando a subida en progreso para ${uploadKey}`);
        return await activeUploadsMap.get(uploadKey);
    }

    const uploadPromise = (async () => {
        try {
            const now = new Date();
            let year = String(now.getFullYear());
            let month = String(now.getMonth() + 1).padStart(2, '0');
            if (fecha && typeof fecha === 'string') {
                const fParts = fecha.split(/[/-]/);
                if (fParts.length === 3) {
                    const yCandidate = fParts[0].length === 4 ? fParts[0] : fParts[2];
                    const mCandidate = fParts[1];
                    if (/^\d{4}$/.test(yCandidate) && /^\d{1,2}$/.test(mCandidate)) {
                        year = yCandidate;
                        month = String(parseInt(mCandidate, 10)).padStart(2, '0');
                    }
                }
            }

            const blob = await compressImage(imageDataUrl);
            const storagePath = buildPath(tipo, year, month, email, fecha, hora);
            const storageRef = ref(storage, storagePath);

            const safeDocEmail = (email || '').replace(/[@.]/g, '-');
            const safeDocFecha = (fecha || '').replace(/\//g, '-');
            const safeDocHora = (hora || '').replace(/:/g, '-').replace(/\s/g, '');
            const deterministicDocId = extraContext?.deterministicDocId || `${safeDocEmail}_${safeDocFecha}_${safeDocHora}`;

            const isAsistencia = tipo === 'asistencia' || tipo === 'Entrada' || tipo === 'Salida';
            const isVisita = tipo === 'Visita';
            const carpeta = isAsistencia ? 'asistencia' : (isVisita ? 'visitas' : 'incidentes');
            const targetCollection = extraContext?.collectionName || (isVisita ? 'visitas' : (isAsistencia ? 'attendance' : 'incidents'));

            const customMetadata = {
                tipo: String(tipo || ''),
                email: String(email || ''),
                fecha: String(fecha || ''),
                hora: String(hora || ''),
                year,
                month,
                deterministicDocId,
                collectionName: targetCollection,
                autoRecoverable: 'true'
            };

            if (extraContext && typeof extraContext === 'object') {
                if (extraContext.tipoRegistro) customMetadata.tipoRegistro = String(extraContext.tipoRegistro);
                if (extraContext.localidad) customMetadata.localidad = String(extraContext.localidad).slice(0, 250);
                if (extraContext.latitud !== undefined && extraContext.latitud !== null) customMetadata.latitud = String(extraContext.latitud);
                if (extraContext.longitud !== undefined && extraContext.longitud !== null) customMetadata.longitud = String(extraContext.longitud);
                if (extraContext.gpsStatus) customMetadata.gpsStatus = String(extraContext.gpsStatus);
                if (extraContext.capturedAt) customMetadata.capturedAt = String(extraContext.capturedAt);
                if (extraContext.observacion) customMetadata.observacion = String(extraContext.observacion).slice(0, 250);
                if (extraContext.descripcion) customMetadata.descripcion = String(extraContext.descripcion).slice(0, 250);
            }

            const metadata = {
                contentType: 'image/jpeg',
                customMetadata,
            };

            await uploadBytes(storageRef, blob, metadata);
            const url = await getDownloadURL(storageRef);
            console.log("✅ Storage upload OK:", storagePath);

            // 🛡️ GARANTÍA ATÓMICA EN VIVO: Apenas la foto llega a Storage, aseguramos de inmediato
            // su fila en Firestore (por SDK o por HTTPS REST directo si el túnel WebChannel está congelado)
            // para que sea imposible que exista la foto en Storage sin aparecer en el En Vivo.
            if (extraContext?.ensureFirestoreRecord && extraContext?.baseDocData) {
                try {
                    const guaranteedDoc = {
                        ...extraContext.baseDocData,
                        fotoURL: url,
                        photoPending: false,
                        updatedAt: serverTimestamp()
                    };
                    if (targetCollection === 'visitas' || isVisita) {
                        const visitAttendanceDoc = { ...guaranteedDoc };
                        if (visitAttendanceDoc.tipo === 'Llegada Cliente') visitAttendanceDoc.tipo = 'En Cliente';
                        if (visitAttendanceDoc.tipo === 'Salida Cliente') visitAttendanceDoc.tipo = 'En Tránsito';
                        await resilientBatchSet([
                            { collectionName: 'visitas', docId: deterministicDocId, data: guaranteedDoc, merge: true },
                            { collectionName: 'attendance', docId: deterministicDocId, data: visitAttendanceDoc, merge: true }
                        ], { sdkTimeoutMs: 3000, restTimeoutMs: 6500, label: 'uploadPhoto-visita-guarantee' });
                    } else {
                        await resilientSetDoc(targetCollection, deterministicDocId, guaranteedDoc, {
                            merge: true,
                            sdkTimeoutMs: 3000,
                            restTimeoutMs: 6500,
                            label: 'uploadPhoto-doc-guarantee'
                        });
                    }
                    console.log(`🛡️ [uploadPhoto] Fila y fotoURL garantizadas en En Vivo (${targetCollection}/${deterministicDocId})`);
                } catch (guaranteeErr) {
                    console.warn(`⚠️ [uploadPhoto] Aviso en garantía inmediata de fila (${targetCollection}/${deterministicDocId}):`, guaranteeErr.message);
                }
            }

            // Guardar metadatos en colección secundaria 'fotos' con ID determinístico y fallback REST
            const fotoDocId = `${carpeta}_${deterministicDocId}`;
            resilientSetDoc('fotos', fotoDocId, {
                tipo: isAsistencia ? 'asistencia' : (isVisita ? 'visita' : 'incidente'),
                tipoOriginal: tipo,
                email,
                usuario: email,
                fecha,
                hora,
                year,
                month,
                carpeta,
                path: storagePath,
                url,
                deterministicDocId,
                ...(extraContext?.localidad ? { localidad: extraContext.localidad } : {}),
                ...(extraContext?.latitud !== undefined ? { latitud: Number(extraContext.latitud) || 0 } : {}),
                ...(extraContext?.longitud !== undefined ? { longitud: Number(extraContext.longitud) || 0 } : {}),
                timestamp: serverTimestamp(),
            }, { merge: true, sdkTimeoutMs: 3500, restTimeoutMs: 6000, label: 'fotos-meta' }).then(() => {
                console.log("Firestore metadata OK:", fotoDocId);
            }).catch((firestoreErr) => {
                console.error("Error registrando en Firestore fotos:", firestoreErr);
            });

            console.log(`✅ Foto registrada correctamente: ${storagePath}`);
            return url;
        } catch (err) {
            console.error("❌ Detalle de error en Storage:", {
                code: err.code,
                message: err.message,
                serverResponse: err.customData?.serverResponse,
                fullError: err
            });
            throw err;
        } finally {
            activeUploadsMap.delete(uploadKey);
        }
    })();

    activeUploadsMap.set(uploadKey, uploadPromise);
    return await uploadPromise;
};

// ─── Helpers de normalización compartidos y Registro de borrados Multi-PC ─────
const ADMIN_DELETED_IDS_KEY = 'cf_admin_deleted_doc_ids';

export const markDocIdDeletedByAdmin = (docId) => {
    if (!docId) return;
    try {
        const raw = localStorage.getItem(ADMIN_DELETED_IDS_KEY);
        const list = raw ? JSON.parse(raw) : [];
        if (!list.includes(docId)) {
            const next = [docId, ...list].slice(0, 300);
            localStorage.setItem(ADMIN_DELETED_IDS_KEY, JSON.stringify(next));
        }
    } catch { /* ignorar */ }
};

export const getLocalDeletedDocIds = () => {
    try {
        const raw = localStorage.getItem(ADMIN_DELETED_IDS_KEY);
        const list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
};

export const isDocIdDeletedByAdmin = (docId) => {
    if (!docId) return false;
    return getLocalDeletedDocIds().includes(docId);
};

export const markDocIdsDeletedInCloud = async (docIds = []) => {
    const cleanIds = Array.isArray(docIds) ? docIds.filter(Boolean) : [];
    if (cleanIds.length === 0) return;
    cleanIds.forEach(markDocIdDeletedByAdmin);
    try {
        const cfgRef = doc(db, 'settings', 'employeeFields');
        const snap = await getDoc(cfgRef);
        const prev = snap.exists() && Array.isArray(snap.data()?._recentDeletedIds)
            ? snap.data()._recentDeletedIds
            : [];
        const merged = [...new Set([...cleanIds, ...prev])].slice(0, 200);
        await setDoc(cfgRef, { _recentDeletedIds: merged }, { merge: true });
    } catch {
        // Silencioso si está offline momentáneamente
    }
};

export const markDeletedRangeInCloud = async (startMs, endMs) => {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return;
    try {
        const cfgRef = doc(db, 'settings', 'employeeFields');
        const snap = await getDoc(cfgRef);
        const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
        const prev = snap.exists() && Array.isArray(snap.data()?._recentDeletedRanges)
            ? snap.data()._recentDeletedRanges.filter(r => r && (r.deletedAt || 0) >= sevenDaysAgo)
            : [];
        const next = [{ startMs, endMs, deletedAt: Date.now() }, ...prev].slice(0, 10);
        await setDoc(cfgRef, { _recentDeletedRanges: next }, { merge: true });
    } catch {
        // Silencioso si está offline momentáneamente
    }
};

// Caché en memoria de listados recientes de Storage para evitar llamadas repetidas en En Vivo
const _storageMonthListCache = new Map();
const STORAGE_LIST_CACHE_TTL_MS = 35000;
let _isReconcilingStorage = false;

/**
 * Reconciliador silencioso para el computador en el Visor "En Vivo" (/datos):
 * 1. Si una fila existente en `attendance` no tiene `fotoURL` (o quedó en `photoPending: true` / "CARGANDO..."),
 *    o es un registro manual (`ENTRADA MANUAL DE DATOS`) del mismo empleado, fecha y tipo para el cual sí subió
 *    la foto real a Storage, le vincula automáticamente la `fotoURL` desde Storage.
 * 2. Si existe una foto reciente en Storage con `autoRecoverable === 'true'` sin ningún registro de ese tipo
 *    en ese día para ese empleado y no fue borrada por el admin en ningún PC, reconstruye la fila en `attendance`.
 */
export const reconcileStoragePhotosForLiveLogs = async (logs, { windowStartMs, windowEndMs, employeesMap = {}, forceRefresh = false } = {}) => {
    if (_isReconcilingStorage || !Array.isArray(logs)) return { updatedCount: 0, recoveredLogs: [] };
    _isReconcilingStorage = true;

    let updatedCount = 0;
    const recoveredLogs = [];

    try {
        const now = new Date();
        const startD = windowStartMs ? new Date(windowStartMs) : new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        const endD = windowEndMs ? new Date(windowEndMs) : now;

        // Consultar lista de IDs y rangos borrados en nube + localStorage para no resucitar borrados entre distintos PCs
        const deletedIdsSet = new Set(getLocalDeletedDocIds().map(id => String(id).toLowerCase()));
        let deletedRanges = [];
        try {
            const cfgSnap = await getDoc(doc(db, 'settings', 'employeeFields'));
            if (cfgSnap.exists()) {
                const cfgData = cfgSnap.data();
                if (Array.isArray(cfgData?._recentDeletedIds)) {
                    cfgData._recentDeletedIds.forEach(id => deletedIdsSet.add(String(id).toLowerCase()));
                }
                if (Array.isArray(cfgData?._recentDeletedRanges)) {
                    deletedRanges = cfgData._recentDeletedRanges;
                }
            }
        } catch {
            // Continuar con caché local
        }
        const isInDeletedRange = (ms) => deletedRanges.some(
            r => r && ms >= r.startMs && ms <= r.endMs && (!r.deletedAt || ms <= r.deletedAt)
        );

        // Determinar meses a inspeccionar en Storage (usualmente 1 solo mes, máx 2 en cambio de mes)
        const monthFolders = [];
        const cur = new Date(startD.getFullYear(), startD.getMonth(), 1);
        const endM = new Date(endD.getFullYear(), endD.getMonth(), 1);
        while (cur <= endM) {
            const y = String(cur.getFullYear());
            const m = String(cur.getMonth() + 1).padStart(2, '0');
            monthFolders.push(`asistencia/${y}/${m}`);
            monthFolders.push(`visitas/${y}/${m}`);
            cur.setMonth(cur.getMonth() + 1);
        }

        const storageItems = [];
        for (const folderPath of monthFolders) {
            const cached = !forceRefresh ? _storageMonthListCache.get(folderPath) : null;
            if (cached && (Date.now() - cached.fetchedAt) < STORAGE_LIST_CACHE_TTL_MS) {
                storageItems.push(...cached.items);
                continue;
            }
            try {
                const res = await listAll(ref(storage, folderPath));
                const parsedItems = [];
                for (const itemRef of res.items) {
                    const parsed = parseStoragePhotoFileName(itemRef.name);
                    if (parsed) {
                        parsedItems.push({ ...parsed, itemRef, folderPath });
                    }
                }
                _storageMonthListCache.set(folderPath, { fetchedAt: Date.now(), items: parsedItems });
                storageItems.push(...parsedItems);
            } catch {
                // Carpeta aún no existe en este mes
            }
        }

        if (storageItems.length === 0) {
            return { updatedCount: 0, recoveredLogs: [] };
        }

        // Indexar los logs actuales por ID y por (emailKey + dateKey + tipo)
        const logsById = new Map();
        const logsByUserDateType = new Map();

        for (const log of logs) {
            if (!log || !log.id) continue;
            logsById.set(log.id.toLowerCase(), log);
            const emailKey = normalizeEmailKey(log.usuario);
            const dateKey = normalizeDateKey(log.fecha);
            const key = `${emailKey}|${dateKey}|${(log.tipo || '').toLowerCase()}`;
            if (!logsByUserDateType.has(key)) {
                logsByUserDateType.set(key, []);
            }
            logsByUserDateType.get(key).push(log);
        }

        const minWindowMs = windowStartMs || (Date.now() - 7 * 24 * 60 * 60 * 1000);
        const maxWindowMs = (windowEndMs || Date.now()) + 12 * 60 * 60 * 1000;
        const recentRescueCutoffMs = Date.now() - 5 * 24 * 60 * 60 * 1000;

        for (const item of storageItems) {
            if (item.recordMs < minWindowMs || item.recordMs > maxWindowMs) continue;
            const docIdLow = item.deterministicDocId.toLowerCase();
            const docIdNormLow = item.docIdNormalized.toLowerCase();

            // 1. Coincidencia exacta de ID determinístico que aún no tiene fotoURL (ej: quedó en CARGANDO...)
            const existingExactLog = logsById.get(docIdLow) || logsById.get(docIdNormLow);
            if (existingExactLog) {
                if (!existingExactLog.fotoURL) {
                    try {
                        const url = await getDownloadURL(item.itemRef);
                        if (url) {
                            const updates = {
                                fotoURL: url,
                                photoPending: false,
                                updatedAt: serverTimestamp()
                            };
                            if (item.prefix === 'Visita') {
                                await resilientBatchSet([
                                    { collectionName: 'visitas', docId: existingExactLog.id, data: updates, merge: true },
                                    { collectionName: 'attendance', docId: existingExactLog.id, data: updates, merge: true }
                                ], { sdkTimeoutMs: 3500, label: 'reconcile-visita-photo' });
                                await upsertVaultRecord('visitas', existingExactLog.id, { ...updates, updatedAt: Timestamp.now() });
                            } else {
                                await resilientSetDoc('attendance', existingExactLog.id, updates, { merge: true, sdkTimeoutMs: 3500, label: 'reconcile-exact-photo' });
                            }
                            await upsertVaultRecord('attendance', existingExactLog.id, { ...updates, updatedAt: Timestamp.now() });
                            existingExactLog.fotoURL = url;
                            existingExactLog.photoPending = false;
                            updatedCount++;
                            console.log(`🔗 [En Vivo Auto-Link] Foto vinculada desde Storage a registro existente: ${existingExactLog.id}`);
                        }
                    } catch (linkErr) {
                        console.warn(`⚠️ [En Vivo Auto-Link] No se pudo vincular foto a ${existingExactLog.id}:`, linkErr.message);
                    }
                }
                continue;
            }

            // 2. La foto está en Storage pero NO existe el documento exacto en `attendance`
            if (deletedIdsSet.has(docIdLow) || deletedIdsSet.has(docIdNormLow) || isInDeletedRange(item.recordMs)) continue;
            if (item.prefix !== 'Entrada' && item.prefix !== 'Salida') continue;

            const userDateTypeKey = `${item.emailKey}|${item.dateKey}|${item.prefix.toLowerCase()}`;
            const sameDayTypeLogs = logsByUserDateType.get(userDateTypeKey) || [];

            // 2A. Si existe un registro manual ("ENTRADA MANUAL DE DATOS") sin foto para ese mismo empleado/día/tipo, vincularle la foto real.
            const manualLogWithoutPhoto = sameDayTypeLogs.find(
                l => (l.localidad || '') === 'ENTRADA MANUAL DE DATOS' && !l.fotoURL
            );
            if (manualLogWithoutPhoto) {
                try {
                    const url = await getDownloadURL(item.itemRef);
                    if (url) {
                        const updates = {
                            fotoURL: url,
                            photoPending: false,
                            fotoRealHora: item.hora,
                            updatedAt: serverTimestamp()
                        };
                        await resilientSetDoc('attendance', manualLogWithoutPhoto.id, updates, {
                            merge: true,
                            sdkTimeoutMs: 3500,
                            label: 'reconcile-manual-photo'
                        });
                        await upsertVaultRecord('attendance', manualLogWithoutPhoto.id, { ...updates, updatedAt: Timestamp.now() });
                        manualLogWithoutPhoto.fotoURL = url;
                        manualLogWithoutPhoto.photoPending = false;
                        updatedCount++;
                        console.log(`📸 [En Vivo Auto-Link] Foto real (${item.hora}) vinculada al registro manual del mismo día: ${manualLogWithoutPhoto.id}`);
                    }
                } catch (manLinkErr) {
                    console.warn(`⚠️ [En Vivo Auto-Link] Error vinculando foto a registro manual ${manualLogWithoutPhoto.id}:`, manLinkErr.message);
                }
                continue;
            }

            // 2B. Si NO existe ningún registro de ese tipo en ese día para ese empleado, la foto es reciente (<= 5 días)
            // y está marcada explícitamente como autoRecoverable === 'true', rescatar la fila completa desde Storage.
            if (sameDayTypeLogs.length === 0 && item.recordMs >= recentRescueCutoffMs) {
                try {
                    const [meta, url] = await Promise.all([
                        getMetadata(item.itemRef),
                        getDownloadURL(item.itemRef)
                    ]);
                    const cm = meta?.customMetadata || {};
                    if (cm.autoRecoverable !== 'true') continue;
                    const emailReal = (cm.email || '').trim().toLowerCase();
                    if (!emailReal || !url) continue;

                    const targetDocId = cm.deterministicDocId || item.deterministicDocId;
                    if (deletedIdsSet.has(String(targetDocId).toLowerCase())) continue;

                    // Protección tras puentes festivos: si el documento YA existe en Firestore (por ejemplo, fuera de la
                    // ventana delta de 48h o con una hora editada manualmente por Katherin) o ya existe entrada/salida ese día, jamás sobrescribir ni duplicar.
                    const expectedTipo = cm.tipoRegistro || item.prefix;
                    const [existingCloudSnap, existingDayTypeSnap] = await Promise.all([
                        getDoc(doc(db, 'attendance', targetDocId)),
                        getDocs(query(
                            collection(db, 'attendance'),
                            where('usuario', '==', emailReal),
                            where('fecha', '==', item.fecha),
                            where('tipo', '==', expectedTipo)
                        )).catch(() => ({ empty: true }))
                    ]);
                    if (existingCloudSnap.exists() || !existingDayTypeSnap.empty) {
                        continue;
                    }

                    const emp = employeesMap[emailReal] || {};
                    const nombreCompleto = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.trim() || emailReal;
                    const tsDate = item.recordMs > 0 ? new Date(item.recordMs) : new Date();

                    const rescuedDoc = {
                        usuario: emailReal,
                        nombre: nombreCompleto,
                        tipo: cm.tipoRegistro || item.prefix,
                        fecha: item.fecha,
                        hora: item.hora,
                        localidad: cm.localidad || 'Evidencia fotográfica rescatada de Storage',
                        latitud: cm.latitud !== undefined ? (Number(cm.latitud) || 0) : 0,
                        longitud: cm.longitud !== undefined ? (Number(cm.longitud) || 0) : 0,
                        gpsStatus: cm.gpsStatus || ((Number(cm.latitud) || 0) !== 0 ? 'exacto' : 'sin_gps'),
                        fotoURL: url,
                        photoPending: false,
                        metodo: 'storage-auto-recovery',
                        syncStatus: 'completado',
                        timestamp: Timestamp.fromDate(tsDate),
                        sincronizadoAt: serverTimestamp(),
                        updatedAt: serverTimestamp()
                    };

                    await resilientSetDoc('attendance', targetDocId, rescuedDoc, {
                        merge: true,
                        sdkTimeoutMs: 3500,
                        label: 'reconcile-rescue-orphan'
                    });
                    const localNow = Timestamp.now();
                    const localRescuedDoc = { ...rescuedDoc, sincronizadoAt: localNow, updatedAt: localNow };
                    await upsertVaultRecord('attendance', targetDocId, localRescuedDoc);
                    recoveredLogs.push({ id: targetDocId, ...localRescuedDoc, _computedTime: item.recordMs });
                    updatedCount++;
                    console.log(`🛟 [En Vivo Auto-Rescate] Foto huérfana rescatada de Storage e insertada en En Vivo: ${targetDocId}`);
                } catch (rescueErr) {
                    console.warn(`⚠️ [En Vivo Auto-Rescate] No se pudo rescatar foto huérfana ${item.deterministicDocId}:`, rescueErr.message);
                }
            }
        }

        return { updatedCount, recoveredLogs };
    } catch (err) {
        console.warn('⚠️ [En Vivo Reconcile] Aviso en verificación de fotos de Storage:', err.message);
        return { updatedCount, recoveredLogs };
    } finally {
        _isReconcilingStorage = false;
    }
};

// ─── Listar fotos por filtro (Modo Híbrido: Firestore + Storage) ──────────────
/**
 * Busca fotos en el registro de Firestore y también intenta listAll() en Storage
 * para encontrar fotos antiguas que no tengan registro en la base de datos.
 */
export const listPhotosByFilter = async ({ tipo, desde, hasta, filtroUsuario }) => {
    try {
        console.log(`🔍 Buscando fotos: ${tipo} (${desde.toLocaleDateString()} al ${hasta.toLocaleDateString()})`);
        const resultsMap = new Map();
        let firestoreCount = 0;
        let storageCount = 0;

        // 1. Búsqueda en Firestore (Motor Principal)
        try {
            const q = query(
                collection(db, 'fotos'),
                where('timestamp', '>=', Timestamp.fromDate(desde)),
                where('timestamp', '<=', Timestamp.fromDate(hasta))
            );

            const snap = await getDocs(q);
            for (const docSnap of snap.docs) {
                const data = docSnap.data();
                const emailLow = (data.email || '').toLowerCase();
                const filtroNorm = (filtroUsuario || '').trim().toLowerCase();

                if (filtroNorm) {
                    if (filtroNorm.startsWith('@')) {
                        if (!emailLow.endsWith(filtroNorm)) continue;
                    } else if (emailLow !== filtroNorm) continue;
                }

                if (tipo !== 'ambos') {
                    // Si el usuario pide solo asistencia y la foto es un incidente (o viceversa), saltarla.
                    // NOTA: en uploadPhoto se guarda doc.tipo como 'asistencia' o 'incidente'.
                    if (data.tipo !== tipo && data.carpeta !== tipo) continue;
                }

                if (!resultsMap.has(data.path)) {
                    const sRef = ref(storage, data.path);
                    const directUrl = data.url || null;

                    resultsMap.set(data.path, {
                        id: docSnap.id,
                        name: data.fileName || data.path.split('/').pop(),
                        path: data.path,
                        ref: sRef,
                        url: directUrl,
                        date: data.timestamp?.toDate() || new Date(),
                        source: 'firestore'
                    });
                    firestoreCount++;
                }
            }
        } catch (err) {
            console.warn("⚠️ Firestore restricted, using storage fallback", err.message);
        }

        // 2. Búsqueda en Storage (Fallback para fotos antiguas)
        const foldersToSearch = [];
        const startMonth = new Date(desde.getFullYear(), desde.getMonth(), 1);
        const endMonth = new Date(hasta.getFullYear(), hasta.getMonth(), 1);
        let currentMonth = new Date(startMonth);

        while (currentMonth <= endMonth) {
            const year = String(currentMonth.getFullYear());
            const month = String(currentMonth.getMonth() + 1).padStart(2, '0');
            if (tipo === 'asistencia' || tipo === 'ambos') {
                foldersToSearch.push(`asistencia/${year}/${month}`);
                foldersToSearch.push(`asistencias/${year}/${month}`);
            }
            if (tipo === 'incidente' || tipo === 'incidentes' || tipo === 'ambos') {
                foldersToSearch.push(`incidentes/${year}/${month}`);
            }
            if (tipo === 'visitas' || tipo === 'visita' || tipo === 'ruta' || tipo === 'ambos') {
                foldersToSearch.push(`visitas/${year}/${month}`);
            }
            currentMonth.setMonth(currentMonth.getMonth() + 1);
        }

        const rawFiltro = (filtroUsuario || '').trim().toLowerCase();
        const emailFilterVariants = rawFiltro
            ? [...new Set([
                sanitizeEmail(rawFiltro).toLowerCase(),
                rawFiltro.replace(/[@.]/g, '-')
            ])]
            : [];

        for (const prefijo of foldersToSearch) {
            try {
                const folderRef = ref(storage, prefijo);
                const res = await listAll(folderRef);
                for (const item of res.items) {
                    if (resultsMap.has(item.fullPath)) continue;
                    const itemNameLow = item.name.toLowerCase();
                    if (emailFilterVariants.length > 0 && !emailFilterVariants.some(v => itemNameLow.includes(v))) continue;

                    let fileDate = desde;
                    try {
                        // Formato: Entrada_email_21-2-2026_16-02.jpg
                        const nameWithoutExt = item.name.split('.')[0];
                        const parts = nameWithoutExt.split('_');
                        if (parts.length >= 4) {
                            const timePart = parts[parts.length - 1]; // "16-02"
                            const datePart = parts[parts.length - 2]; // "21-2-2026"
                            const [day, m, yStr] = datePart.split('-');
                            const [hour, minute] = timePart.split('-');
                            fileDate = new Date(parseInt(yStr), parseInt(m) - 1, parseInt(day), parseInt(hour), parseInt(minute));
                        }
                    } catch {
                        // Si falla el parseo, asumimos que está en rango por estar en la carpeta
                    }

                    if (fileDate < desde || fileDate > hasta) {
                        continue;
                    }

                    const directUrl = null;

                    resultsMap.set(item.fullPath, {
                        name: item.name,
                        path: item.fullPath,
                        ref: item,
                        url: directUrl,
                        date: fileDate,
                        source: 'storage'
                    });
                    storageCount++;
                }
            } catch (err) { console.warn(`Error Storage ${prefijo}:`, err.message); }
        }

        const finalResults = Array.from(resultsMap.values());
        console.log(`📊 Total: ${finalResults.length} (Firestore: ${firestoreCount}, Storage: ${storageCount})`);
        return finalResults;
    } catch (err) {
        console.error("❌ Error listando fotos:", err);
        throw err;
    }
};

// ─── Descargar fotos como ZIP ─────────────────────────────────────────────────
export const downloadPhotosAsZip = async (fileList, onProgress) => {
    const zip = new JSZip();
    let done = 0;
    let addedCount = 0;
    let firstError = null;

    console.log(`📦 Preparando descarga de ${fileList.length} fotos...`);

    // Wrapper que cancela si una descarga individual tarda más de 30 segundos
    const withTimeout = (promise, ms = 30000) => {
        const timeout = new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`Timeout (${ms / 1000}s) al descargar archivo`)), ms)
        );
        return Promise.race([promise, timeout]);
    };

    const downloadWithRetry = async (file, retries = 1) => {
        const fullPath = file.ref?.fullPath || file.path;
        try {
            let blob;

            // Intento 1: getBlob() del SDK de Firebase (no depende de CORS del navegador)
            try {
                blob = await withTimeout(getBlob(file.ref), 30000);
            } catch (sdkErr) {
                console.warn(`⚠️ getBlob falló para ${fullPath}: ${sdkErr.message}. Intentando con URL...`);

                // Intento 2: Fetch usando la URL de descarga, con AbortController para timeout
                const controller = new AbortController();
                const abortTimer = setTimeout(() => controller.abort(), 30000);
                try {
                    const url = file.url || await getDownloadURL(file.ref);
                    const resp = await fetch(url, { signal: controller.signal });
                    if (!resp.ok) throw new Error(`HTTP Error ${resp.status}`);
                    blob = await resp.blob();
                } finally {
                    clearTimeout(abortTimer);
                }
            }

            if (blob && blob.size > 0) {
                const fileName = fullPath.split('/').pop();
                zip.file(fileName, blob);
                addedCount++;
                console.log(`✅ [${addedCount}] ${fileName} (${Math.round(blob.size / 1024)}KB)`);
            } else {
                throw new Error("Blob vacío o tamaño cero");
            }

        } catch (err) {
            const msg = err.message || '';
            const isNotFound = err.code === 'storage/object-not-found' ||
                msg.includes('not found') || msg.includes('404') || msg.includes('403');

            if (isNotFound) {
                console.warn(`🛑 Archivo no existe: ${fullPath}. Saltando...`);
                if (file.id) {
                    try { await deleteDoc(doc(db, 'fotos', file.id)); } catch { /* ignore */ }
                }
                return;
            }

            if (retries > 0) {
                console.warn(`🔄 Reintentando ${fullPath} (${retries} restantes)... Error: ${msg}`);
                await new Promise(r => setTimeout(r, 1500));
                return downloadWithRetry(file, retries - 1);
            }

            console.error(`❌ Falló definitivamente ${fullPath}:`, msg);
            if (!firstError) firstError = `${fullPath}: ${msg}`;
        }
    };

    // Procesar en tandas de 5 para acelerar la red sin saturarla
    const chunks = [];
    for (let i = 0; i < fileList.length; i += 5) chunks.push(fileList.slice(i, i + 5));

    for (const chunk of chunks) {
        await Promise.all(chunk.map(async file => {
            await downloadWithRetry(file);
            done++;
            if (onProgress) onProgress(done, fileList.length);
        }));
    }

    if (addedCount === 0) {
        throw new Error(`¡Descarga fallida! 0/${fileList.length} obtenidas. Revisa permisos o si los archivos existen realmente.`);
    }

    console.log(`🤐 Finalizado. Fotos empaquetadas: ${addedCount}`);
    const generatedZipBlob = await zip.generateAsync({
        type: 'blob',
        compression: 'STORE', // JPGs ya están comprimidos, STORE es más rápido
    });

    return { zipBlob: generatedZipBlob, addedCount };
};

// ─── Limpieza Automática de Fotos Antiguas ────────────────────────────────────
export const cleanOldPhotos = async (retentionOpts) => {
    // retenOpts = { asistencia: dias, incidentes: dias, visitas: dias }
    const { asistencia = 90, incidentes = 540, visitas = 30 } = retentionOpts;

    console.log(`🧹 Iniciando limpieza de Storage. Retención: Asistencia ${asistencia}d, Incidentes ${incidentes}d, Visitas ${visitas}d`);
    let deletedCount = 0;

    const deleteOldInFolder = async (folder, dias) => {
        try {
            // Calculamos fecha límite
            const limitDate = new Date();
            limitDate.setDate(limitDate.getDate() - dias);
            // Firebase Storage no permite queries de fecha.
            // PERO guardamos los datos en Firestore en la colección 'fotos'.
            // Consultaremos Firestore para encontrar las fotos viejas, las borraremos de Storage y de Firestore.

            const q = query(
                collection(db, 'fotos'),
                where("timestamp", "<", Timestamp.fromDate(limitDate))
            );

            const snap = await getDocs(q);
            const folderDocs = snap.docs.filter(d => {
                const data = d.data();
                return data.carpeta === folder || data.tipo === folder;
            });

            if (folderDocs.length === 0) {
                console.log(`✨ Carpeta ${folder} está limpia.`);
                return;
            }

            console.log(`🗑️ Encontradas ${folderDocs.length} fotos para borrar en ${folder}...`);

            // Borrar en lotes para no saturar
            for (const docSnap of folderDocs) {
                const data = docSnap.data();
                try {
                    // 1. Borrar en Storage
                    if (data.path) {
                        const fileRef = ref(storage, data.path);
                        await deleteObject(fileRef).catch(err => {
                            if (err.code !== 'storage/object-not-found') throw err;
                        });
                    }
                    // 2. Borrar en Firestore
                    await deleteDoc(doc(db, 'fotos', docSnap.id));
                    deletedCount++;
                } catch (err) {
                    console.error(`Error borrando doc ${docSnap.id}:`, err.message);
                }
            }
        } catch (err) {
            console.error(`Error en ciclo de limpieza de ${folder}:`, err.message);
        }
    };

    await deleteOldInFolder('asistencia', asistencia);
    await deleteOldInFolder('incidentes', incidentes);
    await deleteOldInFolder('visitas', visitas);

    console.log(`🧹 Limpieza completada. Fotos eliminadas: ${deletedCount}`);
    return deletedCount;
};

// ─── Sincronización Manual (Borrar registros de Firestore si la foto en Storage no existe) ───
export const syncDatabaseWithStorage = async (onProgress) => {
    console.log("🔄 Iniciando sincronización de base de datos con Storage...");
    let checked = 0;
    let deleted = 0;
    let total = 0;

    // ── Primera pasada: limpiar registros fantasma de 'fotos' ──
    try {
        const snap = await getDocs(collection(db, 'fotos'));
        total += snap.size;

        const chunks = [];
        for (let i = 0; i < snap.docs.length; i += 10) {
            chunks.push(snap.docs.slice(i, i + 10));
        }

        for (const chunk of chunks) {
            await Promise.all(chunk.map(async (docSnap) => {
                const data = docSnap.data();
                if (data.path) {
                    const fileRef = ref(storage, data.path);
                    try {
                        await getDownloadURL(fileRef);
                    } catch (err) {
                        const isNotFound = err.code === 'storage/object-not-found' ||
                            err.message.includes('not found') || err.message.includes('403') || err.message.includes('404');
                        if (isNotFound) {
                            try {
                                await deleteDoc(doc(db, 'fotos', docSnap.id));
                                deleted++;
                            } catch (e) {
                                console.error(`No se pudo borrar el doc ${docSnap.id}:`, e);
                            }
                        }
                    }
                }
                checked++;
            }));
            if (onProgress) onProgress(checked, total, deleted);
        }
    } catch (err) {
        console.error("❌ Error en limpieza de fotos:", err);
    }

    // ── Segunda pasada: limpiar registros fantasma de 'incidents' ──
    try {
        const snapInc = await getDocs(collection(db, 'incidents'));
        total += snapInc.size;

        const chunksInc = [];
        for (let i = 0; i < snapInc.docs.length; i += 10) {
            chunksInc.push(snapInc.docs.slice(i, i + 10));
        }

        const deletedIncidentIds = [];
        for (const chunk of chunksInc) {
            await Promise.all(chunk.map(async (docSnap) => {
                const data = docSnap.data();
                if (data.fotoURL) {
                    try {
                        const urlPath = decodeURIComponent(data.fotoURL.split('/o/')[1]?.split('?')[0] || '');
                        if (urlPath) {
                            const fileRef = ref(storage, urlPath);
                            await getDownloadURL(fileRef);
                        }
                    } catch (err) {
                        const isNotFound = err.code === 'storage/object-not-found' ||
                            err.message.includes('not found') || err.message.includes('403') || err.message.includes('404');
                        if (isNotFound) {
                            try {
                                await deleteDoc(doc(db, 'incidents', docSnap.id));
                                deletedIncidentIds.push(docSnap.id);
                                deleted++;
                            } catch (e) {
                                console.error(`No se pudo borrar el incidente ${docSnap.id}:`, e);
                            }
                        }
                    }
                }
                checked++;
            }));
            if (onProgress) onProgress(checked, total, deleted);
        }
        if (deletedIncidentIds.length > 0) {
            await deleteVaultRecords('incidents', deletedIncidentIds).catch(() => {});
        }
    } catch (err) {
        console.error("❌ Error en limpieza de incidentes:", err);
    }

    console.log(`✅ Sincronización completada. Revisados: ${checked}. Eliminados: ${deleted}.`);
    return { total: checked, deleted };
};
