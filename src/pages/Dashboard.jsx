import { useState, useRef, useCallback, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { addWatermarkToImage, fetchServerDate, fetchLocationName } from '../utils/watermark';
import { getColombiaDateTime, getMillisFromDateTime, getTimeZoneFromCoords, getExactDate, COLOMBIA_TZ } from '../utils/timezone';
import { db, auth } from '../firebaseConfig';
import { collection, query, where, orderBy, limit, getDocs, doc, getDoc, Timestamp, serverTimestamp, enableNetwork } from 'firebase/firestore';
import { MapPin, CheckCircle, LogOut, TriangleAlert, WifiOff } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import * as faceapi from '@vladmandic/face-api';
import { uploadPhoto } from '../services/storageService';
import { fetchLicenseStatus } from '../services/licenseService';
import ActionButtons from '../components/dashboard/ActionButtons';
import CameraView from '../components/dashboard/CameraView';
import PreviewView from '../components/dashboard/PreviewView';
import SuccessView from '../components/dashboard/SuccessView';
import { saveOfflineRecord, getPendingRecords, getPendingCount, deleteOfflineRecord, updateOfflineRecord, updateOfflineRecordGPS, markPhase2InFlight, unmarkPhase2InFlight } from '../services/offlineStorage';
import { acquireSelfieCamera, acquireRearCamera, releaseCamera, getCameraErrorInfo } from '../utils/cameraManager';
import UpdateBadge from '../components/common/UpdateBadge';
import OfflineReconnectBanner from '../components/dashboard/OfflineReconnectBanner';
import { getReliableLocation, MAX_FEED_ARRIVAL_ACCURACY, MAX_WIFI_ACCURACY } from '../utils/getReliableLocation';
import { upsertVaultRecord } from '../services/reportVault';
import { resilientSetDoc, resilientBatchSet } from '../services/resilientFirestore';
import { safeLocalSet, safeLocalRemove, cacheEmployeePhoto } from '../utils/safeStorage';

// Mantiene toda la clasificación GPS en una función independiente para que
// ningún control de seguridad pueda ejecutarse antes de tener sus valores.
const resolveGpsCaptureState = (position) => {
    const { latitude = 0, longitude = 0, accuracy = null } = position?.coords || {};
    const hasCoordinates = latitude !== 0 || longitude !== 0;
    const hasValidPrecision = Number.isFinite(accuracy) && accuracy <= MAX_WIFI_ACCURACY;
    const available = hasCoordinates && hasValidPrecision;

    return {
        latitude,
        longitude,
        accuracy,
        gpsTieneCoordenadas: hasCoordinates,
        gpsTienePrecisionValida: hasValidPrecision,
        gpsDisponible: available,
        locationLabel: available && accuracy > MAX_FEED_ARRIVAL_ACCURACY ? 'UBIC. APROX' : 'UBICACION'
    };
};

export default function Dashboard() {
    const { currentUser, logout, isOfflineUser, attemptAutoOnlineAuth } = useAuth();
    const navigate = useNavigate();
    const isOfflineUserRef = useRef(isOfflineUser);
    const attemptAutoOnlineAuthRef = useRef(attemptAutoOnlineAuth);
    // Refs for Native Camera
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const streamRef = useRef(null);
    const livenessIntervalRef = useRef(null);
    const modeRef = useRef(null);
    const isLivenessRunningRef = useRef(false);
    const latestGpsRef = useRef({ latitude: 0, longitude: 0, timestamp: 0 });
    const arrivalGpsRef = useRef(null);
    const watchPositionIdRef = useRef(null);
    const bgWatchIdsRef = useRef(new Set());
    const handleStartRef = useRef(null);
    const isSavingRef = useRef(false);
    const isStartingCameraRef = useRef(false);
    const isCapturingRef = useRef(false);
    const cameraSessionIdRef = useRef(0);
    const saveTimedOutRef = useRef(false);
    const lastStatusCheckRef = useRef(0);
    const checkLastStatusRef = useRef(null);
    const refreshCompanySettingsRef = useRef(null);
    const currentUserRef = useRef(currentUser);
    const currentUserEmail = (currentUser?.email || '').trim().toLowerCase();
    useEffect(() => {
        currentUserRef.current = currentUser;
    }, [currentUser]);

    const resolveEffectiveMode = (curMode, curRefMode, tipo) => {
        if (curMode) return curMode;
        if (curRefMode) return curRefMode;
        const norm = (tipo || '').trim().toLowerCase();
        if (norm === 'entrada') return 'entry';
        if (norm === 'salida') return 'exit';
        if (norm === 'novedad') return 'incident';
        return null;
    };

    const [mode, setMode] = useState(null); // 'entry', 'exit', 'incident'
    const [pendingMode, setPendingMode] = useState(null); // modo a usar cuando se reintenta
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
    const [captureFlash, setCaptureFlash] = useState(false);
    const [deferredPrompt, setDeferredPrompt] = useState(null);
    const [showInstallBtn, setShowInstallBtn] = useState(false);
    const [isIOS] = useState(() => {
        const userAgent = typeof window !== 'undefined' ? window.navigator.userAgent.toLowerCase() : '';
        return userAgent.includes('iphone') || userAgent.includes('ipad') || userAgent.includes('ipod');
    });
    const [isStandalone] = useState(() => {
        if (typeof window === 'undefined') return false;
        return Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone === true);
    });
    const [storageSettings, setStorageSettings] = useState(() => {
        try {
            const cached = localStorage.getItem('company_storageSettings');
            if (cached) {
                const parsed = JSON.parse(cached);
                return {
                    storage_saveAsistencia: parsed.storage_saveAsistencia !== false,
                    storage_saveIncidentes: parsed.storage_saveIncidentes !== false,
                    security_liveness: parsed.security_liveness === true, // 🔒 Solo true si está explícitamente activo
                    security_faceRecognition: parsed.security_faceRecognition !== false,
                    security_requireFullFace: parsed.security_requireFullFace === true, // 🔒 Por defecto verificación de rostro activo
                    ruta_active: parsed.ruta_active === true,
                    calc_lunch: parsed.calc_lunch === true,
                    calc_lunchMode: parsed.calc_lunchMode || 'general',
                    calc_lunchMins: parsed.calc_lunchMins || 60
                };
            }
        } catch (e) {
            console.warn("[Dashboard] Error leyendo company_storageSettings de cache:", e);
        }
        return {
            storage_saveAsistencia: true,
            storage_saveIncidentes: true,
            security_liveness: false, // 🔒 Por defecto desactivado (verificación directa de rostro)
            security_faceRecognition: true, // 🔒 Por defecto activo
            security_requireFullFace: false, // 🔒 Por defecto desactivado (permite fotos con casco)
            ruta_active: false,
            calc_lunch: false,
            calc_lunchMode: 'general',
            calc_lunchMins: 60
        };
    });
    const [applyLunch, setApplyLunch] = useState(false);
    const [isLicenseValid, setIsLicenseValid] = useState(true);
    const [buttonLabels, setButtonLabels] = useState(() => {
        try {
            const cached = localStorage.getItem('company_storageSettings');
            if (cached) {
                const parsed = JSON.parse(cached);
                return {
                    entry: parsed.ui_labelEntry || "Registrar Entrada",
                    exit: parsed.ui_labelExit || "Registrar Salida",
                    incident: parsed.ui_labelIncident || "Reportar Novedad"
                };
            }
        } catch { /* ignorar error de cache */ }
        return {
            entry: "Registrar Entrada",
            exit: "Registrar Salida",
            incident: "Reportar Novedad"
        };
    });
    const [faceThreshold, setFaceThreshold] = useState(() => {
        try {
            const cached = localStorage.getItem('company_storageSettings');
            if (cached) {
                const parsed = JSON.parse(cached);
                if (parsed.security_faceThreshold !== undefined) return parsed.security_faceThreshold;
            }
        } catch { /* ignorar error de cache */ }
        return 0.63;
    });
    const vipList = import.meta.env.VITE_VIP_EMAILS || "";
    const isVIP = Boolean(currentUser?.email && vipList.split(',').map(e => e.trim().toLowerCase()).includes(currentUser.email.toLowerCase()));

    // Auto-resume action after a hard reload (e.g. from "Reintentar" on camera error)
    useEffect(() => {
        const pendingAction = sessionStorage.getItem('pendingAttendanceMode');
        if (pendingAction) {
            sessionStorage.removeItem('pendingAttendanceMode');
            setTimeout(() => {
                if (handleStartRef.current) {
                    handleStartRef.current(pendingAction);
                }
            }, 500);
        }
    }, []);

    useEffect(() => {
        const handleBeforeInstallPrompt = (e) => {
            e.preventDefault();
            setDeferredPrompt(e);
            setShowInstallBtn(true);
        };

        window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
        return () => {
            window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
        };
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
            // 🔒 PRESERVAR CLAVES CRÍTICAS DE ASISTENCIA Y SESIÓN LOCAL
            const preserveKeys = {};
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && (
                    k.startsWith('lastAttendance') || 
                    k.startsWith('lastRuta') || 
                    k.startsWith('offline_') || 
                    k.startsWith('face_') || 
                    k.startsWith('employee_') ||
                    k.startsWith('company_storageSettings') ||
                    k === '_x_cf_s' ||
                    k === 'cf_cached_license_token'
                )) {
                    preserveKeys[k] = localStorage.getItem(k);
                }
            }
            localStorage.clear();
            // Restaurar estado de asistencia protegido
            Object.entries(preserveKeys).forEach(([k, v]) => {
                if (v !== null && v !== undefined) safeLocalSet(k, v);
            });
            window.location.reload(true);
        }
    };

    // Cleanup and Security: Logout on reload (F5)
    // Verificación de acceso y Migración perezosa
    // Cargar modelos, descriptor del empleado y configuraciones generales
    useEffect(() => {
        // Helper de timeout seguro para evitar bloqueos por red móvil inestable o Firestore demorado (4.0s para redes 4G)
        const fetchWithTimeout = (promise, ms = 4000) => {
            return Promise.race([
                promise,
                new Promise((_, reject) => setTimeout(() => reject(new Error('Firebase Timeout')), ms))
            ]);
        };

        const loadModelsAndData = async () => {
            const rawEmail = currentUser?.email || '';
            const userEmailNorm = rawEmail.trim().toLowerCase();

            // ── 1. LECTURA INSTANTÁNEA DESDE CACHÉ LOCAL (0 ms, 100% inmune a fallos de red) ──
            if (userEmailNorm) {
                try {
                    const cachedDescriptor = localStorage.getItem(`face_descriptor_${userEmailNorm}`)
                        || localStorage.getItem(`face_descriptor_${rawEmail}`);
                    if (cachedDescriptor) {
                        setSavedDescriptor(new Float32Array(JSON.parse(cachedDescriptor)));
                        console.log("🧬 Descriptor facial cargado desde cache local.");
                    }

                    const cachedPhoto = localStorage.getItem(`employee_photo_${userEmailNorm}`)
                        || localStorage.getItem(`employee_photo_${rawEmail}`);
                    if (cachedPhoto) {
                        setEmployeePhoto(cachedPhoto);
                    }
                } catch (localBioErr) {
                    console.warn("[Dashboard] Error leyendo biometría en cache local:", localBioErr);
                }
            }

            // ── 2. CARGAR MODELOS FACIALES LOCALES (/models/) — AISLADO DE FIRESTORE ──
            try {
                const MODEL_URL = '/models/';
                if (!faceapi.nets.tinyFaceDetector.isLoaded) {
                    await faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL);
                }
                if (!faceapi.nets.faceLandmark68Net.isLoaded) {
                    await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL);
                }
                if (!faceapi.nets.faceRecognitionNet.isLoaded) {
                    await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL);
                }

                // ⚡ GPU / WebGL Warm-up: Pre-compilar shaders en iOS Safari para eliminar congelamientos la 1ª vez
                try {
                    const dummyCanvas = document.createElement('canvas');
                    dummyCanvas.width = 112;
                    dummyCanvas.height = 112;
                    const ctx = dummyCanvas.getContext('2d');
                    if (ctx) {
                        ctx.fillStyle = '#808080';
                        ctx.fillRect(0, 0, 112, 112);
                        await faceapi.detectSingleFace(
                            dummyCanvas,
                            new faceapi.TinyFaceDetectorOptions({ inputSize: 128, scoreThreshold: 0.5 })
                        );
                        console.log("⚡ [face-api] WebGL Shaders precompilados exitosamente.");
                    }
                } catch (gpuErr) {
                    console.warn("⚡ [face-api] Warmup de GPU omitido:", gpuErr);
                }

                setModelsLoaded(true);
            } catch (modelErr) {
                console.error("Error cargando modelos faciales locales:", modelErr);
            }

            // ── 3. VERIFICAR LICENCIA (usa caché local automáticamente si no hay red) ──
            try {
                const licStatus = await fetchLicenseStatus();
                if (navigator.onLine && !licStatus?.fromCache && licStatus?.decoded && (!licStatus.decoded.isValid || licStatus.decoded.isExpired)) {
                    setIsLicenseValid(false);
                }
            } catch (licErr) {
                console.warn("[Dashboard] Verificación de licencia omitida:", licErr);
            }

            // ── 4. SINCRONIZACIÓN REMOTA OPCIONAL (solo si hay conexión activa) ──
            const refreshCompanySettings = async () => {
                if (!navigator.onLine) return;
                try {
                    const snapSettings = await fetchWithTimeout(getDoc(doc(db, 'settings', 'employeeFields')), 3000);
                    if (snapSettings.exists()) {
                        const d = snapSettings.data();
                        const newSettings = {
                            storage_saveAsistencia: d.storage_saveAsistencia !== false,
                            storage_saveIncidentes: d.storage_saveIncidentes !== false,
                            storage_saveRuta: d.storage_saveRuta !== false,
                            security_liveness: d.security_liveness === true,
                            security_faceRecognition: d.security_faceRecognition !== false,
                            security_requireFullFace: d.security_requireFullFace === true,
                            ruta_active: d.ruta_active === true,
                            calc_lunch: d.calc_lunch === true,
                            calc_lunchMode: d.calc_lunchMode || 'general',
                            calc_lunchMins: d.calc_lunchMins || 60
                        };
                        setStorageSettings(newSettings);
                        const newLabels = {
                            entry: d.ui_labelEntry || "Registrar Entrada",
                            exit: d.ui_labelExit || "Registrar Salida",
                            incident: d.ui_labelIncident || "Reportar Novedad"
                        };
                        setButtonLabels(newLabels);
                        if (d.security_faceThreshold !== undefined) {
                            setFaceThreshold(d.security_faceThreshold);
                        }

                        safeLocalSet('company_storageSettings', JSON.stringify({
                            ...d,
                            ...newSettings,
                            ...newLabels,
                            security_faceThreshold: d.security_faceThreshold !== undefined ? d.security_faceThreshold : 0.63
                        }));
                    }
                } catch (settingsErr) {
                    console.warn("[Dashboard] Sin acceso a settings remotos (usando configuración en caché):", settingsErr.message);
                }
            };
            refreshCompanySettingsRef.current = refreshCompanySettings;

            if (!navigator.onLine) return;
            await refreshCompanySettings();

            if (userEmailNorm) {
                try {
                    const q = query(collection(db, "employees"), where("email", "==", userEmailNorm));
                    const snap = await fetchWithTimeout(getDocs(q), 3000);
                    if (!snap.empty) {
                        const data = snap.docs[0].data();
                        if (data.faceDescriptor) {
                            const desc = new Float32Array(data.faceDescriptor);
                            setSavedDescriptor(desc);
                            safeLocalSet(`face_descriptor_${userEmailNorm}`, JSON.stringify(Array.from(desc)));
                        }
                        if (data.fotoBase64_1) {
                            setEmployeePhoto(data.fotoBase64_1);
                            cacheEmployeePhoto(userEmailNorm, data.fotoBase64_1);
                        } else if (data.photoURL) {
                            setEmployeePhoto(data.photoURL);
                            cacheEmployeePhoto(userEmailNorm, data.photoURL);
                        }
                    }
                } catch (empErr) {
                    console.warn("[Dashboard] Sin acceso remoto a employees (usando descriptor en caché):", empErr.message);
                }
            }
        };
        loadModelsAndData();

        // 📍 GPS Warm-Up Satelital Permanente y Alimentación de Memoria de Llegada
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
                            setGpsReady(true);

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
                                } catch { /* ignorar error de almacenamiento */ }
                            }
                            console.log(`📍 [GPS Warm-Up Dashboard] Coordenadas: ${latitude.toFixed(5)}, ${longitude.toFixed(5)} (±${Math.round(numAcc)}m)`);
                        }
                    },
                    (err) => console.warn("📍 [GPS Warm-Up Dashboard] Esperando fijación...", err.message),
                    { enableHighAccuracy: true, maximumAge: 3000, timeout: 25000 }
                );
                watchPositionIdRef.current = watchId;
            } catch (e) {
                console.warn("📍 [GPS Warm-Up Dashboard] Error iniciando rastreador:", e);
            }
        }

        // Escuchar cambios de conectividad con reactivación instantánea de Firestore
        const handleOnline = () => {
            setIsOnline(true);
            setIsOfflineFallback(false);
            enableNetwork(db).catch(() => {});
            if (isOfflineUserRef.current && typeof attemptAutoOnlineAuthRef.current === 'function') {
                attemptAutoOnlineAuthRef.current().catch(() => {});
            }
            window.dispatchEvent(new CustomEvent('cf_trigger_sync'));
        };
        const handleOffline = () => {
            setIsOnline(false);
        };
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        // Verificar ESTADO DEL USUARIO (Entrada/Salida)
        const RESET_HOURS = 20; // Horas sin marcar salida → se asume olvido y se reinicia a Entrada

        const checkLastStatus = async () => {
            lastStatusCheckRef.current = Date.now();
            const activeUser = currentUserRef.current;
            if (!activeUser) {
                setLoadingState(false);
                return;
            }

            const rawEmail = activeUser.email || '';
            const userEmail = rawEmail.trim().toLowerCase();

            const getRecordMillis = (r) => {
                if (!r) return 0;
                if (r.timestamp) {
                    if (typeof r.timestamp.toMillis === 'function') return r.timestamp.toMillis();
                    if (r.timestamp instanceof Date) return r.timestamp.getTime();
                    if (typeof r.timestamp === 'number') return r.timestamp;
                    if (typeof r.timestamp === 'string') {
                        const parsed = new Date(r.timestamp).getTime();
                        if (!isNaN(parsed)) return parsed;
                    }
                }
                return getMillisFromDateTime(r.fecha, r.hora);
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
                        safeLocalSet(`lastAttendanceType_${userEmail}`, 'Salida');
                        if (rawEmail && rawEmail !== userEmail) safeLocalSet(`lastAttendanceType_${rawEmail}`, 'Salida');
                        safeLocalSet(`lastAttendanceTime_${userEmail}`, recordMs > 0 ? recordMs.toString() : now.toString());
                        if (rawEmail && rawEmail !== userEmail) safeLocalSet(`lastAttendanceTime_${rawEmail}`, recordMs > 0 ? recordMs.toString() : now.toString());
                        safeLocalRemove(`lastRutaType_${userEmail}`);
                        if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaType_${rawEmail}`);
                        safeLocalRemove(`lastRutaLocation_${userEmail}`);
                        if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaLocation_${rawEmail}`);
                        safeLocalRemove(`lastRutaTime_${userEmail}`);
                        if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaTime_${rawEmail}`);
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
                            safeLocalSet(`lastAttendanceType_${userEmail}`, 'Salida');
                            if (rawEmail && rawEmail !== userEmail) safeLocalSet(`lastAttendanceType_${rawEmail}`, 'Salida');
                            safeLocalSet(`lastAttendanceTime_${userEmail}`, now.toString());
                            if (rawEmail && rawEmail !== userEmail) safeLocalSet(`lastAttendanceTime_${rawEmail}`, now.toString());
                            safeLocalRemove(`lastRutaType_${userEmail}`);
                            if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaType_${rawEmail}`);
                            safeLocalRemove(`lastRutaLocation_${userEmail}`);
                            if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaLocation_${rawEmail}`);
                            safeLocalRemove(`lastRutaTime_${userEmail}`);
                            if (rawEmail && rawEmail !== userEmail) safeLocalRemove(`lastRutaTime_${rawEmail}`);
                        }
                    } else {
                        setAllowedActions({ entry: false, exit: true });
                        if (saveToLS) {
                            safeLocalSet(`lastAttendanceType_${userEmail}`, 'Entrada');
                            if (rawEmail && rawEmail !== userEmail) safeLocalSet(`lastAttendanceType_${rawEmail}`, 'Entrada');
                            safeLocalSet(`lastAttendanceTime_${userEmail}`, recordMs > 0 ? recordMs.toString() : now.toString());
                            if (rawEmail && rawEmail !== userEmail) safeLocalSet(`lastAttendanceTime_${rawEmail}`, recordMs > 0 ? recordMs.toString() : now.toString());
                        }
                    }
                    return;
                }

                // ── CASO NOVEDAD u otro tipo ─────────────────────
                const lastTypeLS = localStorage.getItem(`lastAttendanceType_${userEmail}`) || localStorage.getItem(`lastAttendanceType_${rawEmail}`);
                const lastTimeLS = parseInt(localStorage.getItem(`lastAttendanceTime_${userEmail}`) || localStorage.getItem(`lastAttendanceTime_${rawEmail}`) || '0', 10);
                const lsNorm = (lastTypeLS || '').trim().toLowerCase();
                if (lsNorm === 'entrada' || lsNorm === 'salida') {
                    applyLastState(lastTypeLS, lastTimeLS, false);
                } else {
                    setAllowedActions({ entry: true, exit: false });
                }
            };

            // ── PASO 1: Cargar localStorage de inmediato ───────────────────
            const lastTypeLS = localStorage.getItem(`lastAttendanceType_${userEmail}`) || localStorage.getItem(`lastAttendanceType_${rawEmail}`);
            const lastTimeLS = parseInt(localStorage.getItem(`lastAttendanceTime_${userEmail}`) || localStorage.getItem(`lastAttendanceTime_${rawEmail}`) || '0', 10);
            const lsNorm = (lastTypeLS || '').trim().toLowerCase();

            if (lsNorm === 'entrada' || lsNorm === 'salida') {
                applyLastState(lastTypeLS, lastTimeLS, false);
                // Solo marcar como fallback offline si el navegador reporta estar realmente sin red
                if (!navigator.onLine) {
                    setIsOfflineFallback(true);
                }
            } else {
                setAllowedActions({ entry: true, exit: false });
            }

            // Salvaguarda rápida: si ya hay datos en localStorage, liberar UI en 1.5s; máximo 3.5s si no hay nada
            const safetyTimer = setTimeout(() => {
                setLoadingState(false);
            }, lastTypeLS ? 1500 : 3500);

            // ── PASO 2: Consultar Cola Offline (IndexedDB) y Firestore ───────────
            try {
                let candidateRecords = [];

                // 2.1 Registros pendientes en IndexedDB local
                try {
                    const pendingOffline = await getPendingRecords();
                    if (Array.isArray(pendingOffline)) {
                        const userOffline = pendingOffline.filter(r => {
                            const rUser = (r.metadata?.usuario || '').trim().toLowerCase();
                            return rUser === userEmail && r.mode !== 'incident';
                        }).map(r => ({
                            tipo: r.metadata?.tipo || (r.mode === 'entry' ? 'Entrada' : 'Salida'),
                            fecha: r.metadata?.fecha,
                            hora: r.metadata?.hora,
                            timestamp: r.capturedAt || r.metadata?.timestamp
                        }));
                        candidateRecords.push(...userOffline);
                    }
                } catch (offErr) {
                    console.warn("⚠️ No se pudo leer cola offline IndexedDB:", offErr);
                }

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
                                4000
                            )
                        )
                    );
                    const docs = results.flatMap(r => (r.status === 'fulfilled' && r.value) ? r.value.docs : []);
                    return { empty: docs.length === 0, docs };
                };

                if (navigator.onLine && auth.currentUser) {
                    try {
                        const snapLower = await fetchUserAttendance(userEmail);
                        if (snapLower && !snapLower.empty) {
                            candidateRecords.push(...snapLower.docs.map(d => d.data()));
                        }

                        // Si el email original tenía mayúsculas y difiere de userEmail
                        if (rawEmail && rawEmail !== userEmail) {
                            const snapRaw = await fetchUserAttendance(rawEmail);
                            if (snapRaw && !snapRaw.empty) {
                                candidateRecords.push(...snapRaw.docs.map(d => d.data()));
                            }
                        }
                    } catch (remoteFetchErr) {
                        console.warn("⚠️ Error consultando asistencia remota (conservando IndexedDB):", remoteFetchErr.message);
                    }
                }

                // 2.3 Filtrar solo registros de asistencia general ('Entrada' y 'Salida')
                const attendanceOnly = candidateRecords.filter(r => {
                    const t = (r.tipo || '').trim().toLowerCase();
                    return t === 'entrada' || t === 'salida' || t === 'en cliente' || t === 'en tránsito' || t === 'llegada cliente' || t === 'salida cliente';
                });

                if (attendanceOnly.length > 0) {
                    // Ordenar con el algoritmo robusto: el más reciente primero
                    attendanceOnly.sort((a, b) => {
                        const tA = getRecordMillis(a);
                        const tB = getRecordMillis(b);
                        return tB - tA;
                    });

                    const lastDoc = attendanceOnly[0];
                    const lastTipo = lastDoc.tipo;
                    const recordMs = getRecordMillis(lastDoc);

                    console.log(`📡 Estado verificado: último tipo='${lastTipo}' ts=${recordMs} (${new Date(recordMs).toLocaleString()})`);

                    applyLastState(lastTipo, recordMs, true);

                    // Hidratar estado completo de turno y ruta en localStorage (incluso en celular prestado)
                    // solo si el turno sigue vigente (<= RESET_HOURS) para no resucitar turnos/visitas expirados.
                    const normLastTipo = (lastTipo || '').trim().toLowerCase();
                    const diffHoursLast = recordMs > 0 ? (Date.now() - recordMs) / (1000 * 60 * 60) : 0;
                    const isExpiredShift = normLastTipo !== 'salida' && diffHoursLast > RESET_HOURS;
                    if (normLastTipo !== 'salida' && !isExpiredShift) {
                        const lastGeneralEntry = attendanceOnly.find(r => (r.tipo || '').trim().toLowerCase() === 'entrada');
                        const shiftEntryMs = lastGeneralEntry ? getRecordMillis(lastGeneralEntry) : recordMs;
                        if (shiftEntryMs > 0) {
                            safeLocalSet(`lastAttendanceTime_${userEmail}`, shiftEntryMs.toString());
                            if (rawEmail && rawEmail !== userEmail) {
                                safeLocalSet(`lastAttendanceTime_${rawEmail}`, shiftEntryMs.toString());
                            }
                        }

                        if (normLastTipo === 'en cliente' || normLastTipo === 'llegada cliente') {
                            const routeLoc = lastDoc.localidad || 'Cliente';
                            safeLocalSet(`lastRutaType_${userEmail}`, 'Llegada Cliente');
                            safeLocalSet(`lastRutaTime_${userEmail}`, recordMs.toString());
                            safeLocalSet(`lastRutaLocation_${userEmail}`, routeLoc);
                            if (rawEmail && rawEmail !== userEmail) {
                                safeLocalSet(`lastRutaType_${rawEmail}`, 'Llegada Cliente');
                                safeLocalSet(`lastRutaTime_${rawEmail}`, recordMs.toString());
                                safeLocalSet(`lastRutaLocation_${rawEmail}`, routeLoc);
                            }
                        } else if (normLastTipo === 'en tránsito' || normLastTipo === 'salida cliente' || normLastTipo === 'entrada') {
                            safeLocalSet(`lastRutaType_${userEmail}`, 'Salida Cliente');
                            safeLocalSet(`lastRutaTime_${userEmail}`, recordMs.toString());
                            safeLocalRemove(`lastRutaLocation_${userEmail}`);
                            if (rawEmail && rawEmail !== userEmail) {
                                safeLocalSet(`lastRutaType_${rawEmail}`, 'Salida Cliente');
                                safeLocalSet(`lastRutaTime_${rawEmail}`, recordMs.toString());
                                safeLocalRemove(`lastRutaLocation_${rawEmail}`);
                            }
                        }
                    }

                    setIsOfflineFallback(false);
                } else {
                    if (!lastTypeLS) {
                        setAllowedActions({ entry: true, exit: false });
                    }
                    setIsOfflineFallback(false);
                }
            } catch (err) {
                console.warn("⚠️ Sin conexión a Firestore o tiempo agotado. Usando estado local/resiliente:", err.message);
                if (!navigator.onLine) {
                    setIsOfflineFallback(true);
                }
            } finally {
                clearTimeout(safetyTimer);
                setLoadingState(false);
            }
        };
        checkLastStatusRef.current = checkLastStatus;
        checkLastStatus();

        const bgWatchIds = bgWatchIdsRef.current;
        const videoNode = videoRef.current;
        const camSessionRef = cameraSessionIdRef;
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
            if (watchPositionIdRef.current !== null && navigator.geolocation) {
                try { navigator.geolocation.clearWatch(watchPositionIdRef.current); } catch { /* ignorar error al liberar GPS */ }
                watchPositionIdRef.current = null;
            }
            if (bgWatchIds.size > 0 && navigator.geolocation) {
                bgWatchIds.forEach((id) => {
                    try { navigator.geolocation.clearWatch(id); } catch { /* ignorar */ }
                });
                bgWatchIds.clear();
            }
            camSessionRef.current += 1;
            if (videoNode) videoNode.srcObject = null;
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => {
                    try { track.stop(); } catch { /* ignorar */ }
                    try { track.enabled = false; } catch { /* ignorar error al detener track */ }
                });
                streamRef.current = null;
            }
        };
    }, [logout, currentUser?.email, currentUserEmail, navigate]);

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
        const mySession = ++cameraSessionIdRef.current;

        try {
            let stream;
            if (facingMode === 'environment') {
                // Módulo 2: Cámara trasera (Novedades/Incidentes)
                stream = await acquireRearCamera(videoRef, streamRef);
            } else {
                // Módulo 1: Cámara selfie (Entrada/Salida empleados)
                stream = await acquireSelfieCamera(videoRef, streamRef);
            }

            if (!stream) {
                throw new Error("No se pudo iniciar el flujo de la cámara");
            }

            // Si el usuario canceló o la app pasó a segundo plano mientras se abría la cámara, liberar de inmediato
            if (mySession !== cameraSessionIdRef.current || document.hidden) {
                stream.getTracks().forEach(t => { try { t.stop(); } catch { /* ignore */ } });
                return;
            }

            streamRef.current = stream;
            setCameraReady(true);
        } catch (error) {
            if (mySession !== cameraSessionIdRef.current) return;
            const errInfo = getCameraErrorInfo(error, facingMode === 'environment' ? 'rear' : 'selfie');
            setCameraError(errInfo);
            setStatusMessage('');
            setStep('idle');
            setMode(null);
        }
    };


    // Efecto para asignar el flujo de video cuando el elemento esté montado
    useEffect(() => {
        if (step !== 'camera' || !cameraReady || !streamRef.current) return;

        let cancelled = false;
        let assignTimer = null;
        let waitForVideo = null;
        let retries = 0;
        const maxRetries = 30; // 3 segundos máximo

        const assignStream = () => {
            if (cancelled) return;
            if (!videoRef.current) {
                if (retries++ < maxRetries) {
                    assignTimer = setTimeout(assignStream, 100);
                } else {
                    console.error('[Camera] Video element nunca se montó en el DOM.');
                }
                return;
            }
            console.log('[Dashboard] Asignando stream al video, mode:', modeRef.current);
            videoRef.current.srcObject = streamRef.current;
            videoRef.current.play().catch(e => console.error('Error reproduciendo video:', e));

            if (modeRef.current !== 'incident' && modelsLoaded) {
                waitForVideo = setInterval(() => {
                    if (cancelled) {
                        clearInterval(waitForVideo);
                        return;
                    }
                    if (videoRef.current && videoRef.current.readyState >= 2) {
                        clearInterval(waitForVideo);
                        waitForVideo = null;
                        if (storageSettings?.security_liveness === true) {
                            startLivenessCheck();
                        } else {
                            setStatusMessage('Posicione su rostro y presione Verificar Identidad Ahora');
                        }
                    }
                }, 100);
            }
        };
        assignStream();

        return () => {
            cancelled = true;
            if (assignTimer) clearTimeout(assignTimer);
            if (waitForVideo) clearInterval(waitForVideo);
        };
    }, [step, cameraReady, modelsLoaded, storageSettings.security_liveness]);

    // Efecto para GPS Warm-up
    useEffect(() => {
        // Nota: El GPS satelital permanece activo de fondo continuamente desde el montaje del componente
        // para garantizar lecturas satelitales instantáneas y evitar saltos a antenas celulares lejanas.
    }, [step]);

    const stopCamera = () => {
        cameraSessionIdRef.current += 1;
        // Detener el loop de liveness
        isLivenessRunningRef.current = false;
        if (livenessIntervalRef.current) {
            cancelAnimationFrame(livenessIntervalRef.current);
            livenessIntervalRef.current = null;
        }
        if (videoRef.current) videoRef.current.srcObject = null;
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => { try { t.stop(); } catch { /* ignorar */ } });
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
    }, []);

    // Liberar cámara al mandar la app a segundo plano y refrescar regla 20h + configuración al volver tras >5 min
    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.hidden && (step === 'camera' || streamRef.current)) {
                if (isCapturingRef.current) {
                    if (streamRef.current) {
                        streamRef.current.getTracks().forEach(t => { try { t.stop(); } catch { /* ignorar */ } });
                        streamRef.current = null;
                    }
                    return;
                }
                console.log("App en segundo plano, liberando dispositivo de cámara...");
                handleStopCamera();
            } else if (!document.hidden && step === 'idle' && (Date.now() - lastStatusCheckRef.current > 5 * 60 * 1000)) {
                checkLastStatusRef.current?.();
                refreshCompanySettingsRef.current?.();
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
    }, [step, handleStopCamera]);

    const handleStart = async (selectedMode) => {
        if (isStartingCameraRef.current) return;
        isStartingCameraRef.current = true;
        try {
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
            setGpsReady(false);

            // Cámara trasera para incidentes, frontal para asistencia
            const facingMode = selectedMode === 'incident' ? 'environment' : 'user';
            await startCamera(facingMode);

            if (!navigator.geolocation) {
                alert("Geolocalización no soportada en este navegador.");
                setStep('idle');
            }
        } finally {
            isStartingCameraRef.current = false;
        }
    };

    useEffect(() => {
        isOfflineUserRef.current = isOfflineUser;
        attemptAutoOnlineAuthRef.current = attemptAutoOnlineAuth;
        handleStartRef.current = handleStart;
    });

    const [capturedData, setCapturedData] = useState(null);

    /**
     * Analiza el canvas capturado en busca de anomalías de vida pasiva (spoofing).
     * Optimizado para usar un lienzo de muestreo pequeño para evitar bloqueos en móviles.
     */
    /**
     * Analiza el canvas capturado en busca de anomalías de vida pasiva (spoofing).
     * Optimizado para alto rendimiento y diseñado para evitar falsos positivos
     * causados por ropa oscura, cabello negro o iluminación natural.
     */
    const analyzePassiveLiveness = (canvas) => {
        try {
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

            // 1. Análisis de Textura y Saturación (Moiré y reflejos sintéticos de pantalla)
            let highFreqGrit = 0;
            let saturatedPixels = 0;
            let totalSamples = 0;
            const isDark = (r, g, b) => r < 30 && g < 30 && b < 30;

            for (let i = 0; i < data.length; i += 16) {
                const r = data[i];
                const g = data[i + 1];
                const b = data[i + 2];
                const brightness = (r + g + b) / 3;

                if (r > 248 && g > 248 && b > 248) saturatedPixels++;

                if (i + 4 < data.length) {
                    const diff = Math.abs(brightness - ((data[i + 4] + data[i + 5] + data[i + 6]) / 3));
                    if (diff > 20 && diff < 60) highFreqGrit++;
                }
                totalSamples++;
            }

            // Umbrales calibrados para no penalizar fotos con iluminación solar o nitidez natural de cámara
            const moireRatio = highFreqGrit / totalSamples;
            const saturatedRatio = saturatedPixels / totalSamples;

            if (moireRatio > 0.82) reasons.push("Patrón Moiré severo");
            if (saturatedRatio > 0.45) reasons.push("Reflejos sintéticos excesivos");

            // 2. Análisis de Marco Cerrado (Bezels de celular/monitor o marco de papel)
            // Un marco de dispositivo auténtico debe ser continuo en los CUATRO lados
            // (arriba, abajo, izquierda Y derecha). Si solo hay oscuridad abajo (ropa/chaqueta)
            // o solo arriba (cabello negro), NO es un marco de dispositivo.
            let fullBezelDetected = false;
            const insets = [8, 16, 26, 36]; // profundidades de borde

            for (const inset of insets) {
                let darkTop = 0, totalTop = 0;
                let darkBottom = 0, totalBottom = 0;
                let darkLeft = 0, totalLeft = 0;
                let darkRight = 0, totalRight = 0;

                // Lados superior e inferior
                for (let x = inset; x < size - inset; x += 4) {
                    const idxT = (inset * size + x) * 4;
                    const idxB = ((size - 1 - inset) * size + x) * 4;
                    if (isDark(data[idxT], data[idxT + 1], data[idxT + 2])) darkTop++;
                    if (isDark(data[idxB], data[idxB + 1], data[idxB + 2])) darkBottom++;
                    totalTop++;
                    totalBottom++;
                }

                // Lados izquierdo y derecho
                for (let y = inset; y < size - inset; y += 4) {
                    const idxL = (y * size + inset) * 4;
                    const idxR = (y * size + (size - 1 - inset)) * 4;
                    if (isDark(data[idxL], data[idxL + 1], data[idxL + 2])) darkLeft++;
                    if (isDark(data[idxR], data[idxR + 1], data[idxR + 2])) darkRight++;
                    totalLeft++;
                    totalRight++;
                }

                const ratioT = totalTop > 0 ? darkTop / totalTop : 0;
                const ratioB = totalBottom > 0 ? darkBottom / totalBottom : 0;
                const ratioL = totalLeft > 0 ? darkLeft / totalLeft : 0;
                const ratioR = totalRight > 0 ? darkRight / totalRight : 0;

                // Todos los 4 lados deben presentar borde oscuro continuo
                if (ratioT > 0.78 && ratioB > 0.78 && ratioL > 0.78 && ratioR > 0.78) {
                    fullBezelDetected = true;
                    break;
                }
            }

            if (fullBezelDetected) {
                reasons.push("Marco cerrado simétrico (pantalla o fotografía)");
            }

            // CRITERIO DE ALTA CERTEZA:
            // Solo se marca fraude (ERR-07) si:
            // A) Hay un marco de dispositivo completo cerrado en los 4 bordes, O
            // B) Existen al menos 2 anomalías independientes simultáneas (ej. Moiré severo + reflejos sintéticos).
            const isHighConfidenceSpoof = fullBezelDetected || (reasons.length >= 2);

            if (isHighConfidenceSpoof) {
                console.warn("🚨 [Seguridad] Anomalía de integridad de imagen confirmada (ERR-07):", reasons);
                return true;
            }
            return false;
        } catch (err) {
            console.error("Error en análisis de liveness pasivo:", err);
            return false; // Fallar a favor del usuario para no bloquear la captura
        }
    };




    const capture = useCallback(async () => {
        if (isCapturingRef.current || isCapturing) return;
        isCapturingRef.current = true;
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
            // y pasar inmediatamente a 'processing' + apagar la cámara (el canvas ya congeló el frame).
            isLivenessRunningRef.current = false;
            if (livenessIntervalRef.current) {
                cancelAnimationFrame(livenessIntervalRef.current);
                livenessIntervalRef.current = null;
            }
            stopCamera();
            setStep('processing');
            setStatusMessage('Verificando identidad y ubicación...');

            // Definimos las promesas para ganar tiempo
            const faceRecognitionEnabled = storageSettings.security_faceRecognition !== false;
            const requireFullFace = storageSettings.security_requireFullFace === true;
            if (mode !== 'incident' && !isVIP && savedDescriptor && faceRecognitionEnabled && !modelsLoaded) {
                throw new Error("Los modelos biométricos aún están cargando. Espera 1 segundo e intenta nuevamente.");
            }
            const facePromise = (mode === 'incident' || isVIP)
                ? Promise.resolve(true)
                : (savedDescriptor && faceRecognitionEnabled)
                    ? faceapi.detectSingleFace(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.3 })).withFaceLandmarks().withFaceDescriptor()
                    : (requireFullFace && faceapi.nets.tinyFaceDetector.isLoaded)
                        ? faceapi.detectSingleFace(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.3 }))
                        : Promise.resolve(true);

            const locationPromise = getReliableLocation({
                latestGpsRef,
                arrivalRef: arrivalGpsRef,
                timeoutSatelite: 7000,
                timeoutWifi: 3000,
                maxWaitMs: 10000,
                onLevelResolved: (res) => {
                    console.log(`📍 [GPS Dashboard] Resuelto en Nivel ${res.level} (${res.source}) en ${res.elapsedMs}ms | Precisión: ±${Math.round(res.accuracy || 0)}m`);
                }
            });

            const timePromise = fetchServerDate();

            // Rostro y hora se resuelven mientras el GPS busca señal.
            const [detection, serverDate] = await Promise.all([
                facePromise,
                timePromise
            ]);

            // 1. Validar Rostro
            if (mode === 'incident' || isVIP) {
                setFaceVerified(true);
                setFaceError('');
            } else if (savedDescriptor && faceRecognitionEnabled) {
                // Reconocimiento facial activo: verificar que el rostro coincida
                if (!detection) {
                    setFaceError('No se pudo detectar tu rostro descubierto en la foto. Retira casco o accesorios.');
                    setFaceVerified(false);
                } else {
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
            } else if (requireFullFace) {
                // Reconocimiento de identidad desactivado, pero la empresa exige rostro descubierto (prohíbe casco)
                if (!detection) {
                    setFaceError('No se pudo detectar tu rostro descubierto en la foto. Retira casco o accesorios.');
                    setFaceVerified(false);
                } else {
                    setFaceVerified(true);
                    setFaceError('');
                }
            } else {
                // Por defecto (todas las empresas): Permite fotos con casco, visera o accesorios de ruta sin bloquear
                setFaceVerified(true);
                setFaceError('');
            }

            // La verificación facial terminó: continuar esperando la ventana GPS si aún está en curso.
            setStatusMessage('Buscando GPS...');
            const position = await locationPromise;

            const { latitude, longitude, accuracy, gpsTieneCoordenadas, gpsTienePrecisionValida, gpsDisponible, locationLabel } = resolveGpsCaptureState(position);
            const { altitude, speed, heading } = position.coords;
            
            // --- INICIO MÓDULO ALERTA FAKE GPS ---
            let isSuspiciousGPS = false;
            let gpsAnomalies = [];
            
            // ═══════════════════════════════════════════════════════════════
            // CONTROL DE HORA CENTRALIZADO (PROTECCIÓN Y SELECCIÓN DE HORA)
            // ═══════════════════════════════════════════════════════════════
            // 1. FUENTE PRINCIPAL: captureInstant (hora exacta del clic en la cámara).
            // 2. PROTECCIÓN TIMEZONE & FIX DE CACHÉ GPS:
            //    Nunca sobreescribir finalServerTimeObj con position.timestamp de la geolocalización,
            //    ya que Android/navegadores pueden entregar timestamps de fijación GPS antiguos en caché
            //    (ej: lecturas de 10:52 AM reusadas a las 10:52 PM por falta de satélites), causando
            //    que 22:52 cambie erróneamente a 10:52 AM en la marca de agua y base de datos.
            // 3. AUDITORÍA NTP: Se compara contra el servidor de tiempo (serverDate) para marcar
            //    ERR-08 si el reloj del dispositivo difiere > 10 min de la red, sin corromper la hora.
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
                    console.warn(`🚨 [NTP] Desfase comprobado de ${ntpDiffMinutes.toFixed(1)} min entre teléfono y red. Marcando ERR-08.`);
                    isTimeAltered = true;
                } else {
                    console.log(`✅ [NTP] Hora del teléfono calibrada con precisión contra la red (${ntpDiffMinutes.toFixed(1)} min de dif).`);
                }
            } else if (!position.fromCache && position.timestamp && position.timestamp > 1600000000000 && (latitude !== 0 || longitude !== 0)) {
                // Verificación secundaria por GPS solo para auditoría (nunca sobreescribe el objeto de fecha)
                const gpsDate = new Date(position.timestamp);
                const diffMinutes = Math.abs(captureInstant.getTime() - gpsDate.getTime()) / 60000;
                // Si la lectura de GPS es reciente (<= 15 min), confirmamos concordancia.
                // Si la lectura es > 15 min, se asume caché antigua de ubicación del SO.
                if (diffMinutes <= 15) {
                    console.log(`✅ [GPS] Teléfono y GPS concuerdan (${diffMinutes.toFixed(1)} min de diferencia).`);
                } else {
                    console.log(`📍 [GPS] Posición GPS en caché del dispositivo (${diffMinutes.toFixed(1)} min antigua) — hora del teléfono preservada.`);
                }
            }

            if (isTimeAltered) {
                gpsAnomalies.push("ERR-08"); // Registro de anomalía de seguridad en BD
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

            // --- INICIO MÓDULO ALERTA GPS APAGADO / DESACTIVADO (ERR-09) ---
            // Detecta cuando el empleado desactiva la ubicación o deniega permisos para eludir auditoría
            if (!gpsTieneCoordenadas || !gpsTienePrecisionValida || position.level === 5 || position.source === 'permiso-denegado') {
                if (!gpsAnomalies.includes("ERR-09")) {
                    gpsAnomalies.push("ERR-09");
                    isSuspiciousGPS = true;
                }
            }
            // --- FIN MÓDULO ERR-09 ---

            // 2. Ejecutar en PARALELO la auditoría de elevación (Open-Meteo) y la geocodificación de dirección
            //    después de que los 10s completos de búsqueda GPS (getReliableLocation) ya entregaron coordenadas
            setStatusMessage('Obteniendo dirección...');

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
                        console.log("No se pudo auditar ERR-04 topográficamente por latencia o error de red.");
                    }
                    return null;
                })()
                : Promise.resolve(null);

            const addressPromise = !gpsDisponible
                ? (console.warn("[GPS] Coordenadas nulas — no se consulta dirección (Marcando ERR-09)."), Promise.resolve("GPS no disponible"))
                : Promise.race([
                    fetchLocationName(latitude, longitude),
                    new Promise(resolve => setTimeout(() => resolve("Sin conexión a mapas"), 8000))
                ]);

            const [mapElevation, address] = await Promise.all([elevationPromise, addressPromise]);

            // Tolerancia calibrada de 220 metros (absorbe ondulación geoidal WGS-84 y ruido vertical civil)
            if (mapElevation !== null && Math.abs(mapElevation - altitude) > 220) {
                gpsAnomalies.push("ERR-04");
            }

            if (gpsAnomalies.length > 0) {
                isSuspiciousGPS = true;
            }
            // --- FIN MÓDULO ALERTA FAKE GPS ---

            setStatusMessage('Procesando marca de agua...');

            // 3. Marca de Agua
            const gpsCoords = gpsDisponible
                ? `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`
                : "GPS no disponible";
            const watermarkedImage = await addWatermarkToImage(imageSrc, {
                employeeId: currentUser.email,
                timestamp: finalServerTime,
                coords: gpsCoords,
                locationLabel: gpsDisponible ? locationLabel : 'UBICACION',
                locationName: address,
                mode: modeRef.current || mode
            });
            const safeWatermarkedImage = (watermarkedImage && watermarkedImage !== 'data:,') ? watermarkedImage : imageSrc;

            // STORE DATA FOR PREVIEW
            // ✅ TIMEZONE DINÁMICO: Detecta zona por GPS (ej: Europe/Madrid en España, America/Bogota en Colombia)
            const { fecha: dateStr, hora: timeStr } = getColombiaDateTime(finalServerTimeObj, targetTz);

            let tipoLabel = 'Entrada';
            if (mode === 'exit') tipoLabel = 'Salida';
            else if (mode === 'incident') tipoLabel = 'Novedad';

            // Determinar estado de ubicación explícito para auditoría (gpsStatus)
            let gpsStatus = 'sin_gps';
            let gpsAgeSec = null;
            let gpsQuality = 'sin_gps';
            if (gpsDisponible) {
                if (position.level === 4 || position.source === 'arrival_memory' || position.source === 'watcher_arrival' || position.source === 'memoria-llegada') {
                    gpsStatus = 'memoria_llegada';
                    const posTime = position.timestamp || position.coords?.timestamp;
                    if (posTime) {
                        gpsAgeSec = Math.max(0, Math.round((captureInstant.getTime() - posTime) / 1000));
                    }
                } else {
                    gpsStatus = 'exacto';
                }
                gpsQuality = accuracy <= MAX_FEED_ARRIVAL_ACCURACY ? 'exacta' : 'aproximada';
            } else {
                gpsStatus = position.source === 'permiso-denegado' ? 'permiso_denegado' : 'gps_apagado';
            }

            const isAddrValidAtCapture = Boolean(
                address &&
                !["Sin conexión a mapas", "Obteniendo dirección...", "GPS no disponible", "Ubicación registrada offline", "Ubicación desconocida"].includes(address)
            );

            setCapturedData({
                image: safeWatermarkedImage,    // Preview para el usuario (puede tener "GPS no disponible")
                rawImage: imageSrc,         // ← Foto original SIN marca — para subir cuando llegue internet
                watermarkTimestamp: finalServerTime,
                locationLabel: gpsDisponible ? locationLabel : 'UBICACION',
                watermarkHasValidAddress: isAddrValidAtCapture,
                metadata: {
                    usuario: currentUser.email,
                    tipo: tipoLabel,
                    fecha: dateStr,
                    hora: timeStr,
                    localidad: address,
                    timestamp: Timestamp.fromDate(finalServerTimeObj),
                    capturedAt: finalServerTimeObj.toISOString(),
                    latitud: latitude,
                    longitud: longitude,
                    accuracy: typeof accuracy === 'number' && !isNaN(accuracy) ? accuracy : null,
                    altitude: typeof altitude === 'number' && !isNaN(altitude) ? altitude : null,
                    speed: typeof speed === 'number' && !isNaN(speed) ? speed : null,
                    heading: typeof heading === 'number' && !isNaN(heading) ? heading : null,
                    is_international: targetTz !== COLOMBIA_TZ,
                    timeZone: targetTz,
                    gpsLevel: position.level || null,
                    gpsStatus: gpsStatus,
                    gpsQuality: gpsQuality,
                    gpsAgeSec: gpsAgeSec,
                    // Campos Ocultos de Seguridad
                    isSuspiciousGPS: isSuspiciousGPS,
                    gpsAnomalies: gpsAnomalies
                }
            });

            // ⚡ LIBERAR CÁMARA INMEDIATAMENTE: Apagar el sensor y tracks para liberar
            // 50MB-100MB de RAM y evitar que Android cierre Chrome por falta de memoria
            stopCamera();

            setStep('preview');
        } catch (error) {
            console.error(error);
            alert(`Error: ${error.message}`);
            stopCamera();
            setStep('idle');
        } finally {
            isCapturingRef.current = false;
            setIsCapturing(false);
        }
    }, [mode, currentUser, isCapturing, savedDescriptor, faceThreshold, storageSettings, isVIP, modelsLoaded]);

    // Auto-captura al completar la verificación de viveza
    useEffect(() => {
        if (!autoCapturePending) return;
        const timer = setTimeout(() => {
            setAutoCapturePending(false);
            // Fix #1: Solo capturar si step es 'camera' — evita captura fantasma al cambiar de modo
            if (!isCapturing && step === 'camera') {
                capture();
            }
        }, 0);
        return () => clearTimeout(timer);
    }, [autoCapturePending, isCapturing, step, capture]);

    const shareImage = async () => {
        if (!capturedData || !capturedData.image) return false;

        try {
            // Conversión Síncrona a File (evita perder la activación del usuario 'Transient Activation' en Android/Infinix)
            const arr = capturedData.image.split(',');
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

    /**
     * Calcula una hora de auto-cierre cronológicamente coherente:
     * - Si la visita duró más de 1 minuto: exactamente 1 minuto antes de la salida general de turno.
     * - Si la visita duró menos de 1 minuto (ej. simulaciones rápidas): se ubica inteligentemente
     *   entre la llegada al cliente y la salida de turno (1 segundo antes de la salida de turno, o justo después de la entrada).
     * NUNCA queda antes de la entrada al cliente ni antes de visitas previas.
     */
    const getSmartAutoExitTime = (shiftExitFecha, shiftExitHora, clientEntryMs, targetTz = COLOMBIA_TZ, shiftExitMsOverride = null) => {
        const parsedOverride = typeof shiftExitMsOverride === 'string'
            ? Date.parse(shiftExitMsOverride)
            : Number(shiftExitMsOverride);
        const shiftExitMs = (Number.isFinite(parsedOverride) && parsedOverride > 0)
            ? parsedOverride
            : (getMillisFromDateTime(shiftExitFecha, shiftExitHora) || Date.now());
        try {
            let autoExitMs;

            if (clientEntryMs && clientEntryMs > 0) {
                if (shiftExitMs - clientEntryMs >= 60000) {
                    // Duró más de 1 minuto: 1 minuto antes del fin de turno
                    autoExitMs = shiftExitMs - 60000;
                } else {
                    // Duró menos de 1 minuto (o igual segundo): ubicar estrictamente 1 segundo antes de la salida de turno para evitar colisiones de docId
                    autoExitMs = shiftExitMs - 1000;
                }
            } else {
                autoExitMs = shiftExitMs - 60000;
            }

            const { fecha, hora } = getColombiaDateTime(new Date(autoExitMs), targetTz || COLOMBIA_TZ);
            return { fecha, hora, timestampMs: autoExitMs };
        } catch (e) {
            console.error("Error calculando hora inteligente de auto-cierre:", e);
            const fallbackMs = shiftExitMs - 1000;
            const { fecha, hora } = getColombiaDateTime(new Date(fallbackMs), targetTz || COLOMBIA_TZ);
            return { fecha, hora, timestampMs: fallbackMs };
        }
    };

    const saveRecord = async () => {
        if (!capturedData || saveTimedOutRef.current) return { success: false };
        setStep('processing');
        setStatusMessage('Guardando registro...');

        try {
            const effectiveMode = resolveEffectiveMode(mode, modeRef.current, capturedData?.metadata?.tipo);
            const shouldSavePhoto = effectiveMode === 'incident' ? storageSettings?.storage_saveIncidentes !== false : storageSettings?.storage_saveAsistencia !== false;
            const md = { ...capturedData.metadata, photoPending: Boolean(shouldSavePhoto), updatedAt: serverTimestamp() };
            const safeEmail = md.usuario.replace(/[@.]/g, '-');
            const safeFecha = (md.fecha || '').replace(/\//g, '-');
            const safeHora = (md.hora || '').replace(/:/g, '-').replace(/\s/g, '');
            const deterministicDocId = `${safeEmail}_${safeFecha}_${safeHora}`;

            // 6. Almuerzo individual (solo si está habilitado y en modo individual)
            if (effectiveMode === 'exit' && storageSettings?.calc_lunch === true && storageSettings?.calc_lunchMode === 'individual') {
                md.applyLunch = applyLunch;
            }

            // --- AUTO CERRAR VISITAS ABIERTAS (ONLINE) ---
            let generatedClientDocId = null;
            if (effectiveMode === 'exit' && storageSettings?.ruta_active === true) {
                const _normEm = (currentUser.email || '').trim().toLowerCase();
                const nowMs = Date.now();
                const MAX_VISIT_AGE_MS = 16 * 60 * 60 * 1000; // 16 horas límite

                // 1. Obtener timestamp de inicio del turno actual (Entrada)
                let shiftStartMs = parseInt(
                    localStorage.getItem(`lastAttendanceTime_${_normEm}`) ||
                    localStorage.getItem(`lastAttendanceTime_${currentUser.email}`) || '0',
                    10
                );

                // Si no está en localStorage o es inválido, buscar la Entrada más reciente en Firestore (hoy/ayer/mañana)
                if (shiftStartMs <= 0 && navigator.onLine) {
                    try {
                        const DAY_MS = 24 * 60 * 60 * 1000;
                        const recentDates = [...new Set([
                            getColombiaDateTime(new Date()).fecha,
                            getColombiaDateTime(new Date(Date.now() - DAY_MS)).fecha,
                            getColombiaDateTime(new Date(Date.now() + DAY_MS)).fecha
                        ])];
                        const snapsE = await Promise.allSettled(
                            recentDates.map(f =>
                                Promise.race([
                                    getDocs(query(
                                        collection(db, "attendance"),
                                        where("usuario", "==", _normEm),
                                        where("fecha", "==", f)
                                    )),
                                    new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout consulta entrada')), 3000))
                                ])
                            )
                        );
                        const entryDocs = snapsE.flatMap(r => (r.status === 'fulfilled' && r.value) ? r.value.docs : []);
                        if (entryDocs.length > 0) {
                            const entries = entryDocs
                                .map(d => d.data())
                                .filter(d => (d.tipo || '').toLowerCase().trim() === 'entrada');
                            entries.sort((a, b) => {
                                const tA = a.timestamp?.toMillis ? a.timestamp.toMillis() : getMillisFromDateTime(a.fecha, a.hora);
                                const tB = b.timestamp?.toMillis ? b.timestamp.toMillis() : getMillisFromDateTime(b.fecha, b.hora);
                                return tB - tA;
                            });
                            if (entries.length > 0) {
                                const firstE = entries[0];
                                shiftStartMs = firstE.timestamp?.toMillis ? firstE.timestamp.toMillis() : getMillisFromDateTime(firstE.fecha, firstE.hora);
                            }
                        }
                    } catch (e) {
                        console.warn("⚠️ No se pudo consultar inicio de turno en Firestore:", e);
                    }
                }

                // 2. Verificar primero en localStorage con validación estricta de turno
                const rutaTypeLS = localStorage.getItem(`lastRutaType_${_normEm}`) || localStorage.getItem(`lastRutaType_${currentUser.email}`);
                const rutaTimeLS = parseInt(localStorage.getItem(`lastRutaTime_${_normEm}`) || localStorage.getItem(`lastRutaTime_${currentUser.email}`) || '0', 10);
                let isVisitOpen = false;
                let lastLocation = localStorage.getItem(`lastRutaLocation_${_normEm}`) || localStorage.getItem(`lastRutaLocation_${currentUser.email}`) || 'Cliente';
                let lastVData = null;
                let clientEntryMs = 0;

                if (rutaTypeLS === 'Llegada Cliente') {
                    // Validar que la visita sea del turno actual (posterior al inicio del turno y < 16h)
                    const isValidShiftVisit = shiftStartMs > 0 
                        ? (rutaTimeLS >= (shiftStartMs - 60000))
                        : (rutaTimeLS > 0 && (nowMs - rutaTimeLS) <= MAX_VISIT_AGE_MS);

                    if (isValidShiftVisit && (nowMs - rutaTimeLS) <= MAX_VISIT_AGE_MS) {
                        isVisitOpen = true;
                        clientEntryMs = rutaTimeLS;
                    } else {
                        // Visita obsoleta de un turno o día anterior -> limpiar
                        console.log("🧹 Descartando visita residual de turno anterior en localStorage:", rutaTypeLS, rutaTimeLS);
                        localStorage.removeItem(`lastRutaType_${_normEm}`);
                        localStorage.removeItem(`lastRutaType_${currentUser.email}`);
                        localStorage.removeItem(`lastRutaLocation_${_normEm}`);
                        localStorage.removeItem(`lastRutaLocation_${currentUser.email}`);
                        localStorage.removeItem(`lastRutaTime_${_normEm}`);
                        localStorage.removeItem(`lastRutaTime_${currentUser.email}`);
                    }
                }

                // 3. Verificación defensiva contra Firestore si en localStorage no se detectó visita abierta
                if (!isVisitOpen && navigator.onLine) {
                    try {
                        let vDocs = [];
                        const queryTimeout = (p) => Promise.race([
                            p,
                            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout consulta visitas')), 3000))
                        ]);
                        try {
                            const qVisitas = query(
                                collection(db, "visitas"),
                                where("usuario", "==", _normEm),
                                orderBy("timestamp", "desc"),
                                limit(5)
                            );
                            const snapV = await queryTimeout(getDocs(qVisitas));
                            if (snapV && !snapV.empty) {
                                vDocs = snapV.docs.map(d => d.data());
                            }
                        } catch (idxErr) {
                            console.warn("⚠️ Consulta con orderBy timestamp en visitas falló, usando fallback por fechas:", idxErr?.message);
                            const DAY_MS_V = 24 * 60 * 60 * 1000;
                            const recentDatesV = [...new Set([
                                getColombiaDateTime(new Date()).fecha,
                                getColombiaDateTime(new Date(Date.now() - DAY_MS_V)).fecha,
                                getColombiaDateTime(new Date(Date.now() + DAY_MS_V)).fecha
                            ])];
                            const settledV = await Promise.allSettled(
                                recentDatesV.map(f => queryTimeout(getDocs(query(
                                    collection(db, "visitas"),
                                    where("usuario", "==", _normEm),
                                    where("fecha", "==", f)
                                ))))
                            );
                            vDocs = settledV.flatMap(r => (r.status === 'fulfilled' && r.value) ? r.value.docs.map(d => d.data()) : []);
                        }
                        if (vDocs.length > 0) {
                            vDocs.sort((a, b) => {
                                const tA = a.timestamp?.toMillis ? a.timestamp.toMillis() : getMillisFromDateTime(a.fecha, a.hora);
                                const tB = b.timestamp?.toMillis ? b.timestamp.toMillis() : getMillisFromDateTime(b.fecha, b.hora);
                                return tB - tA;
                            });
                            const lastV = vDocs[0];
                            const lastVMs = lastV.timestamp?.toMillis ? lastV.timestamp.toMillis() : getMillisFromDateTime(lastV.fecha, lastV.hora);

                            // Condición indispensable: la Llegada Cliente DEBE ser reciente (< 24h) y no cerrada
                            const isRecentVisit = lastVMs > 0 && (nowMs - lastVMs) <= (24 * 60 * 60 * 1000);
                            const isAfterShift = shiftStartMs > 0 ? (lastVMs >= (shiftStartMs - 60000)) : true;
                            if (lastV && lastV.tipo === 'Llegada Cliente' && isRecentVisit && isAfterShift) {
                                isVisitOpen = true;
                                lastLocation = lastV.localidad || 'Cliente';
                                lastVData = lastV;
                                clientEntryMs = lastVMs;
                                console.log("📍 [Auto-Cierre] Visita abierta legítima detectada en Firestore:", lastLocation, new Date(lastVMs).toLocaleTimeString());
                            } else {
                                console.log("ℹ️ [Auto-Cierre] No hay visitas abiertas en este turno. Última acción de ruta:", lastV?.tipo, "hace:", Math.round((nowMs - lastVMs) / 60000), "min");
                            }
                        }
                    } catch (checkErr) {
                        console.warn("No se pudo verificar última visita en Firestore:", checkErr);
                    }
                }

                if (isVisitOpen) {
                    try {
                        const { fecha: clientExitFecha, hora: clientExitHora, timestampMs: clientExitTimestampMs } = getSmartAutoExitTime(
                            md.fecha,
                            md.hora,
                            clientEntryMs,
                            md.timeZone || COLOMBIA_TZ,
                            md.capturedAt
                        );
                        let clientLat = md.latitud;
                        let clientLng = md.longitud;
                        // Si la salida no tiene GPS pero la llegada sí tenía coordenadas reales, heredarlas
                        if (clientLat === 0 && clientLng === 0 && lastVData && lastVData.latitud && lastVData.longitud) {
                            clientLat = lastVData.latitud;
                            clientLng = lastVData.longitud;
                            console.log("📍 [Auto-Cierre] Heredando coordenadas reales de la llegada a cliente:", clientLat, clientLng);
                        }

                        let clientTimestamp = new Date();
                        const clientMs = clientExitTimestampMs || getMillisFromDateTime(clientExitFecha, clientExitHora);
                        if (clientMs > 0) {
                            clientTimestamp = new Date(clientMs);
                        }

                        let clientLocalidad = 'Auto-cierre por fin de turno';
                        if (lastLocation && lastLocation.trim() && lastLocation !== 'Cliente') {
                            const cleanLoc = lastLocation.replace(/\s*\(Auto-cierre\)$/i, '').trim();
                            clientLocalidad = cleanLoc ? `${cleanLoc} (Auto-cierre)` : 'Auto-cierre por fin de turno';
                        }

                        const clientExitMetadata = {
                            usuario: currentUser.email,
                            tipo: 'Salida Cliente',
                            fecha: clientExitFecha,
                            hora: clientExitHora,
                            localidad: clientLocalidad,
                            observacion: 'Salida de visita auto-cerrada por fin de turno',
                            latitud: clientLat,
                            longitud: clientLng,
                            timestamp: clientTimestamp,
                            sincronizadoAt: serverTimestamp(),
                            updatedAt: serverTimestamp(),
                            isAutoExit: true
                        };

                        const clientSafeEmail = currentUser.email.replace(/[@.]/g, '-');
                        const clientSafeFecha = clientExitFecha.replace(/\//g, '-');
                        const clientSafeHora = clientExitHora.replace(/:/g, '-').replace(/\s/g, '');
                        const clientDeterministicDocId = `${clientSafeEmail}_${clientSafeFecha}_${clientSafeHora}_autoclose`;

                        if (saveTimedOutRef.current) {
                            throw new Error("Firebase Timeout (ya delegado a cola offline)");
                        }

                        // Guardar atómicamente el auto-cierre ('visitas' + 'attendance') Y la salida de turno (SDK + Fallback HTTPS REST)
                        const clientAttendanceData = {
                            ...clientExitMetadata,
                            tipo: 'En Tránsito',
                            photoPending: false,
                            fotoURL: null
                        };
                        await resilientBatchSet([
                            { collectionName: 'visitas', docId: clientDeterministicDocId, data: clientExitMetadata, merge: true },
                            { collectionName: 'attendance', docId: clientDeterministicDocId, data: clientAttendanceData, merge: true },
                            { collectionName: 'attendance', docId: deterministicDocId, data: md, merge: true }
                        ], { sdkTimeoutMs: 2800, restTimeoutMs: 5500, label: 'auto-exit-batch' });

                        // Asignar solo DESPUÉS de confirmar la escritura atómica
                        generatedClientDocId = clientDeterministicDocId;

                        try {
                            upsertVaultRecord('visitas', clientDeterministicDocId, clientExitMetadata);
                            upsertVaultRecord('attendance', clientDeterministicDocId, clientAttendanceData);
                            upsertVaultRecord('attendance', deterministicDocId, md);
                        } catch { /* ignorar actualización de bóveda */ }

                        console.log(`✅ Salida de visita auto-generada y Salida de turno guardadas en batch único para: ${clientExitMetadata.localidad}`);

                        // Limpiar localStorage de visitas (normalizado)
                        const _normEmO = (currentUser.email || '').trim().toLowerCase();
                        safeLocalSet(`lastRutaType_${_normEmO}`, 'Salida Cliente');
                        if (currentUser.email !== _normEmO) safeLocalSet(`lastRutaType_${currentUser.email}`, 'Salida Cliente');
                        safeLocalRemove(`lastRutaLocation_${_normEmO}`);
                        if (currentUser.email !== _normEmO) safeLocalRemove(`lastRutaLocation_${currentUser.email}`);
                        safeLocalRemove(`lastRutaTime_${_normEmO}`);
                        if (currentUser.email !== _normEmO) safeLocalRemove(`lastRutaTime_${currentUser.email}`);
                    } catch (visitErr) {
                        generatedClientDocId = null;
                        console.error("Error auto-cerrando visita online (delegando a respaldo offline):", visitErr);
                        throw visitErr;
                    }
                } else {
                    // Si no había visita abierta en este turno, asegurar que localStorage quede limpio
                    const _normEmO = (currentUser.email || '').trim().toLowerCase();
                    safeLocalRemove(`lastRutaType_${_normEmO}`);
                    if (currentUser.email !== _normEmO) safeLocalRemove(`lastRutaType_${currentUser.email}`);
                    safeLocalRemove(`lastRutaLocation_${_normEmO}`);
                    if (currentUser.email !== _normEmO) safeLocalRemove(`lastRutaLocation_${currentUser.email}`);
                    safeLocalRemove(`lastRutaTime_${_normEmO}`);
                    if (currentUser.email !== _normEmO) safeLocalRemove(`lastRutaTime_${currentUser.email}`);
                }
            } else if (effectiveMode === 'exit') {
                const _normEmO = (currentUser.email || '').trim().toLowerCase();
                safeLocalRemove(`lastRutaType_${_normEmO}`);
                if (currentUser.email !== _normEmO) safeLocalRemove(`lastRutaType_${currentUser.email}`);
                safeLocalRemove(`lastRutaLocation_${_normEmO}`);
                if (currentUser.email !== _normEmO) safeLocalRemove(`lastRutaLocation_${currentUser.email}`);
                safeLocalRemove(`lastRutaTime_${_normEmO}`);
                if (currentUser.email !== _normEmO) safeLocalRemove(`lastRutaTime_${currentUser.email}`);
            }

            if (saveTimedOutRef.current) {
                throw new Error("Firebase Timeout (ya delegado a cola offline)");
            }

            if (effectiveMode === 'incident') {
                // Guardar en colección separada con descripción (SDK + Fallback HTTPS REST)
                await resilientSetDoc("incidents", deterministicDocId, {
                    ...md,
                    descripcion: incidentDescription.trim() || '(Sin descripción)',
                }, { merge: true, sdkTimeoutMs: 2800, restTimeoutMs: 5500, label: 'save-incident' });
            } else if (!generatedClientDocId) {
                // Si hubo auto-cierre de visita (generatedClientDocId), ya se incluyó md en el mismo lote resiliente
                await resilientSetDoc("attendance", deterministicDocId, md, {
                    merge: true,
                    sdkTimeoutMs: 2800,
                    restTimeoutMs: 5500,
                    label: 'save-attendance'
                });
            }
            return {
                success: true,
                deterministicDocId,
                clientDeterministicDocId: generatedClientDocId
            };

        } catch (error) {
            console.warn("⚠️ Error guardando en Firestore (se delega a cola offline):", error.message);
            return { success: false, error };
        }
    };

    const startBackgroundGPSRecovery = (params) => {
        if (!('geolocation' in navigator)) return;
        const recordId = typeof params === 'object' ? params.recordId : params;
        const onlineTargets = (typeof params === 'object' && params.onlineTargets) ? params.onlineTargets : [];

        console.log(`📍 [GPS Latencia] Iniciando recuperación en segundo plano (online/offline)...`);
        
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
                // Si la precisión es decente (< 150m) o pasaron 30s con coordenadas válidas
                if ((latitude !== 0 || longitude !== 0) && (accuracy < 150 || (Date.now() - startTime > 30000))) {
                    console.log(`📍 [GPS Latencia] ¡Señal GPS recuperada en segundo plano! Lat: ${latitude}, Lng: ${longitude}, Precisión: ${accuracy}m`);
                    navigator.geolocation.clearWatch(watchId);
                    bgWatchIdsRef.current.delete(watchId);

                    // 1. Persistir como última posición válida solo si la precisión es satelital útil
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
                                    }, { merge: true, sdkTimeoutMs: 3000, restTimeoutMs: 5500, label: 'gps-90s' });
                                    console.log(`✅ [GPS Latencia Online] Doc ${target.docId} en ${target.collection} actualizado en Firestore con: ${address} (recuperado_90s)`);
                                }
                            }
                        } catch (fireErr) {
                            console.warn("⚠️ [GPS Latencia Online] Error actualizando doc en Firestore:", fireErr);
                        }
                    }

                    // 3. Si hay registro Offline en IndexedDB, actualizarlo
                    if (recordId) {
                        try {
                            await updateOfflineRecordGPS(recordId, latitude, longitude, 'recuperado_90s');
                            console.log(`✅ [GPS Latencia Offline] Registro ${recordId} actualizado en IndexedDB (recuperado_90s).`);
                        } catch (offErr) {
                            console.warn("⚠️ [GPS Latencia Offline] Error actualizando offline record:", offErr);
                        }
                    }
                }
            },
            (error) => {
                console.warn("📍 [GPS Latencia] Esperando señal satelital...", error.message);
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

    const handlePreviewSave = async () => {
        if (isSavingRef.current) return;
        const effectiveMode = resolveEffectiveMode(mode, modeRef.current, capturedData?.metadata?.tipo);
        if (effectiveMode !== 'incident' && !faceVerified) {
            alert("Verificación facial fallida. No se puede guardar el registro.");
            return;
        }
        if (effectiveMode === 'incident' && !incidentDescription.trim()) {
            alert("Por favor describe la novedad antes de guardar.");
            return;
        }

        isSavingRef.current = true;
        try {
        const isIncidente = effectiveMode === 'incident';
        const savePhoto = isIncidente ? storageSettings.storage_saveIncidentes : storageSettings.storage_saveAsistencia;

        setSavedOffline(false); // Resetear bandera offline antes de cada intento
        let saveTimedOut = false;
        saveTimedOutRef.current = false;
        let saveTimerId = null;
        try {
            // Si el usuario está en sesión offline pero tiene internet, intentar re-autenticación silenciosa
            let reauthedOnline = false;
            if (isOfflineUser && navigator.onLine && typeof attemptAutoOnlineAuth === 'function') {
                reauthedOnline = Boolean(await attemptAutoOnlineAuth().catch(() => false));
            }

            // Validar si es viable guardar online: requiere red y usuario autenticado en Firebase
            const canSaveOnline = navigator.onLine && Boolean(auth.currentUser) && (!isOfflineUser || reauthedOnline);
            if (!canSaveOnline) {
                throw new Error(isOfflineUser ? "Sesión offline (guardado en cola local)" : "Dispositivo sin conexión a internet");
            }

            // ─── CAPA 1: Guardar metadatos en Firestore (SDK < 2.8s + Fallback HTTPS REST directo) ─────────
            const saveTimeout = new Promise((_, reject) => {
                saveTimerId = setTimeout(() => {
                    saveTimedOut = true;
                    saveTimedOutRef.current = true;
                    reject(new Error("Firebase Timeout"));
                }, 13000);
            });
            const saved = await Promise.race([saveRecord(), saveTimeout]);
            clearTimeout(saveTimerId);
            if (saveTimedOut || !saved || !saved.success) throw new Error("Firestore save failed");

            // Si se guardó online pero sin GPS satelital (0,0), recuperar en segundo plano y actualizar Firestore
            if (capturedData.metadata.latitud === 0 && capturedData.metadata.longitud === 0) {
                const onlineTargets = [
                    { collection: isIncidente ? 'incidents' : 'attendance', docId: saved.deterministicDocId }
                ];
                if (saved.clientDeterministicDocId) {
                    onlineTargets.push({ collection: 'visitas', docId: saved.clientDeterministicDocId });
                    onlineTargets.push({ collection: 'attendance', docId: saved.clientDeterministicDocId });
                }
                startBackgroundGPSRecovery({ onlineTargets });
            }

            // ─── CAPA 2: Write-Ahead Log en IndexedDB + Subida en Orden Estricto (FIFO) ────
            // 1. Guardamos SIEMPRE la foto en IndexedDB ANTES de mostrar Éxito (~8ms).
            //    Así, si el empleado cierra la app a los 0.5s de ver el chulito verde, la foto NUNCA se pierde.
            // 2. Si había fotos viejas pendientes en IndexedDB (pendingBefore > 0), delegamos a SyncManager
            //    para que suba primero las fotos viejas y luego la nueva (jamás sube una nueva antes que una vieja).
            if (savePhoto) {
                const bgImage = capturedData?.image;
                const bgRawImage = capturedData?.rawImage || null;
                const bgWatermarkTimestamp = capturedData?.watermarkTimestamp || null;
                const bgLocationLabel = capturedData?.locationLabel || 'UBICACION';
                const bgWatermarkHasValidAddress = Boolean(capturedData?.watermarkHasValidAddress);
                const bgMetadata = { ...(capturedData?.metadata || {}) };
                const bgMode = effectiveMode;
                const bgDesc = incidentDescription;
                const bgApplyLunch = applyLunch;

                let pendingBefore = 0;
                let walRecordId = null;
                try {
                    pendingBefore = await getPendingCount();
                    const finalMetadata = {
                        ...bgMetadata,
                        descripcion: bgMode === 'incident' ? bgDesc.trim() : null
                    };
                    if (bgMode === 'exit' && storageSettings?.calc_lunch === true && storageSettings?.calc_lunchMode === 'individual') {
                        finalMetadata.applyLunch = bgApplyLunch;
                    }
                    walRecordId = await saveOfflineRecord({
                        image: bgImage,
                        rawImage: bgWatermarkHasValidAddress ? null : bgRawImage,
                        watermarkTimestamp: bgWatermarkTimestamp,
                        locationLabel: bgLocationLabel,
                        watermarkHasValidAddress: bgWatermarkHasValidAddress,
                        metadata: finalMetadata,
                        mode: bgMode,
                        savePhoto: true,
                        photoOnly: true,
                        latitude: bgMetadata.latitud,
                        longitude: bgMetadata.longitud,
                        capturedAt: bgMetadata.capturedAt || new Date().toISOString()
                    });
                    if (bgMetadata.latitud === 0 && bgMetadata.longitud === 0) {
                        startBackgroundGPSRecovery(walRecordId);
                    }
                } catch (walErr) {
                    console.warn('⚠️ No se pudo pre-guardar respaldo WAL de foto:', walErr);
                }

                if (walRecordId !== null) markPhase2InFlight(walRecordId);
                if (pendingBefore > 0) {
                    console.log(`📋 [Sync] Hay ${pendingBefore} registro(s) previo(s) en cola; drenando en segundo plano sin bloquear la foto actual.`);
                    window.dispatchEvent(new CustomEvent('cf_trigger_sync'));
                }
                (async () => {
                        try {
                            if (!navigator.onLine) {
                                throw new Error("Dispositivo offline comprobado (guardado local inmediato)");
                            }

                            // Si al tomar la foto no había conexión a mapas ("Sin conexión a mapas"), pero al enviar ya hay red
                            // y existen coordenadas GPS válidas, resolver la dirección y re-estampar rawImage en segundo plano sin haber bloqueado Capa 1
                            const INVALID_ADDR_LIST = ["Sin conexión a mapas", "Obteniendo dirección...", "GPS no disponible", "Ubicación registrada offline", "Ubicación desconocida"];
                            const currentLoc = bgMetadata.localidad || "";
                            const hasValidCoords = (bgMetadata.latitud !== 0 || bgMetadata.longitud !== 0);
                            let effectiveImage = bgImage;
                            let resolvedNewAddr = null;
                            if (hasValidCoords && (!currentLoc || INVALID_ADDR_LIST.includes(currentLoc))) {
                                try {
                                    const resolvedAddr = await Promise.race([
                                        fetchLocationName(bgMetadata.latitud, bgMetadata.longitud),
                                        new Promise(resolve => setTimeout(() => resolve(null), 2000))
                                    ]);
                                    if (resolvedAddr && !INVALID_ADDR_LIST.includes(resolvedAddr)) {
                                        resolvedNewAddr = resolvedAddr;
                                        if (bgRawImage) {
                                            const refreshedImg = await addWatermarkToImage(bgRawImage, {
                                                employeeId: bgMetadata.usuario,
                                                timestamp: bgWatermarkTimestamp || `${bgMetadata.fecha || ''}, ${bgMetadata.hora || ''}`,
                                                coords: `${bgMetadata.latitud.toFixed(5)}, ${bgMetadata.longitud.toFixed(5)}`,
                                                locationLabel: bgLocationLabel,
                                                locationName: resolvedAddr,
                                                mode: bgMode
                                            });
                                            effectiveImage = refreshedImg;
                                            if (walRecordId !== null) {
                                                await updateOfflineRecord(walRecordId, {
                                                    image: refreshedImg,
                                                    watermarkHasValidAddress: true,
                                                    metadata: { ...bgMetadata, localidad: resolvedAddr }
                                                });
                                            }
                                        }
                                    }
                                } catch (reStampErr) {
                                    console.warn("⚠️ No se pudo re-estampar dirección online (se conserva foto original):", reStampErr);
                                }
                            }

                            const md = bgMetadata;
                            const safeEmail = md.usuario.replace(/[@.]/g, '-');
                            const safeFecha = (md.fecha || '').replace(/\//g, '-');
                            const safeHora = (md.hora || '').replace(/:/g, '-').replace(/\s/g, '');
                            const deterministicDocId = safeEmail + '_' + safeFecha + '_' + safeHora;
                            const collectionName = bgMode === 'incident' ? "incidents" : "attendance";

                            const photoUploadTimeout = new Promise((_, reject) =>
                                setTimeout(() => reject(new Error("Photo upload timeout after 25s")), 25000)
                            );

                            const photoUrl = await Promise.race([
                                uploadPhoto(
                                    effectiveImage,
                                    isIncidente ? 'incidente' : bgMetadata.tipo,
                                    bgMetadata.usuario,
                                    bgMetadata.fecha,
                                    bgMetadata.hora,
                                    {
                                        deterministicDocId,
                                        collectionName,
                                        tipoRegistro: bgMetadata.tipo,
                                        localidad: resolvedNewAddr || bgMetadata.localidad,
                                        latitud: bgMetadata.latitud,
                                        longitud: bgMetadata.longitud,
                                        gpsStatus: bgMetadata.gpsStatus,
                                        capturedAt: bgMetadata.capturedAt,
                                        descripcion: isIncidente ? (bgDesc || '').trim() : undefined,
                                        ensureFirestoreRecord: false
                                    }
                                ),
                                photoUploadTimeout
                            ]);

                            if (photoUrl) {
                                if (walRecordId !== null) {
                                    await updateOfflineRecord(walRecordId, { uploadedPhotoURL: photoUrl }).catch(() => {});
                                }
                                const docUpdates = {
                                    fotoURL: photoUrl,
                                    photoPending: false,
                                    updatedAt: serverTimestamp()
                                };
                                if (resolvedNewAddr) docUpdates.localidad = resolvedNewAddr;
                                await resilientSetDoc(collectionName, deterministicDocId, docUpdates, {
                                    merge: true,
                                    sdkTimeoutMs: 3200,
                                    restTimeoutMs: 6500,
                                    label: 'fase2-photo'
                                });
                                if (walRecordId !== null) {
                                    await deleteOfflineRecord(walRecordId);
                                }
                                console.log("✅ [Fase 2] fotoURL adjuntado exitosamente en doc de " + collectionName + ": " + deterministicDocId);
                            }
                        } catch (err) {
                            console.warn('⚠️ Foto retenida en cola local (red móvil lenta):', err.message);
                            if (walRecordId !== null) {
                                unmarkPhase2InFlight(walRecordId);
                            }
                            window.dispatchEvent(new CustomEvent('cf_trigger_sync'));
                        }
                })();
            }
        } catch (err) {
            if (saveTimerId) clearTimeout(saveTimerId);
            // ─── CAPA 3: Firestore falló — guardar TODO offline ─────────────────────
            console.warn('⚠️ Sin conexión. Guardando registro completo offline:', err.message);
            setSavedOffline(true); // Notificar al empleado que quedó en modo offline
            
            const finalMetadata = {
                ...capturedData.metadata,
                descripcion: effectiveMode === 'incident' ? incidentDescription.trim() : null
            };
            if (effectiveMode === 'exit' && storageSettings?.calc_lunch === true && storageSettings?.calc_lunchMode === 'individual') {
                finalMetadata.applyLunch = applyLunch;
            }

            // --- AUTO CERRAR VISITAS ABIERTAS (OFFLINE, antes de encolar Salida para preservar orden cronológico) ---
            if (effectiveMode === 'exit' && storageSettings?.ruta_active === true) {
                const _normEm2 = (currentUser.email || '').trim().toLowerCase();
                const nowMs = Date.now();
                const MAX_VISIT_AGE_MS = 16 * 60 * 60 * 1000;
                const shiftTimeLS = parseInt(
                    localStorage.getItem(`lastAttendanceTime_${_normEm2}`) ||
                    localStorage.getItem(`lastAttendanceTime_${currentUser.email}`) || '0',
                    10
                );
                const rutaTypeLS = localStorage.getItem(`lastRutaType_${_normEm2}`) || localStorage.getItem(`lastRutaType_${currentUser.email}`);
                const rutaTimeLS = parseInt(
                    localStorage.getItem(`lastRutaTime_${_normEm2}`) ||
                    localStorage.getItem(`lastRutaTime_${currentUser.email}`) || '0',
                    10
                );

                const isWithinShift = shiftTimeLS > 0 
                    ? (rutaTimeLS >= (shiftTimeLS - 60000))
                    : (rutaTimeLS > 0 && (nowMs - rutaTimeLS) <= MAX_VISIT_AGE_MS);

                const isVisitOpen = rutaTypeLS === 'Llegada Cliente' && isWithinShift && ((nowMs - rutaTimeLS) <= MAX_VISIT_AGE_MS);

                if (isVisitOpen) {
                    try {
                        const { fecha: clientExitFecha, hora: clientExitHora, timestampMs: clientExitMs } = getSmartAutoExitTime(
                            capturedData.metadata.fecha,
                            capturedData.metadata.hora,
                            rutaTimeLS,
                            capturedData.metadata?.timeZone || COLOMBIA_TZ,
                            capturedData.metadata?.capturedAt
                        );
                        const rawLoc = localStorage.getItem(`lastRutaLocation_${_normEm2}`) || localStorage.getItem(`lastRutaLocation_${currentUser.email}`) || '';
                        let clientLocalidad = 'Auto-cierre por fin de turno';
                        if (rawLoc && rawLoc.trim() && rawLoc !== 'Cliente') {
                            const cleanLoc = rawLoc.replace(/\s*\(Auto-cierre\)$/i, '').trim();
                            clientLocalidad = cleanLoc ? `${cleanLoc} (Auto-cierre)` : 'Auto-cierre por fin de turno';
                        }
                        const clientExitMetadata = {
                            usuario: currentUser.email,
                            tipo: 'Salida Cliente',
                            fecha: clientExitFecha,
                            hora: clientExitHora,
                            localidad: clientLocalidad,
                            observacion: 'Salida de visita auto-cerrada por fin de turno',
                            latitud: capturedData.metadata.latitud,
                            longitud: capturedData.metadata.longitud,
                            timestamp: clientExitMs,
                            isAutoExit: true
                        };

                        await saveOfflineRecord({
                            image: "", // sin foto
                            metadata: clientExitMetadata,
                            mode: 'visita',
                            savePhoto: false,
                            latitude: capturedData.metadata.latitud,
                            longitude: capturedData.metadata.longitud,
                            capturedAt: new Date(clientExitMs).toISOString()
                        });

                        console.log(`✅ Salida de visita auto-generada offline para: ${clientExitMetadata.localidad}`);

                        // Limpiar localStorage de visitas (normalizado)
                        const _normEmV = (currentUser.email || '').trim().toLowerCase();
                        safeLocalSet(`lastRutaType_${_normEmV}`, 'Salida Cliente');
                        if (currentUser.email !== _normEmV) safeLocalSet(`lastRutaType_${currentUser.email}`, 'Salida Cliente');
                        safeLocalRemove(`lastRutaLocation_${_normEmV}`);
                        if (currentUser.email !== _normEmV) safeLocalRemove(`lastRutaLocation_${currentUser.email}`);
                        safeLocalRemove(`lastRutaTime_${_normEmV}`);
                        if (currentUser.email !== _normEmV) safeLocalRemove(`lastRutaTime_${currentUser.email}`);
                    } catch (visitErr) {
                        console.error("Error auto-cerrando visita offline:", visitErr);
                    }
                } else {
                    // Si no había visita abierta en este turno, asegurar que localStorage quede limpio
                    safeLocalRemove(`lastRutaType_${_normEm2}`);
                    safeLocalRemove(`lastRutaType_${currentUser.email}`);
                    safeLocalRemove(`lastRutaLocation_${_normEm2}`);
                    safeLocalRemove(`lastRutaLocation_${currentUser.email}`);
                    safeLocalRemove(`lastRutaTime_${_normEm2}`);
                    safeLocalRemove(`lastRutaTime_${currentUser.email}`);
                }
            }

            let recordId;
            try {
                recordId = await saveOfflineRecord({
                    image: capturedData.image, // ← SIEMPRE guardar imagen con marca de agua original
                    rawImage: capturedData.rawImage || null,
                    watermarkTimestamp: capturedData.watermarkTimestamp || null,
                    locationLabel: capturedData.locationLabel || 'UBICACION',
                    watermarkHasValidAddress: Boolean(capturedData.watermarkHasValidAddress),
                    metadata: finalMetadata,
                    mode: effectiveMode,
                    savePhoto: savePhoto,
                    latitude: capturedData.metadata.latitud,
                    longitude: capturedData.metadata.longitud,
                    capturedAt: capturedData.metadata?.capturedAt || new Date().toISOString()
                });
            } catch (idbErr) {
                console.error("Error guardando registro offline en Capa 3:", idbErr);
                setStep('preview');
                setStatusMessage('');
                alert('No se pudo guardar el registro localmente (espacio insuficiente o almacenamiento bloqueado). Libera espacio e intenta nuevamente.');
                return;
            }
            if (capturedData.metadata.latitud === 0 && capturedData.metadata.longitud === 0) {
                startBackgroundGPSRecovery(recordId);
            }
            // Disparar sincronización después de encolar auto-cierre + registro principal
            window.dispatchEvent(new CustomEvent('cf_trigger_sync'));
        }

        setStep('success');
        setStatusMessage('¡Registro Exitoso!');

        const tipoActual = effectiveMode === 'exit' ? 'Salida' : effectiveMode === 'entry' ? 'Entrada' : null;
        if (tipoActual) {
            setAllowedActions(tipoActual === 'Entrada'
                ? { entry: false, exit: true }
                : { entry: true, exit: false });
            // 🔒 BLINDAJE: siempre guardar con email normalizado (minúsculas) + original si difiere
            const rawEm = currentUser.email || '';
            const normEm = rawEm.trim().toLowerCase();
            const parsedCapturedAtMs = capturedData?.metadata?.capturedAt ? Date.parse(capturedData.metadata.capturedAt) : NaN;
            const recordMs = (!isNaN(parsedCapturedAtMs) && parsedCapturedAtMs > 0)
                ? parsedCapturedAtMs
                : (getMillisFromDateTime(capturedData?.metadata?.fecha, capturedData?.metadata?.hora) || Date.now());
            const nowMs = recordMs.toString();
            safeLocalSet(`lastAttendanceType_${normEm}`, tipoActual);
            safeLocalSet(`lastAttendanceTime_${normEm}`, nowMs);
            if (rawEm && rawEm !== normEm) {
                safeLocalSet(`lastAttendanceType_${rawEm}`, tipoActual);
                safeLocalSet(`lastAttendanceTime_${rawEm}`, nowMs);
            }
            if (tipoActual === 'Salida') {
                safeLocalRemove(`lastRutaType_${normEm}`);
                if (rawEm && rawEm !== normEm) safeLocalRemove(`lastRutaType_${rawEm}`);
                safeLocalRemove(`lastRutaLocation_${normEm}`);
                if (rawEm && rawEm !== normEm) safeLocalRemove(`lastRutaLocation_${rawEm}`);
                safeLocalRemove(`lastRutaTime_${normEm}`);
                if (rawEm && rawEm !== normEm) safeLocalRemove(`lastRutaTime_${rawEm}`);
                safeLocalRemove('lastKnownGps');
                if (arrivalGpsRef) arrivalGpsRef.current = null;
            }
        }

        } finally {
            isSavingRef.current = false;
        }
    };

    const handleCloseSuccess = () => {
        setStep('idle');
        setSavedOffline(false);
        setMode(null);
        setCapturedData(null);
        setIncidentDescription('');
        if (navigator.onLine) {
            setIsOfflineFallback(false);
            enableNetwork(db).catch(() => {});
            window.dispatchEvent(new CustomEvent('cf_trigger_sync'));
        }
    };


    return (
        <div className="min-h-screen bg-gradient-to-b from-[#3C7DA6] to-[#6FAF6B] flex flex-col">
            {/* Header */}
            <div className="bg-white shadow p-4 flex justify-between items-center gap-2 overflow-x-auto">
                <h1 className="text-lg font-bold text-gray-800 flex-1 text-left truncate">Control Asistencia</h1>
                {isOfflineUser && (
                    <div className="flex items-center gap-1.5 px-3 py-1.5 bg-orange-100 border border-orange-300 text-orange-700 text-xs font-semibold rounded-full whitespace-nowrap">
                        <WifiOff size={13} />
                        <span>Sesión offline — registros en cola local</span>
                    </div>
                )}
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
                    <div className="grid grid-cols-1 gap-4 w-full">
                        {/* Aviso discreto y no invasivo de nueva versión */}
                        <UpdateBadge />

                        <div className="bg-white p-6 rounded-xl shadow-2xl text-center flex flex-col items-center">
                            {employeePhoto && (
                                <img 
                                    src={employeePhoto} 
                                    alt="Perfil Empleado" 
                                    className="w-20 h-20 rounded-full object-cover border-4 border-white shadow-lg mb-3"
                                />
                            )}
                            <h2 className="text-lg font-medium text-gray-600 mb-2">Bienvenido, {currentUser?.email || 'Usuario'}</h2>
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

                        {/* Aviso cuando el sistema cerró la sesión offline temporal y ya hay internet para sincronizar */}
                        <OfflineReconnectBanner
                            userEmail={currentUser?.email || ''}
                            displayName={currentUser?.displayName || ''}
                            isVisible={isOnline && isOfflineUser && !auth.currentUser}
                        />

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
                                                    onClick={() => {
                                                        if (cameraError?.type === 'busy' && navigator.onLine) {
                                                            if (pendingMode) sessionStorage.setItem('pendingAttendanceMode', pendingMode);
                                                            window.location.reload();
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
                                    Solicite al administrador activar una nueva licencia desde el inicio de sesión.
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
                        isCapturing={isCapturing}
                        cameraReady={cameraReady}
                        modelsLoaded={modelsLoaded}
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
            <div className="p-2 text-center flex flex-col items-center gap-1 opacity-50 hover:opacity-100 transition-opacity">
                <button
                    type="button"
                    onClick={() => navigate('/novedades')}
                    className="text-[10px] text-black font-mono px-2 py-0.5 rounded hover:underline hover:text-blue-700 transition-colors pointer-events-auto cursor-pointer"
                    title="Ver novedades del sistema"
                >
                    v{import.meta.env.VITE_APP_VERSION || '1.3.1'}
                </button>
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
