import { useEffect, useRef } from 'react';
import { getPendingRecords, deleteOfflineRecord, getPendingCount, updateOfflineRecord, isPhase2InFlight } from '../../services/offlineStorage';
import { db, auth } from '../../firebaseConfig';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { collection, query, where, getDocs, doc, deleteDoc, serverTimestamp, Timestamp, enableNetwork } from 'firebase/firestore';
import { fetchLocationName, addWatermarkToImage, fetchServerDate } from '../../utils/watermark';
import { getMillisFromDateTime, getTimeZoneFromCoords } from '../../utils/timezone';
import { uploadPhoto } from '../../services/storageService';
import { notifyVaultDeletionInCloud } from '../../services/reportVault';
import { resilientSetDoc, resilientBatchSet } from '../../services/resilientFirestore';
import { safeLocalSet, safeLocalRemove } from '../../utils/safeStorage';

// Direcciones que NO son válidas y deben re-geocodificarse al recuperar internet
const INVALID_ADDRESSES = ["Sin conexión a mapas", "Obteniendo dirección...", "GPS no disponible", "Ubicación registrada offline", "Ubicación desconocida"];
const isValidAddress = (a) => !!a && !INVALID_ADDRESSES.includes(a);

// Evita que una operación de red colgada (subida de foto, escritura) bloquee toda la cola
const withTimeout = (promise, ms, label) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout ${label} (${ms}ms)`)), ms))
]);

// Máximo de intentos para resolver la dirección
const MAX_ADDRESS_ATTEMPTS = 10;

export default function SyncManager() {
    const syncIntervalRef = useRef(null);
    const isSyncingRef = useRef(false);
    const refreshedAuthIdsRef = useRef(new Set());

    const runSyncCore = async () => {
        if (isSyncingRef.current) return;
        isSyncingRef.current = true;

        try {
            const isTechAdmin = (u) => Boolean(u) && (u.uid === 'admin_session_user' || u.email === 'admin@controlface.internal');

            // 0. Si hay red pero Firebase Auth no tiene sesión de empleado (o quedó la sesión técnica admin), intentar re-autenticar con credenciales de sesión
            if (navigator.onLine && (!auth.currentUser || isTechAdmin(auth.currentUser))) {
                try {
                    const pendingAuthStr = sessionStorage.getItem('_offline_pending_auth');
                    if (pendingAuthStr) {
                        const { email, password } = JSON.parse(pendingAuthStr);
                        if (email && password) {
                            console.log('🔄 [SyncManager] Re-autenticando usuario en Firebase antes de sincronizar...');
                            await signInWithEmailAndPassword(auth, email, password);
                            sessionStorage.removeItem('_offline_pending_auth');
                            console.log('✅ [SyncManager] Re-autenticación completada con éxito.');
                        }
                    }
                } catch (authErr) {
                    console.warn('⚠️ [SyncManager] No se pudo re-autenticar antes del sync:', authErr.message);
                }
            }

            // Si aún no hay usuario en Firebase Auth, retener la sincronización
            // para evitar errores de permisos ('Missing or insufficient permissions').
            if (!auth.currentUser) {
                console.log('⏳ [SyncManager] Sincronización en espera: se requiere sesión autenticada en Firebase.');
                isSyncingRef.current = false;
                return;
            }

            const pending = await getPendingRecords();
            if (pending.length === 0) {
                isSyncingRef.current = false;
                return;
            }

            console.log(`📡 Sincronizando ${pending.length} registros offline con prioridad inmediata en En Vivo...`);
            // Mínimo yield del event loop para asegurar socket activo
            await new Promise(resolve => setTimeout(resolve, 50));

            // Consultar hora NTP una sola vez por lote para no saturar servidores ni ralentizar el bucle
            let batchServerDate = null;
            let batchServerFetchMs = 0;
            try {
                batchServerDate = await fetchServerDate();
                batchServerFetchMs = Date.now();
            } catch (timeErr) {
                console.warn("⏳ [SyncManager] No se pudo obtener hora NTP inicial:", timeErr);
            }

            const currentAuthEmail = (auth.currentUser?.email || '').trim().toLowerCase();
            const isTechAdminActive = isTechAdmin(auth.currentUser);

            for (const record of pending) {
                // Evitar bloqueo mutuo en teléfonos compartidos: solo sincronizar registros del usuario autenticado
                // (si quedó sesión técnica admin con claim admin:true, permitir drenar la cola pendiente sin trancarla).
                const recordOwner = (record.metadata?.usuario || '').trim().toLowerCase();
                if (recordOwner && currentAuthEmail && !isTechAdminActive && recordOwner !== currentAuthEmail) {
                    console.log(`👤 [SyncManager] Registro ${record.id} pertenece a ${recordOwner} (sesión actual: ${currentAuthEmail}). Se mantiene en espera sin bloquear la cola.`);
                    continue;
                }
                // Si el registro actual está subiendo en Fase 2 en primer plano, omitirlo en esta pasada
                // para no duplicar la subida y permitir drenar los demás registros pendientes.
                if (isPhase2InFlight(record.id)) {
                    console.log(`⏳ [SyncManager] Registro ${record.id} ya está subiendo en Fase 2 activa. Continuando con la cola.`);
                    continue;
                }
                // Si está en cuarentena tras >= 20 fallos permanentes, esperar 30 min entre reintentos para no martillar Firestore cada 10s
                if (record.quarantined === true) {
                    const lastRetry = record.lastQuarantineRetryAt || 0;
                    if (Date.now() - lastRetry < 30 * 60 * 1000) {
                        continue;
                    }
                    await updateOfflineRecord(record.id, { lastQuarantineRetryAt: Date.now() }).catch(() => {});
                }
                let didCallNominatim = false;
                try {
                    console.log(`🔄 Sincronizando registro ${record.id}...`);
                    
                    let localidad = record.metadata?.localidad || "";
                    const latitud = Number(record.latitude !== undefined ? record.latitude : (record.metadata?.latitud || 0));
                    const longitud = Number(record.longitude !== undefined ? record.longitude : (record.metadata?.longitud || 0));
                    const hasCoords = latitud !== 0 || longitud !== 0;
                    const attempts = (record.syncAttempts || 0) + 1;
                    let address = null;

                    // Determinar gpsStatus explícito
                    let finalGpsStatus = record.metadata?.gpsStatus;
                    if (!finalGpsStatus) {
                        finalGpsStatus = (latitud !== 0 || longitud !== 0) ? 'exacto' : 'sin_gps';
                    }

                    // 1. Preparar metadatos base actualizados
                    const finalMetadata = {
                        ...record.metadata,
                        localidad: localidad,
                        latitud: latitud,
                        longitud: longitud,
                        gpsStatus: finalGpsStatus
                    };

                    // 2. Determinar colección y ID determinístico para evitar duplicados
                    let collectionName = 'attendance';
                    if (record.mode === 'incident') collectionName = 'incidents';
                    else if (record.mode === 'visita') collectionName = 'visitas';

                    const safeEmail = (finalMetadata.usuario || '').replace(/[@.]/g, '-');
                    const safeFecha = (finalMetadata.fecha || '').replace(/\//g, '-');
                    const safeHora = (finalMetadata.hora || '').replace(/:/g, '-').replace(/\s/g, '');
                    const baseDocId = `${safeEmail}_${safeFecha}_${safeHora}`;
                    const deterministicDocId = (finalMetadata.isAutoExit === true || record.isAutoExit === true)
                        ? `${baseDocId}_autoclose`
                        : baseDocId;

                    // 3. Convertir fecha/hora capturada a un objeto Timestamp nativo de Firestore
                    let localDate = null;
                    if (record.capturedAt) {
                        const parsed = new Date(record.capturedAt);
                        if (!isNaN(parsed.getTime())) {
                            localDate = parsed;
                        }
                    }
                    if (!localDate && finalMetadata.fecha) {
                        const ms = getMillisFromDateTime(finalMetadata.fecha, finalMetadata.hora);
                        if (ms > 0) {
                            localDate = new Date(ms);
                        }
                    }
                    if (!localDate && typeof finalMetadata.timestamp === 'number' && !isNaN(finalMetadata.timestamp)) {
                        localDate = new Date(finalMetadata.timestamp);
                    }
                    if (!localDate || isNaN(localDate.getTime())) {
                        localDate = new Date();
                    }
                    let finalTimestamp;
                    try {
                        finalTimestamp = Timestamp.fromDate(localDate);
                    } catch (tsErr) {
                        console.warn("⚠️ Falló Timestamp.fromDate, usando Timestamp.now():", tsErr);
                        finalTimestamp = Timestamp.now();
                    }

                    // 2.5 Resolución PREVENTIVA de conflictos con registro manual del admin ANTES de Fase 1 / uploadPhoto
                    // Así evitamos que Fase 1 o uploadPhoto sobrescriban 'ENTRADA MANUAL DE DATOS' o borren comentarioAdmin/applyLunch.
                    const rescuedManualFields = {};
                    const manualDocsToDeleteAfterSync = [];
                    let preserveAdminEditedTime = false;
                    const normUserConflict = (finalMetadata.usuario || '').trim().toLowerCase();
                    if (!record.photoOnly && collectionName === 'attendance' && (finalMetadata.tipo === 'Entrada' || finalMetadata.tipo === 'Salida') && normUserConflict) {
                        try {
                            const conflictQuery = query(
                                collection(db, 'attendance'),
                                where('usuario', '==', normUserConflict),
                                where('fecha', '==', finalMetadata.fecha),
                                where('tipo', '==', finalMetadata.tipo)
                            );
                            const conflictSnap = await withTimeout(getDocs(conflictQuery), 3500, 'conflictos');

                            if (!conflictSnap.empty) {
                                for (const existingDoc of conflictSnap.docs) {
                                    const existingData = existingDoc.data();
                                    const esManual = (existingData.localidad || '') === 'ENTRADA MANUAL DE DATOS';

                                    if (esManual) {
                                        if (existingData.comentarioAdmin) {
                                            rescuedManualFields.comentarioAdmin = existingData.comentarioAdmin;
                                            console.log(`💬 [Sync] Comentario admin preservado del registro manual: "${existingData.comentarioAdmin}".`);
                                        }
                                        if (existingData.applyLunch !== undefined) {
                                            rescuedManualFields.applyLunch = existingData.applyLunch;
                                            console.log(`🍽️ [Sync] Estado de almuerzo preservado del registro manual: ${existingData.applyLunch}.`);
                                        }
                                        if (existingData.observacion && existingData.observacion !== "Añadido manualmente") {
                                            rescuedManualFields.observacionManual = existingData.observacion;
                                        }
                                        if (existingDoc.id !== deterministicDocId) {
                                            manualDocsToDeleteAfterSync.push(existingDoc.id);
                                        }
                                    } else if (existingDoc.id === deterministicDocId) {
                                        if (existingData.comentarioAdmin) rescuedManualFields.comentarioAdmin = existingData.comentarioAdmin;
                                        if (existingData.applyLunch !== undefined) rescuedManualFields.applyLunch = existingData.applyLunch;
                                        if (existingData.isHoraEditada === true) {
                                            preserveAdminEditedTime = true;
                                            console.log(`🛡️ [Sync] Preservando hora editada por admin en ${deterministicDocId}.`);
                                        }
                                    } else {
                                        console.log(`ℹ️ [Sync] Registro existente ${existingDoc.id} no es manual. Se conserva.`);
                                    }
                                }
                            }
                        } catch (conflictErr) {
                            console.warn('[Sync] No se pudo verificar conflictos manuales:', conflictErr.message);
                        }
                    }

                    // Aplicar datos rescatados del registro manual al payload base
                    Object.assign(finalMetadata, rescuedManualFields);

                    // ⚡⚡⚡ FASE 1: IMPACTO INMEDIATO EN 'EN VIVO' (SDK + Fallback HTTPS REST) ⚡⚡⚡
                    // Si el registro aún no existe en Firestore, escribirlo de INMEDIATO
                    // para que el supervisor lo vea aparecer instantáneamente en su pantalla.
                    if (!record.photoOnly && !preserveAdminEditedTime) {
                        const immediateDocData = {
                            ...finalMetadata,
                            latitud: latitud,
                            longitud: longitud,
                            localidad: localidad || 'Ubicación registrada offline',
                            timestamp: finalTimestamp,
                            metodo: 'offline-sync',
                            sincronizadoAt: serverTimestamp(),
                            updatedAt: serverTimestamp(),
                            syncStatus: 'en_vivo_inmediato',
                            photoPending: (record.savePhoto && !record.uploadedPhotoURL) ? true : false
                        };
                        try {
                            if (record.mode === 'visita') {
                                const visitAttendanceImmediate = { ...immediateDocData };
                                if (visitAttendanceImmediate.tipo === 'Llegada Cliente') visitAttendanceImmediate.tipo = 'En Cliente';
                                if (visitAttendanceImmediate.tipo === 'Salida Cliente') visitAttendanceImmediate.tipo = 'En Tránsito';
                                await resilientBatchSet([
                                    { collectionName: 'visitas', docId: deterministicDocId, data: immediateDocData, merge: true },
                                    { collectionName: 'attendance', docId: deterministicDocId, data: visitAttendanceImmediate, merge: true }
                                ], { sdkTimeoutMs: 3200, restTimeoutMs: 6500, label: 'sync-fase1-visita' });
                            } else {
                                await resilientSetDoc(collectionName, deterministicDocId, immediateDocData, {
                                    merge: true,
                                    sdkTimeoutMs: 3200,
                                    restTimeoutMs: 6500,
                                    label: 'sync-fase1'
                                });
                            }
                            console.log(`⚡ [En Vivo Inmediato] Marcación ${deterministicDocId} reflejada en pantalla en 0ms!`);
                        } catch (fase1Err) {
                            console.warn("⚠️ [Fase 1] Confirmación del servidor demorada:", fase1Err.message);
                        }
                    }

                    // ════ FASE 2: ENRIQUECIMIENTO ASÍNCRONO (DIRECCIÓN, WATERMARK, STORAGE) ════
                    // Ahora que el registro ya está visible en En Vivo, resolvemos dirección y foto sin prisas

                    // Geocodificación inversa si hay coordenadas y la dirección aún no es válida
                    const originalLocalidad = record.metadata?.localidad || "";
                    const hadInvalidAddressAtCapture = !record.watermarkHasValidAddress || !isValidAddress(originalLocalidad);

                    if (hasCoords) {
                        if (!isValidAddress(localidad)) {
                            try {
                                didCallNominatim = true;
                                address = await fetchLocationName(latitud, longitud);
                                if (isValidAddress(address)) {
                                    localidad = address;
                                    finalMetadata.localidad = address;
                                }
                            } catch (err) {
                                console.warn("Geocodificación omitida en sincronización:", err);
                            }
                        }
                    } else {
                        if (!localidad || localidad === "Obteniendo dirección..." || localidad === "Sin conexión a mapas") {
                            localidad = "GPS no disponible";
                            finalMetadata.localidad = localidad;
                        }
                    }

                    const addressResolved = !hasCoords || isValidAddress(localidad);

                    // ⚡ CORRECCIÓN INMEDIATA DE DIRECCIÓN: se escribe en Firestore apenas se resuelve,
                    // SIN esperar la subida de la foto (que puede tardar con red móvil inestable).
                    if (hasCoords && addressResolved && localidad !== originalLocalidad) {
                        try {
                            const addressUpdate = {
                                localidad,
                                usuario: finalMetadata.usuario,
                                updatedAt: serverTimestamp()
                            };
                            if (record.mode === 'visita') {
                                await resilientBatchSet([
                                    { collectionName: 'visitas', docId: deterministicDocId, data: addressUpdate, merge: true },
                                    { collectionName: 'attendance', docId: deterministicDocId, data: addressUpdate, merge: true }
                                ], { sdkTimeoutMs: 3000, restTimeoutMs: 6000, label: 'sync-direccion-visita' });
                            } else {
                                await resilientSetDoc(collectionName, deterministicDocId, addressUpdate, {
                                    merge: true,
                                    sdkTimeoutMs: 3000,
                                    restTimeoutMs: 6000,
                                    label: 'sync-direccion'
                                });
                            }
                            console.log(`📍 [Sync] Dirección corregida en ${collectionName}/${deterministicDocId}: ${localidad}`);
                        } catch (addrErr) {
                            console.warn("⚠️ [Sync] Corrección de dirección pendiente de confirmación:", addrErr.message);
                        }
                        // Persistir la dirección resuelta localmente, marcando que la foto aún debe re-estamparse
                        await updateOfflineRecord(record.id, {
                            metadata: { ...record.metadata, localidad },
                            needsWatermarkRefresh: true
                        });
                    }

                    // Foto: reutilizar URL si ya se subió en un intento previo
                    let photoURL = record.uploadedPhotoURL || null;

                    // ⚡ SUBIDA INMEDIATA DE FOTO: Se sube desde el intento 1 sin aplazamientos artificiales
                    if (record.savePhoto && record.image && !photoURL) {
                        // record.image YA TIENE la marca de agua original completa (logo, fecha, coordenadas y badge)
                        let finalImage = record.image;

                        // Re-aplicar marca de agua si la marcación original carecía de dirección válida y ahora ya tenemos una dirección real
                        const shouldRestampWatermark = hasCoords && isValidAddress(localidad) && (
                            hadInvalidAddressAtCapture ||
                            record.needsWatermarkRefresh === true ||
                            localidad !== originalLocalidad
                        );

                        if (shouldRestampWatermark) {
                            try {
                                let watermarkMode = 'entry';
                                if (record.mode === 'incident') watermarkMode = 'incident';
                                else if (record.mode === 'visita') watermarkMode = record.metadata?.tipo;
                                else if (record.metadata?.tipo === 'Salida') watermarkMode = 'exit';

                                // Usar la imagen limpia si existe en caché, de lo contrario la estampada
                                const baseImg = record.rawImage || record.image;
                                finalImage = await addWatermarkToImage(baseImg, {
                                    employeeId: record.metadata?.usuario,
                                    timestamp: record.watermarkTimestamp || ((record.metadata?.fecha || '') + ', ' + (record.metadata?.hora || '')),
                                    coords: `${latitud.toFixed(5)}, ${longitud.toFixed(5)}`,
                                    locationLabel: record.locationLabel || 'UBICACION',
                                    locationName: localidad,
                                    mode: watermarkMode
                                });
                                await updateOfflineRecord(record.id, {
                                    image: finalImage,
                                    watermarkHasValidAddress: true,
                                    needsWatermarkRefresh: false
                                });
                            } catch (err) {
                                console.warn("Error aplicando watermark corregido, conservando imagen original con marca:", err);
                                finalImage = record.image;
                            }
                        }

                        // Subir imagen a Storage usando uploadPhoto con garantía atómica de fila en Firestore (25s)
                        let photoUploadError = null;
                        try {
                            const category = record.mode === 'visita' ? 'Visita' : (record.mode === 'incident' ? 'incidente' : (finalMetadata.tipo || 'asistencia'));
                            photoURL = await withTimeout(uploadPhoto(
                                finalImage,
                                category,
                                finalMetadata.usuario,
                                finalMetadata.fecha,
                                finalMetadata.hora,
                                {
                                    deterministicDocId,
                                    collectionName,
                                    tipoRegistro: finalMetadata.tipo,
                                    localidad: localidad || 'Ubicación registrada offline',
                                    latitud,
                                    longitud,
                                    gpsStatus: finalGpsStatus,
                                    capturedAt: record.capturedAt,
                                    observacion: finalMetadata.observacion,
                                    descripcion: finalMetadata.descripcion,
                                    ensureFirestoreRecord: !record.photoOnly,
                                    baseDocData: !record.photoOnly ? {
                                        ...finalMetadata,
                                        localidad: localidad || 'Ubicación registrada offline',
                                        latitud,
                                        longitud,
                                        timestamp: finalTimestamp,
                                        metodo: 'offline-sync',
                                        sincronizadoAt: serverTimestamp(),
                                        updatedAt: serverTimestamp(),
                                        syncStatus: 'completado'
                                    } : null
                                }
                            ), 25000, 'foto');
                            console.log(`✅ Foto sincronizada vía uploadPhoto: ${photoURL}`);
                            // Guardar progreso: la foto ya no se vuelve a subir en próximos intentos y resetea fallos permanentes
                            await updateOfflineRecord(record.id, { uploadedPhotoURL: photoURL, permanentFailures: 0 });
                        } catch (err) {
                            photoURL = null;
                            photoUploadError = err;
                            console.error("Error subiendo foto en sincronización offline:", err);
                        }

                        if (photoUploadError) {
                            const errMsg = (photoUploadError?.message || '').toLowerCase();
                            const errCode = (photoUploadError?.code || '').toLowerCase();

                            // Si el token expiró tras horas en suspensión, intentar renovarlo una sola vez por ciclo en RAM;
                            // si el refresh resuelve y vuelve a fallar con unauthorized/unauthenticated (ej: tamaño/MIME), contarlo como fallo persistente.
                            const isAuthErr = errCode === 'storage/unauthenticated' || errCode === 'storage/unauthorized';
                            if (isAuthErr && !refreshedAuthIdsRef.current.has(record.id)) {
                                console.warn(`🔐 [SyncManager] Error de autorización al subir foto del registro ${record.id}. Renovando token...`);
                                try {
                                    if (auth.currentUser) {
                                        await auth.currentUser.getIdToken(true);
                                        refreshedAuthIdsRef.current.add(record.id);
                                    }
                                } catch {
                                    // Si getIdToken falló por microcorte de red, no quemar el intento
                                }
                                break;
                            }

                            const isNetworkFail = !isAuthErr && (
                                !navigator.onLine ||
                                photoUploadError?.name === 'TypeError' ||
                                errCode === 'storage/retry-limit-exceeded' ||
                                errCode === 'storage/unknown' ||
                                errCode === 'storage/canceled' ||
                                errCode === 'storage/internal-error' ||
                                errMsg.includes('retry-limit') ||
                                errMsg.includes('network') ||
                                errMsg.includes('timeout') ||
                                errMsg.includes('failed to fetch') ||
                                errMsg.includes('load failed') ||
                                errMsg.includes('unavailable') ||
                                errMsg.includes('offline') ||
                                errMsg.includes('abort') ||
                                errMsg.includes('500') ||
                                errMsg.includes('502') ||
                                errMsg.includes('503') ||
                                errMsg.includes('504') ||
                                errMsg.includes('429')
                            );

                            if (isNetworkFail) {
                                console.warn(`⏳ [SyncManager] Fallo transitorio de red al subir foto del registro ${record.id}. Pausando cola FIFO para no adelantar fotos posteriores.`);
                                // No incrementa fallos permanentes; falta de señal o celular apagado nunca penaliza una foto válida
                                break;
                            } else {
                                const permFailures = (record.permanentFailures || 0) + 1;
                                console.warn(`⚠️ [SyncManager] Fallo persistente #${permFailures} en registro ${record.id}`);
                                if (permFailures >= 20) {
                                    console.error(`🚨 [SyncManager] Registro ${record.id} alcanzó 20 fallos no recuperables. Se pone en cuarentena al final de la cola (sin borrar) para liberar nuevos registros.`);
                                    await updateOfflineRecord(record.id, {
                                        permanentFailures: permFailures,
                                        quarantined: true,
                                        lastQuarantineRetryAt: Date.now()
                                    });
                                    // Pasa al final de la cola; saltar este tick y permitir continuar con el siguiente registro
                                    continue;
                                } else {
                                    await updateOfflineRecord(record.id, { permanentFailures: permFailures });
                                    // Mientras no alcance 20, protegemos el orden estricto deteniendo la cola
                                    break;
                                }
                            }
                        }
                    }

                    // Si el registro venía marcado savePhoto:true pero no tiene imagen en disco, no bloquear la cola FIFO
                    const hasPhotoPayload = Boolean(record.savePhoto && record.image);
                    const photoDone = !hasPhotoPayload || !!photoURL;
                    // Apenas la foto esté lista (o no exista imagen recuperable), el registro offline se da por completado
                    const canFinish = photoDone;

                    // ── MODO PHOTO ONLY: Actualizar fotoURL Y DIRECCIÓN CORREGIDA en Firestore ──
                    if (record.photoOnly) {
                        const photoOnlyUpdates = {
                            usuario: finalMetadata.usuario,
                            syncStatus: canFinish ? 'completado' : 'pendiente_enriquecimiento',
                            sincronizadoAt: serverTimestamp(),
                            updatedAt: serverTimestamp()
                        };
                        if (photoURL) {
                            photoOnlyUpdates.fotoURL = photoURL;
                            photoOnlyUpdates.photoPending = false;
                        } else if (!hasPhotoPayload) {
                            photoOnlyUpdates.photoPending = false;
                        }
                        if (isValidAddress(localidad)) {
                            photoOnlyUpdates.localidad = localidad;
                        }

                        console.log(`📸 [photoOnly] Actualizando ${collectionName}/${deterministicDocId}:`, photoOnlyUpdates);
                        if (record.mode === 'visita') {
                            // Escritura atómica en 'visitas' y 'attendance' con fallback HTTPS REST
                            await resilientBatchSet([
                                { collectionName: 'visitas', docId: deterministicDocId, data: photoOnlyUpdates, merge: true },
                                { collectionName: 'attendance', docId: deterministicDocId, data: photoOnlyUpdates, merge: true }
                            ], { sdkTimeoutMs: 3500, restTimeoutMs: 7000, label: 'photoOnly-visita-batch' });
                        } else {
                            await resilientSetDoc(collectionName, deterministicDocId, photoOnlyUpdates, {
                                merge: true,
                                sdkTimeoutMs: 3500,
                                restTimeoutMs: 7000,
                                label: 'photoOnly'
                            });
                        }

                        if (canFinish) {
                            await deleteOfflineRecord(record.id);
                            console.log(`✅ Registro photoOnly ${record.id} completado.`);
                        } else {
                            await updateOfflineRecord(record.id, { syncAttempts: attempts });
                            console.warn(`⚠️ [photoOnly] Registro ${record.id} pendiente de foto. Pausando cola FIFO para respetar orden cronológico.`);
                            break;
                        }
                        continue;
                    }


                    // --- AUDITORÍA DE RELOJ OFFLINE (Anti-manipulación de hora) ---
                    let gpsAnomalies = Array.isArray(finalMetadata.gpsAnomalies) ? [...finalMetadata.gpsAnomalies] : [];
                    let isSuspiciousGPS = finalMetadata.isSuspiciousGPS || false;
                    let timeTamperingDetails = null;

                    // Detectar si la marcación proviene del extranjero (ej: España)
                    const recordLat = latitud || finalMetadata.latitud || 0;
                    const recordLng = longitud || finalMetadata.longitud || 0;
                    const recordTz = getTimeZoneFromCoords(recordLat, recordLng);
                    const isInternational = recordTz !== 'America/Bogota' || /España|Burgos|Madrid|Barcelona/i.test(finalMetadata.localidad || '');

                    try {
                        let networkDate = batchServerDate;
                        if (networkDate && batchServerFetchMs > 0) {
                            const elapsed = Date.now() - batchServerFetchMs;
                            networkDate = new Date(networkDate.getTime() + elapsed);
                        }
                        // Solo auditar si NO es marcación en otro huso horario internacional
                        if (!isInternational && networkDate && networkDate instanceof Date && !isNaN(networkDate.getTime()) && localDate) {
                            const diffMs = localDate.getTime() - networkDate.getTime();
                            // Si la fecha capturada en el teléfono está en el FUTURO respecto al servidor (> 15 min)
                            if (diffMs > 15 * 60 * 1000) {
                                if (!gpsAnomalies.includes("ERR-08")) {
                                    gpsAnomalies.push("ERR-08");
                                }
                                isSuspiciousGPS = true;
                                timeTamperingDetails = `Desfase horario offline: registro ${(diffMs / 60000).toFixed(1)} min por delante del servidor`;
                                console.warn(`🚨 [Sync Clock Audit] Manipulación de hora detectada: ${timeTamperingDetails}`);
                            }
                        }
                    } catch (timeAuditErr) {
                        console.log("No se pudo auditar reloj offline por latencia de red:", timeAuditErr);
                    }

                    const docData = {
                        ...finalMetadata,
                        localidad: localidad,
                        sincronizadoAt: serverTimestamp(),
                        updatedAt: serverTimestamp(),
                        sincronizadoAtLocal: new Date().toISOString(),
                        metodo: 'offline-sync',
                        latitud: latitud || finalMetadata.latitud || 0,
                        longitud: longitud || finalMetadata.longitud || 0,
                        timestamp: finalTimestamp,
                        gpsAnomalies: gpsAnomalies,
                        isSuspiciousGPS: isSuspiciousGPS
                    };

                    if (preserveAdminEditedTime) {
                        delete docData.hora;
                        delete docData.fecha;
                        delete docData.timestamp;
                        delete docData.recordMs;
                        delete docData.horaOriginal;
                        delete docData.isHoraEditada;
                        delete docData.motivoEdicionHora;
                    }
                    
                    if (timeTamperingDetails) {
                        docData.timeTamperingDetails = timeTamperingDetails;
                    }
                    
                    if (photoURL) {
                        docData.fotoURL = photoURL;
                        docData.photoPending = false;
                    } else if (hasPhotoPayload) {
                        docData.photoPending = true;
                    } else {
                        docData.photoPending = false;
                    }
                    docData.syncStatus = canFinish ? 'completado' : 'pendiente_enriquecimiento';

                    // Doble registro para visitas: Colección 'visitas' (original) y 'attendance' (visor) con fallback HTTPS REST
                    if (record.mode === 'visita') {
                        const attendanceData = { ...docData };
                        if (attendanceData.tipo === 'Llegada Cliente') attendanceData.tipo = 'En Cliente';
                        if (attendanceData.tipo === 'Salida Cliente') attendanceData.tipo = 'En Tránsito';

                        await resilientBatchSet([
                            { collectionName: 'visitas', docId: deterministicDocId, data: docData, merge: true },
                            { collectionName: 'attendance', docId: deterministicDocId, data: attendanceData, merge: true }
                        ], { sdkTimeoutMs: 3500, restTimeoutMs: 7000, label: 'sync-visitas-batch' });
                        console.log(`✅ Registro en 'visitas' y 'attendance' guardado como: ${attendanceData.tipo}`);
                    } else {
                        // Guardado normal para asistencia e incidentes (SDK + Fallback HTTPS REST)
                        await resilientSetDoc(collectionName, deterministicDocId, docData, {
                            merge: true,
                            sdkTimeoutMs: 3500,
                            restTimeoutMs: 7000,
                            label: 'sync-registro'
                        });
                    }
                    console.log(`✅ Documento ${deterministicDocId} guardado/actualizado.`);

                    // Ahora sí, confirmado el documento fusionado real, eliminar los registros manuales provisionales duplicados
                    if (manualDocsToDeleteAfterSync.length > 0) {
                        for (const oldManualId of manualDocsToDeleteAfterSync) {
                            try {
                                await deleteDoc(doc(db, 'attendance', oldManualId));
                                notifyVaultDeletionInCloud('merge_manual_attendance', ['attendance']).catch(() => {});
                                console.log(`🔄 [Sync] Registro manual provisional (${oldManualId}) fusionado y eliminado tras confirmar (${deterministicDocId}).`);
                            } catch (delErr) {
                                console.warn(`⚠️ [Sync] No se pudo eliminar registro manual antiguo ${oldManualId}:`, delErr.message);
                            }
                        }
                    }

                    // 6. Limpiar local o preservar en cola si falta la foto o la dirección real
                    if (!canFinish) {
                        console.warn(`⚠️ [Sync] Pendiente para ${deterministicDocId} (foto: ${photoDone ? 'OK' : 'NO'}, dirección: ${addressResolved ? 'OK' : 'NO'}). Se preserva en cola como photoOnly y se pausa FIFO.`);
                        await updateOfflineRecord(record.id, { photoOnly: true, syncAttempts: attempts });
                        break;
                    } else {
                        await deleteOfflineRecord(record.id);
                        console.log(`✅ Registro ${record.id} sincronizado con éxito.`);
                    }

                    // 7. Actualizar localStorage con la hora REAL del registro
                    const recordMs = localDate ? localDate.getTime() : Date.now();
                    const isVisita = record.mode === 'visita';
                    const isGeneral = !isVisita && (finalMetadata.tipo === 'Entrada' || finalMetadata.tipo === 'Salida');

                    if (finalMetadata.usuario && (isVisita || isGeneral)) {
                        const rawUser = finalMetadata.usuario;
                        const normUser = rawUser.trim().toLowerCase();
                        const keys = rawUser !== normUser ? [normUser, rawUser] : [normUser];
                        const typeKey = isVisita ? 'lastRutaType_' : 'lastAttendanceType_';
                        const timeKey = isVisita ? 'lastRutaTime_' : 'lastAttendanceTime_';

                        for (const k of keys) {
                            // No resucitar una visita cerrada si ya existe una Salida general posterior o simultánea
                            if (isVisita) {
                                const lastAttType = (localStorage.getItem(`lastAttendanceType_${k}`) || '').trim().toLowerCase();
                                const lastAttTime = parseInt(localStorage.getItem(`lastAttendanceTime_${k}`) || '0', 10);
                                if (lastAttType === 'salida' && lastAttTime >= recordMs) {
                                    continue;
                                }
                            }
                            const prev = parseInt(localStorage.getItem(`${timeKey}${k}`) || '0', 10);
                            if (recordMs >= prev) {
                                safeLocalSet(`${typeKey}${k}`, finalMetadata.tipo);
                                safeLocalSet(`${timeKey}${k}`, recordMs.toString());
                                if (isVisita) {
                                    if (finalMetadata.tipo === 'Llegada Cliente') {
                                        safeLocalSet(`lastRutaLocation_${k}`, finalMetadata.localidad || 'Cliente');
                                    } else if (finalMetadata.tipo === 'Salida Cliente') {
                                        safeLocalRemove(`lastRutaLocation_${k}`);
                                    }
                                }
                            }
                        }

                        console.log(`📱 localStorage actualizado para ${normUser}: ${finalMetadata.tipo} (${recordMs})`);
                    }

                } catch (error) {
                    console.error(`❌ Error sincronizando registro ${record.id}:`, error);
                    const errCode = (error?.code || '').toLowerCase();
                    const errMsg = (error?.message || '').toLowerCase();
                    const isTransientNetwork = !navigator.onLine ||
                        error?.name === 'TypeError' ||
                        errCode === 'unavailable' ||
                        errCode === 'deadline-exceeded' ||
                        errCode === 'unauthenticated' ||
                        errMsg.includes('network') ||
                        errMsg.includes('timeout') ||
                        errMsg.includes('failed to fetch') ||
                        errMsg.includes('load failed') ||
                        errMsg.includes('offline') ||
                        errMsg.includes('abort') ||
                        errMsg.includes('401') ||
                        errMsg.includes('500') ||
                        errMsg.includes('502') ||
                        errMsg.includes('503') ||
                        errMsg.includes('504') ||
                        errMsg.includes('429');

                    if (!isTransientNetwork) {
                        const permFailures = (record.permanentFailures || 0) + 1;
                        if (permFailures >= 20) {
                            console.error(`🚨 [SyncManager] Registro ${record.id} alcanzó 20 fallos persistentes de Firestore. Enviando a cuarentena sin bloquear nuevos registros.`);
                            await updateOfflineRecord(record.id, {
                                permanentFailures: permFailures,
                                quarantined: true,
                                lastQuarantineRetryAt: Date.now()
                            });
                            continue;
                        } else {
                            await updateOfflineRecord(record.id, { permanentFailures: permFailures });
                        }
                    }
                    // Detener cola FIFO para no adelantar un registro posterior sobre uno pendiente de confirmar en Firestore
                    break;
                }
                
                // Pausa de 1.5 segundos entre cada registro ÚNICAMENTE si se llamó a Nominatim para respetar su rate limit (1 req/s)
                if (didCallNominatim) {
                    console.log("⏱️ Pausando 1.5s por rate-limit de Nominatim...");
                    await new Promise(resolve => setTimeout(resolve, 1500));
                }
            }
        } catch (err) {
            console.error("❌ Error general en sincronización:", err);
        } finally {
            isSyncingRef.current = false;
            
            // Limpiar cache de sincronización
            const pendingAfterSync = await getPendingCount();
            if (pendingAfterSync === 0) {
                console.log("🧹 Sync completado, toda la memoria limpiada");
            }
        }
    };

    // Candado multi-pestaña para impedir que dos pestañas del celular suban la misma foto en paralelo (HTTP 403)
    const startSync = async () => {
        if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
            try {
                await navigator.locks.request('cf_sync_queue_lock', { ifAvailable: true }, async (lock) => {
                    if (!lock) {
                        console.log('🔒 [SyncManager] Otra pestaña ya está sincronizando la cola.');
                        return;
                    }
                    await runSyncCore();
                });
                return;
            } catch {
                // Fallback a isSyncingRef en navegadores sin Web Locks
            }
        }
        await runSyncCore();
    };

    const startSyncRef = useRef(startSync);
    useEffect(() => {
        startSyncRef.current = startSync;
    });

    useEffect(() => {
        // Sync inicial si hay conexión
        if (navigator.onLine) {
            setTimeout(() => startSyncRef.current(), 1500);
        }

        const handleOnline = () => {
            enableNetwork(db).catch(() => {});
            startSyncRef.current();
            // Reintentos escalonados rápidos para móviles
            setTimeout(() => startSyncRef.current(), 800);
            setTimeout(() => startSyncRef.current(), 2500);
            setTimeout(() => startSyncRef.current(), 6000);
        };

        const handleOffline = () => {};

        const handleCustomTrigger = () => {
            if (navigator.onLine) {
                enableNetwork(db).catch(() => {});
                startSyncRef.current();
            }
        };

        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible' && navigator.onLine) {
                enableNetwork(db).catch(() => {});
                startSyncRef.current();
            }
        };

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        window.addEventListener('cf_trigger_sync', handleCustomTrigger);
        document.addEventListener('visibilitychange', handleVisibilityChange);

        syncIntervalRef.current = setInterval(() => {
            if (navigator.onLine) {
                startSyncRef.current();
            }
        }, 10000); // 10s para mayor agilidad en campo

        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
            window.removeEventListener('cf_trigger_sync', handleCustomTrigger);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            if (syncIntervalRef.current) {
                clearInterval(syncIntervalRef.current);
            }
        };
    }, []);

    return null;
}
