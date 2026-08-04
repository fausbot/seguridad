import React, { useState, useRef, useCallback, useEffect } from 'react';
import Webcam from 'react-webcam';
import { useAuth } from '../contexts/AuthContext';
import { addWatermarkToImage, fetchServerTime, fetchServerDate, fetchLocationName } from '../utils/watermark';
import { getColombiaDateTime } from '../utils/timezone';
import { db } from '../firebaseConfig';
import { collection, addDoc, query, where, getDocs, serverTimestamp, doc, getDoc, Timestamp, setDoc } from 'firebase/firestore';
import { Camera, MapPin, CheckCircle, LogOut, LogIn, UserCheck, ShieldAlert, TriangleAlert, WifiOff } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import * as faceapi from '@vladmandic/face-api';
import { uploadPhoto } from '../services/storageService';
import { fetchLicenseStatus } from '../services/licenseService';
import ActionButtons from '../components/dashboard/ActionButtons';
import CameraView from '../components/dashboard/CameraView';
import PreviewView from '../components/dashboard/PreviewView';
import SuccessView from '../components/dashboard/SuccessView';
import { saveOfflineRecord, getPendingRecords, updateOfflineRecordGPS } from '../services/offlineStorage';
import { acquireSelfieCamera, acquireRearCamera, releaseCamera, getCameraErrorInfo } from '../utils/cameraManager';

export default function Dashboard() {
    const { currentUser, logout, isOfflineUser } = useAuth();
    const navigate = useNavigate();
    // Refs for Native Camera
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const streamRef = useRef(null);
    const livenessIntervalRef = useRef(null);
    const modeRef = useRef(null);
    const isLivenessRunningRef = useRef(false);
    const latestGpsRef = useRef({ latitude: 0, longitude: 0, timestamp: 0 });
    const watchPositionIdRef = useRef(null);

    const [mode, setMode] = useState(null); // 'entry', 'exit', 'incident'
    const [pendingMode, setPendingMode] = useState(null); // modo a usar cuando se reintenta
    const [cameraLoading, setCameraLoading] = useState(false);
    const [cameraLoadingMsg, setCameraLoadingMsg] = useState('');
    const [cameraError, setCameraError] = useState(null); // { type, title, message, canRetry }
    const [allowedActions, setAllowedActions] = useState({ entry: true, exit: false });
    const [isOnline, setIsOnline] = useState(navigator.onLine); // ← indicador de conectividad
    const [isOfflineFallback, setIsOfflineFallback] = useState(false); // ← true si estado viene de cache
    const [loadingState, setLoadingState] = useState(true);
    const [incidentDescription, setIncidentDescription] = useState(''); // Descripción de la novedad
    const [step, setStep] = useState('idle'); // idle, camera, processing, success
    const [savedOffline, setSavedOffline] = useState(false); // true si el registro quedó en cola offline
    const [statusMessage, setStatusMessage] = useState('');
    const [isCapturing, setIsCapturing] = useState(false);
    const [modelsLoaded, setModelsLoaded] = useState(false);
    const [savedDescriptor, setSavedDescriptor] = useState(null);
    const [faceVerified, setFaceVerified] = useState(false);
    const [faceError, setFaceError] = useState('');
    const [cameraReady, setCameraReady] = useState(false);
    const [employeePhoto, setEmployeePhoto] = useState(null);
    const [gpsReady, setGpsReady] = useState(false);
    // Liveness detection states
    const [blinkCount, setBlinkCount] = useState(0);
    const [autoCapturePending, setAutoCapturePending] = useState(false);
    const blinkCountRef = useRef(0);
    const eyeClosedRef = useRef(false);
    const [captureFlash, setCaptureFlash] = useState(false);
    const [deferredPrompt, setDeferredPrompt] = useState(null);
    const [showInstallBtn, setShowInstallBtn] = useState(false);
    const [isIOS, setIsIOS] = useState(false);
    const [isStandalone, setIsStandalone] = useState(false);
    const [storageSettings, setStorageSettings] = useState({
        storage_saveAsistencia: true,
        storage_saveIncidentes: true,
        security_liveness: true,
        security_faceRecognition: true,
        ruta_active: false,
        calc_lunch: false,
        calc_lunchMode: 'general',
        calc_lunchMins: 60
    });
    const [applyLunch, setApplyLunch] = useState(false);
    const [isLicenseValid, setIsLicenseValid] = useState(true);
    const [buttonLabels, setButtonLabels] = useState({
        entry: "Registrar Entrada",
        exit: "Registrar Salida",
        incident: "Reportar Novedad"
    });
    const [faceThreshold, setFaceThreshold] = useState(0.63);
    const vipList = import.meta.env.VITE_VIP_EMAILS || "";
    const isVIP = currentUser && vipList.split(',').map(e => e.trim().toLowerCase()).includes(currentUser.email.toLowerCase());

    // Auto-resume action after a hard reload (e.g. from "Reintentar" on camera error)
    useEffect(() => {
        const pendingAction = sessionStorage.getItem('pendingAttendanceMode');
        if (pendingAction) {
            sessionStorage.removeItem('pendingAttendanceMode');
            setTimeout(() => handleStart(pendingAction), 500);
        }
    }, []);

    useEffect(() => {
        // Detectar si ya está instalada
        if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true) {
            setIsStandalone(true);
        }

        // Detectar iOS
        const userAgent = window.navigator.userAgent.toLowerCase();
        if (userAgent.includes('iphone') || userAgent.includes('ipad') || userAgent.includes('ipod')) {
            setIsIOS(true);
        }

        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            setDeferredPrompt(e);
            setShowInstallBtn(true);
        });
    }, []);

    const handleInstallClick = async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') {
            setShowInstallBtn(false);
        }
        setDeferredPrompt(null);
    };

    const clearAppCache = async () => {
        if (window.confirm("¿Deseas limpiar la memoria de la aplicación? Esto forzará la carga de la versión más reciente.")) {
            if ('serviceWorker' in navigator) {
                const registrations = await navigator.serviceWorker.getRegistrations();
                for (let registration of registrations) {
                    await registration.unregister();
                }
            }
            const names = await caches.keys();
            for (let name of names) {
                await caches.delete(name);
            }
            localStorage.clear();
            window.location.reload(true);
        }
    };

    // Cleanup and Security: Logout on reload (F5)
    // Verificación de acceso y Migración perezosa
    // Cargar modelos, descriptor del empleado y configuraciones generales
    useEffect(() => {
        const loadModelsAndData = async () => {
            try {
                // 1. Cargar Configuración de Storage
                const snapSettings = await getDoc(doc(db, 'settings', 'employeeFields'));
                if (snapSettings.exists()) {
                    const d = snapSettings.data();
                    setStorageSettings({
                        storage_saveAsistencia: d.storage_saveAsistencia !== false,
                        storage_saveIncidentes: d.storage_saveIncidentes !== false,
                        security_liveness: d.security_liveness !== false,
                        security_faceRecognition: d.security_faceRecognition !== false,
                        ruta_active: d.ruta_active === true,
                        calc_lunch: d.calc_lunch === true,
                        calc_lunchMode: d.calc_lunchMode || 'general',
                        calc_lunchMins: d.calc_lunchMins || 60
                    });
                    setButtonLabels({
                        entry: d.ui_labelEntry || "Registrar Entrada",
                        exit: d.ui_labelExit || "Registrar Salida",
                        incident: d.ui_labelIncident || "Reportar Novedad"
                    });
                    if (d.security_faceThreshold !== undefined) {
                        setFaceThreshold(d.security_faceThreshold);
                    }
                }

                // 1.5 Cargar Estado de la Licencia
                const licStatus = await fetchLicenseStatus();
                if (licStatus && licStatus.decoded && (!licStatus.decoded.isValid || licStatus.decoded.isExpired)) {
                    setIsLicenseValid(false);
                }

                // 2. Cargar Modelos Faciales (DESDE LOCAL PARA OFFLINE)
                // Cargamos secuencialmente para evitar sobrecargar procesadores de gama baja
                const MODEL_URL = '/models/';
                await faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL);
                await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL);
                await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL);
                setModelsLoaded(true);

                // 3. Cargar datos del empleado actual
                if (currentUser) {
                    // Intento cargar desde Cache Local primero (Offline Ready)
                    const cachedDescriptor = localStorage.getItem(`face_descriptor_${currentUser.email}`);
                    if (cachedDescriptor) {
                        setSavedDescriptor(new Float32Array(JSON.parse(cachedDescriptor)));
                        console.log("🧬 Descriptor facial cargado desde cache local.");
                    }

                    const cachedPhoto = localStorage.getItem(`employee_photo_${currentUser.email}`);
                    if (cachedPhoto) {
                        setEmployeePhoto(cachedPhoto);
                    }

                    // Intentar actualizar desde Firestore si hay red
                    const q = query(collection(db, "employees"), where("email", "==", currentUser.email));
                    const snap = await getDocs(q);
                    if (!snap.empty) {
                        const data = snap.docs[0].data();
                        if (data.faceDescriptor) {
                            const desc = new Float32Array(data.faceDescriptor);
                            setSavedDescriptor(desc);
                            // Actualizar cache local
                            localStorage.setItem(`face_descriptor_${currentUser.email}`, JSON.stringify(Array.from(desc)));
                        }
                        if (data.fotoBase64_1) {
                            setEmployeePhoto(data.fotoBase64_1);
                            localStorage.setItem(`employee_photo_${currentUser.email}`, data.fotoBase64_1);
                        } else if (data.photoURL) {
                            setEmployeePhoto(data.photoURL);
                            localStorage.setItem(`employee_photo_${currentUser.email}`, data.photoURL);
                        }
                    }
                }
            } catch (err) {
                console.error("Error cargando modelos/datos:", err);
            }
        };
        loadModelsAndData();

        const checkAccess = async () => {
            if (!currentUser) return;

            try {
                const q = query(collection(db, "employees"), where("email", "==", currentUser.email));
                const querySnapshot = await getDocs(q);

                if (querySnapshot.empty) {
                    console.warn("Acceso denegado: Usuario no encontrado en lista activa.");
                    logout();
                    navigate('/login');
                }
            } catch (err) {
                // OFFLINE SAFETY: Si no hay internet, permitimos seguir
                console.warn("Error verificando acceso (probablemente offline):", err);
            }
        };

        checkAccess();

        // Escuchar cambios de conectividad
        const handleOnline = () => setIsOnline(true);
        const handleOffline = () => setIsOnline(false);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        // Verificar ESTADO DEL USUARIO (Entrada/Salida)
        const RESET_HOURS = 20; // Horas sin marcar salida → se asume olvido y se reinicia a Entrada

        const checkLastStatus = async () => {
            if (!currentUser) {
                setLoadingState(false);
                return;
            }

            // ── Helpers de tiempo ─────────────────────────────────────────
            const getMillisFromDateTime = (fecha, hora) => {
                if (!fecha || !hora) return 0;
                try {
                    const separator = fecha.includes('/') ? '/' : '-';
                    const parts = fecha.split(separator);
                    if (parts.length !== 3) return 0;

                    let d, m, y;
                    if (parts[0].length === 4) {
                        // Formato YYYY-MM-DD
                        [y, m, d] = parts;
                    } else {
                        // Formato DD/MM/YYYY o DD-MM-YYYY
                        [d, m, y] = parts;
                    }

                    const cleanHora = hora.replace(/[^0-9:]/g, '');
                    const timeParts = cleanHora.split(':');
                    if (timeParts.length < 2) return 0;

                    const h = timeParts[0];
                    const min = timeParts[1];
                    const s = timeParts[2] || '00';

                    const dateObj = new Date(parseInt(y), parseInt(m) - 1, parseInt(d), parseInt(h), parseInt(min), parseInt(s));
                    const millis = dateObj.getTime();
                    return isNaN(millis) ? 0 : millis;
                } catch { return 0; }
            };

            const getMillisFromTs = (ts) => {
                if (!ts) return 0;
                if (typeof ts.toMillis === 'function') return ts.toMillis(); // Firestore Timestamp
                if (ts instanceof Date) return ts.getTime();
                if (typeof ts === 'number') return ts;
                if (typeof ts === 'string') return new Date(ts).getTime();
                return 0;
            };

            /**
             * Aplica la regla de entrada/salida en base al último registro.
             * @param {string} tipo      - 'Entrada' | 'Salida' | 'Novedad' | ...
             * @param {number} recordMs  - Timestamp (ms) del momento en que se hizo el registro.
             * @param {boolean} saveToLS - Si se deben persistir los valores en localStorage.
             */
            const applyLastState = (tipo, recordMs, saveToLS) => {
                const normalizedType = (tipo || '').trim().toLowerCase();
                const now = Date.now();
                const diffHours = recordMs > 0 ? (now - recordMs) / (1000 * 60 * 60) : 0;

                // ── CASO SALIDA ───────────────────────────────────────
                if (normalizedType === 'salida') {
                    setAllowedActions({ entry: true, exit: false });
                    if (saveToLS) {
                        localStorage.setItem(`lastAttendanceType_${currentUser.email}`, 'Salida');
                        // Guardar el timestamp REAL del registro (no Date.now())
                        localStorage.setItem(`lastAttendanceTime_${currentUser.email}`, recordMs > 0 ? recordMs.toString() : now.toString());
                        localStorage.removeItem(`lastRutaType_${currentUser.email}`);
                    }
                    return;
                }

                // ── CASO ENTRADA (o modos de visita activos) ─────────────
                const esEntradaOVisita = [
                    'entrada', 'en cliente', 'en tránsito',
                    'llegada cliente', 'salida cliente'
                ].includes(normalizedType);

                if (esEntradaOVisita) {
                    // Regla de 20h: si pasó demasiado tiempo sin marcar salida,
                    // se asume que el operario olvidó y se reinicia a Entrada.
                    if (diffHours > RESET_HOURS) {
                        console.warn(`⏰ Más de ${RESET_HOURS}h desde la última ${tipo}. Reiniciando a Entrada.`);
                        setAllowedActions({ entry: true, exit: false });
                        if (saveToLS) {
                            // Guardamos 'Salida' como estado simulado para que la próxima
                            // carga sin internet muestre Entrada (el opuesto de Salida)
                            localStorage.setItem(`lastAttendanceType_${currentUser.email}`, 'Salida');
                            localStorage.setItem(`lastAttendanceTime_${currentUser.email}`, now.toString());
                            localStorage.removeItem(`lastRutaType_${currentUser.email}`);
                        }
                    } else {
                        setAllowedActions({ entry: false, exit: true });
                        if (saveToLS) {
                            localStorage.setItem(`lastAttendanceType_${currentUser.email}`, 'Entrada');
                            // CLAVE: guardar el timestamp REAL del registro, no Date.now()
                            localStorage.setItem(`lastAttendanceTime_${currentUser.email}`, recordMs > 0 ? recordMs.toString() : now.toString());
                        }
                    }
                    return;
                }

                // ── CASO NOVEDAD u otro tipo ─────────────────────
                // La Novedad NO cambia el estado de entrada/salida.
                // Intentamos usar el estado previo de localStorage si existe.
                const lastTypeLS = localStorage.getItem(`lastAttendanceType_${currentUser.email}`);
                const lastTimeLS = parseInt(localStorage.getItem(`lastAttendanceTime_${currentUser.email}`) || '0', 10);
                if (lastTypeLS) {
                    // Reaplica el estado previo sin sobreescribir localStorage
                    applyLastState(lastTypeLS, lastTimeLS, false);
                } else {
                    // Primer uso / sin historial: forzar a mostrar Entrada
                    setAllowedActions({ entry: true, exit: false });
                }
            };

            // ── PASO 1: Cargar localStorage de inmediato ───────────────────
            // Respuesta instantánea al usuario mientras Firestore responde
            const lastTypeLS = localStorage.getItem(`lastAttendanceType_${currentUser.email}`);
            const lastTimeLS = parseInt(localStorage.getItem(`lastAttendanceTime_${currentUser.email}`) || '0', 10);

            if (lastTypeLS) {
                applyLastState(lastTypeLS, lastTimeLS, false);
                setIsOfflineFallback(true); // Mostrar indicador offline hasta que Firestore confirme
            } else {
                setAllowedActions({ entry: true, exit: false });
            }

            // ── PASO 2: Consultar Firestore (fuente de verdad) ───────────
            try {
                const q = query(
                    collection(db, "attendance"),
                    where("usuario", "==", currentUser.email)
                );
                const snap = await getDocs(q);

                if (!snap.empty) {
                    // Ordenar en memoria: el más reciente primero
                    const records = snap.docs.map(d => d.data());
                    records.sort((a, b) => {
                        const tA = getMillisFromTs(a.timestamp) || getMillisFromDateTime(a.fecha, a.hora) || 0;
                        const tB = getMillisFromTs(b.timestamp) || getMillisFromDateTime(b.fecha, b.hora) || 0;
                        return tB - tA;
                    });

                    const lastDoc = records[0];
                    const lastTipo = lastDoc.tipo;
                    const recordMs = getMillisFromTs(lastDoc.timestamp) || getMillisFromDateTime(lastDoc.fecha, lastDoc.hora) || 0;

                    console.log(`📡 Firestore: último tipo='${lastTipo}' ts=${recordMs} (${new Date(recordMs).toLocaleString()})`);

                    // Firestore siempre gana sobre localStorage — actualiza estado y cache
                    applyLastState(lastTipo, recordMs, true);
                    setIsOfflineFallback(false); // Datos confirmados por servidor
                } else {
                    // Sin registros en Firestore: puede ser primer uso o colección vacía
                    // Dejar el estado del localStorage si hay, o Entrada si no hay nada
                    if (!lastTypeLS) {
                        setAllowedActions({ entry: true, exit: false });
                    }
                    setIsOfflineFallback(false);
                }
            } catch (err) {
                console.warn("⚠️ Sin conexión a Firestore. Usando cache local:", err.message);
                // El estado ya fue cargado desde localStorage en el Paso 1
                // isOfflineFallback permanece true para mostrar el indicador
            }

            setLoadingState(false);
        };
        checkLastStatus();

        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => {
                    track.stop();
                    try { track.enabled = false; } catch (e) { }
                });
            }
        };
    }, [logout, currentUser, navigate, isLicenseValid]);

    // --- LIVENESS: Reto de Rotación de Cabeza ---
    // Detecta el giro de la cabeza (Yaw) usando la posición de la nariz relativa a los ojos.
    // Requiere: 1. Mirar al frente -> 2. Girar a la izquierda -> 3. Volver al frente.
    const startLivenessCheck = () => {
        isLivenessRunningRef.current = true;
        setBlinkCount(0);
        blinkCountRef.current = 0;

        // Estados del reto: 0=Esperando frente, 1=Girando izquierda, 2=Volviendo al frente
        let challengeState = 0;
        let isDetecting = false;

        const loop = async () => {
            if (!isLivenessRunningRef.current) return;

            if (!isDetecting && videoRef.current && videoRef.current.readyState >= 2) {
                isDetecting = true;
                try {
                    const videoEl = videoRef.current;
                    // Asegurarnos de que el video tiene dimensiones válidas antes de detectar
                    if (videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
                        isDetecting = false;
                        if (isLivenessRunningRef.current) {
                            livenessIntervalRef.current = requestAnimationFrame(loop);
                        }
                        return;
                    }

                    const detection = await faceapi
                        .detectSingleFace(
                            videoEl,
                            new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.3 })
                        )
                        .withFaceLandmarks();

                    if (detection) {
                        const landmarks = detection.landmarks.positions;
                        const leftEye = landmarks[36];  // Extremo ojo izq
                        const rightEye = landmarks[45]; // Extremo ojo der
                        const nose = landmarks[30];     // Punta nariz

                        // Cálculo de Yaw simplificado (0.5 es centro, <0.3 es giro a izq, >0.7 es giro a der)
                        // Usamos escala de pantalla (ojo izq tiene X menor que ojo der usualmente)
                        const eyeDist = rightEye.x - leftEye.x;
                        const noseFromLeft = nose.x - leftEye.x;
                        const yawRatio = noseFromLeft / eyeDist;

                        if (challengeState === 0) {
                            // Paso 0: Mirar al frente
                            if (yawRatio > 0.4 && yawRatio < 0.6) {
                                challengeState = 1;
                                blinkCountRef.current = 20;
                                setBlinkCount(20);
                                setStatusMessage('¡Bien! Ahora gire la cabeza a la IZQUIERDA');
                            } else {
                                setStatusMessage('Póngase de frente a la cámara');
                            }
                        } else if (challengeState === 1) {
                            // Paso 1: Girar a la izquierda (yawRatio disminuye)
                            if (yawRatio < 0.35) {
                                challengeState = 2;
                                blinkCountRef.current = 60;
                                setBlinkCount(60);
                                setStatusMessage('Excelente. Ahora vuelva al CENTRO');
                            }
                            // Si se queda demasiado tiempo o gira al revés, no hacemos nada, solo esperamos
                        } else if (challengeState === 2) {
                            // Paso 2: Volver al frente
                            if (yawRatio > 0.45 && yawRatio < 0.65) {
                                challengeState = 3;
                                blinkCountRef.current = 100;
                                setBlinkCount(100);
                                setStatusMessage('¡Identidad confirmada!');
                                isLivenessRunningRef.current = false;
                                setAutoCapturePending(true);
                                return;
                            }
                        }
                    } else {
                        // Rostro perdido - Opcional: Reiniciar si tarda mucho
                        // setStatusMessage('Rostro no detectado');
                    }
                } catch (err) {
                    console.error("Liveness Error:", err);
                } finally {
                    // Fix #5: no permitir siguiente frame si el loop ya fue cancelado durante la detección
                    if (!isLivenessRunningRef.current) isDetecting = false;
                    else isDetecting = false;
                }
            }

            if (isLivenessRunningRef.current) {
                livenessIntervalRef.current = requestAnimationFrame(loop);
            }
        };

        livenessIntervalRef.current = requestAnimationFrame(loop);
    };


    const startCamera = async (facingMode = 'user') => {
        setCameraError(null);
        setCameraLoading(true);
        setCameraLoadingMsg('Activando cámara...');

        const onStatus = (msg) => {
            setCameraLoadingMsg(msg);
            if (!msg) setCameraLoading(false);
        };

        try {
            let stream;
            if (facingMode === 'environment') {
                // Módulo 2: Cámara trasera (Novedades/Incidentes)
                stream = await acquireRearCamera(videoRef, streamRef, onStatus);
            } else {
                // Módulo 1: Cámara selfie (Entrada/Salida empleados)
                stream = await acquireSelfieCamera(videoRef, streamRef, onStatus);
            }

            setCameraLoading(false);

            if (!stream) {
                throw new Error("No se pudo iniciar el flujo de la cámara");
            }

            streamRef.current = stream;
            setCameraReady(true);
        } catch (error) {
            setCameraLoading(false);
            const errInfo = getCameraErrorInfo(error, facingMode === 'environment' ? 'rear' : 'selfie');
            setCameraError(errInfo);
            setStatusMessage('');
            setStep('idle');
            setMode(null);
        }
    };


    // Efecto para asignar el flujo de video cuando el elemento esté montado
    useEffect(() => {
        if (step === 'camera' && cameraReady && streamRef.current) {
            // Usar un retry loop por si el video element aún no está en el DOM
            let retries = 0;
            const maxRetries = 30; // 3 segundos máximo
            const assignStream = () => {
                if (!videoRef.current) {
                    if (retries++ < maxRetries) setTimeout(assignStream, 100);
                    else console.error('[Camera] Video element nunca se montó en el DOM.');
                    return;
                }
                console.log('[Dashboard] Asignando stream al video, mode:', modeRef.current);
                videoRef.current.srcObject = streamRef.current;
                videoRef.current.play().catch(e => console.error('Error reproduciendo video:', e));

                if (modeRef.current !== 'incident' && modelsLoaded) {
                    const waitForVideo = setInterval(() => {
                        if (videoRef.current && videoRef.current.readyState >= 2) {
                            clearInterval(waitForVideo);
                            if (storageSettings.security_liveness !== false) {
                                startLivenessCheck();
                            } else {
                                setStatusMessage('Posicione su rostro y presione Tomar Foto Ahora');
                            }
                        }
                    }, 100);
                }
            };
            assignStream();
        }
    }, [step, cameraReady, modelsLoaded, storageSettings.security_liveness]);

    // Efecto para GPS Warm-up
    useEffect(() => {
        if (step === 'camera') {
            // Iniciar GPS warmup
            if ('geolocation' in navigator) {
                try {
                    console.log("📍 [GPS] Iniciar calentamiento temprano (warm-up)");
                    watchPositionIdRef.current = navigator.geolocation.watchPosition(
                        (position) => {
                            const { latitude, longitude } = position.coords;
                            latestGpsRef.current = { latitude, longitude, timestamp: position.timestamp };
                            setGpsReady(true);
                        },
                        (error) => {
                            console.warn("📍 [GPS] Error en warm-up:", error);
                        },
                        { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
                    );
                } catch (gpsErr) {
                    console.error("📍 [GPS] Error síncrono iniciando warm-up:", gpsErr);
                }
            }
        } else {
            // Detener GPS warmup si salimos de la cámara
            if (watchPositionIdRef.current !== null) {
                navigator.geolocation.clearWatch(watchPositionIdRef.current);
                watchPositionIdRef.current = null;
                console.log("📍 [GPS] Warm-up detenido");
            }
        }
        return () => {
            if (watchPositionIdRef.current !== null) {
                navigator.geolocation.clearWatch(watchPositionIdRef.current);
                watchPositionIdRef.current = null;
            }
        };
    }, [step]);

    const stopCamera = () => {
        // Detener el loop de liveness
        isLivenessRunningRef.current = false;
        if (livenessIntervalRef.current) {
            cancelAnimationFrame(livenessIntervalRef.current);
            livenessIntervalRef.current = null;
        }
        if (videoRef.current) videoRef.current.srcObject = null;
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => { try { t.stop(); } catch(e){} });
            streamRef.current = null;
        }
        setCameraReady(false);
        // Delegar liberación al cameraManager y retornar la Promesa de liberación de Android (800ms)
        return releaseCamera(videoRef, streamRef);
    };

    const handleStopCamera = useCallback(() => {
        stopCamera();
        setStep('idle');
        setMode(null);
        modeRef.current = null;
        setStatusMessage('');
        setBlinkCount(0);
        setAutoCapturePending(false);
        blinkCountRef.current = 0;
        eyeClosedRef.current = false;
    }, []);

    // Liberar cámara al mandar la app a segundo plano (soluciona cámara ocupada)
    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.hidden && step === 'camera') {
                console.log("App en segundo plano, liberando dispositivo de cámara...");
                handleStopCamera();
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
    }, [step, handleStopCamera]);

    const handleStart = async (selectedMode) => {
        // Esperar a que la cámara anterior y sus pistas de hardware de Android se liberen por completo
        await stopCamera();

        setMode(selectedMode);
        setPendingMode(selectedMode);
        modeRef.current = selectedMode; // Ref para evitar stale closures
        setStep('camera');
        setStatusMessage('');
        setIncidentDescription('');
        setFaceVerified(false);
        setFaceError('');
        setApplyLunch(false);
        // Reset liveness para nueva sesión
        isLivenessRunningRef.current = false;
        setBlinkCount(0);
        setAutoCapturePending(false);
        blinkCountRef.current = 0;
        eyeClosedRef.current = false;
        setGpsReady(false);

        // Cámara trasera para incidentes, frontal para asistencia
        const facingMode = selectedMode === 'incident' ? 'environment' : 'user';
        await startCamera(facingMode);

        if (!navigator.geolocation) {
            alert("Geolocalización no soportada en este navegador.");
            setStep('idle');
        }
    };

    const [capturedData, setCapturedData] = useState(null);

    /**
     * Analiza el canvas capturado en busca de anomalías de vida pasiva (spoofing).
     * Optimizado para usar un lienzo de muestreo pequeño para evitar bloqueos en móviles.
     */
    const analyzePassiveLiveness = (canvas) => {
        try {
            const width = canvas.width;
            const height = canvas.height;
            
            // Creamos un canvas de análisis pequeño (Downsampling) para rendimiento extremo
            const analysisCanvas = document.createElement('canvas');
            const size = 400;
            analysisCanvas.width = size;
            analysisCanvas.height = size;
            const actx = analysisCanvas.getContext('2d', { willReadFrequently: true });
            
            // Dibujamos la captura original escalada al tamaño de análisis
            actx.drawImage(canvas, 0, 0, size, size);
            const imageData = actx.getImageData(0, 0, size, size);
            const data = imageData.data;

            let reasons = [];

            // 1. Análisis de Textura y Saturación (Centro y General)
            let highFreqGrit = 0;
            let saturatedPixels = 0;
            let totalSamples = 0;
            const isDark = (r, g, b) => r < 35 && g < 35 && b < 35;

            for (let i = 0; i < data.length; i += 16) {
                const r = data[i];
                const g = data[i + 1];
                const b = data[i + 2];
                const brightness = (r + g + b) / 3;

                if (r > 242 && g > 242 && b > 242) saturatedPixels++;

                if (i + 4 < data.length) {
                    const diff = Math.abs(brightness - ((data[i + 4] + data[i + 5] + data[i + 6]) / 3));
                    if (diff > 15 && diff < 65) highFreqGrit++;
                }
                totalSamples++;
            }

            if ((highFreqGrit / totalSamples) > 0.65) reasons.push("Patrón Moiré");
            if ((saturatedPixels / totalSamples) > 0.30) reasons.push("Reflejos sintéticos");

            // 2. Análisis de Marcos (Bezels) - AMPLIADO
            // Revisamos no solo el borde absoluto (0), sino una franja periférica (5-15%) 
            // buscando el "marco" de un celular o monitor que podría estar dentro de la toma.
            let frameDetectedCount = 0;
            const checkRect = (inset) => {
                let darkPixels = 0;
                let samples = 0;
                const innerSize = size - (inset * 2);
                
                // Top & Bottom rows at 'inset'
                for (let x = inset; x < size - inset; x += 5) {
                    const idxT = (inset * size + x) * 4;
                    const idxB = ((size - 1 - inset) * size + x) * 4;
                    if (isDark(data[idxT], data[idxT+1], data[idxT+2])) darkPixels++;
                    if (isDark(data[idxB], data[idxB+1], data[idxB+2])) darkPixels++;
                    samples += 2;
                }
                // Left & Right columns at 'inset'
                for (let y = inset; y < size - inset; y += 5) {
                    const idxL = (y * size + inset) * 4;
                    const idxR = (y * size + (size - 1 - inset)) * 4;
                    if (isDark(data[idxL], data[idxL+1], data[idxL+2])) darkPixels++;
                    if (isDark(data[idxR], data[idxR+1], data[idxR+2])) darkPixels++;
                    samples += 2;
                }
                return samples > 0 ? (darkPixels / samples) : 0;
            };

            // Probamos en varios niveles de "inset" (profundidad en la imagen)
            // Esto detecta marcos si el atacante no pegó la pantalla a la cámara.
            const insets = [0, 10, 20, 30, 40]; // de 0% a 10% del ancho
            for (const inset of insets) {
                if (checkRect(inset) > 0.80) {
                    frameDetectedCount++;
                }
            }

            if (frameDetectedCount >= 1) {
                reasons.push("Marco detectado (periférico o interno)");
            }

            if (reasons.length > 0) {
                console.warn("🚨 [Seguridad] Anomalías detectadas:", reasons);
                return true;
            }
            return false;
        } catch (err) {
            console.error("Error en análisis de liveness pasivo:", err);
            return false; // Fallar a favor del usuario para no bloquear la captura
        }
    };




    const capture = useCallback(async () => {
        if (isCapturing) return;
        setIsCapturing(true);

        try {
            // 0. Manual Capture using Canvas
            if (!videoRef.current || !canvasRef.current) throw new Error("Cámara no lista");

            const video = videoRef.current;
            const canvas = canvasRef.current;

            // Verificar que el video tiene frames válidos
            if (video.videoWidth === 0 || video.videoHeight === 0) throw new Error("Video no tiene frames aún. Reintenta.");

            // ── CAPTURA CRUDA — CERO transformaciones ─────────────────────────────
            // Tomamos exactamente lo que entrega la cámara, sin rotar, sin recortar,
            // sin espejo. Lo que sale aquí ES el formato nativo del sensor.
            const rawW = video.videoWidth;
            const rawH = video.videoHeight;

            canvas.width  = rawW;
            canvas.height = rawH;

            const ctx2 = canvas.getContext('2d');
            ctx2.drawImage(video, 0, 0, rawW, rawH);

            console.log(`[CAM] rawW=${rawW} rawH=${rawH}`);



            const imageSrc = canvas.toDataURL('image/jpeg', 0.9);
            if (!imageSrc || imageSrc === 'data:,') throw new Error("Error generando imagen");

            // ⏱️ Registramos el instante EXACTO de captura ANTES de cualquier llamada asíncrona.
            // Esto evita que la latencia de red (GPS, API de tiempo) desfase el timestamp.
            const captureInstant = new Date();

            // Fix #3: Flash visual DESPUÉS de confirmar que la imagen tiene píxeles válidos
            setCaptureFlash(f => !f);

            // Fix #4: Detener el liveness ANTES de lanzar detección facial
            // Evita que dos detectores compitan por los recursos del modelo al mismo tiempo
            isLivenessRunningRef.current = false;
            if (livenessIntervalRef.current) {
                cancelAnimationFrame(livenessIntervalRef.current);
                livenessIntervalRef.current = null;
            }

            // INICIO DE PROCESAMIENTO PARALELO
            setStatusMessage('Verificando identidad y ubicación...');

            // Definimos las promesas para ganar tiempo
            const facePromise = savedDescriptor 
                ? faceapi.detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.3 })).withFaceLandmarks().withFaceDescriptor()
                : Promise.resolve(true);

            const locationPromise = (async () => {
                try {
                    // Si el warm-up ya consiguió coordenadas válidas recientes (menos de 5 min), usarlas de inmediato
                    const now = Date.now();
                    const warmGps = latestGpsRef.current;
                    if (warmGps && warmGps.latitude !== 0 && (now - warmGps.timestamp < 300000)) {
                        console.log("📍 [GPS] Usando coordenadas del warm-up instantáneamente.");
                        // ⚠️ IMPORTANTE: fromCache:true indica que este timestamp GPS es intencionalmente
                        // antiguo (hasta 5 min), NO debe usarse para validar si el reloj del dispositivo
                        // fue alterado, de lo contrario se sobreescribe la hora correcta del servidor.
                        return { coords: { latitude: warmGps.latitude, longitude: warmGps.longitude, altitude: null, accuracy: null, speed: null, heading: null }, timestamp: warmGps.timestamp, fromCache: true };
                    }

                    // Helper function to force timeout on navigator APIs that ignore the timeout option
                    const getPositionWithTimeout = (options, timeoutMs) => {
                        return Promise.race([
                            new Promise((resolve, reject) => {
                                try {
                                    navigator.geolocation.getCurrentPosition(resolve, reject, options);
                                } catch (e) {
                                    reject(e);
                                }
                            }),
                            new Promise((_, reject) => setTimeout(() => reject(new Error("Manual Timeout")), timeoutMs))
                        ]);
                    };

                    // Intento 1: Alta precisión (8s)
                    try {
                        return await getPositionWithTimeout({
                            enableHighAccuracy: true,
                            timeout: 8000,
                            maximumAge: 0
                        }, 8000);
                    } catch (gpsError) {
                        console.warn("Alta precisión GPS falló, modo rápido...", gpsError);
                    }
                    // Intento 2: Baja precisión, acepta cache de hasta 5 minutos (5s)
                    try {
                        return await getPositionWithTimeout({
                            enableHighAccuracy: false,
                            timeout: 5000,
                            maximumAge: 300000 // Acepta posición de hasta 5 min de antigüedad
                        }, 5000);
                    } catch (gpsError2) {
                        console.warn("GPS en modo rápido también falló. Continuando sin GPS.", gpsError2);
                    }
                } catch (err) {
                    console.error("📍 [GPS] Error global en locationPromise de geolocalización:", err);
                }
                // Fallback absoluto e inquebrantable: Devolver posición nula
                return { coords: { latitude: 0, longitude: 0, altitude: null, accuracy: null, speed: null, heading: null } };
            })();

            const timePromise = fetchServerDate();

            // Ejecutamos todo al mismo tiempo
            const [detection, position, serverDate] = await Promise.all([
                facePromise,
                locationPromise,
                timePromise
            ]);

            // 1. Validar Rostro
            const faceRecognitionEnabled = storageSettings.security_faceRecognition !== false;
            
            if (isVIP) {
                // SILENT BYPASS PARA VIP
                setFaceVerified(true);
                setFaceError('');
            } else if (savedDescriptor && faceRecognitionEnabled) {
                // Reconocimiento facial activo: verificar que el rostro coincida
                if (!detection) {
                    setFaceError('No se pudo detectar tu rostro. Reintenta.');
                    setFaceVerified(false);
                } else {
                    // Leemos el offset desde el .env (ej: 5 -> 0.05) para ajustar la permisividad.
                    const thresholdOffset = parseFloat(import.meta.env.VITE_FACE_THRESHOLD_OFFSET || "0") / 100;
                    const effectiveThreshold = faceThreshold + thresholdOffset;
                    
                    const distance = faceapi.euclideanDistance(detection.descriptor, savedDescriptor);
                    if (distance < effectiveThreshold) {
                        setFaceVerified(true);
                        setFaceError('');
                    } else {
                        setFaceError('La identidad facial no coincide.');
                        setFaceVerified(false);
                    }
                }
            } else {
                // Reconocimiento facial desactivado: solo verificar que hay un rostro
                if (!savedDescriptor) {
                    setFaceVerified(true); // Sin descriptor, permitir
                } else if (!faceRecognitionEnabled) {
                    setFaceVerified(true); // Desactivado por config
                    console.log('🔓 Reconocimiento facial desactivado por configuración');
                } else {
                    setFaceVerified(false); // Hay descriptor pero no hubo detección
                    setFaceError('No se pudo detectar tu rostro. Reintenta.');
                }
            }


            const { latitude, longitude, altitude, accuracy, speed, heading } = position.coords;
            
            // --- INICIO MÓDULO ALERTA FAKE GPS ---
            let isSuspiciousGPS = false;
            let gpsAnomalies = [];
            
            // --- INICIO VERIFICACIÓN EXTERNA DE HORA ---
            // ═══════════════════════════════════════════════════════════════
            // LÓGICA:
            //   1. FUENTE PRINCIPAL: captureInstant (hora del teléfono al momento exacto del botón)
            //   2. ÁRBITRO: GPS timestamp (atómico, independiente del SO)
            //      - Si teléfono y GPS concuerdan (diff ≤ 10 min): GANA el teléfono (exacto)
            //      - Si difieren significativamente (diff > 10 min): GANA el GPS (reloj manipulado)
            //        El GPS puede tener hasta ~5 min de error por fix antiguo — aceptable.
            //   3. NTP (worldtimeapi): SOLO marca la anomalía ERR-08, ya NO sobreescribe la hora.
            //      Los APIs de tiempo tienen latencia de red y caché que causan desfases de minutos.
            // ═══════════════════════════════════════════════════════════════
            let finalServerTimeObj = captureInstant; // Fuente primaria: teléfono
            let finalServerTime = captureInstant.toLocaleString('es-CO', { timeZone: 'America/Bogota' });
            let isTimeAltered = false;

            // ÁRBITRO GPS: Solo interviene si la lectura es fresca (no del warm-up cache)
            if (!position.fromCache && position.timestamp && position.timestamp > 1600000000000 && (latitude !== 0 || longitude !== 0)) {
                const gpsDate = new Date(position.timestamp);
                const diffMinutes = Math.abs(captureInstant.getTime() - gpsDate.getTime()) / 60000;
                
                if (diffMinutes <= 10) {
                    // ✅ Concuerdan (dentro de 10 min): el teléfono tiene la hora exacta de la captura
                    console.log(`✅ [Hora] Teléfono y GPS concuerdan (${diffMinutes.toFixed(1)} min de diferencia). Usando hora del teléfono.`);
                } else {
                    // 🚨 Desfase significativo (>10 min): reloj del teléfono posiblemente manipulado
                    console.warn(`🚨 [Seguridad] Desfase de ${diffMinutes.toFixed(1)} min entre teléfono y GPS. Usando hora del GPS.`);
                    finalServerTimeObj = gpsDate;
                    finalServerTime = gpsDate.toLocaleString('es-CO', { timeZone: 'America/Bogota' });
                    isTimeAltered = true;
                }
            } else if (position.fromCache) {
                // GPS del warm-up cache: timestamp intencionalmente antiguo, no comparar
                console.log("📍 [GPS] Posición desde cache — validación de hora GPS omitida.");
            } else {
                // Sin GPS disponible: usar NTP como árbitro secundario (solo para marcar anomalía)
                const ntpDiffMinutes = Math.abs(captureInstant.getTime() - serverDate.getTime()) / 60000;
                if (ntpDiffMinutes > 10) {
                    console.warn(`🚨 [NTP] Desfase de ${ntpDiffMinutes.toFixed(1)} min entre teléfono y servidor NTP. Marcando ERR-08.`);
                    isTimeAltered = true;
                    // Nota: NTP ya NO sobreescribe el timestamp para evitar desfases por latencia/caché
                }
            }

            if (isTimeAltered) {
                gpsAnomalies.push("ERR-08"); // Nuevo error para registrar manipulación de hora en la base de datos
                isSuspiciousGPS = true;
            }
            // --- FIN VERIFICACIÓN EXTERNA DE HORA ---
            
            const isAndroid = /Android/i.test(navigator.userAgent);
            const hasAltitude = altitude !== null && altitude !== undefined;

            if (!isAndroid) {
                // MODO PERMISIVO (iOS, Windows, Mac, Computadores de Escritorio).
                // Carecen de hardware GPS puro (usan IP o red), es normal que manden "null" o enteros.
                // Desactivado ERR-01: La altitud de 0 es común y legítima en navegadores de escritorio e interiores.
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
            
            // Verificación asíncrona de ERR-04 Topográfico si hay altitud numérica real superior a cero
            if (hasAltitude) {
                try {
                    const elevationResp = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${latitude}&longitude=${longitude}`);
                    if (elevationResp.ok) {
                        const eleData = await elevationResp.json();
                        if (eleData.elevation && eleData.elevation.length > 0) {
                            const mapElevation = eleData.elevation[0];
                            // Tolerancia de 100 metros
                            if (Math.abs(mapElevation - altitude) > 100) {
                                gpsAnomalies.push("ERR-04");
                            }
                        }
                    }
                } catch (e) {
                    console.log("No se pudo auditar ERR-04 topográficamente por error de red.");
                }
            }
            
            if (gpsAnomalies.length > 0) {
                isSuspiciousGPS = true;
            }

            // --- INICIO MÓDULO INTEGRIDAD DE IMAGEN (ERR-07) ---
            // Solo aplicamos si no es un incidente (donde se permiten fotos de objetos/papeles)
            if (modeRef.current !== 'incident') {
                const isPassiveSpoof = analyzePassiveLiveness(canvas);
                if (isPassiveSpoof) {
                    if (!gpsAnomalies.includes("ERR-07")) {
                        gpsAnomalies.push("ERR-07");
                        isSuspiciousGPS = true;
                    }
                }
            }
            // --- FIN MÓDULO INTEGRIDAD ---
            // --- FIN MÓDULO ALERTA FAKE GPS ---

            // 2. Obtener dirección con timeout para no bloquear
            setStatusMessage('Obteniendo dirección...');
            
            // Si el GPS falló (coordenadas 0,0), no llamar a Nominatim
            const gpsDisponible = latitude !== 0 || longitude !== 0;
            let address;
            if (!gpsDisponible) {
                address = "GPS no disponible";
                console.warn("[GPS] Coordenadas nulas \u2014 no se consulta dirección.");
            } else {
                // Timeout de 8s: el AbortController interno de fetchLocationName (6s) se dispara primero
                // y retorna "Sin conexión a mapas" en lugar de "Obteniendo dirección..."
                const timeoutPromise = new Promise(resolve => setTimeout(() => resolve("Sin conexión a mapas"), 8000));
                address = await Promise.race([fetchLocationName(latitude, longitude), timeoutPromise]);
            }

            setStatusMessage('Procesando marca de agua...');

            // 3. Marca de Agua
            const gpsCoords = gpsDisponible
                ? `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`
                : "GPS no disponible";
            const watermarkedImage = await addWatermarkToImage(imageSrc, {
                employeeId: currentUser.email,
                timestamp: finalServerTime,
                coords: gpsCoords,
                locationName: address,
                mode: mode
            });

            // STORE DATA FOR PREVIEW
            // ✅ CORRECCIÓN TIMEZONE: Siempre usar hora de Colombia (America/Bogota)
            // independientemente de la zona horaria configurada en el dispositivo.
            const { fecha: dateStr, hora: timeStr } = getColombiaDateTime(finalServerTimeObj);

            let tipoLabel = 'Entrada';
            if (mode === 'exit') tipoLabel = 'Salida';
            else if (mode === 'incident') tipoLabel = 'Novedad';

            setCapturedData({
                image: watermarkedImage,    // Preview para el usuario (puede tener "Sin conexión a mapas")
                rawImage: imageSrc,         // ← Foto original SIN marca — para subir cuando llegue internet
                metadata: {
                    usuario: currentUser.email,
                    tipo: tipoLabel,
                    fecha: dateStr,
                    hora: timeStr,
                    localidad: address,
                    timestamp: serverTimestamp(),
                    latitud: latitude,
                    longitud: longitude,
                    // Campos Ocultos de Seguridad
                    isSuspiciousGPS: isSuspiciousGPS,
                    gpsAnomalies: gpsAnomalies
                }
            });

            setStep('preview');
            setIsCapturing(false);

        } catch (error) {
            console.error(error);
            alert(`Error: ${error.message}`);
            stopCamera();
            setStep('idle');
            setIsCapturing(false);
        }
    }, [mode, currentUser, isCapturing, savedDescriptor, faceThreshold]);

    // Auto-captura al completar la verificación de viveza
    useEffect(() => {
        // Fix #1: Solo capturar si step es 'camera' — evita captura fantasma al cambiar de modo
        if (autoCapturePending && !isCapturing && step === 'camera') {
            setAutoCapturePending(false);
            capture();
        } else if (autoCapturePending && step !== 'camera') {
            // Si autoCapturePending quedó activo pero ya no estamos en cámara, limpiar
            setAutoCapturePending(false);
        }
    }, [autoCapturePending, isCapturing, step, capture]);

    const shareImage = async () => {
        if (!capturedData || !capturedData.image) return false;

        try {
            // Conversión Síncrona a File (evita perder la activación del usuario 'Transient Activation' en Android/Infinix)
            const arr = capturedData.image.split(',');
            const mime = arr[0].match(/:(.*?);/)[1];
            const bstr = atob(arr[1]);
            let n = bstr.length;
            const u8arr = new Uint8Array(n);
            while (n--) { u8arr[n] = bstr.charCodeAt(n); }

            const fileName = mode === 'incident' ? 'incidente_evidencia.jpg' : 'asistencia_evidencia.jpg';
            const file = new File([u8arr], fileName, { type: "image/jpeg" });

            let shareText = mode === 'incident' 
                ? `⚠️ INCIDENTE\n📝 ${incidentDescription.trim()}`
                : `Usuario: ${capturedData.metadata.usuario}\nFecha: ${capturedData.metadata.fecha} ${capturedData.metadata.hora}\nAcción: ${capturedData.metadata.tipo}`;

            const shareData = {
                title: mode === 'incident' ? '⚠️ Reporte de Novedad' : 'Registro de Asistencia',
                text: shareText,
                files: [file]
            };

            // Intentar compartir directamente si el móvil lo soporta (incluyendo los archivos)
            if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share(shareData);
                return true;
            } else if (navigator.share) {
                // Si no soporta enviar la imagen, enviamos al menos el texto
                await navigator.share({ title: shareData.title, text: shareText });
                return true;
            } else {
                // Fallback: descargar imagen en PC
                const link = document.createElement('a');
                link.href = capturedData.image;
                link.download = `${fileName.split('.')[0]}_${capturedData.metadata.fecha.replace(/\//g, '-')}_${capturedData.metadata.hora.replace(/:/g, '-')}.jpg`;
                link.click();
                return false;
            }
        } catch (error) {
            console.warn("Compartir cancelado o bloqueado:", error.name);
            return false;
        }
    };

    const getOneSecondBefore = (fechaStr, horaStr) => {
        try {
            const separator = fechaStr.includes('/') ? '/' : '-';
            const parts = fechaStr.split(separator);
            const [hours, minutes, seconds] = (horaStr || '').split(':');
            
            let d, m, y;
            if (parts[0].length === 4) {
                [y, m, d] = parts;
            } else {
                [d, m, y] = parts;
            }
            
            const dateObj = new Date(parseInt(y), parseInt(m) - 1, parseInt(d), parseInt(hours), parseInt(minutes), parseInt(seconds || 0));
            const oneSecBeforeObj = new Date(dateObj.getTime() - 1000);
            
            const pad = (num) => String(num).padStart(2, '0');
            const formattedHora = `${pad(oneSecBeforeObj.getHours())}:${pad(oneSecBeforeObj.getMinutes())}:${pad(oneSecBeforeObj.getSeconds())}`;
            
            let formattedFecha;
            if (parts[0].length === 4) {
                formattedFecha = `${oneSecBeforeObj.getFullYear()}${separator}${pad(oneSecBeforeObj.getMonth() + 1)}${separator}${pad(oneSecBeforeObj.getDate())}`;
            } else {
                formattedFecha = `${pad(oneSecBeforeObj.getDate())}${separator}${pad(oneSecBeforeObj.getMonth() + 1)}${separator}${oneSecBeforeObj.getFullYear()}`;
            }
            
            return { fecha: formattedFecha, hora: formattedHora };
        } catch (e) {
            console.error("Error restando un segundo:", e);
            return { fecha: fechaStr, hora: horaStr };
        }
    };

    const saveRecord = async () => {
        if (!capturedData) return false;
        setStep('processing');
        setStatusMessage('Guardando registro...');

        try {
            const md = { ...capturedData.metadata };
            const safeEmail = md.usuario.replace(/[@.]/g, '-');
            const safeFecha = (md.fecha || '').replace(/\//g, '-');
            const safeHora = (md.hora || '').replace(/:/g, '-').replace(/\s/g, '');
            const deterministicDocId = `${safeEmail}_${safeFecha}_${safeHora}`;

            // 6. Almuerzo individual (solo si está habilitado y en modo individual)
            if (mode === 'exit' && storageSettings?.calc_lunch === true && storageSettings?.calc_lunchMode === 'individual') {
                md.applyLunch = applyLunch;
            }

            // --- AUTO CERRAR VISITAS ABIERTAS (ONLINE) ---
            if (mode === 'exit') {
                const isVisitOpen = localStorage.getItem(`lastRutaType_${currentUser.email}`) === 'Llegada Cliente';
                if (isVisitOpen) {
                    try {
                        const { fecha: clientExitFecha, hora: clientExitHora } = getOneSecondBefore(md.fecha, md.hora);
                        const clientExitMetadata = {
                            usuario: currentUser.email,
                            tipo: 'Salida Cliente',
                            fecha: clientExitFecha,
                            hora: clientExitHora,
                            localidad: localStorage.getItem(`lastRutaLocation_${currentUser.email}`) || 'Cliente',
                            observacion: 'Salida automática por fin de turno',
                            latitud: md.latitud,
                            longitud: md.longitud,
                            timestamp: serverTimestamp(),
                            isAutoExit: true
                        };

                        const clientSafeEmail = currentUser.email.replace(/[@.]/g, '-');
                        const clientSafeFecha = clientExitFecha.replace(/\//g, '-');
                        const clientSafeHora = clientExitHora.replace(/:/g, '-').replace(/\s/g, '');
                        const clientDeterministicDocId = `${clientSafeEmail}_${clientSafeFecha}_${clientSafeHora}`;

                        // Guardar en 'visitas'
                        await setDoc(doc(db, "visitas", clientDeterministicDocId), clientExitMetadata);

                        // Guardar en 'attendance' con el tipo cambiado a 'En Tránsito'
                        const clientAttendanceData = {
                            ...clientExitMetadata,
                            tipo: 'En Tránsito'
                        };
                        await setDoc(doc(db, "attendance", clientDeterministicDocId), clientAttendanceData);

                        console.log(`✅ Salida de visita auto-generada online para: ${clientExitMetadata.localidad}`);

                        // Limpiar localStorage de visitas
                        localStorage.setItem(`lastRutaType_${currentUser.email}`, 'Salida Cliente');
                        localStorage.removeItem(`lastRutaLocation_${currentUser.email}`);
                    } catch (visitErr) {
                        console.error("Error auto-cerrando visita online:", visitErr);
                    }
                }
            }

            if (mode === 'incident') {
                // Guardar en colección separada con descripción
                await setDoc(doc(db, "incidents", deterministicDocId), {
                    ...md,
                    descripcion: incidentDescription.trim() || '(Sin descripción)',
                });
            } else {
                await setDoc(doc(db, "attendance", deterministicDocId), md);
            }
            return true;

        } catch (error) {
            console.error(error);
            alert(`Error guardando datos: ${error.message}`);
            setStep('preview');
            return false;
        }
    };

    const startBackgroundGPSRecovery = (recordId) => {
        if (!('geolocation' in navigator)) return;
        console.log(`📍 [GPS Latencia] Iniciando recuperación en segundo plano para registro ${recordId}...`);
        
        const startTime = Date.now();
        const MAX_TIME = 3 * 60 * 1000; // 3 minutos
        
        const watchId = navigator.geolocation.watchPosition(
            async (position) => {
                // Validación estricta: Si el navegador fue suspendido y despertó media hora después, NO actualizar
                if (Date.now() - startTime > MAX_TIME) {
                    console.log("📍 [GPS Latencia] Tiempo agotado (detectado tras suspensión). Se descarta señal tardía.");
                    navigator.geolocation.clearWatch(watchId);
                    return;
                }

                const { latitude, longitude, accuracy } = position.coords;
                // Si la precisión es decente (ej. < 150m) o si ya pasaron 2 mins y agarramos lo que sea
                if (accuracy < 150 || (Date.now() - startTime > 120000)) {
                    console.log(`📍 [GPS Latencia] ¡Señal recuperada! Actualizando registro ${recordId}`);
                    await updateOfflineRecordGPS(recordId, latitude, longitude);
                    navigator.geolocation.clearWatch(watchId);
                }
            },
            (error) => {
                console.warn("📍 [GPS Latencia] Buscando señal...", error.message);
                if (Date.now() - startTime > MAX_TIME) {
                    console.log("📍 [GPS Latencia] Tiempo agotado. Se detiene la búsqueda.");
                    navigator.geolocation.clearWatch(watchId);
                }
            },
            { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
        );

        // Seguridad: forzar detención a los 3 minutos exactos
        setTimeout(() => {
            navigator.geolocation.clearWatch(watchId);
            console.log(`📍 [GPS Latencia] Proceso detenido por timeout para registro ${recordId}`);
        }, MAX_TIME);
    };

    const handlePreviewSave = async () => {
        if (mode !== 'incident' && !faceVerified) {
            alert("Verificación facial fallida. No se puede guardar el registro.");
            return;
        }
        if (mode === 'incident' && !incidentDescription.trim()) {
            alert("Por favor describe la novedad antes de guardar.");
            return;
        }

        const isIncidente = mode === 'incident';
        const savePhoto = isIncidente ? storageSettings.storage_saveIncidentes : storageSettings.storage_saveAsistencia;

        // Compartir se delega ahora a interacción manual en SuccessView para evitar fallas en ZTE


        setSavedOffline(false); // Resetear bandera offline antes de cada intento
        try {
            // ─── CAPA 1: Intentar guardar en Firestore (timeout 15s) ─────────────────
            // 15s da suficiente margen para redes 3G lentas en campo sin bloquear la UI indefinidamente
            const saveTimeout = new Promise((_, reject) => setTimeout(() => reject(new Error("Firebase Timeout")), 15000));
            const saved = await Promise.race([saveRecord(), saveTimeout]);
            
            if (!saved) throw new Error("Firestore save failed");

            // ─── CAPA 2: Subir foto (sin bloquear UI, con timeout propio de 20s) ────
            if (savePhoto) {
                const photoUploadTimeout = new Promise((_, reject) =>
                    setTimeout(() => reject(new Error("Photo upload timeout after 20s")), 20000)
                );

                Promise.race([
                    uploadPhoto(
                        capturedData.image,
                        isIncidente ? 'incidente' : capturedData.metadata.tipo,
                        capturedData.metadata.usuario,
                        capturedData.metadata.fecha,
                        capturedData.metadata.hora,
                    ),
                    photoUploadTimeout
                ]).then(async (url) => {
                    if (url) {
                        try {
                            const md = capturedData.metadata;
                            const safeEmail = md.usuario.replace(/[@.]/g, '-');
                            const safeFecha = (md.fecha || '').replace(/\//g, '-');
                            const safeHora = (md.hora || '').replace(/:/g, '-').replace(/\s/g, '');
                            const deterministicDocId = `${safeEmail}_${safeFecha}_${safeHora}`;
                            
                            const collectionName = mode === 'incident' ? "incidents" : "attendance";
                            await setDoc(doc(db, collectionName, deterministicDocId), {
                                fotoURL: url
                            }, { merge: true });
                            console.log(`✅ fotoURL adjuntado exitosamente en doc de ${collectionName}: ${deterministicDocId}`);
                        } catch(e) {
                            console.warn("No se pudo atar la URL al doc:", e);
                        }
                    }
                }).catch(async (err) => {
                    // La subida de foto falló — guardar RAW en IndexedDB para sincronización posterior
                    // El SyncManager aplicará la marca de agua correcta con la dirección real
                    console.warn('⚠️ Foto no subida (red débil). Guardando en cola offline:', err.message);
                    try {
                        const finalMetadata = {
                            ...capturedData.metadata,
                            descripcion: mode === 'incident' ? incidentDescription.trim() : null
                        };
                        if (mode === 'exit' && storageSettings?.calc_lunch === true && storageSettings?.calc_lunchMode === 'individual') {
                            finalMetadata.applyLunch = applyLunch;
                        }

                        const recordId = await saveOfflineRecord({
                            image: capturedData.rawImage || capturedData.image, // ← Preferir imagen SIN marca
                            metadata: finalMetadata,
                            mode: mode,
                            savePhoto: true,        // Solo pendiente la foto
                            photoOnly: true,        // El registro en Firestore ya existe
                            latitude: capturedData.metadata.latitud,
                            longitude: capturedData.metadata.longitud
                        });
                        console.log('📦 Foto en cola offline. Se subirá cuando mejore la señal.');
                        if (capturedData.metadata.latitud === 0 && capturedData.metadata.longitud === 0) {
                            startBackgroundGPSRecovery(recordId);
                        }
                    } catch (offlineErr) {
                        console.error('❌ No se pudo guardar la foto offline:', offlineErr);
                    }
                });
            }
        } catch (err) {
            // ─── CAPA 3: Firestore falló — guardar TODO offline ─────────────────────
            console.warn('⚠️ Sin conexión. Guardando registro completo offline:', err.message);
            setSavedOffline(true); // Notificar al empleado que quedó en modo offline
            
            const finalMetadata = {
                ...capturedData.metadata,
                descripcion: mode === 'incident' ? incidentDescription.trim() : null
            };
            if (mode === 'exit' && storageSettings?.calc_lunch === true && storageSettings?.calc_lunchMode === 'individual') {
                finalMetadata.applyLunch = applyLunch;
            }

            const recordId = await saveOfflineRecord({
                // Guardar la imagen SIN marca de agua — el SyncManager aplicará la correcta
                // con la dirección real (via GPS guardado) y la hora original de captura
                image: capturedData.rawImage || capturedData.image,
                metadata: finalMetadata,
                mode: mode,
                savePhoto: savePhoto,
                latitude: capturedData.metadata.latitud,
                longitude: capturedData.metadata.longitud
            });
            if (capturedData.metadata.latitud === 0 && capturedData.metadata.longitud === 0) {
                startBackgroundGPSRecovery(recordId);
            }

            // --- AUTO CERRAR VISITAS ABIERTAS (OFFLINE) ---
            if (mode === 'exit') {
                const isVisitOpen = localStorage.getItem(`lastRutaType_${currentUser.email}`) === 'Llegada Cliente';
                if (isVisitOpen) {
                    try {
                        const { fecha: clientExitFecha, hora: clientExitHora } = getOneSecondBefore(capturedData.metadata.fecha, capturedData.metadata.hora);
                        const clientExitMetadata = {
                            usuario: currentUser.email,
                            tipo: 'Salida Cliente',
                            fecha: clientExitFecha,
                            hora: clientExitHora,
                            localidad: localStorage.getItem(`lastRutaLocation_${currentUser.email}`) || 'Cliente',
                            observacion: 'Salida automática por fin de turno',
                            latitud: capturedData.metadata.latitud,
                            longitud: capturedData.metadata.longitud,
                            isAutoExit: true
                        };

                        await saveOfflineRecord({
                            image: "", // sin foto
                            metadata: clientExitMetadata,
                            mode: 'visita',
                            savePhoto: false,
                            latitude: capturedData.metadata.latitud,
                            longitude: capturedData.metadata.longitud
                        });

                        console.log(`✅ Salida de visita auto-generada offline para: ${clientExitMetadata.localidad}`);

                        // Limpiar localStorage de visitas
                        localStorage.setItem(`lastRutaType_${currentUser.email}`, 'Salida Cliente');
                        localStorage.removeItem(`lastRutaLocation_${currentUser.email}`);
                    } catch (visitErr) {
                        console.error("Error auto-cerrando visita offline:", visitErr);
                    }
                }
            }
        }

        setStep('success');
        setStatusMessage('¡Registro Exitoso!');

        const tipoActual = mode === 'exit' ? 'Salida' : mode === 'entry' ? 'Entrada' : null;
        if (tipoActual) {
            setAllowedActions(tipoActual === 'Entrada' 
                ? { entry: false, exit: true } 
                : { entry: true, exit: false });
            // Guardar en localStorage como backup específico por usuario
            localStorage.setItem(`lastAttendanceType_${currentUser.email}`, tipoActual);
            localStorage.setItem(`lastAttendanceTime_${currentUser.email}`, Date.now().toString());
            
            if (tipoActual === 'Salida') {
                localStorage.removeItem(`lastRutaType_${currentUser.email}`);
            }
        }

    };

    const handleCloseSuccess = () => {
        setStep('idle');
        setSavedOffline(false);
        setMode(null);
        setCapturedData(null);
        setIncidentDescription('');
    };


    return (
        <div className="min-h-screen bg-gradient-to-b from-[#3C7DA6] to-[#6FAF6B] flex flex-col">
            {/* Header */}
            <div className="bg-white shadow p-4 flex justify-between items-center gap-2 overflow-x-auto">
                <div className="flex flex-col flex-1 min-w-0">
                    <h1 className="text-lg font-bold text-gray-800 truncate">Control Asistencia</h1>
                    {isOfflineUser && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-orange-600 bg-orange-50 border border-orange-200 rounded-full px-2 py-0.5 w-fit mt-0.5">
                            <WifiOff size={10} /> Sesión offline — registros en cola local
                        </span>
                    )}
                </div>
                <button onClick={() => logout()} className="px-6 py-2.5 bg-white text-gray-800 font-bold flex items-center gap-2 rounded-xl border border-gray-100 shadow-lg hover:bg-gray-50 transition whitespace-nowrap">
                    <LogOut size={20} /> Salir
                </button>
            </div>

            {(showInstallBtn && !isStandalone) && (
                <div className="bg-green-500 p-2 flex justify-center animate-pulse">
                    <button
                        onClick={handleInstallClick}
                        className="text-white text-xs font-bold uppercase tracking-wider flex items-center gap-2"
                    >
                        + Descargar Aplicación en Celular
                    </button>
                </div>
            )}

            {(isIOS && !isStandalone && !showInstallBtn) && (
                <div className="bg-blue-600 p-2 flex justify-center items-center gap-2 text-[10px] text-white overflow-x-auto whitespace-nowrap">
                    <span>📱 iPhone: Toca "Compartir" y "Añadir a pantalla de inicio"</span>
                </div>
            )}

            <div className="flex-1 p-4 flex flex-col items-center justify-center max-w-md mx-auto w-full">

                {step === 'idle' && (
                    <div className="grid grid-cols-1 gap-6 w-full">
                        <div className="bg-white p-6 rounded-xl shadow-2xl text-center flex flex-col items-center">
                            {employeePhoto && (
                                <img 
                                    src={employeePhoto} 
                                    alt="Perfil Empleado" 
                                    className="w-20 h-20 rounded-full object-cover border-4 border-white shadow-lg mb-3"
                                />
                            )}
                            <h2 className="text-lg font-medium text-gray-600 mb-2">Bienvenido, {currentUser.email}</h2>
                            {loadingState ? (
                                <p className="text-sm text-blue-500 animate-pulse">Verificando estado de asistencia...</p>
                            ) : (
                                <p className="text-sm text-gray-400">
                                    {allowedActions.entry ? 'Es momento de registrar tu ENTRADA.' : 'Tienes una entrada pendiente. Registra tu SALIDA.'}
                                </p>
                            )}
                            {/* Indicador de modo offline */}
                            {!loadingState && isOfflineFallback && (
                                <div className="mt-2 inline-flex items-center gap-1.5 bg-orange-50 border border-orange-200 text-orange-600 text-[10px] font-semibold px-2 py-1 rounded-full">
                                    <span>📵</span>
                                    <span>Sin conexión — estado guardado localmente</span>
                                </div>
                            )}
                            {!loadingState && !isOfflineFallback && !isOnline && (
                                <div className="mt-2 inline-flex items-center gap-1.5 bg-yellow-50 border border-yellow-200 text-yellow-700 text-[10px] font-semibold px-2 py-1 rounded-full">
                                    <span>⚡</span>
                                    <span>Modo offline — el registro se guardará localmente</span>
                                </div>
                            )}
                        </div>

                        {isLicenseValid ? (
                            <div className="w-full flex flex-col gap-4">
                                {/* Panel de error de cámara */}
                                {cameraError && (
                                    <div className="w-full bg-red-50 border border-red-200 rounded-2xl p-5 shadow-lg flex flex-col gap-3">
                                        <h3 className="text-red-700 font-bold text-base flex items-center gap-2">
                                            <span className="animate-pulse">⚠️</span>
                                            {cameraError.title}
                                        </h3>
                                        <p className="text-red-600 text-sm whitespace-pre-line">{cameraError.message}</p>
                                        <div className="flex gap-3 mt-1">
                                            {cameraError.canRetry && (
                                                <button
                                                    onClick={async () => {
                                                        if (cameraError?.type === 'busy') {
                                                            if (pendingMode) sessionStorage.setItem('pendingAttendanceMode', pendingMode);
                                                            if ('serviceWorker' in navigator) {
                                                                try {
                                                                    const registrations = await navigator.serviceWorker.getRegistrations();
                                                                    for (let registration of registrations) {
                                                                        await registration.unregister();
                                                                    }
                                                                } catch (swErr) {
                                                                    console.warn("SW Unregister error:", swErr);
                                                                }
                                                            }
                                                            window.location.reload(true);
                                                        } else {
                                                            const retryMode = pendingMode;
                                                            setCameraError(null);
                                                            if (retryMode) handleStart(retryMode);
                                                        }
                                                    }}
                                                    className="flex-1 py-3 bg-red-600 text-white font-bold rounded-xl hover:bg-red-700 transition active:scale-95 text-sm shadow-md"
                                                >
                                                    🔄 Reintentar
                                                </button>
                                            )}
                                            <button
                                                onClick={() => setCameraError(null)}
                                                className="flex-1 py-3 bg-white text-gray-600 font-bold rounded-xl border border-gray-200 hover:bg-gray-50 transition text-sm shadow-sm"
                                            >
                                                Cancelar
                                            </button>
                                        </div>
                                    </div>
                                )}

                                <ActionButtons
                                    loadingState={loadingState}
                                    allowedActions={allowedActions}
                                    buttonLabels={buttonLabels}
                                    handleStart={handleStart}
                                />
                                
                                {/* BOTÓN DE MODO RUTA (Solo visible si está activo en Firebase y el usuario ya marcó entrada) */}
                                {!loadingState && !allowedActions.entry && storageSettings.ruta_active && (
                                    <div className="pt-2">
                                        <button
                                            onClick={() => navigate('/ruta')}
                                            className="w-full py-4 px-6 bg-gradient-to-r from-teal-500 to-emerald-600 text-white font-bold rounded-2xl shadow-xl shadow-teal-500/30 hover:shadow-2xl hover:scale-[1.02] active:scale-95 transition-all outline-none border-b-4 border-teal-700"
                                        >
                                            <div className="flex items-center justify-center gap-3">
                                                <MapPin size={26} className="animate-bounce" />
                                                <span className="text-xl tracking-wide">Modo Visitas a Clientes</span>
                                            </div>
                                        </button>
                                        <p className="text-center text-white/80 text-xs mt-2 font-medium">Usa este modo si saldrás de las instalaciones base.</p>
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="col-span-2 bg-red-50 border-2 border-red-500 rounded-2xl p-6 text-center shadow-2xl animate-pulse">
                                <TriangleAlert className="w-12 h-12 text-red-500 mx-auto mb-3" />
                                <h3 className="text-xl font-bold text-red-700 mb-2">Servicio Suspendido</h3>
                                <p className="text-red-600 font-medium">
                                    La licencia del sistema ha expirado.<br />
                                    El registro de asistencia y novedades está temporalmente deshabilitado.
                                </p>
                                <p className="text-sm mt-4 text-red-500">
                                    Use el botón CONFIG para activar una nueva licencia.
                                </p>
                            </div>
                        )}
                    </div>
                )}

                {step === 'camera' && (
                    <CameraView
                        mode={mode}
                        buttonLabels={buttonLabels}
                        videoRef={videoRef}
                        canvasRef={canvasRef}
                        blinkCount={blinkCount}
                        statusMessage={statusMessage}
                        storageSettings={storageSettings}
                        handleStopCamera={handleStopCamera}
                        capture={capture}
                        step={step}
                        captureFlash={captureFlash}
                        gpsReady={gpsReady}
                    />
                )}


                {step === 'processing' && (
                    <div className="text-center p-10">
                        <div className="animate-spin rounded-full h-16 w-16 border-t-4 border-b-4 border-blue-500 mx-auto mb-4"></div>
                        <p className="text-gray-600 font-medium">{statusMessage}</p>
                    </div>
                )}

                {step === 'preview' && capturedData && (
                    <PreviewView
                        mode={mode}
                        capturedData={capturedData}
                        faceVerified={faceVerified}
                        faceError={faceError}
                        incidentDescription={incidentDescription}
                        setIncidentDescription={setIncidentDescription}
                        handleSave={handlePreviewSave}
                        handleCancel={handleStopCamera}
                        calc_lunch={storageSettings.calc_lunch === true}
                        calc_lunchMode={storageSettings.calc_lunchMode}
                        calc_lunchMins={storageSettings.calc_lunchMins}
                        applyLunch={applyLunch}
                        setApplyLunch={setApplyLunch}
                    />
                )}

                {step === 'success' && <SuccessView onShare={shareImage} onClose={handleCloseSuccess} savedOffline={savedOffline} />}
            </div>
            {/* Version Indicator */}
            <div className="p-2 text-center flex flex-col items-center gap-1 opacity-50">
                <span className="text-[10px] text-black font-mono px-2 py-0.5 rounded">v{import.meta.env.VITE_APP_VERSION || '1.3.1'}</span>
                <button
                    onClick={clearAppCache}
                    className="text-[9px] text-blue-600 underline decoration-blue-300 hover:text-blue-800 transition pointer-events-auto"
                >
                    Limpiar App si no se actualiza
                </button>
            </div>
        </div>
    );
}
