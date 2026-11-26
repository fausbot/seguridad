import { useState, useRef, useCallback, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { db, auth } from '../firebaseConfig';
import { collection, serverTimestamp, doc, getDoc, query, where, getDocs } from 'firebase/firestore';
import { Camera, MapPin, ArrowLeft, CheckCircle, Navigation, TriangleAlert } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { uploadPhoto } from '../services/storageService';
import { addWatermarkToImage, fetchServerDate, fetchLocationName } from '../utils/watermark';
import { getColombiaDateTime, getMillisFromDateTime, getTimeZoneFromCoords, getExactDate, COLOMBIA_TZ } from '../utils/timezone';
import { saveOfflineRecord, getPendingCount, deleteOfflineRecord, updateOfflineRecord, updateOfflineRecordGPS, getPendingRecords, markPhase2InFlight, unmarkPhase2InFlight } from '../services/offlineStorage';
import { acquireVariableCamera, releaseCamera, getCameraErrorInfo } from '../utils/cameraManager';
import OfflineReconnectBanner from '../components/dashboard/OfflineReconnectBanner';
import UpdateBadge from '../components/common/UpdateBadge';
import { getReliableLocation, MAX_FEED_ARRIVAL_ACCURACY } from '../utils/getReliableLocation';
import { resilientSetDoc, resilientBatchSet } from '../services/resilientFirestore';
import { safeLocalSet, safeLocalRemove } from '../utils/safeStorage';

export default function RutaDashboard() {
    const { currentUser, isOfflineUser, attemptAutoOnlineAuth } = useAuth();
    const navigate = useNavigate();
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const streamRef = useRef(null);
    const rutaCameraFacingRef = useRef('environment'); // ref para que startCamera siempre lea el valor actualizado
    const latestGpsRef = useRef({ latitude: 0, longitude: 0, timestamp: 0 });
    const arrivalGpsRef = useRef(null);
    const watchPositionIdRef = useRef(null);
    const bgWatchIdsRef = useRef(new Set());
    const modeRef = useRef(null);
    const handleStartActionRef = useRef(null);
    const isSavingRef = useRef(false);
    const isCapturingRef = useRef(false);
    const isStartingCameraRef = useRef(false);
    const cameraSessionIdRef = useRef(0);
    const lastStatusCheckRef = useRef(0);
    const checkVisitStatusRef = useRef(null);
    const currentUserRef = useRef(currentUser);
    const currentUserEmail = (currentUser?.email || '').trim().toLowerCase();
    useEffect(() => {
        currentUserRef.current = currentUser;
    }, [currentUser]);

    const [allowedActions, setAllowedActions] = useState({ entry: true, exit: false });
    const [hasActiveShift, setHasActiveShift] = useState(false); // DEFAULT FALSE para evitar turnos huerfanos (loophole)
    const [isLoadingShift, setIsLoadingShift] = useState(true);
    const [step, setStep] = useState('idle'); // idle, camera, preview, processing, success
    const [mode, setMode] = useState(null); // 'Llegada Cliente', 'Salida Cliente'
    const [observacion, setObservacion] = useState('');
    const [capturedData, setCapturedData] = useState(null);
    const [statusMessage, setStatusMessage] = useState('');
    const [rutaCameraFacing, setRutaCameraFacing] = useState(() => {
        try {
            const cached = JSON.parse(localStorage.getItem('company_storageSettings') || '{}');
            if (cached.ruta_camera_facing) {
                return cached.ruta_camera_facing;
            }
        } catch { /* ignore */ }
        return 'environment';
    });
    useEffect(() => {
        rutaCameraFacingRef.current = rutaCameraFacing;
    }, [rutaCameraFacing]);
    const [saveRuta, setSaveRuta] = useState(() => {
        try {
            const cached = JSON.parse(localStorage.getItem('company_storageSettings') || '{}');
            if (cached.storage_saveRuta !== undefined) return cached.storage_saveRuta !== false;
        } catch { /* ignore */ }
        return true;
    });
    const [sharing, setSharing] = useState(false);
    const [cameraLoading, setCameraLoading] = useState(false);
    const [cameraLoadingMsg, setCameraLoadingMsg] = useState('Activando cámara...');
    const [cameraError, setCameraError] = useState(null); // { type, title, message, canRetry }
    const [pendingMode, setPendingMode] = useState(null); // modo a usar cuando se reintenta
    const [savedOffline, setSavedOffline] = useState(false);

    useEffect(() => {
        // 📍 GPS Warm-Up Satelital Permanente y Alimentación de Memoria de Llegada en Ruta
        if (navigator.geolocation) {
            try {
                const watchId = navigator.geolocation.watchPosition(
                    (pos) => {
                        if (pos && pos.coords && pos.coords.latitude) {
                            const { latitude, longitude, accuracy, altitude, speed, heading } = pos.coords;
                            const numAcc = typeof accuracy === 'number' ? accuracy : 9999;
                            const ts = pos.timestamp || Date.now();
                            latestGpsRef.current = {
                                latitude,
                                longitude,
                                accuracy: numAcc,
                                altitude: altitude || null,
                                speed: speed || null,
                                heading: heading || null,
                                timestamp: ts
                            };

                            // Auto-alimentar memoria de llegada para interiores solo con fijaciones de alta confianza (<= 65m)
                            if (numAcc <= MAX_FEED_ARRIVAL_ACCURACY && latitude !== 0 && longitude !== 0) {
                                arrivalGpsRef.current = {
                                    coords: { latitude, longitude, accuracy: numAcc, altitude: altitude || null, speed: speed || null, heading: heading || null },
                                    timestamp: ts
                                };
                                try {
                                    localStorage.setItem('lastKnownGps', JSON.stringify({
                                        latitude,
                                        longitude,
                                        accuracy: numAcc,
                                        altitude: altitude || null,
                                        timestamp: ts
                                    }));
                                } catch { /* ignore */ }
                            }
                            console.log(`📍 [GPS Warm-Up Ruta] Coordenadas: ${latitude.toFixed(5)}, ${longitude.toFixed(5)} (±${Math.round(numAcc)}m)`);
                        }
                    },
                    (err) => console.warn("📍 [GPS Warm-Up Ruta] Esperando fijación...", err.message),
                    { enableHighAccuracy: true, maximumAge: 3000, timeout: 25000 }
                );
                watchPositionIdRef.current = watchId;
            } catch (e) {
                console.warn("📍 [GPS Warm-Up Ruta] Error iniciando rastreador:", e);
            }
        }

        const checkVisitStatus = async () => {
            lastStatusCheckRef.current = Date.now();
            const activeUser = currentUserRef.current;
            if (!activeUser) return;

            // Validar caché local inicial por si ruta_active ya fue desactivado
            try {
                const cachedSet = JSON.parse(localStorage.getItem('company_storageSettings') || '{}');
                if (cachedSet.ruta_active === false && !navigator.onLine) {
                    navigate('/dashboard', { replace: true });
                    return;
                }
            } catch { /* ignore */ }

            setIsLoadingShift(true);
            
            // 0. Refrescar configuración de cámara, almacenamiento y activación de Modo Visitas si hay red (timeout 2.5s)
            if (navigator.onLine) {
                try {
                    const snapCam = await Promise.race([
                        getDoc(doc(db, 'settings', 'employeeFields')),
                        new Promise((_, reject) => setTimeout(() => reject(new Error('Settings timeout')), 2500))
                    ]);
                    if (snapCam.exists()) {
                        const cfg = snapCam.data();
                        const facing = cfg.ruta_camera_facing || 'environment';
                        const shouldSaveRuta = cfg.storage_saveRuta !== false;
                        const isRutaActive = cfg.ruta_active === true;
                        setRutaCameraFacing(facing);
                        rutaCameraFacingRef.current = facing;
                        setSaveRuta(shouldSaveRuta);
                        try {
                            const prevCached = JSON.parse(localStorage.getItem('company_storageSettings') || '{}');
                            safeLocalSet('company_storageSettings', JSON.stringify({
                                ...prevCached,
                                ruta_active: isRutaActive,
                                ruta_camera_facing: facing,
                                storage_saveRuta: shouldSaveRuta
                            }));
                        } catch { /* ignore */ }
                        if (!isRutaActive) {
                            navigate('/dashboard', { replace: true });
                            return;
                        }
                    }
                } catch (err) {
                    console.warn("Usando configuración local de visitas (sin red o timeout):", err.message);
                }
            }

            const rawEmail = activeUser.email || '';
            const userEmail = rawEmail.trim().toLowerCase();

            const clearRutaStorage = () => {
                safeLocalRemove(`lastRutaType_${userEmail}`);
                if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaType_${rawEmail}`);
                safeLocalRemove(`lastRutaLocation_${userEmail}`);
                if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaLocation_${rawEmail}`);
                safeLocalRemove(`lastRutaTime_${userEmail}`);
                if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaTime_${rawEmail}`);
            };

            // ── 1. EVALUACIÓN LOCAL-FIRST (0 ms) ──────────────────────────────────
            // Si este teléfono ya tiene el turno activo del día en memoria, operamos de inmediato sin red.
            const attTypeLS = localStorage.getItem(`lastAttendanceType_${userEmail}`) || localStorage.getItem(`lastAttendanceType_${rawEmail}`);
            const attTimeLS = parseInt(localStorage.getItem(`lastAttendanceTime_${userEmail}`) || localStorage.getItem(`lastAttendanceTime_${rawEmail}`) || '0', 10);
            const rutaTypeLS = localStorage.getItem(`lastRutaType_${userEmail}`) || localStorage.getItem(`lastRutaType_${rawEmail}`);
            const rutaTimeLS = parseInt(localStorage.getItem(`lastRutaTime_${userEmail}`) || localStorage.getItem(`lastRutaTime_${rawEmail}`) || '0', 10);

            const nowMs = Date.now();
            const diffHoursAtt = attTimeLS > 0 ? (nowMs - attTimeLS) / (1000 * 60 * 60) : 999;
            const diffHoursRuta = rutaTimeLS > 0 ? (nowMs - rutaTimeLS) / (1000 * 60 * 60) : 999;

            // Hay turno activo legítimo local si marcó Entrada hace < 20h, o si tiene una Llegada Cliente hace < 16h
            const hasLocalActiveShift = (attTypeLS === 'Entrada' && diffHoursAtt <= 20) || (rutaTypeLS === 'Llegada Cliente' && diffHoursRuta <= 16);

            if (hasLocalActiveShift) {
                console.log(`⚡ [Ruta Local-First] Turno activo en memoria (${diffHoursAtt.toFixed(1)}h). Respuesta en 0 ms.`);
                setHasActiveShift(true);

                // Determinar el botón activo según la última acción de visita
                if (rutaTypeLS === 'Llegada Cliente' && diffHoursRuta <= 16) {
                    setAllowedActions({ entry: false, exit: true });
                } else {
                    setAllowedActions({ entry: true, exit: false });
                }
                setIsLoadingShift(false);
                return; // 🚀 Flujo completado al instante: cero peticiones a la red, cero riesgo de bloqueo.
            }

            // Si localmente hay una 'Salida' reciente (< 16h) y no hay visita abierta, el turno concluyó
            if (attTypeLS === 'Salida' && diffHoursAtt <= 16 && rutaTypeLS !== 'Llegada Cliente') {
                console.log("🛑 [Ruta Local-First] Salida general registrada hoy. Bloqueando visitas hasta nueva Entrada.");
                setAllowedActions({ entry: true, exit: false });
                setHasActiveShift(false);
                clearRutaStorage();
                setIsLoadingShift(false);
                return;
            }

            // ── 2. CASO ESPECIAL CLOUD-FALLBACK ──────────────────────────────────
            // Se ejecuta ÚNICAMENTE si el teléfono no tiene datos locales (celular nuevo o borrado de caché).
            console.log("☁️ [Ruta Cloud-Fallback] Verificando estado en la nube para dispositivo nuevo o sin caché...");

            const fetchWithTimeout = (promise, ms = 3000) => {
                return Promise.race([
                    promise,
                    new Promise((_, reject) => setTimeout(() => reject(new Error('Firebase Timeout')), ms))
                ]);
            };

            const getMillisAtt = (r) => {
                if (!r) return 0;
                const ts = r.timestamp;
                if (ts) {
                    if (typeof ts.toMillis === 'function') return ts.toMillis();
                    if (ts instanceof Date) return ts.getTime();
                    if (typeof ts === 'number') return ts;
                    if (typeof ts === 'string') {
                        const parsed = new Date(ts).getTime();
                        if (!isNaN(parsed)) return parsed;
                    }
                }
                return getMillisFromDateTime(r.fecha, r.hora);
            };

            try {
                let candidateAtt = [];

                // 2.1 Cola offline local
                try {
                    const pendingOff = await getPendingRecords();
                    if (Array.isArray(pendingOff)) {
                        const userOff = pendingOff.filter(r => {
                            const u = (r.metadata?.usuario || '').trim().toLowerCase();
                            return u === userEmail;
                        }).map(r => ({
                            tipo: r.metadata?.tipo || (r.mode === 'entry' ? 'Entrada' : 'Salida'),
                            fecha: r.metadata?.fecha,
                            hora: r.metadata?.hora,
                            timestamp: r.capturedAt || r.metadata?.timestamp
                        }));
                        candidateAtt.push(...userOff);
                    }
                } catch { /* ignore */ }

                // 2.2 Consultar registros recientes (hoy, ayer y mañana por husos horarios) por igualdad directa:
                // - Cero índices compuestos requeridos en Firebase
                // - Inmune al corte alfabético de IDs en días avanzados del mes (15..31)
                const fetchUserAttendance = async (email) => {
                    const DAY_MS = 24 * 60 * 60 * 1000;
                    const recentDates = [...new Set([
                        getColombiaDateTime(new Date()).fecha,
                        getColombiaDateTime(new Date(Date.now() - DAY_MS)).fecha,
                        getColombiaDateTime(new Date(Date.now() + DAY_MS)).fecha
                    ])];
                    const results = await Promise.allSettled(
                        recentDates.map(f =>
                            fetchWithTimeout(
                                getDocs(query(
                                    collection(db, "attendance"),
                                    where("usuario", "==", email),
                                    where("fecha", "==", f)
                                )),
                                3000
                            )
                        )
                    );
                    const docs = results.flatMap(r => (r.status === 'fulfilled' && r.value) ? r.value.docs : []);
                    return { empty: docs.length === 0, docs };
                };

                if (navigator.onLine && auth.currentUser) {
                    try {
                        const snapAtt = await fetchUserAttendance(userEmail);
                        if (snapAtt && !snapAtt.empty) {
                            candidateAtt.push(...snapAtt.docs.map(d => d.data()));
                        }

                        if (rawEmail && rawEmail !== userEmail) {
                            const snapRaw = await fetchUserAttendance(rawEmail);
                            if (snapRaw && !snapRaw.empty) {
                                candidateAtt.push(...snapRaw.docs.map(d => d.data()));
                            }
                        }
                    } catch (remoteAttErr) {
                        console.warn("⚠️ Error consultando asistencia remota en Ruta (conservando IndexedDB):", remoteAttErr.message);
                    }
                }

                if (candidateAtt.length > 0) {
                    candidateAtt.sort((a, b) => getMillisAtt(b) - getMillisAtt(a));

                    const generalRecords = candidateAtt.filter(r => {
                        const t = (r.tipo || '').toLowerCase().trim();
                        return t === 'entrada' || t === 'salida';
                    });
                    const routeRecords = candidateAtt.filter(r => {
                        const t = (r.tipo || '').toLowerCase().trim();
                        return t === 'en cliente' || t === 'en tránsito' || t === 'llegada cliente' || t === 'salida cliente';
                    });

                    let isCloudShiftActive = false;
                    let lastGeneralMs = 0;

                    if (generalRecords.length > 0) {
                        const lastGen = generalRecords[0];
                        lastGeneralMs = getMillisAtt(lastGen);
                        const diffH = lastGeneralMs > 0 ? (nowMs - lastGeneralMs) / (1000 * 60 * 60) : 999;
                        const tGen = (lastGen.tipo || '').toLowerCase().trim();
                        if (tGen === 'entrada' && diffH <= 20) {
                            isCloudShiftActive = true;
                        }
                    }

                    // Inferencia de turno activo si hay actividad de ruta reciente (< 16h) y posterior a la última Salida
                    if (!isCloudShiftActive && routeRecords.length > 0) {
                        const lastR = routeRecords[0];
                        const lastRMs = getMillisAtt(lastR);
                        const diffR = lastRMs > 0 ? (nowMs - lastRMs) / (1000 * 60 * 60) : 999;
                        if (diffR <= 16 && lastRMs > lastGeneralMs) {
                            isCloudShiftActive = true;
                        }
                    }

                    setHasActiveShift(isCloudShiftActive);

                    if (isCloudShiftActive) {
                        // Persistir en este teléfono para que nunca más vuelva a la red en este turno
                        safeLocalSet(`lastAttendanceType_${userEmail}`, 'Entrada');
                        safeLocalSet(`lastAttendanceTime_${userEmail}`, (lastGeneralMs || nowMs).toString());
                        if (rawEmail && rawEmail !== userEmail) {
                            safeLocalSet(`lastAttendanceType_${rawEmail}`, 'Entrada');
                            safeLocalSet(`lastAttendanceTime_${rawEmail}`, (lastGeneralMs || nowMs).toString());
                        }

                        // Determinar estado de la última visita
                        let lastRutaTipo = 'Salida Cliente';
                        let lastRutaMs = 0;
                        let lastRutaLoc = 'Cliente';
                        if (routeRecords.length > 0) {
                            const lastR = routeRecords[0];
                            const t = (lastR.tipo || '').toLowerCase().trim();
                            lastRutaTipo = (t === 'en cliente' || t === 'llegada cliente') ? 'Llegada Cliente' : 'Salida Cliente';
                            lastRutaMs = getMillisAtt(lastR);
                            lastRutaLoc = lastR.localidad || 'Cliente';
                        }

                        const diffRutaCloud = lastRutaMs > 0 ? (nowMs - lastRutaMs) / (1000 * 60 * 60) : 999;
                        if (lastRutaTipo === 'Llegada Cliente' && diffRutaCloud <= 16) {
                            setAllowedActions({ entry: false, exit: true });
                            safeLocalSet(`lastRutaType_${userEmail}`, 'Llegada Cliente');
                            safeLocalSet(`lastRutaTime_${userEmail}`, (lastRutaMs || nowMs).toString());
                            safeLocalSet(`lastRutaLocation_${userEmail}`, lastRutaLoc);
                            if (rawEmail && rawEmail !== userEmail) {
                                safeLocalSet(`lastRutaType_${rawEmail}`, 'Llegada Cliente');
                                safeLocalSet(`lastRutaTime_${rawEmail}`, (lastRutaMs || nowMs).toString());
                                safeLocalSet(`lastRutaLocation_${rawEmail}`, lastRutaLoc);
                            }
                        } else {
                            setAllowedActions({ entry: true, exit: false });
                            safeLocalSet(`lastRutaType_${userEmail}`, 'Salida Cliente');
                            safeLocalSet(`lastRutaTime_${userEmail}`, (lastRutaMs || nowMs).toString());
                            if (rawEmail && rawEmail !== userEmail) {
                                safeLocalSet(`lastRutaType_${rawEmail}`, 'Salida Cliente');
                                safeLocalSet(`lastRutaTime_${rawEmail}`, (lastRutaMs || nowMs).toString());
                            }
                        }
                    } else {
                        setAllowedActions({ entry: true, exit: false });
                        clearRutaStorage();
                    }
                } else {
                    setHasActiveShift(false);
                    setAllowedActions({ entry: true, exit: false });
                    clearRutaStorage();
                }
            } catch (cloudErr) {
                console.warn("⚠️ [Ruta Cloud-Fallback] Red no disponible, usando estado local de contingencia:", cloudErr.message);
                if (attTypeLS === 'Entrada' || rutaTypeLS === 'Llegada Cliente') {
                    setHasActiveShift(true);
                    setAllowedActions(rutaTypeLS === 'Llegada Cliente' ? { entry: false, exit: true } : { entry: true, exit: false });
                } else {
                    setHasActiveShift(false);
                    setAllowedActions({ entry: true, exit: false });
                }
            } finally {
                setIsLoadingShift(false);
            }
        };
        
        checkVisitStatusRef.current = checkVisitStatus;
        checkVisitStatus();

        const bgWatchIds = bgWatchIdsRef.current;
        const camSessionRef = cameraSessionIdRef;
        const videoNode = videoRef.current;
        return () => {
            camSessionRef.current += 1;
            if (videoNode) videoNode.srcObject = null;
            if (streamRef.current) {
                streamRef.current.getTracks().forEach((t) => {
                    try { t.stop(); } catch { /* ignore */ }
                    try { t.enabled = false; } catch { /* ignore */ }
                });
                streamRef.current = null;
            }
            if (watchPositionIdRef.current !== null && navigator.geolocation) {
                try { navigator.geolocation.clearWatch(watchPositionIdRef.current); } catch { /* ignore */ }
                watchPositionIdRef.current = null;
            }
            if (bgWatchIds.size > 0 && navigator.geolocation) {
                bgWatchIds.forEach((id) => {
                    try { navigator.geolocation.clearWatch(id); } catch { /* ignore */ }
                });
                bgWatchIds.clear();
            }
        };
    }, [currentUserEmail, navigate]);

    const startCamera = async (selectedMode) => {
        setCameraError(null);
        setCameraLoading(true);
        setCameraLoadingMsg('Activando cámara...');
        const mySession = ++cameraSessionIdRef.current;

        const preferredFacing = rutaCameraFacingRef.current || rutaCameraFacing || 'environment';
        console.log('📷 Iniciando cámara variable con facing:', preferredFacing);

        const onStatus = (msg) => {
            if (msg) setCameraLoadingMsg(msg);
        };

        try {
            // Módulo 3: Cámara variable según configuración
            const stream = await acquireVariableCamera(videoRef, streamRef, preferredFacing, onStatus);

            setCameraLoading(false);

            if (!stream) {
                throw new Error("No se pudo iniciar el flujo de la cámara");
            }

            if (mySession !== cameraSessionIdRef.current || document.hidden) {
                stream.getTracks().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
                return;
            }

            streamRef.current = stream;
            setStep('camera');
        } catch (error) {
            if (mySession !== cameraSessionIdRef.current) return;
            setCameraLoading(false);
            const errInfo = getCameraErrorInfo(error, 'variable');
            setCameraError(errInfo);
            setPendingMode(selectedMode);
        }
    };


    useEffect(() => {
        if (step === 'camera' && videoRef.current && streamRef.current) {
            videoRef.current.srcObject = streamRef.current;
            videoRef.current.play().catch(() => {});
        }
        // Nota: NO detenemos watchPositionIdRef.current al cambiar de paso para que el receptor GPS
        // mantenga la sincronización de satélites en segundo plano continuamente.
    }, [step]);

    const stopCamera = useCallback(() => {
        cameraSessionIdRef.current += 1;
        if (videoRef.current) videoRef.current.srcObject = null;
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
            streamRef.current = null;
        }
        // Delegar liberación al cameraManager y retornar la Promesa de Android (800ms)
        return releaseCamera(videoRef, streamRef);
    }, []);

    const handleCancelCamera = useCallback(() => {
        stopCamera();
        setStep('idle');
        setMode(null);
        setPendingMode(null);
        modeRef.current = null;
    }, [stopCamera]);

    // Liberar cámara al mandar la app a segundo plano y refrescar estado de turno al volver tras >5 min
    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.hidden && (step === 'camera' || streamRef.current)) {
                if (isCapturingRef.current) {
                    if (streamRef.current) {
                        streamRef.current.getTracks().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
                        streamRef.current = null;
                    }
                    return;
                }
                console.log("App en segundo plano, liberando dispositivo de cámara...");
                handleCancelCamera();
            } else if (!document.hidden && step === 'idle' && (Date.now() - lastStatusCheckRef.current > 5 * 60 * 1000)) {
                checkVisitStatusRef.current?.();
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
    }, [step, handleCancelCamera]);

    const handleStartAction = async (selectedMode) => {
        if (isStartingCameraRef.current) return;
        if (!hasActiveShift) {
            alert('Acción denegada: No se ha detectado un turno de entrada activo.');
            return;
        }
        isStartingCameraRef.current = true;
        try {
            // Esperar a que la cámara anterior se cierre por completo
            await stopCamera();

            setMode(selectedMode);
            setPendingMode(selectedMode);
            modeRef.current = selectedMode;
            setObservacion('');
            await startCamera(selectedMode);
        } finally {
            isStartingCameraRef.current = false;
        }
    };

    useEffect(() => {
        handleStartActionRef.current = handleStartAction;
    });

    // Auto-resume action after a hard reload (e.g. from "Reintentar" on camera error)
    useEffect(() => {
        const pendingAction = sessionStorage.getItem('pendingRutaMode');
        if (pendingAction && hasActiveShift) {
            sessionStorage.removeItem('pendingRutaMode');
            setTimeout(() => {
                if (handleStartActionRef.current) {
                    handleStartActionRef.current(pendingAction);
                }
            }, 500);
        }
    }, [hasActiveShift]);

    const capture = async () => {
        if (isCapturingRef.current) return;
        isCapturingRef.current = true;
        try {
            const video = videoRef.current;
            const canvas = canvasRef.current;
            if (!video || !canvas || video.videoWidth === 0 || video.videoHeight === 0) {
                throw new Error("Cámara cargando frames aún. Espera un segundo e intenta nuevamente.");
            }
            const targetRatio = 3 / 4;
            const videoRatio = video.videoWidth / video.videoHeight;
            
            let drawWidth = video.videoWidth;
            let drawHeight = video.videoHeight;
            let offsetX = 0;
            let offsetY = 0;

            if (videoRatio > targetRatio) {
                // Video is wider than 3:4. Crop sides to keep center.
                drawWidth = video.videoHeight * targetRatio;
                offsetX = (video.videoWidth - drawWidth) / 2;
            } else if (videoRatio < targetRatio) {
                // Video is taller than 3:4. Crop top/bottom.
                drawHeight = video.videoWidth / targetRatio;
                offsetY = (video.videoHeight - drawHeight) / 2;
            }

            canvas.width = drawWidth;
            canvas.height = drawHeight;
            const context = canvas.getContext('2d');
            context.drawImage(video, offsetX, offsetY, drawWidth, drawHeight, 0, 0, drawWidth, drawHeight);
            const imageSrc = canvas.toDataURL('image/jpeg', 0.8);
            if (!imageSrc || imageSrc === 'data:,') {
                throw new Error("No se pudo capturar la imagen de la cámara.");
            }

            // ⏱️ Registramos el instante EXACTO de captura ANTES de cualquier llamada asíncrona.
            const captureInstant = new Date();
            // Liberar hardware de cámara antes de la espera de GPS/geocodificación
            stopCamera();

            setStatusMessage('Obteniendo ubicación...');
            setStep('processing');

            const locationPromise = getReliableLocation({
                latestGpsRef,
                arrivalRef: arrivalGpsRef,
                timeoutSatelite: 7000,
                timeoutWifi: 3000,
                maxWaitMs: 10000,
                onLevelResolved: (res) => {
                    console.log(`📍 [GPS Ruta] Resuelto en Nivel ${res.level} (${res.source}) en ${res.elapsedMs}ms | Precisión: ±${Math.round(res.accuracy || 0)}m`);
                }
            });

            const [position, serverDate] = await Promise.all([
                locationPromise,
                fetchServerDate()
            ]);

            const { latitude, longitude, altitude, accuracy, speed, heading } = position.coords;
            
            // Si el GPS falló (coords 0,0), no consultar Nominatim
            const gpsDisponible = latitude !== 0 || longitude !== 0;
            const hasAltitude = altitude !== null && altitude !== undefined;

            // Ejecutar geocodificación inversa (dirección) y consulta de elevación (Open-Meteo) en paralelo
            // una vez que ya terminaron los 10s de adquisición GPS
            const addressPromise = gpsDisponible
                ? fetchLocationName(latitude, longitude).catch(() => "Ubicación desconocida")
                : Promise.resolve("GPS no disponible");

            const elevationPromise = (gpsDisponible && hasAltitude)
                ? (async () => {
                    try {
                        const controller = new AbortController();
                        const timeoutId = setTimeout(() => controller.abort(), 2000);
                        const elevationResp = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${latitude}&longitude=${longitude}`, {
                            signal: controller.signal
                        });
                        clearTimeout(timeoutId);
                        if (elevationResp.ok) {
                            const eleData = await elevationResp.json();
                            if (eleData.elevation && eleData.elevation.length > 0) {
                                return eleData.elevation[0];
                            }
                        }
                    } catch {
                        console.log("No se pudo auditar ERR-04 en Ruta por latencia o error de red.");
                    }
                    return null;
                })()
                : Promise.resolve(null);

            const [address, mapElevation] = await Promise.all([addressPromise, elevationPromise]);

            // --- INICIO MÓDULO ALERTA FAKE GPS ---
            let isSuspiciousGPS = false;
            let gpsAnomalies = [];
            
            // ═══════════════════════════════════════════════════════════════
            // CONTROL DE HORA CENTRALIZADO (VISITAS A CLIENTE)
            // ═══════════════════════════════════════════════════════════════
            // 1. FUENTE PRINCIPAL: captureInstant (hora exacta de la captura en ruta).
            // 2. PROTECCIÓN ANTI-SOBREESCRITURA: No reemplazar con timestamp de GPS
            //    para evitar que fijaciones de ubicación en caché alteren la hora real del registro.
            // 3. AUDITORÍA NTP: Compara con serverDate para marcar ERR-08 si hay alteración de reloj.
            // ═══════════════════════════════════════════════════════════════
            const targetTz = getTimeZoneFromCoords(latitude, longitude);
            // ⏱️ Sincronización y calibración de hora exacta: garantiza hora real oficial aunque el reloj del celular esté desfasado
            const exactInstant = getExactDate(captureInstant, serverDate);
            let finalServerTimeObj = exactInstant;
            let finalServerTime = exactInstant.toLocaleString('es-CO', { timeZone: targetTz });
            let isTimeAltered = false;

            // Auditoría de hora contra servidor NTP (solo si proviene fehacientemente de la red)
            if (serverDate && serverDate instanceof Date && !isNaN(serverDate.getTime()) && serverDate.isNetworkTime === true) {
                const ntpDiffMinutes = Math.abs(captureInstant.getTime() - serverDate.getTime()) / 60000;
                // Margen seguro de 15 min para tolerar latencia de red móvil y pequeñas diferencias sin falsas alarmas.
                // En ubicaciones internacionales (ej: España), exonerar si el desfase corresponde al cambio de huso horario.
                const isTzOffsetDiff = targetTz !== 'America/Bogota' && (Math.abs(ntpDiffMinutes - Math.round(ntpDiffMinutes / 60) * 60) <= 5);
                if (ntpDiffMinutes > 15 && !isTzOffsetDiff) {
                    console.warn(`🚨 [NTP Ruta] Desfase comprobado de ${ntpDiffMinutes.toFixed(1)} min entre teléfono y red. Marcando ERR-08.`);
                    isTimeAltered = true;
                } else {
                    console.log(`✅ [NTP Ruta] Hora de la ruta calibrada con precisión contra red (${ntpDiffMinutes.toFixed(1)} min de dif).`);
                }
            } else if (!position.fromCache && position.timestamp && position.timestamp > 1600000000000 && gpsDisponible) {
                const gpsDate = new Date(position.timestamp);
                const diffMinutes = Math.abs(captureInstant.getTime() - gpsDate.getTime()) / 60000;
                if (diffMinutes <= 15) {
                    console.log(`✅ [Hora Ruta] Teléfono y GPS concuerdan (${diffMinutes.toFixed(1)} min de diferencia).`);
                } else {
                    console.log(`📍 [GPS Ruta] Posición GPS en caché del dispositivo (${diffMinutes.toFixed(1)} min antigua) — hora del teléfono preservada.`);
                }
            }

            if (isTimeAltered) {
                gpsAnomalies.push("ERR-08"); // Manipulación de hora
                isSuspiciousGPS = true;
            }
            // --- FIN VERIFICACIÓN EXTERNA DE HORA ---
            
            const isAndroid = /Android/i.test(navigator.userAgent);

            if (!isAndroid) {
                // MODO PERMISIVO (iOS, Windows, Mac, Computadores de Escritorio).
                // Desactivado ERR-01: La altitud de 0 o nula es común y legítima en navegadores móviles e interiores.
                // if (altitude === 0) gpsAnomalies.push("ERR-01"); 
                // ERR-02 se vuelve informativo o de muy baja probabilidad
                if (accuracy > 0 && accuracy <= 1) gpsAnomalies.push("ERR-02"); 
            } else {
                // MODO ANDROID: RELAJADO para evitar falsos positivos
                // Desactivado ERR-01: Evitar falsos positivos en móviles reales donde el GPS en navegador no reporta altitud (da 0 o null)
                // if (altitude === 0) gpsAnomalies.push("ERR-01");
                
                // ERR-02: Ya no castigamos precisión entera por sí sola, 
                // solo si es absurdamente perfecta y baja (ej. exactamente 1.0 o 0.0)
                if (accuracy === 1 || accuracy === 2) gpsAnomalies.push("ERR-02");

                // ERR-05 y ERR-06: Eliminamos el marcado automático por estar quieto, 
                // ya que es normal en una selfie de asistencia.
            }
            
            // Tolerancia unificada de 220 metros (absorbe ondulación geoidal WGS-84 y ruido vertical civil)
            if (mapElevation !== null && Math.abs(mapElevation - altitude) > 220) {
                gpsAnomalies.push("ERR-04");
            }
            if (gpsAnomalies.length > 0) {
                isSuspiciousGPS = true;
            }

            // --- INICIO MÓDULO ALERTA GPS APAGADO / DESACTIVADO (ERR-09) ---
            if (!gpsDisponible || (latitude === 0 && longitude === 0) || position.level === 5 || position.source === 'permiso-denegado') {
                if (!gpsAnomalies.includes("ERR-09")) {
                    gpsAnomalies.push("ERR-09");
                    isSuspiciousGPS = true;
                }
            }
            // --- FIN MÓDULO ERR-09 ---
            // --- FIN MÓDULO ALERTA FAKE GPS ---

            setStatusMessage('Aplicando marca de agua...');
            const currentMode = modeRef.current || mode;
            const gpsCoords = gpsDisponible
                ? `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`
                : "GPS no disponible";
            const watermarkedImage = await addWatermarkToImage(imageSrc, {
                employeeId: currentUser.email,
                timestamp: finalServerTime,
                coords: gpsCoords,
                locationName: address,
                mode: currentMode
            });
            const safeWatermarkedImage = (watermarkedImage && watermarkedImage !== 'data:,') ? watermarkedImage : imageSrc;

            // ✅ TIMEZONE DINÁMICO: Detecta zona por GPS (ej: Europe/Madrid en España, America/Bogota en Colombia)
            const { fecha, hora } = getColombiaDateTime(finalServerTimeObj, targetTz);
            // Determinar estado de ubicación explícito para auditoría (gpsStatus)
            let gpsStatus = 'sin_gps';
            let gpsAgeSec = null;
            if (latitude !== 0 || longitude !== 0) {
                if (position.level === 4 || position.source === 'arrival_memory' || position.source === 'watcher_arrival' || position.source === 'memoria-llegada') {
                    gpsStatus = 'memoria_llegada';
                    const posTime = position.timestamp || position.coords?.timestamp;
                    if (posTime) {
                        gpsAgeSec = Math.max(0, Math.round((finalServerTimeObj.getTime() - posTime) / 1000));
                    }
                } else {
                    gpsStatus = 'exacto';
                }
            } else {
                gpsStatus = position.source === 'permiso-denegado' ? 'permiso_denegado' : 'gps_apagado';
            }

            const isAddrValidAtCapture = Boolean(
                address &&
                !["Sin conexión a mapas", "Obteniendo dirección...", "GPS no disponible", "Ubicación registrada offline", "Ubicación desconocida"].includes(address)
            );

            setCapturedData({
                image: safeWatermarkedImage,
                rawImage: imageSrc,
                watermarkTimestamp: finalServerTime,
                watermarkHasValidAddress: isAddrValidAtCapture,
                metadata: {
                    usuario: currentUser.email,
                    tipo: currentMode,
                    fecha,
                    hora,
                    capturedAt: finalServerTimeObj.toISOString(),
                    localidad: address,
                    latitud: latitude,
                    longitud: longitude,
                    accuracy: typeof accuracy === 'number' && !isNaN(accuracy) ? accuracy : null,
                    altitude: typeof altitude === 'number' && !isNaN(altitude) ? altitude : null,
                    speed: typeof speed === 'number' && !isNaN(speed) ? speed : null,
                    heading: typeof heading === 'number' && !isNaN(heading) ? heading : null,
                    is_international: targetTz !== COLOMBIA_TZ,
                    gpsLevel: position.level || null,
                    gpsStatus: gpsStatus,
                    gpsAgeSec: gpsAgeSec,
                    // Campos Ocultos de Seguridad
                    isSuspiciousGPS: isSuspiciousGPS,
                    gpsAnomalies: gpsAnomalies
                }
            });

            stopCamera();
            setStep('preview');
        } catch (error) {
            console.error(error);
            alert(`Error en captura: ${error.message}`);
            stopCamera();
            setStep('idle');
        } finally {
            isCapturingRef.current = false;
        }
    };

    const startBackgroundGPSRecovery = (params) => {
        if (!('geolocation' in navigator)) return;
        const recordId = typeof params === 'object' ? params.recordId : params;
        const onlineTargets = (typeof params === 'object' && params.onlineTargets) ? params.onlineTargets : [];

        console.log(`📍 [GPS Ruta Latencia] Iniciando recuperación en segundo plano (online/offline)...`);
        
        const startTime = Date.now();
        const MAX_TIME = 90 * 1000; // 90 segundos
        
        const watchId = navigator.geolocation.watchPosition(
            async (position) => {
                if (Date.now() - startTime > MAX_TIME) {
                    navigator.geolocation.clearWatch(watchId);
                    bgWatchIdsRef.current.delete(watchId);
                    return;
                }

                const { latitude, longitude, accuracy } = position.coords;
                // Si la precisión es decente (< 150m) o si pasaron 30s con coordenadas válidas
                if ((latitude !== 0 || longitude !== 0) && (accuracy < 150 || (Date.now() - startTime > 30000))) {
                    console.log(`📍 [GPS Ruta Latencia] ¡Señal GPS recuperada en segundo plano! Lat: ${latitude}, Lng: ${longitude}, Precisión: ${accuracy}m`);
                    navigator.geolocation.clearWatch(watchId);
                    bgWatchIdsRef.current.delete(watchId);

                    // 1. Persistir como última posición válida solo si tiene precisión satelital útil
                    if (typeof accuracy === 'number' && accuracy <= MAX_FEED_ARRIVAL_ACCURACY) {
                        safeLocalSet('lastKnownGps', JSON.stringify({
                            latitude,
                            longitude,
                            accuracy,
                            timestamp: Date.now()
                        }));
                    }

                    // 2. Si hay documentos Online en Firestore, resolver dirección y actualizar con fallback REST
                    if (onlineTargets.length > 0 && navigator.onLine) {
                        try {
                            const address = await fetchLocationName(latitude, longitude);
                            for (const target of onlineTargets) {
                                if (target.docId && target.collection) {
                                    await resilientSetDoc(target.collection, target.docId, {
                                        latitud: latitude,
                                        longitud: longitude,
                                        localidad: address,
                                        gpsStatus: 'recuperado_90s',
                                        updatedAt: serverTimestamp()
                                    }, { merge: true, sdkTimeoutMs: 3000, restTimeoutMs: 5500, label: 'ruta-gps-90s' });
                                    console.log(`✅ [GPS Ruta Latencia Online] Doc ${target.docId} en ${target.collection} actualizado con: ${address} (recuperado_90s)`);
                                }
                            }
                        } catch (fireErr) {
                            console.warn("⚠️ [GPS Ruta Latencia Online] Error actualizando doc en Firestore:", fireErr);
                        }
                    }

                    // 3. Si hay registro Offline en IndexedDB, actualizarlo
                    if (recordId) {
                        try {
                            await updateOfflineRecordGPS(recordId, latitude, longitude, 'recuperado_90s');
                            console.log(`✅ [GPS Ruta Latencia Offline] Registro ${recordId} actualizado en IndexedDB (recuperado_90s).`);
                        } catch (offErr) {
                            console.warn("⚠️ [GPS Ruta Latencia Offline] Error actualizando offline record:", offErr);
                        }
                    }
                }
            },
            (error) => {
                console.warn("📍 [GPS Ruta Latencia] Buscando señal satelital...", error.message);
                if (Date.now() - startTime > MAX_TIME) {
                    navigator.geolocation.clearWatch(watchId);
                    bgWatchIdsRef.current.delete(watchId);
                }
            },
            { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
        );

        bgWatchIdsRef.current.add(watchId);
        setTimeout(() => {
            navigator.geolocation.clearWatch(watchId);
            bgWatchIdsRef.current.delete(watchId);
        }, MAX_TIME);
    };

    const handleSaveRecord = async () => {
        if (!capturedData || isSavingRef.current) return;
        isSavingRef.current = true;
        setStep('processing');
        setStatusMessage('Guardando evidencia...');
        setSavedOffline(false);
        let saveTimedOut = false;

        const saveRecordOnline = async () => {
            if (!navigator.onLine) {
                throw new Error("Dispositivo offline comprobado");
            }

            // ── FASE 1: GUARDADO INMEDIATO DE DATOS EN FIRESTORE (< 200ms) ──
            setStatusMessage('Guardando registro...');
            
            // Crear timestamp en zona horaria Colombia UTC-5 para evitar desfases si el dispositivo cambia huso
            let localTimestamp = serverTimestamp();
            try {
                const ms = getMillisFromDateTime(capturedData.metadata.fecha, capturedData.metadata.hora);
                if (ms > 0) {
                    localTimestamp = new Date(ms);
                } else if (capturedData.metadata?.capturedAt) {
                    const parsed = new Date(capturedData.metadata.capturedAt);
                    if (!isNaN(parsed.getTime())) localTimestamp = parsed;
                }
            } catch (e) {
                console.error("Error creando fecha Colombia UTC-5:", e);
            }

            // Generar ID determinístico para evitar duplicados
            const safeEmail = capturedData.metadata.usuario.replace(/[@.]/g, '-');
            const safeFecha = (capturedData.metadata.fecha || '').replace(/\//g, '-');
            const safeHora = (capturedData.metadata.hora || '').replace(/:/g, '-').replace(/\s/g, '');
            const deterministicDocId = safeEmail + '_' + safeFecha + '_' + safeHora;

            const docData = {
                ...capturedData.metadata,
                observacion: observacion.trim(),
                fotoURL: null,
                photoPending: Boolean(saveRuta),
                timestamp: localTimestamp,
                updatedAt: serverTimestamp()
            };

            // Escritura 100% atómica en 'visitas' y 'attendance' con fallback HTTPS REST anti-socket zombie
            const attendanceData = { ...docData };
            if (attendanceData.tipo === 'Llegada Cliente') attendanceData.tipo = 'En Cliente';
            if (attendanceData.tipo === 'Salida Cliente') attendanceData.tipo = 'En Tránsito';

            await resilientBatchSet([
                { collectionName: 'visitas', docId: deterministicDocId, data: docData, merge: true },
                { collectionName: 'attendance', docId: deterministicDocId, data: attendanceData, merge: true }
            ], { sdkTimeoutMs: 2800, restTimeoutMs: 5500, label: 'ruta-fase1' });
            console.log("⚡ [Ruta Fase 1] Visita " + deterministicDocId + " guardada en Firestore en 0.2s!");

            // Si ya expiró el timeout externo y cayó a offline, no duplicar WAL ni Fase 2
            if (saveTimedOut) {
                throw new Error("Firebase Timeout (ya delegado a cola offline)");
            }

            // ── FASE 2: Write-Ahead Log en IndexedDB + Subida en Orden Estricto (FIFO) ──
            if (saveRuta) {
                let pendingBefore = 0;
                let walRecordId = null;
                try {
                    pendingBefore = await getPendingCount();
                    walRecordId = await saveOfflineRecord({
                        image: capturedData.image,
                        rawImage: capturedData.watermarkHasValidAddress ? null : (capturedData.rawImage || null),
                        watermarkTimestamp: capturedData.watermarkTimestamp || null,
                        watermarkHasValidAddress: Boolean(capturedData.watermarkHasValidAddress),
                        metadata: {
                            ...capturedData.metadata,
                            observacion: observacion.trim()
                        },
                        mode: 'visita',
                        savePhoto: true,
                        photoOnly: true,
                        latitude: capturedData.metadata.latitud,
                        longitude: capturedData.metadata.longitud,
                        capturedAt: capturedData.metadata?.capturedAt || new Date().toISOString()
                    });
                } catch (walErr) {
                    console.warn("⚠️ [Ruta] No se pudo pre-guardar respaldo WAL de foto:", walErr);
                }

                if (walRecordId !== null) markPhase2InFlight(walRecordId);
                if (pendingBefore > 0) {
                    console.log(`📋 [Ruta Sync] Hay ${pendingBefore} registro(s) previo(s) en cola; drenando en segundo plano sin bloquear la foto actual.`);
                    window.dispatchEvent(new CustomEvent('cf_trigger_sync'));
                }
                (async () => {
                        try {
                            if (!navigator.onLine) {
                                throw new Error("Dispositivo offline comprobado");
                            }

                            // Si al tomar la foto no había conexión a mapas pero ahora sí hay red y coordenadas válidas,
                            // resolver la dirección y re-estampar rawImage en segundo plano sin haber bloqueado Fase 1
                            const INVALID_ADDR_LIST = ["Sin conexión a mapas", "Obteniendo dirección...", "GPS no disponible", "Ubicación registrada offline", "Ubicación desconocida"];
                            const bgMeta = { ...(capturedData.metadata || {}) };
                            const bgRawImage = capturedData.rawImage || null;
                            const bgWatermarkTs = capturedData.watermarkTimestamp || null;
                            let effectiveImage = capturedData.image;
                            const currentLoc = bgMeta.localidad || "";
                            const hasValidCoords = (bgMeta.latitud !== 0 || bgMeta.longitud !== 0);
                            let resolvedNewAddr = null;
                            if (hasValidCoords && (!currentLoc || INVALID_ADDR_LIST.includes(currentLoc))) {
                                try {
                                    const resolvedAddr = await Promise.race([
                                        fetchLocationName(bgMeta.latitud, bgMeta.longitud),
                                        new Promise(resolve => setTimeout(() => resolve(null), 2000))
                                    ]);
                                    if (resolvedAddr && !INVALID_ADDR_LIST.includes(resolvedAddr)) {
                                        resolvedNewAddr = resolvedAddr;
                                        if (bgRawImage) {
                                            const refreshedImg = await addWatermarkToImage(bgRawImage, {
                                                employeeId: bgMeta.usuario,
                                                timestamp: bgWatermarkTs || `${bgMeta.fecha || ''}, ${bgMeta.hora || ''}`,
                                                coords: `${bgMeta.latitud.toFixed(5)}, ${bgMeta.longitud.toFixed(5)}`,
                                                locationName: resolvedAddr,
                                                mode: bgMeta.tipo
                                            });
                                            effectiveImage = refreshedImg;
                                            if (walRecordId !== null) {
                                                await updateOfflineRecord(walRecordId, {
                                                    image: refreshedImg,
                                                    watermarkHasValidAddress: true,
                                                    metadata: { ...bgMeta, observacion: observacion.trim(), localidad: resolvedAddr }
                                                });
                                            }
                                        }
                                    }
                                } catch (reStampErr) {
                                    console.warn("⚠️ [Ruta] No se pudo re-estampar dirección online (se conserva foto original):", reStampErr);
                                }
                            }

                            const photoTimeout = new Promise((_, reject) => 
                                setTimeout(() => reject(new Error("Timeout foto visita (25s)")), 25000)
                            );
                            const uploadedUrl = await Promise.race([
                                uploadPhoto(
                                    effectiveImage,
                                    'Visita',
                                    bgMeta.usuario,
                                    bgMeta.fecha,
                                    bgMeta.hora,
                                    {
                                        deterministicDocId,
                                        collectionName: 'visitas',
                                        tipoRegistro: bgMeta.tipo,
                                        localidad: resolvedNewAddr || bgMeta.localidad,
                                        latitud: bgMeta.latitud,
                                        longitud: bgMeta.longitud,
                                        gpsStatus: bgMeta.gpsStatus,
                                        capturedAt: bgMeta.capturedAt,
                                        observacion: observacion.trim(),
                                        ensureFirestoreRecord: false
                                    }
                                ),
                                photoTimeout
                            ]);

                            if (uploadedUrl) {
                                if (walRecordId !== null) {
                                    await updateOfflineRecord(walRecordId, { uploadedPhotoURL: uploadedUrl }).catch(() => {});
                                }
                                const photoUpdates = {
                                    fotoURL: uploadedUrl,
                                    photoPending: false,
                                    updatedAt: serverTimestamp()
                                };
                                if (resolvedNewAddr) photoUpdates.localidad = resolvedNewAddr;
                                await resilientBatchSet([
                                    { collectionName: 'visitas', docId: deterministicDocId, data: photoUpdates, merge: true },
                                    { collectionName: 'attendance', docId: deterministicDocId, data: photoUpdates, merge: true }
                                ], { sdkTimeoutMs: 3200, restTimeoutMs: 6500, label: 'ruta-fase2' });
                                if (walRecordId !== null) {
                                    await deleteOfflineRecord(walRecordId);
                                }
                                console.log("📸 [Ruta Fase 2] Foto de visita vinculada con éxito a " + deterministicDocId);
                            }
                        } catch (photoErr) {
                            console.warn("⚠️ [Ruta Fase 2] Foto retenida en cola offline por red móvil lenta:", photoErr.message);
                            if (walRecordId !== null) {
                                unmarkPhase2InFlight(walRecordId);
                            }
                            window.dispatchEvent(new CustomEvent('cf_trigger_sync'));
                        }
                })();
            }

            return { url: null, deterministicDocId };
        };

        const saveRecordOffline = async (reason) => {
            console.warn(`📦 [Ruta Offline] Guardando en cola local del teléfono (${reason})`);
            setSavedOffline(true);
            setStatusMessage('Guardado localmente (Offline)');

            // Guardar imagen con marca de agua original completa
            const recordId = await saveOfflineRecord({
                image: capturedData.image, // ← SIEMPRE con marca de agua completa (logo, fecha, GPS, cliente)
                rawImage: capturedData.rawImage || null,
                watermarkTimestamp: capturedData.watermarkTimestamp || null,
                watermarkHasValidAddress: Boolean(capturedData.watermarkHasValidAddress),
                metadata: {
                    ...capturedData.metadata,
                    observacion: observacion.trim()
                },
                mode: 'visita',
                savePhoto: saveRuta,
                latitude: capturedData.metadata.latitud,
                longitude: capturedData.metadata.longitud,
                capturedAt: capturedData.metadata?.capturedAt || new Date().toISOString()
            });

            window.dispatchEvent(new CustomEvent('cf_trigger_sync'));

            if (capturedData.metadata.latitud === 0 && capturedData.metadata.longitud === 0) {
                startBackgroundGPSRecovery(recordId);
            }
            return recordId;
        };

        try {
            // Si el usuario está en sesión offline pero tiene internet, intentar re-autenticación silenciosa
            let reauthedOnline = false;
            if (isOfflineUser && navigator.onLine && typeof attemptAutoOnlineAuth === 'function') {
                try {
                    reauthedOnline = Boolean(await attemptAutoOnlineAuth());
                } catch { /* ignore */ }
            }

            const canSaveOnline = navigator.onLine && Boolean(auth.currentUser) && (!isOfflineUser || reauthedOnline);

            if (canSaveOnline) {
                // Timeout con margen para SDK (2.8s) + Fallback HTTPS REST directo (~0.4s) si el socket WebChannel está zombie
                let saveTimerId = null;
                const saveTimeout = new Promise((_, reject) => {
                    saveTimerId = setTimeout(() => {
                        saveTimedOut = true;
                        reject(new Error("Firebase Timeout"));
                    }, 13000);
                });
                
                try {
                    const saveResult = await Promise.race([saveRecordOnline(), saveTimeout]);
                    clearTimeout(saveTimerId);

                    // Si se guardó online pero sin GPS (0,0), recuperar satélites en segundo plano y actualizar Firestore
                    if (saveResult?.deterministicDocId && capturedData.metadata.latitud === 0 && capturedData.metadata.longitud === 0) {
                        const onlineTargets = [
                            { collection: 'visitas', docId: saveResult.deterministicDocId },
                            { collection: 'attendance', docId: saveResult.deterministicDocId }
                        ];
                        startBackgroundGPSRecovery({ onlineTargets });
                    }
                } catch (err) {
                    clearTimeout(saveTimerId);
                    // Si falla la red o se agota el tiempo, canalizar al guardado offline sin popups de error
                    await saveRecordOffline(err.message);
                }
            } else {
                // Sin conexión a internet o sesión offline: guardar directo en la memoria del teléfono
                await saveRecordOffline(isOfflineUser ? "Sesión offline" : "Dispositivo sin conexión a internet");
            }

            setStep('success');

            // Actualizar estado persistente (siempre con email normalizado + timestamp de captura)
            const effectiveRutaMode = mode || modeRef.current || capturedData?.metadata?.tipo;
            const _rawRuta = currentUser.email || '';
            const _normRuta = _rawRuta.trim().toLowerCase();
            const parsedCapturedAtMs = capturedData.metadata?.capturedAt ? Date.parse(capturedData.metadata.capturedAt) : NaN;
            const captureMs = (!isNaN(parsedCapturedAtMs) && parsedCapturedAtMs > 0)
                ? parsedCapturedAtMs
                : (getMillisFromDateTime(capturedData.metadata.fecha, capturedData.metadata.hora) || Date.now());
            const nowMsStr = captureMs.toString();

            if (effectiveRutaMode === 'Llegada Cliente') {
                setAllowedActions({ entry: false, exit: true });
                safeLocalSet(`lastRutaType_${_normRuta}`, 'Llegada Cliente');
                safeLocalSet(`lastRutaTime_${_normRuta}`, nowMsStr);
                if (_rawRuta !== _normRuta) {
                    safeLocalSet(`lastRutaType_${_rawRuta}`, 'Llegada Cliente');
                    safeLocalSet(`lastRutaTime_${_rawRuta}`, nowMsStr);
                }
                safeLocalSet(`lastRutaLocation_${_normRuta}`, capturedData.metadata.localidad || 'Cliente');
                if (_rawRuta !== _normRuta) safeLocalSet(`lastRutaLocation_${_rawRuta}`, capturedData.metadata.localidad || 'Cliente');
            } else {
                setAllowedActions({ entry: true, exit: false });
                safeLocalSet(`lastRutaType_${_normRuta}`, 'Salida Cliente');
                safeLocalSet(`lastRutaTime_${_normRuta}`, nowMsStr);
                if (_rawRuta !== _normRuta) {
                    safeLocalSet(`lastRutaType_${_rawRuta}`, 'Salida Cliente');
                    safeLocalSet(`lastRutaTime_${_rawRuta}`, nowMsStr);
                }
                safeLocalRemove(`lastRutaLocation_${_normRuta}`);
                if (_rawRuta !== _normRuta) safeLocalRemove(`lastRutaLocation_${_rawRuta}`);
            }

        } catch (error) {
            console.error("Error imprevisto en guardado de ruta:", error);
            // Salvavidas final: asegurar guardado en el teléfono antes de cualquier alerta
            try {
                await saveRecordOffline('Salvavidas imprevisto');
                setStep('success');
            } catch (innerFatal) {
                console.error("Fallo crítico en almacenamiento local:", innerFatal);
                alert("No se pudo completar el guardado en el teléfono. Por favor verifica el espacio de tu navegador.");
                setStep('preview');
            }
        } finally {
            isSavingRef.current = false;
        }
    };

    const handleManualShare = async () => {
        setSharing(true);
        let filesToShare = null;
        if (navigator.canShare && capturedData?.image) {
            try {
                const response = await fetch(capturedData.image);
                const blob = await response.blob();
                const file = new File([blob], `ruta_${mode.replace(/\s+/g, '_')}.jpg`, { type: 'image/jpeg' });
                if (navigator.canShare({ files: [file] })) {
                    filesToShare = [file];
                }
            } catch (e) {
                console.error("Error preparando archivo para compartir:", e);
            }
        }

        const shareText = `📍 *${mode} registrada*\nObservación: ${observacion.trim() || 'Ninguna'}`;
        
        if (navigator.share) {
            try {
                const shareData = {
                    title: `Reporte de ${mode}`,
                    text: shareText
                };
                if (filesToShare) shareData.files = filesToShare;
                await navigator.share(shareData);
            } catch (shareErr) {
                console.log('Share cancelado o no soportado.', shareErr);
            }
        }

        // Una vez que el selector de apps cierra (compartido o cancelado), regresar al inicio
        setSharing(false);
        setStep('idle');
        setCapturedData(null);
        setObservacion('');
    };

    return (
        <div className="min-h-screen bg-gradient-to-b from-[#3C7DA6] to-[#6FAF6B] flex flex-col">
            <div className="bg-white/10 backdrop-blur-md p-4 flex items-center gap-3 border-b border-white/20">
                <button onClick={() => navigate('/dashboard')} className="px-6 py-2.5 bg-white text-gray-800 font-bold flex items-center gap-2 rounded-xl border border-gray-100 shadow-lg hover:bg-gray-50 transition whitespace-nowrap">
                    <ArrowLeft size={20} /> Volver
                </button>
                <div className="flex-1">
                    <h1 className="text-xl font-bold text-white flex items-center gap-2">
                        <Navigation size={20} className="text-white/70" />
                        Modo Visitas a Clientes
                    </h1>
                </div>
            </div>

            <div className="flex-1 p-4 flex flex-col items-center justify-center max-w-md mx-auto w-full">
                {step === 'idle' && (
                    <div className="w-full flex flex-col gap-4">
                        {/* Aviso discreto de nueva versión */}
                        <UpdateBadge />
                        <OfflineReconnectBanner
                            userEmail={currentUser?.email || ''}
                            displayName={currentUser?.displayName || ''}
                            isVisible={navigator.onLine && isOfflineUser && !auth.currentUser}
                        />

                        {/* Aviso: Sin turno activo */}
                        {!hasActiveShift && !isLoadingShift && (
                            <div className="w-full bg-amber-50 border border-amber-300 rounded-2xl p-5 shadow-lg flex flex-col gap-2">
                                <div className="flex items-center gap-2">
                                    <span className="text-2xl">⚠️</span>
                                    <h3 className="text-amber-800 font-bold text-base">Sin turno activo</h3>
                                </div>
                                <p className="text-amber-700 text-sm leading-snug">
                                    Debes registrar tu <strong>Entrada general</strong> desde la pantalla principal antes de poder marcar llegadas a clientes.
                                </p>
                                <button
                                    onClick={() => navigate('/dashboard')}
                                    className="mt-1 w-full py-3 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-xl transition active:scale-95 text-sm"
                                >
                                    Ir a registrar Entrada →
                                </button>
                            </div>
                        )}

                        {/* Título */}
                        <div className="bg-white rounded-2xl p-6 text-center shadow-lg border border-white/60">
                            <h2 className="text-gray-800 font-bold text-lg mb-2">Registro de Clientes</h2>
                            <p className="text-gray-500 text-sm">
                                {isLoadingShift
                                    ? 'Verificando estado del turno...'
                                    : !hasActiveShift
                                        ? 'Para usar este módulo primero debes registrar tu entrada general.'
                                        : allowedActions.entry
                                            ? 'Usa esta opción al llegar a las instalaciones del cliente.'
                                            : 'Registra tu salida al concluir la visita.'}
                            </p>
                        </div>

                        {/* Spinner de carga de cámara */}
                        {cameraLoading && (
                            <div className="w-full bg-white/20 backdrop-blur-md rounded-2xl p-6 flex flex-col items-center gap-3 border border-white/30">
                                <div className="animate-spin rounded-full h-12 w-12 border-t-4 border-b-4 border-white"></div>
                                <p className="text-white font-semibold text-sm">{cameraLoadingMsg}</p>
                                <p className="text-white/70 text-xs">Por favor espera, esto puede tomar unos segundos en Android...</p>
                            </div>
                        )}

                        {/* Panel de error con botón Reintentar */}
                        {cameraError && (
                            <div className="w-full bg-red-50 border border-red-200 rounded-2xl p-5 shadow-lg flex flex-col gap-3">
                                <h3 className="text-red-700 font-bold text-base">{cameraError.title}</h3>
                                <p className="text-red-600 text-sm whitespace-pre-line">{cameraError.message}</p>
                                <div className="flex gap-3 mt-1">
                                    {cameraError.canRetry && (
                                        <button
                                            onClick={() => {
                                                if (cameraError?.type === 'busy' && navigator.onLine) {
                                                    if (pendingMode) sessionStorage.setItem('pendingRutaMode', pendingMode);
                                                    window.location.reload();
                                                } else {
                                                    setCameraError(null);
                                                    if (pendingMode) handleStartAction(pendingMode);
                                                }
                                            }}
                                            className="flex-1 py-3 bg-red-600 text-white font-bold rounded-xl hover:bg-red-700 transition active:scale-95"
                                        >
                                            🔄 Reintentar
                                        </button>
                                    )}
                                    <button
                                        onClick={() => setCameraError(null)}
                                        className="flex-1 py-3 bg-white text-gray-600 font-bold rounded-xl border border-gray-200 hover:bg-gray-50 transition"
                                    >
                                        Cancelar
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Botones de acción — deshabilitados mientras carga o sin turno activo */}
                        {isLoadingShift ? (
                            <div className="w-full bg-white/20 backdrop-blur-md rounded-2xl p-6 flex flex-col items-center gap-3 border border-white/30">
                                <div className="animate-spin rounded-full h-8 w-8 border-t-4 border-b-4 border-white"></div>
                                <p className="text-white font-semibold text-sm">Verificando turno...</p>
                            </div>
                        ) : (
                            <div className={`grid grid-cols-2 gap-4 ${cameraLoading ? 'opacity-40 pointer-events-none' : ''}`}>
                                <button
                                    disabled={!allowedActions.entry || cameraLoading || !hasActiveShift}
                                    onClick={() => handleStartAction('Llegada Cliente')}
                                    className={`flex flex-col items-center justify-center gap-3 p-6 rounded-2xl shadow-xl transition-all ${
                                        allowedActions.entry && !cameraLoading && hasActiveShift
                                            ? 'bg-gradient-to-br from-blue-500 to-indigo-600 hover:scale-105 hover:shadow-2xl border border-blue-400 cursor-pointer'
                                            : 'bg-white/5 border border-white/10 opacity-50 cursor-not-allowed'
                                    }`}
                                >
                                    <MapPin size={32} className={allowedActions.entry && hasActiveShift ? "text-white" : "text-gray-400"} />
                                    <span className={`font-bold ${allowedActions.entry && hasActiveShift ? "text-white" : "text-gray-400"}`}>Llegada<br/>Cliente</span>
                                </button>

                                <button
                                    disabled={!allowedActions.exit || cameraLoading || !hasActiveShift}
                                    onClick={() => handleStartAction('Salida Cliente')}
                                    className={`flex flex-col items-center justify-center gap-3 p-6 rounded-2xl shadow-xl transition-all ${
                                        allowedActions.exit && !cameraLoading && hasActiveShift
                                            ? 'bg-gradient-to-br from-orange-500 to-red-600 hover:scale-105 hover:shadow-2xl border border-orange-400 cursor-pointer'
                                            : 'bg-white/5 border border-white/10 opacity-50 cursor-not-allowed'
                                    }`}
                                >
                                    <MapPin size={32} className={allowedActions.exit && hasActiveShift ? "text-white" : "text-gray-400"} />
                                    <span className={`font-bold ${allowedActions.exit && hasActiveShift ? "text-white" : "text-gray-400"}`}>Salida<br/>Cliente</span>
                                </button>
                            </div>
                        )}
                    </div>
                )}

                {step === 'camera' && (
                    <div className="w-full flex flex-col items-center animate-fade-in">
                        <h2 className="text-white text-xl font-bold mb-4">{mode}</h2>
                        <div className="flex flex-col items-center animate-fade-in w-full">
                            <div className="relative rounded-lg overflow-hidden border-2 border-green-400 bg-black aspect-[3/4] w-full max-w-[280px]">
                                <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
                                <canvas ref={canvasRef} className="hidden" />
                                <div className="absolute inset-0 border-2 border-white/30 rounded-2xl pointer-events-none"></div>
                                <div className="absolute bottom-4 left-0 right-0 text-center">
                                    <span className="bg-black/60 text-white text-xs px-3 py-1 rounded-full backdrop-blur-md inline-flex items-center gap-2">
                                        <MapPin size={12}/> Buscando ubicación...
                                    </span>
                                </div>
                            </div>
                        </div>
                        <div className="mt-6 flex gap-4">
                            <button onClick={handleCancelCamera} className="px-6 py-3 rounded-full bg-white/20 text-white font-bold hover:bg-white/30 backdrop-blur">Cancelar</button>
                            <button onClick={capture} className="px-8 py-3 rounded-full bg-indigo-500 hover:bg-indigo-600 text-white font-bold shadow-xl flex items-center gap-2">
                                <Camera size={20} /> Capturar
                            </button>
                        </div>
                    </div>
                )}

                {step === 'processing' && (
                    <div className="text-center p-10 bg-white/10 backdrop-blur-md rounded-2xl border border-white/20">
                        <div className="animate-spin rounded-full h-16 w-16 border-t-4 border-b-4 border-indigo-400 mx-auto mb-4"></div>
                        <p className="text-white font-medium">{statusMessage}</p>
                    </div>
                )}

                {step === 'preview' && capturedData && (
                    <div className="w-full max-w-sm flex flex-col items-center animate-fade-in gap-4">
                        {/* Título */}
                        <div className="text-center">
                            <h2 className="text-2xl font-bold text-white drop-shadow">Vista Previa</h2>
                            <p className="text-white/70 text-sm mt-1">{mode} — Revisa la imagen antes de guardar</p>
                        </div>

                        {(capturedData.metadata?.gpsStatus === 'sin_gps' || (!capturedData.metadata?.latitud && !capturedData.metadata?.longitud)) && (
                            <div className="bg-amber-500/20 border border-amber-400 text-amber-200 px-4 py-2 rounded-xl flex items-center justify-center gap-2 w-full backdrop-blur-sm shadow-sm">
                                <TriangleAlert size={16} className="text-amber-400 shrink-0" />
                                <span className="text-xs font-bold tracking-wide">⚠️ Sin señal GPS</span>
                            </div>
                        )}

                        {/* Imagen con borde azul */}
                        <div className="w-full rounded-2xl overflow-hidden shadow-2xl border-4 border-blue-400 bg-black">
                            <img src={capturedData.image} alt="Evidencia" className="w-full object-contain" />
                        </div>

                        {/* Observaciones */}
                        <div className="w-full bg-white rounded-2xl p-4 shadow-lg">
                            <label className="block text-sm font-bold text-blue-800 mb-2">Observaciones (Opcional)</label>
                            <textarea
                                value={observacion}
                                onChange={(e) => setObservacion(e.target.value)}
                                placeholder="Ej: Todo en orden, Esperando confirmación..."
                                className="w-full p-3 border border-blue-100 rounded-xl focus:ring-2 focus:ring-blue-400 outline-none resize-none text-sm bg-blue-50/40"
                                rows="2"
                            />
                        </div>

                        {/* Botón principal — Guardar Evidencia */}
                        <button
                            onClick={handleSaveRecord}
                            className="w-full py-4 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-2xl shadow-xl shadow-blue-600/40 transition active:scale-95 flex items-center justify-center gap-3 text-lg"
                        >
                            <CheckCircle size={22} />
                            Guardar Evidencia
                        </button>

                        {/* Botón secundario — Cancelar */}
                        <button
                            onClick={() => { setStep('idle'); setCapturedData(null); setObservacion(''); setMode(null); modeRef.current = null; }}
                            className="w-full py-4 bg-white text-gray-700 font-bold rounded-2xl shadow border border-gray-200 hover:bg-gray-50 transition active:scale-95 text-lg"
                        >
                            Cancelar
                        </button>
                    </div>
                )}

                {step === 'success' && (
                    <div className="bg-white p-8 rounded-3xl shadow-2xl max-w-sm text-center animate-bounce-in border-4 border-indigo-100 flex flex-col gap-3">
                        <CheckCircle className={`w-20 h-20 ${savedOffline ? 'text-emerald-500' : 'text-indigo-500'} mx-auto mb-2`} />
                        <h2 className="text-2xl font-bold text-gray-800 mb-1">
                            {savedOffline ? '¡Guardado en el Teléfono!' : '¡Evidencia Guardada!'}
                        </h2>
                        <p className="text-gray-500 font-medium mb-4">
                            {savedOffline 
                                ? 'Registro guardado en la memoria del dispositivo. Se sincronizará automáticamente cuando tengas internet.' 
                                : 'El registro ha sido almacenado correctamente en el servidor.'}
                        </p>
                        
                        <button 
                            onClick={handleManualShare}
                            disabled={sharing}
                            className="w-full flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-blue-600 text-white font-bold hover:bg-blue-700 transition shadow-lg mt-2 disabled:opacity-70"
                        >
                            {sharing ? 'Compartiendo...' : 'Compartir Evidencia'}
                        </button>
                        <button 
                            onClick={() => { setStep('idle'); setCapturedData(null); setObservacion(''); }}
                            disabled={sharing}
                            className="w-full flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gray-100 text-gray-700 font-bold hover:bg-gray-200 transition disabled:opacity-50"
                        >
                            Finalizar
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
