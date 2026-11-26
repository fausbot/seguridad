// src/pages/Datos.jsx
import React, { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Trash2, ChevronLeft, ChevronRight, Loader2, FileText, CheckCircle, Search, X, ArrowLeft, Camera, Check, Calendar, Pencil, Clock, RefreshCw } from 'lucide-react';
import { db } from '../firebaseConfig';
import { collection, query, where, getDocs, doc, setDoc, getDoc, deleteField, serverTimestamp, Timestamp } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import AdminPasswordModal from '../components/AdminPasswordModal';

// ✅ Importamos desde los servicios
import {
    deleteAttendanceLog,
    subscribeToAttendanceByDays,
    updateAttendanceTime,
    upsertVaultRecord,
    refreshRecentAttendance
} from '../services/attendanceService';

import { getEmployeesMap, ensureEmployeesForLogs } from '../services/employeeService';
import { notifyVaultMutationInCloud } from '../services/reportVault';
import { resolveFreshPhotoUrl, reconcileStoragePhotosForLiveLogs } from '../services/storageService';
import { getTimeZoneFromCoords, getMillisFromDateTime } from '../utils/timezone';
import { parseStringDate, shouldApplyLunchForShift, roundDateToNearest } from '../utils/timeCalculator';
import { fetchLocationName } from '../utils/watermark';

// Direcciones inválidas o provisionales que deben resolverse automáticamente con GPS en el Visor
const INVALID_ADDRESSES = [
    "sin conexión a mapas",
    "sin conexion a mapas",
    "obteniendo dirección...",
    "obteniendo direccion...",
    "gps no disponible",
    "ubicación registrada offline",
    "ubicacion registrada offline",
    "ubicación desconocida",
    "ubicacion desconocida",
    "sin dirección",
    "sin direccion"
];

const isPendingAddress = (addr) => {
    if (!addr || typeof addr !== 'string') return true;
    const clean = addr.trim().toLowerCase();
    if (!clean) return true;
    return INVALID_ADDRESSES.some(inv => clean === inv || clean.includes(inv));
};

const RANGE_OPTIONS = [
    { key: '3d', label: '3 Días', days: 3, description: 'Últimos 3 días continuos' },
    { key: '7d', label: 'Semana', days: 7, description: 'Últimos 7 días continuos' },
    { key: '15d', label: 'Quincena', days: 15, description: 'Últimos 15 días continuos' },
    { key: '30d', label: 'Mes', days: 30, description: 'Últimos 30 días continuos (hacia atrás)' }
];


// Helper seguro para obtener milisegundos de un registro de asistencia
const getLogTime = (log) => {
    let t = getMillisFromDateTime(log.fecha, log.hora);
    if (!t && log.timestamp) {
        if (typeof log.timestamp.toMillis === 'function') t = log.timestamp.toMillis();
        else if (log.timestamp instanceof Date) t = log.timestamp.getTime();
        else if (typeof log.timestamp === 'number') t = log.timestamp;
        else if (typeof log.timestamp === 'string') t = new Date(log.timestamp).getTime();
    }
    return t || 0;
};

export default function Datos() {
    const [photoModal, setPhotoModal] = useState(null);
    const [allLogs, setAllLogs] = useState([]);
    const [logs, setLogs] = useState([]);
    const [visibleLimit, setVisibleLimit] = useState(1000);
    const [loading, setLoading] = useState(true);
    const [isSyncingFull, setIsSyncingFull] = useState(false);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [refreshNonce, setRefreshNonce] = useState(0);
    const [realtimeError, setRealtimeError] = useState(null);
    const lastRefreshNonceRef = useRef(0);
    const [periodOffset, setPeriodOffset] = useState(0); // Offset de navegación temporal (0 = presente, 1 = período anterior, etc.)
    const [employeesMap, setEmployeesMap] = useState({});
    const [searchTerm, setSearchTerm] = useState('');
    const [filterOnlyActive, setFilterOnlyActive] = useState(false); // Filtro rápido: personal en turno hoy
    const [rutaActive, setRutaActive] = useState(() => {
        try {
            const cached = JSON.parse(localStorage.getItem('controlface_system_config_cache') || 'null');
            return cached?.ruta_active === true;
        } catch { return false; }
    }); // Flag para mostrar modo visita
    const [systemConfig, setSystemConfig] = useState(() => {
        try {
            return JSON.parse(localStorage.getItem('controlface_system_config_cache') || 'null');
        } catch { return null; }
    }); // Configuración de almuerzo y sistema (cacheados en 0ms para no ocultar casillas de almuerzo)

    // Rango móvil persistente en localStorage (por defecto '3d', pero si el cliente elige otro, se recuerda para siempre)
    const [selectedRange, setSelectedRange] = useState(() => {
        try {
            const saved = localStorage.getItem('controlface_visor_range');
            if (saved && RANGE_OPTIONS.some(r => r.key === saved)) {
                return saved;
            }
        } catch { /* ignorar error de almacenamiento */ }
        return '3d';
    });

    // Control de auto-resolución en segundo plano para direcciones pendientes
    const resolvingAddressesRef = useRef(new Set());
    const isResolvingQueueRef = useRef(false);

    // Estado para Entrada Manual
    const [mUser, setMUser] = useState('');
    const [mType, setMType] = useState('Entrada');
    const [mDate, setMDate] = useState('');
    const [mHour, setMHour] = useState(() => {
        const h = new Date().getHours();
        const h12 = h % 12 || 12;
        return String(h12).padStart(2, '0');
    });
    const [mMinute, setMMinute] = useState(() => String(new Date().getMinutes()).padStart(2, '0'));
    const [mAmPm, setMAmPm] = useState(() => new Date().getHours() < 12 ? 'AM' : 'PM');
    const [mReason, setMReason] = useState('');
    const [mSaving, setMSaving] = useState(false);
    const [mUserError, setMUserError] = useState('');

    // Fecha máxima permitida en Colombia (America/Bogota, YYYY-MM-DD)
    const todayBogota = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date());

    // Estado para borrado y edición protegida de almuerzo
    const [deletingId, setDeletingId] = useState(null);
    const [lunchToggleId, setLunchToggleId] = useState(null);
    const [lunchToggleValue, setLunchToggleValue] = useState(false);
    const [showDeleteModal, setShowDeleteModal] = useState(false);

    // Estado para la ventana flotante de comentarios y su protección
    const [openCommentModal, setOpenCommentModal] = useState(false);
    const [commentModalLog, setCommentModalLog] = useState(null);
    const [commentModalText, setCommentModalText] = useState('');
    const [pendingCommentSave, setPendingCommentSave] = useState(null);

    // Estado para la edición manual de hora
    const [openEditTimeModal, setOpenEditTimeModal] = useState(false);
    const [editTimeLog, setEditTimeLog] = useState(null);
    const [editHour, setEditHour] = useState('08');
    const [editMinute, setEditMinute] = useState('00');
    const [editAmPm, setEditAmPm] = useState('AM');
    const [editReason, setEditReason] = useState('');
    const [pendingEditTimeSave, setPendingEditTimeSave] = useState(null);

    const navigate = useNavigate();
    const { adminAccess, currentUser } = useAuth();
    const hasDatosAccess = Boolean(adminAccess?.['/datos']);

    // Guardar cambio de rango en memoria persistente
    const handleRangeChange = (rangeKey) => {
        if (rangeKey === selectedRange) return;
        setSelectedRange(rangeKey);
        setPeriodOffset(0); // Reiniciar al presente al cambiar de tipo de período
        try {
            localStorage.setItem('controlface_visor_range', rangeKey);
        } catch { /* ignorar error de almacenamiento */ }
    };

    // Navegación temporal entre ventanas del período seleccionado
    const handlePrevPeriod = () => {
        setPeriodOffset(prev => prev + 1);
    };

    const handleNextPeriod = () => {
        setPeriodOffset(prev => Math.max(0, prev - 1));
    };

    const handleResetToPresent = () => {
        setPeriodOffset(0);
    };

    // Refresco limpio tipo F5 sin salir de /datos ni pedir contraseña:
    // recarga visualmente la tabla, consulta únicamente las últimas 48h en Firebase,
    // refresca empleados/configuración y re-engancha los canales EN VIVO.
    const handleManualRefresh = async () => {
        if (isRefreshing) return;
        setIsRefreshing(true);
        setLoading(true);
        setIsSyncingFull(false);
        try {
            const cfg = RANGE_OPTIONS.find(r => r.key === selectedRange) || RANGE_OPTIONS[0];
            const minReloadBlink = new Promise(resolve => setTimeout(resolve, 350));
            const [freshLogs, cfgSnap, freshEmployees] = await Promise.all([
                refreshRecentAttendance(cfg.days, periodOffset, allLogs),
                getDoc(doc(db, 'settings', 'employeeFields')).catch(() => null),
                getEmployeesMap().catch(() => null),
                minReloadBlink
            ]);
            if (cfgSnap && cfgSnap.exists()) {
                const cfgData = cfgSnap.data();
                setSystemConfig(cfgData);
                setRutaActive(cfgData.ruta_active === true);
                try { localStorage.setItem('controlface_system_config_cache', JSON.stringify(cfgData)); } catch { /* ignore */ }
            }
            if (freshEmployees) {
                setEmployeesMap(freshEmployees);
            }
            if (Array.isArray(freshLogs)) {
                setAllLogs(freshLogs);
                ensureEmployeesForLogs(freshLogs).then((empMap) => {
                    if (empMap) setEmployeesMap({ ...empMap });
                }).catch(() => {});
                reconcileStoragePhotosForLiveLogs(freshLogs, {
                    windowStartMs: windowStart?.getTime(),
                    windowEndMs: windowEnd?.getTime(),
                    employeesMap: freshEmployees || employeesMap,
                    forceRefresh: true
                }).then(({ updatedCount, recoveredLogs }) => {
                    if (updatedCount > 0) {
                        setAllLogs(prev => {
                            const merged = [...prev, ...(recoveredLogs || [])];
                            const dedup = new Map();
                            merged.forEach(item => { if (item?.id) dedup.set(item.id, { ...item }); });
                            return Array.from(dedup.values()).sort((a, b) => getLogTime(b) - getLogTime(a));
                        });
                    }
                }).catch(() => {});
            }
            // Re-enganchar listeners EN VIVO en caliente sin pedir contraseña ni bajar 60 días
            setRefreshNonce(n => n + 1);
        } catch (err) {
            console.warn("No se pudo refrescar los registros recientes:", err);
        } finally {
            setLoading(false);
            setIsRefreshing(false);
        }
    };

    // Cargar empleados y configuración del sistema una sola vez al montar la vista
    useEffect(() => {
        if (!hasDatosAccess) return;
        getEmployeesMap().then(map => setEmployeesMap(map)).catch(() => {});
        getDoc(doc(db, 'settings', 'employeeFields')).then(docSnap => {
            if (docSnap.exists()) {
                const data = docSnap.data();
                setSystemConfig(data);
                setRutaActive(data.ruta_active === true);
                try { localStorage.setItem('controlface_system_config_cache', JSON.stringify(data)); } catch { /* ignore */ }
            }
        }).catch(err => console.warn("No se pudo cargar la configuración del sistema:", err));
    }, [hasDatosAccess]);

    useEffect(() => {
        // Validación de seguridad específica para esta página
        if (!hasDatosAccess) {
            navigate('/login');
            return;
        }

        // 🟢 Suscripción en TIEMPO REAL según el rango móvil continuo (3d, 7d, 15d, 30d)
        const isManualRehook = refreshNonce !== lastRefreshNonceRef.current;
        lastRefreshNonceRef.current = refreshNonce;
        if (!isManualRehook) {
            setLoading(true);
        }
        const rangeCfg = RANGE_OPTIONS.find(r => r.key === selectedRange) || RANGE_OPTIONS[0];

        setRealtimeError(null);
        const unsubscribe = subscribeToAttendanceByDays((updatedLogs, _bounds, syncMeta) => {
            setRealtimeError(null);
            // Saneamiento proactivo en Firestore de falsos positivos históricos en registros internacionales
            updatedLogs.forEach((l) => {
                if (!l.gpsAnomalies?.includes('ERR-08') && !l.timeTamperingDetails) return;
                const lat = typeof l.latitud === 'number' ? l.latitud : 0;
                const lng = typeof l.longitud === 'number' ? l.longitud : 0;
                const tz = (lat !== 0 || lng !== 0)
                    ? getTimeZoneFromCoords(lat, lng)
                    : (/España|Burgos|Madrid|Barcelona|Pentasa|San Cristóbal/i.test(l.localidad || '') ? 'Europe/Madrid' : 'America/Bogota');
                const isIntl = tz !== 'America/Bogota';
                if (isIntl && (l.gpsAnomalies?.includes('ERR-08') || l.timeTamperingDetails)) {
                    try {
                        const docRef = doc(db, 'attendance', l.id);
                        const cleanAnomalies = (l.gpsAnomalies || []).filter(a => a !== 'ERR-08');
                        const nowTs = Timestamp.now();
                        l.gpsAnomalies = cleanAnomalies;
                        l.isSuspiciousGPS = cleanAnomalies.length > 0;
                        delete l.timeTamperingDetails;
                        l.updatedAt = nowTs;
                        upsertVaultRecord('attendance', l.id, l).catch(() => {});
                        setDoc(docRef, {
                            gpsAnomalies: cleanAnomalies,
                            isSuspiciousGPS: cleanAnomalies.length > 0,
                            timeTamperingDetails: deleteField(),
                            updatedAt: nowTs
                        }, { merge: true }).catch(() => {});
                    } catch { /* ignore */ }
                }
            });

            setAllLogs(updatedLogs);
            setLoading(false);
            setIsSyncingFull(Boolean(syncMeta?.syncing));

            // Auto-descubrimiento instantáneo si entró la marcación de un empleado recién registrado
            ensureEmployeesForLogs(updatedLogs).then((freshEmpMap) => {
                if (freshEmpMap) setEmployeesMap({ ...freshEmpMap });
            }).catch(() => {});
        }, rangeCfg.days, periodOffset, (subErr) => {
            if (subErr?.code === 'permission-denied') {
                setRealtimeError('Tu sesión administrativa perdió permisos (por expiración o cambio de usuario en otra pestaña). Presiona "Volver" e ingresa tu clave administrativa para reanudar En Vivo.');
            } else {
                setRealtimeError('Conexión intermitente con Firestore en tiempo real. Puedes usar "Refrescar página" si faltan registros recientes.');
            }
        });

        // Timeout de seguridad adaptativo: corto offline; amplio online para no apagar el skeleton antes de tiempo
        const safetyMs = (typeof navigator !== 'undefined' && navigator.onLine === false) ? 2500 : 25000;
        const timer = setTimeout(() => {
            setLoading(false);
            setIsSyncingFull(false);
        }, safetyMs);

        // Limpieza al desmontar o cambiar de rango
        return () => {
            unsubscribe();
            clearTimeout(timer);
        };
    }, [hasDatosAccess, navigate, selectedRange, periodOffset, refreshNonce]);

    // 🌐 Auto-resolución en segundo plano de direcciones pendientes con coordenadas GPS
    useEffect(() => {
        if (!allLogs || allLogs.length === 0 || !navigator.onLine) return;

        // Detectar registros con coordenadas válidas pero dirección pendiente o inválida
        const pendingItems = allLogs.filter(log => {
            if (!log || !log.id || resolvingAddressesRef.current.has(log.id)) return false;

            const lat = typeof log.latitud === 'number' ? log.latitud : (typeof log.latitude === 'number' ? log.latitude : parseFloat(log.latitud || log.latitude || 0));
            const lng = typeof log.longitud === 'number' ? log.longitud : (typeof log.longitude === 'number' ? log.longitude : parseFloat(log.longitud || log.longitude || 0));
            const hasCoords = !isNaN(lat) && !isNaN(lng) && (lat !== 0 || lng !== 0);
            if (!hasCoords) return false;

            const currentAddr = log.localidad || log.ubicacion || '';
            return isPendingAddress(currentAddr);
        }).slice(0, 10);

        if (pendingItems.length === 0 || isResolvingQueueRef.current) return;

        let isCancelled = false;

        const processQueue = async () => {
            isResolvingQueueRef.current = true;

            for (const item of pendingItems) {
                if (isCancelled || !navigator.onLine) break;

                resolvingAddressesRef.current.add(item.id);

                const lat = typeof item.latitud === 'number' ? item.latitud : (typeof item.latitude === 'number' ? item.latitude : parseFloat(item.latitud || item.latitude || 0));
                const lng = typeof item.longitud === 'number' ? item.longitud : (typeof item.longitude === 'number' ? item.longitude : parseFloat(item.longitud || item.longitude || 0));

                try {
                    const resolvedAddress = await fetchLocationName(lat, lng);
                    if (resolvedAddress && !isPendingAddress(resolvedAddress)) {
                        const nowTs = Timestamp.now();
                        const updateData = {
                            localidad: resolvedAddress,
                            usuario: item.usuario,
                            updatedAt: nowTs
                        };
                        const docRef = doc(db, 'attendance', item.id);
                        await setDoc(docRef, { ...updateData, updatedAt: serverTimestamp() }, { merge: true });
                        await upsertVaultRecord('attendance', item.id, { ...item, ...updateData });

                        // Si es modo visita, sincronizar también en 'visitas' sin pisar su 'tipo' ('Llegada Cliente'/'Salida Cliente')
                        if (item.tipo === 'En Cliente' || item.tipo === 'En Tránsito' || item.mode === 'visita') {
                            try {
                                await setDoc(doc(db, 'visitas', item.id), { ...updateData, updatedAt: serverTimestamp() }, { merge: true });
                                await upsertVaultRecord('visitas', item.id, updateData);
                            } catch { /* ignore */ }
                        }

                        setAllLogs(prev => prev.map(row => row.id === item.id ? { ...row, localidad: resolvedAddress, updatedAt: nowTs } : row));

                        console.log(`📍 [Visor En Vivo] Dirección resuelta y guardada en Firestore (${item.id}):`, resolvedAddress);
                    }
                } catch (err) {
                    console.warn(`⚠️ [Visor En Vivo] No se pudo resolver dirección para ${item.id}:`, err);
                }

                // Pausa cortés entre peticiones para respetar cuotas de mapas
                await new Promise(res => setTimeout(res, 800));
            }

            isResolvingQueueRef.current = false;
        };

        processQueue();

        return () => {
            isCancelled = true;
        };
    }, [allLogs]);

    // 🛡️ Auto-vinculación y rescate en segundo plano de fotos que subieron a Storage sin fila o sin fotoURL en En Vivo
    useEffect(() => {
        if (loading || isSyncingFull || !allLogs || allLogs.length === 0 || !navigator.onLine) return;

        let cancelled = false;
        const timer = setTimeout(() => {
            if (cancelled) return;
            const cfg = RANGE_OPTIONS.find(r => r.key === selectedRange) || RANGE_OPTIONS[0];
            const now = new Date();
            const end = new Date(now);
            end.setDate(end.getDate() - (periodOffset * cfg.days));
            end.setHours(23, 59, 59, 999);
            const start = new Date(now);
            start.setDate(start.getDate() - ((periodOffset + 1) * cfg.days));
            start.setHours(0, 0, 0, 0);

            reconcileStoragePhotosForLiveLogs(allLogs, {
                windowStartMs: start.getTime(),
                windowEndMs: end.getTime(),
                employeesMap,
                forceRefresh: false
            }).then(({ updatedCount, recoveredLogs }) => {
                if (cancelled || updatedCount === 0) return;
                const minMs = start.getTime();
                const maxMs = end.getTime();
                const inRangeRecovered = (recoveredLogs || []).filter(item => {
                    const t = item?._computedTime || getLogTime(item);
                    return t >= minMs && t <= maxMs;
                });
                if (inRangeRecovered.length === 0) return;
                setAllLogs(prev => {
                    const merged = [...prev, ...inRangeRecovered];
                    const dedup = new Map();
                    merged.forEach(item => { if (item?.id) dedup.set(item.id, { ...item }); });
                    return Array.from(dedup.values()).sort((a, b) => getLogTime(b) - getLogTime(a));
                });
            }).catch(() => {});
        }, 600);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [allLogs, loading, isSyncingFull, selectedRange, periodOffset, employeesMap]);

    // Fecha de hoy en Colombia (DD/MM/YYYY) dinámica para sesiones abiertas >8h o cruce de medianoche
    const getTodayColombiaDMY = () => {
        try {
            return new Intl.DateTimeFormat('es-CO', {
                timeZone: 'America/Bogota',
                day: '2-digit',
                month: '2-digit',
                year: 'numeric'
            }).format(new Date());
        } catch {
            const d = new Date();
            return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
        }
    };
    const [todayColombia, setTodayColombia] = useState(() => getTodayColombiaDMY());
    useEffect(() => {
        const checkDayChange = () => {
            const nextToday = getTodayColombiaDMY();
            setTodayColombia(prev => {
                if (prev !== nextToday) {
                    if (periodOffset === 0) setRefreshNonce(n => n + 1);
                    return nextToday;
                }
                return prev;
            });
        };
        const timer = setInterval(checkDayChange, 60000);
        const onVis = () => { if (!document.hidden) checkDayChange(); };
        document.addEventListener('visibilitychange', onVis);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVis);
        };
    }, [periodOffset]);

    // Identificar quiénes están actualmente en turno hoy (incluyendo personal en ruta y turnos nocturnos activos < 20h)
    const activeShiftData = React.useMemo(() => {
        const userLatestMap = new Map();
        const nowMs = Date.now();
        const MAX_ACTIVE_SHIFT_MS = 20 * 60 * 60 * 1000; // 20 horas para cubrir turnos nocturnos que iniciaron antes de medianoche

        const normalizeDateStr = (str) => {
            if (!str || typeof str !== 'string') return '';
            const parts = str.trim().split(/[/-]/);
            if (parts.length !== 3) return str.trim();
            if (parts[0].length === 4) {
                return `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[0]}`;
            }
            return `${parts[0].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[2]}`;
        };

        const normalizedToday = normalizeDateStr(todayColombia);
        let colFmt = null;
        try {
            colFmt = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric' });
        } catch { /* Intl no disponible */ }

        for (const log of allLogs) {
            if (!log || !log.usuario) continue;

            const time = getLogTime(log);
            let isRecentOrToday = false;

            if (log.fecha && normalizeDateStr(log.fecha) === normalizedToday) {
                isRecentOrToday = true;
            } else if (time > 0) {
                if (nowMs - time <= MAX_ACTIVE_SHIFT_MS && time <= nowMs + 3600000) {
                    isRecentOrToday = true;
                } else {
                    try {
                        const logDateStr = colFmt ? colFmt.format(new Date(time)) : '';
                        if (normalizeDateStr(logDateStr) === normalizedToday) isRecentOrToday = true;
                    } catch { /* ignorar fecha inválida */ }
                }
            }

            if (!isRecentOrToday) continue;

            const userKey = log.usuario.toLowerCase().trim();
            const current = userLatestMap.get(userKey);
            if (!current || time > current.time) {
                userLatestMap.set(userKey, { time, log });
            }
        }

        const activeUserEmails = new Set();
        const activeLogIds = new Set();
        const ACTIVE_TYPES = new Set([
            'entrada',
            'en cliente',
            'en tránsito',
            'en transito',
            'llegada cliente',
            'salida cliente'
        ]);

        for (const [userKey, { time, log }] of userLatestMap.entries()) {
            const isAuto = log.isAutoExit || (log.observacion && typeof log.observacion === 'string' && log.observacion.toLowerCase().includes('auto-cerrada'));
            const tipoNorm = (log.tipo || '').trim().toLowerCase();
            const isWithinShiftWindow = time === 0 || (nowMs - time <= MAX_ACTIVE_SHIFT_MS);
            if (ACTIVE_TYPES.has(tipoNorm) && !isAuto && isWithinShiftWindow) {
                activeUserEmails.add(userKey);
                activeLogIds.add(log.id);
            }
        }

        return {
            count: activeUserEmails.size,
            activeUserEmails,
            activeLogIds
        };
    }, [allLogs, todayColombia]);

    // Mapa indexado por usuario normalizado de Entradas para evaluar almuerzo incluso en turnos nocturnos (< 20h)
    const entriesByUserMap = React.useMemo(() => {
        const map = new Map();
        for (const ent of allLogs) {
            if (ent && ent.tipo === 'Entrada' && ent.usuario) {
                const key = ent.usuario.trim().toLowerCase();
                let arr = map.get(key);
                if (!arr) {
                    arr = [];
                    map.set(key, arr);
                }
                arr.push(ent);
            }
        }
        return map;
    }, [allLogs]);

    const latestPhotoTimeByUserMap = React.useMemo(() => {
        const map = new Map();
        for (const item of allLogs) {
            if (item && item.fotoURL && item.usuario) {
                const userKey = item.usuario.trim().toLowerCase();
                const t = getLogTime(item);
                const prev = map.get(userKey) || 0;
                if (t > prev) map.set(userKey, t);
            }
        }
        return map;
    }, [allLogs]);

    // Actualizar registros visibles según allLogs, filtro de búsqueda global y personal en turno
    useEffect(() => {
        if (allLogs.length === 0) {
            setLogs([]);
            return;
        }

        let filteredLogs = allLogs;

        // 🟢 Filtro rápido: Mostrar exclusivamente al personal que está actualmente en turno hoy
        if (filterOnlyActive) {
            filteredLogs = filteredLogs.filter(log => activeShiftData.activeLogIds.has(log.id));
        }

        // 🔍 BÚSQUEDA GLOBAL: Busca en todo el período seleccionado, no en una sola subpágina
        if (searchTerm.trim() !== '') {
            const lowerSearch = searchTerm.toLowerCase().trim();
            filteredLogs = filteredLogs.filter(log => {
                const emp = employeesMap[(log.usuario || '').trim().toLowerCase()] || { firstName: '', lastName: '' };
                const fullName = `${emp.firstName || ''} ${emp.lastName || ''}`.toLowerCase();
                const email = (log.usuario || '').toLowerCase();
                return fullName.includes(lowerSearch) || email.includes(lowerSearch);
            });
        }

        // Ordenamiento descendente garantizado (más reciente primero)
        filteredLogs = [...filteredLogs].sort((a, b) => {
            const timeA = getLogTime(a);
            const timeB = getLogTime(b);
            if (timeA === timeB) return 0;
            return timeB - timeA;
        });

        // Mostrar todas las marcaciones completas del período seleccionado
        setLogs(filteredLogs);
    }, [allLogs, searchTerm, filterOnlyActive, activeShiftData, employeesMap]);

    const handleManualEntry = async (e) => {
        e.preventDefault();
        if (!mUser || !mType || !mDate) {
            alert('Por favor completa todos los campos.');
            return;
        }

        const emailNormalized = mUser.toLowerCase().trim();
        if (!employeesMap[emailNormalized]) {
            setMUserError('Usuario inexistente');
            alert(`⚠️ El usuario "${mUser}" no existe en el sistema. Asegúrese de escribir el correo correctamente o verifique que esté creado en la sección de Empleados.`);
            return;
        } else {
            setMUserError('');
        }

        const [y, m, d] = mDate.split('-');
        const dateStr = `${parseInt(d)}/${parseInt(m)}/${y}`;
        // Convertir de 12h a 24h para guardar
        let h24 = parseInt(mHour, 10);
        if (mAmPm === 'AM' && h24 === 12) h24 = 0;
        if (mAmPm === 'PM' && h24 !== 12) h24 += 12;
        const timeStr = `${String(h24).padStart(2, '0')}:${mMinute}:00`;

        // ⛔ Validación estricta: No permitir registros en fechas u horas futuras
        // Calculamos los milisegundos en la zona horaria oficial (America/Bogota, UTC-5)
        const pad = (n) => String(n).padStart(2, '0');
        const recordIso = `${y}-${pad(m)}-${pad(d)}T${pad(h24)}:${pad(mMinute)}:00-05:00`;
        const recordMs = new Date(recordIso).getTime();
        const currentMs = Date.now();

        // Tolerancia de 60 segundos por variaciones menores entre el reloj y la selección
        if (!isNaN(recordMs) && recordMs > currentMs + 60000) {
            alert('⛔ Operación no permitida: Solo se pueden hacer entradas manuales de datos hacia el pasado o hasta la hora actual.');
            return;
        }

        const userNorm = mUser.toLowerCase().trim();
        const safeEmail = userNorm.replace(/[@.]/g, '-');
        const safeFecha = dateStr.replace(/\//g, '-');
        const safeHora = timeStr.replace(/:/g, '-').replace(/\s/g, '');
        let deterministicDocId = `${safeEmail}_${safeFecha}_${safeHora}`;
        const paddedDateStr = `${pad(d)}/${pad(m)}/${y}`;
        const dateVariants = dateStr === paddedDateStr ? [dateStr] : [dateStr, paddedDateStr];

        try {
            setMSaving(true);
            let inheritedManualFields = {};
            
            // Para Entrada/Salida normales, validamos de forma inteligente para permitir múltiples turnos por día
            if (mType === 'Entrada' || mType === 'Salida') {
                const daySnaps = await Promise.all(
                    dateVariants.map((fv) =>
                        getDocs(query(
                            collection(db, "attendance"),
                            where("usuario", "==", userNorm),
                            where("fecha", "==", fv)
                        ))
                    )
                );
                const seenIds = new Set();
                const existingDocs = [];
                daySnaps.forEach((snap) => {
                    snap.docs.forEach((dSnap) => {
                        if (!seenIds.has(dSnap.id)) {
                            seenIds.add(dSnap.id);
                            existingDocs.push(dSnap);
                        }
                    });
                });

                // Evitar sobrescribir un registro existente con distinto tipo o que fue editado con lápiz desde esta misma hora original
                const colSnap = await getDoc(doc(db, "attendance", deterministicDocId));
                if (colSnap.exists()) {
                    const colData = colSnap.data();
                    if (colData.tipo !== mType || colData.hora !== timeStr) {
                        deterministicDocId = `${deterministicDocId}_m_${mType.toLowerCase().replace(/\s+/g, '')}`;
                    }
                }

                if (existingDocs.length > 0) {
                    const existingLogs = existingDocs.map(dSnap => ({ id: dSnap.id, ...dSnap.data() }));
                    
                    // 1. Verificar coincidencia exacta de tipo e ID/Hora
                    const exactMatch = existingLogs.find(log => log.tipo === mType && log.hora === timeStr);
                    if (exactMatch) {
                        if (!window.confirm(`Ya existe una ${mType} registrada exactamente a las ${mHour}:${mMinute} ${mAmPm} para este día. ¿Desea sobreescribirla con los nuevos datos?`)) {
                            setMSaving(false);
                            return;
                        }
                    } else {
                        // 1b. Si ya existe otra Entrada/Salida MANUAL en la misma fecha a otra hora,
                        // ofrecer reemplazarla para no dejar dos salidas manuales duplicadas truncando las horas.
                        const prevManualSameType = existingLogs.find(
                            log => log.tipo === mType && (log.localidad || '') === 'ENTRADA MANUAL DE DATOS'
                        );
                        let replacedPrevManual = false;
                        if (prevManualSameType) {
                            const shouldReplace = window.confirm(
                                `Ya existe una ${mType} manual registrada para este empleado el ${dateStr} a las ${prevManualSameType.hora}.\n\n` +
                                `¿Desea REEMPLAZAR esa ${mType} manual anterior por la nueva hora (${timeStr})?\n` +
                                `(Aceptar = Reemplazar la manual anterior | Cancelar = Evaluar como turno adicional)`
                            );
                            if (shouldReplace) {
                                if (prevManualSameType.comentarioAdmin) {
                                    inheritedManualFields.comentarioAdmin = prevManualSameType.comentarioAdmin;
                                }
                                if (prevManualSameType.applyLunch !== undefined) {
                                    inheritedManualFields.applyLunch = prevManualSameType.applyLunch;
                                }
                                await deleteAttendanceLog(prevManualSameType.id);
                                setAllLogs(prev => prev.filter(l => l.id !== prevManualSameType.id));
                                setLogs(prev => prev.filter(l => l.id !== prevManualSameType.id));
                                replacedPrevManual = true;
                            }
                        }

                        if (!replacedPrevManual) {
                            // 2. Verificar solapamiento con turnos existentes del mismo día
                            const timeToMinutes = (tStr) => {
                                if (!tStr) return 0;
                                const raw = String(tStr).trim();
                                const isPM = /p\.?\s*m\.?|pm/i.test(raw);
                                const isAM = /a\.?\s*m\.?|am/i.test(raw);
                                const clean = raw.replace(/[^0-9:]/g, '');
                                const parts = clean.split(':');
                                if (parts.length < 2) return 0;
                                let h = parseInt(parts[0], 10);
                                const m = parseInt(parts[1], 10);
                                if (isNaN(h) || isNaN(m)) return 0;
                                if (isPM && h < 12) h += 12;
                                else if (isAM && h === 12) h = 0;
                                return h * 60 + m;
                            };
                            const newTimeMins = timeToMinutes(timeStr);

                            // Ordenamos cronológicamente
                            existingLogs.sort((a, b) => timeToMinutes(a.hora) - timeToMinutes(b.hora));

                            // Reconstruimos los turnos emparejados del día
                            const existingShifts = [];
                            let currentEntry = null;
                            existingLogs.forEach(log => {
                                if (log.tipo === 'Entrada') {
                                    if (currentEntry) {
                                        existingShifts.push({ entry: currentEntry, exit: null });
                                    }
                                    currentEntry = log;
                                } else if (log.tipo === 'Salida') {
                                    if (currentEntry) {
                                        existingShifts.push({ entry: currentEntry, exit: log });
                                        currentEntry = null;
                                    } else {
                                        existingShifts.push({ entry: null, exit: log });
                                    }
                                }
                            });
                            if (currentEntry) {
                                existingShifts.push({ entry: currentEntry, exit: null });
                            }

                            // Buscar solapamientos
                            let overlapShift = null;
                            for (const shift of existingShifts) {
                                if (shift.entry && shift.exit) {
                                    const entryMins = timeToMinutes(shift.entry.hora);
                                    const exitMins = timeToMinutes(shift.exit.hora);
                                    if (newTimeMins > entryMins && newTimeMins < exitMins) {
                                        overlapShift = shift;
                                        break;
                                    }
                                }
                            }

                            if (overlapShift) {
                                const entryLabel = overlapShift.entry.hora;
                                const exitLabel = overlapShift.exit.hora;
                                if (!window.confirm(`⚠️ Advertencia de Solapamiento:\nLa hora seleccionada (${mHour}:${mMinute} ${mAmPm}) se encuentra dentro de un turno de trabajo ya registrado para este empleado en esta fecha (${entryLabel} a ${exitLabel}).\n\n¿Desea registrar esta ${mType} de todas formas?`)) {
                                    setMSaving(false);
                                    return;
                                }
                            }

                            // Verificar si se está registrando una Entrada/Salida adicional a otra hora en la misma fecha
                            const sameTypeLogs = existingLogs.filter(log => log.tipo === mType);
                            if (sameTypeLogs.length > 0) {
                                if (!window.confirm(`ℹ️ Registro de Turno Adicional:\nYa existe una ${mType} registrada en esta fecha a otra hora. Al adicionar esta nueva ${mType}, el sistema creará un turno de trabajo adicional para el empleado en este día.\n\n¿Desea continuar?`)) {
                                    setMSaving(false);
                                    return;
                                }
                            }
                        }
                    }
                }
            } else {
                // Para visitas, solo verificamos si ya existe EXACTAMENTE a la misma hora para no duplicar por error
                const docRef = doc(db, "attendance", deterministicDocId);
                const docSnap = await getDoc(docRef);
                if (docSnap.exists()) {
                    if (!window.confirm('Ya existe un registro de visita EXACTAMENTE a esta misma hora. ¿Desea sobreescribirlo?')) {
                        setMSaving(false);
                        return;
                    }
                }
            }

            // Timestamp exacto en Colombia (UTC-5) independiente de la zona horaria del navegador
            const timestampDate = new Date(recordIso);

            // Resolver nombre del empleado desde el mapa para que los motores de reporte lo incluyan
            const empData = employeesMap[mUser.toLowerCase().trim()] || {};
            const nombreCompleto = `${empData.nombre || empData.firstName || ''} ${empData.apellido || empData.lastName || ''}`.trim();

            const docData = {
                ...inheritedManualFields,
                usuario: mUser.toLowerCase().trim(),
                nombre: nombreCompleto || mUser.toLowerCase().trim(),
                tipo: mType,
                fecha: dateStr,
                hora: timeStr,
                localidad: "ENTRADA MANUAL DE DATOS",
                observacion: mReason || "Añadido manualmente",
                timestamp: timestampDate,
                updatedAt: serverTimestamp()
            };
            await setDoc(doc(db, "attendance", deterministicDocId), docData, { merge: true });
            const localVaultDoc = { ...docData, updatedAt: Timestamp.now() };
            await upsertVaultRecord("attendance", deterministicDocId, localVaultDoc);
            await notifyVaultMutationInCloud("attendance", deterministicDocId, "manual_entry");

            // Si es modo visita, crear el registro espejo en 'visitas'
            if (mType === 'En Cliente' || mType === 'En Tránsito') {
                const visitaDocData = {
                    ...docData,
                    tipo: mType === 'En Cliente' ? 'Llegada Cliente' : 'Salida Cliente',
                    mode: 'visita',
                    observacion: mReason || "Añadido manualmente",
                };
                await setDoc(doc(db, "visitas", deterministicDocId), visitaDocData, { merge: true });
                await upsertVaultRecord("visitas", deterministicDocId, { ...visitaDocData, updatedAt: Timestamp.now() });
                await notifyVaultMutationInCloud("visitas", deterministicDocId, "manual_entry");
            }

            alert('✅ Registro adicionado correctamente.');
            setMUser(''); setMUserError(''); setMDate(''); setMReason('');
            const h = new Date().getHours();
            setMHour(String(h % 12 || 12).padStart(2, '0'));
            setMMinute(String(new Date().getMinutes()).padStart(2, '0'));
            setMAmPm(h < 12 ? 'AM' : 'PM');
        } catch (error) {
            console.error(error);
            alert('Error al guardar el registro manual.');
        } finally {
            setMSaving(false);
        }
    };

    const confirmDelete = async (id) => {
        if (!window.confirm('¿Eliminar este registro permanentemente?')) return;
        setDeletingId(id);
        setShowDeleteModal(true);
    };

    const executeDelete = async (id) => {
        try {
            await deleteAttendanceLog(id);
            setAllLogs(prev => prev.filter(log => log.id !== id));
            setLogs(prev => prev.filter(log => log.id !== id));
        } catch (error) {
            console.error(error);
            alert('No se pudo borrar el registro.');
        } finally {
            setDeletingId(null);
        }
    };

    const confirmToggleLunch = (id, currentVal) => {
        setLunchToggleId(id);
        setLunchToggleValue(currentVal);
        setShowDeleteModal(true);
    };

    const executeToggleLunch = async (id, currentVal) => {
        try {
            const docRef = doc(db, "attendance", id);
            const newVal = !currentVal;

            // Guardar el valor booleano explícito (true o false).
            // Cuando el administrador interactúa con el botón en En Vivo, su decisión manual
            // prevalece de forma definitiva sobre cualquier cálculo automático o modo de sistema:
            //   - true  → Descuenta almuerzo sí o sí en Informes y Motores de Tiempo.
            //   - false → NO descuenta almuerzo sí o sí en Informes y Motores de Tiempo.
            const nowTs = Timestamp.now();
            await setDoc(docRef, { applyLunch: newVal, updatedAt: serverTimestamp() }, { merge: true });
            await upsertVaultRecord("attendance", id, { applyLunch: newVal, updatedAt: nowTs });
            await notifyVaultMutationInCloud("attendance", id, "toggle_lunch");

            // Actualizar estado local inmediatamente para que la UI refleje el cambio al instante
            setAllLogs(prev => prev.map(log => log.id === id ? { ...log, applyLunch: newVal } : log));
            setLogs(prev => prev.map(log => log.id === id ? { ...log, applyLunch: newVal } : log));
            console.log(`🍽️ [Almuerzo] Registro ${id} actualizado a applyLunch = ${newVal}`);
        } catch (error) {
            console.error("Error al actualizar el descuento de almuerzo:", error);
            alert("No se pudo actualizar el descuento de almuerzo.");
        } finally {
            setLunchToggleId(null);
        }
    };

    const startEditComment = (log) => {
        setCommentModalLog(log);
        setCommentModalText(log.comentarioAdmin || '');
        setOpenCommentModal(true);
    };

    const executeSaveComment = async (id, text) => {
        try {
            const docRef = doc(db, "attendance", id);
            const trimmedText = text.trim();
            const nowTs = Timestamp.now();
            if (trimmedText) {
                await setDoc(docRef, { comentarioAdmin: trimmedText, updatedAt: serverTimestamp() }, { merge: true });
                await upsertVaultRecord("attendance", id, { comentarioAdmin: trimmedText, updatedAt: nowTs });
            } else {
                await setDoc(docRef, { comentarioAdmin: deleteField(), updatedAt: serverTimestamp() }, { merge: true });
                await upsertVaultRecord("attendance", id, { comentarioAdmin: undefined, updatedAt: nowTs });
            }
            await notifyVaultMutationInCloud("attendance", id, "edit_comment");
            // Actualizar estado local inmediatamente
            const updateLogItem = (log) => {
                if (log.id !== id) return log;
                const updated = { ...log };
                if (trimmedText) {
                    updated.comentarioAdmin = trimmedText;
                } else {
                    delete updated.comentarioAdmin;
                }
                return updated;
            };
            setAllLogs(prev => prev.map(updateLogItem));
            setLogs(prev => prev.map(updateLogItem));
            // Cerrar modal automáticamente
            setOpenCommentModal(false);
            setCommentModalLog(null);
            setCommentModalText('');
            alert('✅ Observación guardada correctamente.');
        } catch (error) {
            console.error("Error al guardar comentario:", error);
            alert("No se pudo guardar la observación.");
        } finally {
            setPendingCommentSave(null);
        }
    };

    const startEditTime = (log) => {
        setEditTimeLog(log);
        let h12 = 8;
        let min = 0;
        let ampm = 'AM';

        if (log.hora) {
            const rawHora = String(log.hora).trim();
            const isPM = /p\.?\s*m\.?|pm/i.test(rawHora);
            const isAM = /a\.?\s*m\.?|am/i.test(rawHora);
            const parts = rawHora.replace(/[^0-9:]/g, '').split(':');
            if (parts.length >= 2) {
                let h24 = parseInt(parts[0], 10);
                min = parseInt(parts[1], 10);
                if (!isNaN(h24)) {
                    if (isPM && h24 < 12) h24 += 12;
                    else if (isAM && h24 === 12) h24 = 0;
                    ampm = h24 >= 12 ? 'PM' : 'AM';
                    h12 = h24 % 12 || 12;
                }
            }
        }
        setEditHour(String(h12).padStart(2, '0'));
        setEditMinute(String(min).padStart(2, '0'));
        setEditAmPm(ampm);
        setEditReason(log.motivoEdicionHora || '');
        setOpenEditTimeModal(true);
    };

    const handleConfirmEditTime = () => {
        if (!editTimeLog) return;
        let h24 = parseInt(editHour, 10);
        if (editAmPm === 'AM' && h24 === 12) h24 = 0;
        if (editAmPm === 'PM' && h24 !== 12) h24 += 12;
        const newTimeStr = `${String(h24).padStart(2, '0')}:${editMinute}:00`;

        if (newTimeStr === editTimeLog.hora) {
            alert('La nueva hora seleccionada es idéntica a la hora actual.');
            return;
        }

        setPendingEditTimeSave({
            id: editTimeLog.id,
            newTimeStr,
            reason: editReason,
            originalTime: editTimeLog.horaOriginal || editTimeLog.hora,
            log: editTimeLog
        });
        setOpenEditTimeModal(false);
        setShowDeleteModal(true);
    };

    const executeSaveEditedTime = async (payload) => {
        const { id, newTimeStr, reason, originalTime, log } = payload;
        try {
            const updatePayload = await updateAttendanceTime({
                id,
                newTime: newTimeStr,
                reason,
                adminEmail: currentUser?.email || 'admin',
                originalTime,
                log
            });

            // Actualizar estados locales inmediatamente para feedback en tiempo real
            const updateLogItem = (item) => {
                if (item.id !== id) return item;
                return {
                    ...item,
                    ...updatePayload
                };
            };

            setAllLogs(prev => prev.map(updateLogItem));
            setLogs(prev => prev.map(updateLogItem));
            setEditTimeLog(null);
            alert(`✅ Hora actualizada correctamente a las ${newTimeStr}.`);
        } catch (error) {
            console.error('Error al actualizar la hora:', error);
            alert('No se pudo actualizar la hora de marcación.');
        } finally {
            setPendingEditTimeSave(null);
        }
    };


    const rangeCfg = RANGE_OPTIONS.find(r => r.key === selectedRange) || RANGE_OPTIONS[0];

    const { windowStart, windowEnd } = (() => {
        const now = new Date();
        const end = new Date(now);
        end.setDate(end.getDate() - (periodOffset * rangeCfg.days));
        end.setHours(23, 59, 59, 999);
        const start = new Date(now);
        start.setDate(start.getDate() - ((periodOffset + 1) * rangeCfg.days));
        start.setHours(0, 0, 0, 0);
        return { windowStart: start, windowEnd: end };
    })();

    const formatDateShort = (d) => {
        if (!d || isNaN(d.getTime())) return '';
        return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    };

    const currentFilteredLogs = (() => {
        let list = allLogs;
        if (filterOnlyActive) {
            list = list.filter(log => activeShiftData.activeLogIds.has(log.id));
        }
        if (searchTerm.trim() !== '') {
            const lower = searchTerm.toLowerCase().trim();
            list = list.filter(log => {
                const emp = employeesMap[(log.usuario || '').trim().toLowerCase()] || { firstName: '', lastName: '' };
                const fullName = `${emp.firstName || ''} ${emp.lastName || ''}`.toLowerCase();
                const email = (log.usuario || '').toLowerCase();
                return fullName.includes(lower) || email.includes(lower);
            });
        }
        return list;
    })();

    const totalFilteredCount = currentFilteredLogs.length;

    return (
        <div className="min-h-screen bg-gradient-to-b from-[#3C7DA6] to-[#6FAF6B] p-6 pb-72">
            <div className="max-w-6xl mx-auto">
                {/* ── BARRA SUPERIOR DE PERÍODO MÓVIL (ENCIMA DE TODO) ── */}
                <div className="bg-white/95 backdrop-blur-md px-5 py-3 rounded-2xl shadow-lg border border-white/50 mb-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                        <div className="p-2 bg-blue-50 text-blue-600 rounded-xl">
                            <Calendar size={18} />
                        </div>
                        <div>
                            <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-bold text-gray-800 uppercase tracking-wider">
                                    Período de Consulta
                                </span>
                                <span className="text-[10px] bg-blue-100 text-blue-700 font-semibold px-2.5 py-0.5 rounded-full">
                                    {formatDateShort(windowStart)} al {formatDateShort(windowEnd)}
                                </span>
                                {periodOffset > 0 && (
                                    <span className="text-[10px] bg-amber-100 text-amber-800 font-semibold px-2 py-0.5 rounded-full">
                                        -{periodOffset * rangeCfg.days} días
                                    </span>
                                )}
                            </div>
                            <span className="text-[11px] text-gray-500 flex items-center gap-2 flex-wrap">
                                {loading ? (
                                    <span className="inline-flex items-center gap-1.5 text-blue-600 font-semibold">
                                        <span className="inline-block w-2 h-2 rounded-full bg-blue-500 animate-ping" />
                                        Cargando marcaciones recientes...
                                    </span>
                                ) : (
                                    <>
                                        <span>
                                            {totalFilteredCount} {totalFilteredCount === 1 ? 'registro cargado' : 'registros cargados'} en este rango
                                        </span>
                                        {isSyncingFull && (
                                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-semibold text-[10px]">
                                                <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                                                Sincronizando período completo...
                                            </span>
                                        )}
                                    </>
                                )}
                            </span>
                        </div>
                    </div>

                    {/* Botones de Navegación y Selección Rápida */}
                    <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap w-full sm:w-auto justify-end">
                        <div className="flex items-center gap-1 bg-gray-100/90 p-1 rounded-xl shadow-inner">
                            <button
                                onClick={handlePrevPeriod}
                                className="px-2.5 py-1 text-xs font-bold text-gray-700 hover:text-blue-700 hover:bg-white rounded-lg transition flex items-center gap-1 shadow-sm"
                                title={`Ver ${rangeCfg.label} anterior (-${rangeCfg.days} días)`}
                            >
                                <ChevronLeft size={15} /> Anterior
                            </button>
                            <button
                                onClick={handleNextPeriod}
                                disabled={periodOffset === 0}
                                className="px-2.5 py-1 text-xs font-bold text-gray-700 hover:text-blue-700 hover:bg-white rounded-lg transition flex items-center gap-1 shadow-sm disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-not-allowed"
                                title="Ver período siguiente"
                            >
                                Siguiente <ChevronRight size={15} />
                            </button>
                            {periodOffset > 0 && (
                                <button
                                    onClick={handleResetToPresent}
                                    className="px-2.5 py-1 text-[11px] font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition shadow-sm"
                                    title="Volver directamente a Hoy"
                                >
                                    Hoy
                                </button>
                            )}
                        </div>

                        <div className="flex items-center gap-1 bg-gray-100/90 p-1 rounded-xl shadow-inner">
                            {RANGE_OPTIONS.map((range) => {
                                const isActive = selectedRange === range.key;
                                return (
                                    <button
                                        key={range.key}
                                        onClick={() => handleRangeChange(range.key)}
                                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all duration-150 ${
                                            isActive
                                                ? 'bg-blue-600 text-white shadow-md shadow-blue-200 scale-100'
                                                : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60'
                                        }`}
                                    >
                                        {range.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>

                {/* ── LÍNEA ACTUAL CONSERVADA (TÍTULO, BADGE EN VIVO, BUSCADOR Y VOLVER) ── */}
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-8">
                    <h1 className="text-3xl font-bold text-gray-800 flex items-center gap-2">
                        <FileText size={30} className="text-blue-600" />
                        Visor de Asistencia
                        <div className="flex items-center gap-1.5 px-2 py-0.5 bg-red-50 text-red-600 rounded-full border border-red-100 animate-pulse ml-2">
                            <span className="relative flex h-1.5 w-1.5">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-75"></span>
                                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-red-600"></span>
                            </span>
                            <span className="text-[10px] font-bold uppercase tracking-wider">EN VIVO</span>
                        </div>
                        <span className="text-[10px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full font-mono ml-1 border border-gray-200">v{import.meta.env.VITE_APP_VERSION}</span>

                        {/* 🟢 Pastilla Interactiva: Personal Actualmente en Turno (Mismo tamaño exacto que EN VIVO y Versión) */}
                        <button
                            type="button"
                            onClick={() => {
                                if (periodOffset > 0) {
                                    setPeriodOffset(0);
                                    setFilterOnlyActive(true);
                                } else {
                                    setFilterOnlyActive(prev => !prev);
                                }
                            }}
                            title={filterOnlyActive 
                                ? "Filtro activo: mostrando solo personal en turno hoy. Clic para ver todos." 
                                : "Clic para filtrar y ver únicamente quiénes están en turno hoy."}
                            className={`ml-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold transition-all duration-150 select-none shadow-sm cursor-pointer border ${
                                filterOnlyActive
                                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-emerald-200 ring-2 ring-emerald-300'
                                    : 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100 hover:border-emerald-400 active:scale-95'
                            }`}
                        >
                            <span className="relative flex h-1.5 w-1.5">
                                <span className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${filterOnlyActive ? 'bg-white animate-ping' : 'bg-emerald-400 animate-pulse'}`}></span>
                                <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${filterOnlyActive ? 'bg-white' : 'bg-emerald-600'}`}></span>
                            </span>
                            <span className="font-bold tracking-wide">
                                {activeShiftData.count} En Turno
                            </span>
                        </button>
                    </h1>
                    
                    <div className="flex items-center gap-3 w-full md:w-auto">
                        <div className="relative flex-1 md:w-[320px]">
                            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                <Search size={18} className="text-gray-500" />
                            </div>
                            <input
                                type="text"
                                placeholder="Buscar por empleado o correo..."
                                value={searchTerm}
                                onChange={(e) => {
                                    setSearchTerm(e.target.value);
                                                                    }}
                                className="w-full pl-10 pr-10 py-2.5 bg-white border-0 text-gray-800 placeholder-gray-500 rounded-xl shadow-lg focus:outline-none focus:ring-2 focus:ring-blue-400 transition"
                            />
                            {searchTerm && (
                                <button 
                                    onClick={() => { setSearchTerm(''); }} 
                                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-700 transition"
                                >
                                    <X size={18} />
                                </button>
                            )}
                        </div>
                        <button
                            onClick={handleManualRefresh}
                            disabled={isRefreshing}
                            title="Refrescar página"
                            className="h-[44px] min-w-[92px] px-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-500 text-white flex items-center justify-center gap-1.5 rounded-xl border border-blue-500/40 shadow-lg active:scale-95 transition whitespace-nowrap"
                        >
                            <RefreshCw size={17} className={`shrink-0 ${isRefreshing ? 'animate-spin' : ''}`} />
                            <span className="flex flex-col text-left leading-[1.05] text-[10px] font-bold">
                                <span>Refrescar</span>
                                <span>página</span>
                            </span>
                        </button>
                        <button onClick={() => navigate('/login')} className="h-[44px] px-6 bg-white text-gray-800 font-bold flex items-center gap-2 rounded-xl border border-gray-100 shadow-lg hover:bg-gray-50 transition whitespace-nowrap">
                            <ArrowLeft size={20} /> Volver
                        </button>
                    </div>
                </div>

                {/* Modal de Protección para Borrado, Almuerzo, Observaciones y Edición de Hora */}
                <AdminPasswordModal
                    isOpen={showDeleteModal}
                    target="/configuracion"
                    onClose={() => {
                        setShowDeleteModal(false);
                        setDeletingId(null);
                        setLunchToggleId(null);
                        setPendingCommentSave(null);
                        setPendingEditTimeSave(null);
                    }}
                    onSuccess={() => {
                        setShowDeleteModal(false);
                        if (deletingId) {
                            executeDelete(deletingId);
                        } else if (lunchToggleId) {
                            executeToggleLunch(lunchToggleId, lunchToggleValue);
                        } else if (pendingCommentSave) {
                            executeSaveComment(pendingCommentSave.id, pendingCommentSave.text);
                        } else if (pendingEditTimeSave) {
                            executeSaveEditedTime(pendingEditTimeSave);
                        }
                    }}
                />

                {/* Modal Flotante de Edición de Comentarios */}
                {openCommentModal && commentModalLog && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
                        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden transform transition-all scale-100 border border-gray-100">
                            {/* Header */}
                            <div className="bg-gray-50 px-6 py-4 flex justify-between items-center border-b border-gray-100">
                                <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                                    <FileText className="text-blue-600" size={20} />
                                    Comentario Administrativo
                                </h3>
                                <button
                                    onClick={() => {
                                        setOpenCommentModal(false);
                                        setCommentModalLog(null);
                                        setCommentModalText('');
                                    }}
                                    className="text-gray-400 hover:text-gray-600 transition p-1 hover:bg-gray-100 rounded-full"
                                >
                                    <X size={20} />
                                </button>
                            </div>

                            {/* Body */}
                            <div className="p-6 space-y-4">
                                <p className="text-sm text-gray-500">
                                    Escriba el comentario para el registro de {commentModalLog.tipo} de{' '}
                                    <span className="font-bold text-gray-700">
                                        {employeesMap[(commentModalLog.usuario || '').trim().toLowerCase()]
                                            ? `${employeesMap[(commentModalLog.usuario || '').trim().toLowerCase()].firstName} ${employeesMap[(commentModalLog.usuario || '').trim().toLowerCase()].lastName}`
                                            : commentModalLog.usuario}
                                    </span> del día {commentModalLog.fecha} a las {commentModalLog.hora}.
                                </p>

                                <div className="space-y-2">
                                    <textarea
                                        value={commentModalText}
                                        onChange={(e) => setCommentModalText(e.target.value)}
                                        className="w-full h-32 px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition text-gray-800 resize-none font-normal"
                                        placeholder="Escriba el comentario de la empresa con respecto a este turno..."
                                        autoFocus
                                    />
                                </div>

                                <div className="flex justify-end gap-3 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setOpenCommentModal(false);
                                            setCommentModalLog(null);
                                            setCommentModalText('');
                                        }}
                                        className="px-4 py-2.5 text-gray-600 hover:bg-gray-100 rounded-xl font-medium transition"
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setPendingCommentSave({
                                                id: commentModalLog.id,
                                                text: commentModalText
                                            });
                                            setOpenCommentModal(false);
                                            setShowDeleteModal(true);
                                        }}
                                        className="px-6 py-2.5 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 active:bg-blue-800 transition shadow-lg shadow-blue-200 flex items-center gap-2"
                                    >
                                        Guardar
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Modal Flotante de Edición Manual de Hora */}
                {openEditTimeModal && editTimeLog && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
                        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden transform transition-all scale-100 border border-gray-100">
                            {/* Header */}
                            <div className="bg-gradient-to-r from-blue-50 to-indigo-50 px-6 py-4 flex justify-between items-center border-b border-gray-100">
                                <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                                    <Clock className="text-blue-600" size={20} />
                                    Editar Hora de Marcación
                                </h3>
                                <button
                                    onClick={() => {
                                        setOpenEditTimeModal(false);
                                        setEditTimeLog(null);
                                    }}
                                    className="text-gray-400 hover:text-gray-600 transition p-1 hover:bg-gray-100 rounded-full"
                                >
                                    <X size={20} />
                                </button>
                            </div>

                            {/* Body */}
                            <div className="p-6 space-y-4">
                                <div className="bg-blue-50/70 rounded-xl p-3 border border-blue-100 text-xs text-gray-700 space-y-1.5">
                                    <div className="flex justify-between items-center">
                                        <span className="font-semibold text-gray-500">Empleado:</span>
                                        <span className="font-bold text-gray-800">
                                            {employeesMap[(editTimeLog.usuario || '').trim().toLowerCase()]
                                                ? `${employeesMap[(editTimeLog.usuario || '').trim().toLowerCase()].firstName} ${employeesMap[(editTimeLog.usuario || '').trim().toLowerCase()].lastName}`
                                                : editTimeLog.usuario}
                                        </span>
                                    </div>
                                    <div className="flex justify-between items-center pt-1 border-t border-blue-100/60">
                                        <span><strong className="text-gray-500">Evento:</strong> {editTimeLog.tipo}</span>
                                        <span><strong className="text-gray-500">Fecha:</strong> {editTimeLog.fecha}</span>
                                    </div>
                                    <div className="flex justify-between items-center">
                                        <span><strong className="text-gray-500">Hora registrada:</strong> <span className="font-mono font-bold text-gray-800">{editTimeLog.hora}</span></span>
                                        {editTimeLog.horaOriginal && (
                                            <span className="text-[11px] text-amber-700 font-semibold bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                                                Original: {editTimeLog.horaOriginal}
                                            </span>
                                        )}
                                    </div>
                                </div>

                                {/* Selector de Nueva Hora */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-700 uppercase tracking-wide mb-1.5">
                                        Nueva Hora de Marcación
                                    </label>
                                    <div className="flex items-center gap-1.5 h-[44px]">
                                        <select
                                            value={editHour}
                                            onChange={e => setEditHour(e.target.value)}
                                            className="w-16 h-full px-1 border border-gray-300 rounded-xl text-sm bg-white text-center font-bold text-gray-800 focus:ring-2 focus:ring-blue-400 focus:outline-none"
                                        >
                                            {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map(h => (
                                                <option key={h} value={h}>{h}</option>
                                            ))}
                                        </select>
                                        <span className="font-bold text-gray-400 text-lg select-none">:</span>
                                        <select
                                            value={editMinute}
                                            onChange={e => setEditMinute(e.target.value)}
                                            className="w-16 h-full px-1 border border-gray-300 rounded-xl text-sm bg-white text-center font-bold text-gray-800 focus:ring-2 focus:ring-blue-400 focus:outline-none"
                                        >
                                            {Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0')).map(m => (
                                                <option key={m} value={m}>{m}</option>
                                            ))}
                                        </select>
                                        <select
                                            value={editAmPm}
                                            onChange={e => setEditAmPm(e.target.value)}
                                            className="w-20 h-full px-2 border border-gray-300 rounded-xl text-sm bg-white font-bold text-blue-600 text-center focus:ring-2 focus:ring-blue-400 focus:outline-none"
                                        >
                                            <option value="AM">AM</option>
                                            <option value="PM">PM</option>
                                        </select>
                                    </div>
                                    <p className="text-[11px] text-gray-400 mt-1">
                                        Modifica exclusivamente la hora de este evento para cálculos de jornada y nómina.
                                    </p>
                                </div>

                                {/* Motivo Opcional */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-700 uppercase tracking-wide mb-1.5">
                                        Motivo del ajuste (opcional)
                                    </label>
                                    <input
                                        type="text"
                                        placeholder="ej: Ajuste a horario contractual / Marcación anticipada"
                                        value={editReason}
                                        onChange={e => setEditReason(e.target.value)}
                                        className="w-full h-[42px] px-3 border border-gray-300 rounded-xl text-sm focus:ring-2 focus:ring-blue-400 focus:outline-none text-gray-800"
                                    />
                                </div>

                                {/* Footer Botones */}
                                <div className="flex justify-end gap-3 pt-3 border-t border-gray-100">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setOpenEditTimeModal(false);
                                            setEditTimeLog(null);
                                        }}
                                        className="px-4 py-2.5 text-gray-600 hover:bg-gray-100 rounded-xl font-medium transition text-sm"
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleConfirmEditTime}
                                        className="px-6 py-2.5 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 active:scale-95 transition shadow-lg shadow-blue-200 flex items-center gap-2 text-sm"
                                    >
                                        Guardar Cambio
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {realtimeError && (
                    <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl flex items-center justify-between gap-3 text-sm font-semibold shadow-sm">
                        <span>⚠️ {realtimeError}</span>
                        <button
                            type="button"
                            onClick={() => navigate('/login')}
                            className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg whitespace-nowrap"
                        >
                            Reautenticar
                        </button>
                    </div>
                )}

                {/* Tabla */}
                <div className="bg-white rounded-xl shadow-2xl overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left">
                            <thead className="bg-gray-100 border-b">
                                <tr>
                                    <th className="p-4 font-semibold text-gray-600">Empleado</th>
                                    <th className="p-4 font-semibold text-gray-600">Usuario</th>
                                    <th className="p-4 font-semibold text-gray-600">Tipo</th>
                                    <th className="p-4 font-semibold text-gray-600">Fecha</th>
                                    <th className="p-4 font-semibold text-gray-600">Hora</th>
                                    <th className="p-4 font-semibold text-gray-600">Localidad</th>
                                    <th className="py-4 px-1 text-center font-semibold text-gray-600 w-14">Foto</th>
                                    <th className="py-4 px-1 text-center font-semibold text-gray-600 w-14">Borrar</th>
                                    <th className="py-4 px-1 text-center font-semibold text-gray-600 w-20">Almuerzo</th>
                                    <th className="py-4 px-1 text-center font-semibold text-gray-600 w-24">Comentario</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y">
                                {loading ? (
                                    <>
                                        <tr>
                                            <td colSpan="10" className="px-4 py-3 bg-blue-50/70 border-b border-blue-100 text-center text-xs font-semibold text-blue-700">
                                                <span className="inline-flex items-center gap-2">
                                                    <span className="inline-block w-2 h-2 rounded-full bg-blue-600 animate-ping" />
                                                    Cargando marcaciones recientes desde la nube...
                                                </span>
                                            </td>
                                        </tr>
                                        {[0, 1, 2, 3, 4, 5].map((idx) => (
                                            <tr key={`skeleton-${idx}`} className="animate-pulse">
                                                <td className="p-4"><div className="h-3.5 w-32 bg-gray-200 rounded" /></td>
                                                <td className="p-4"><div className="h-3.5 w-40 bg-gray-100 rounded" /></td>
                                                <td className="p-4"><div className="h-5 w-16 bg-gray-200 rounded" /></td>
                                                <td className="p-4"><div className="h-3.5 w-20 bg-gray-100 rounded" /></td>
                                                <td className="p-4"><div className="h-3.5 w-16 bg-gray-200 rounded" /></td>
                                                <td className="p-4"><div className="h-3.5 w-36 bg-gray-100 rounded" /></td>
                                                <td className="py-4 px-1"><div className="h-6 w-6 mx-auto bg-gray-200 rounded-lg" /></td>
                                                <td className="py-4 px-1"><div className="h-6 w-6 mx-auto bg-gray-100 rounded-lg" /></td>
                                                <td className="py-4 px-1"><div className="h-5 w-5 mx-auto bg-gray-100 rounded" /></td>
                                                <td className="py-4 px-1"><div className="h-5 w-5 mx-auto bg-gray-100 rounded" /></td>
                                            </tr>
                                        ))}
                                    </>
                                ) : logs.length === 0 ? (
                                    <tr>
                                        <td colSpan="10" className="p-10 text-center text-sm text-gray-400">
                                            No hay registros en este período o para la búsqueda aplicada.
                                        </td>
                                    </tr>
                                ) : logs.slice(0, visibleLimit).map((log) => {
                                    const emp = employeesMap[(log.usuario || '').trim().toLowerCase()] || { firstName: '-', lastName: '' };
                                    const isAuto = log.isAutoExit || (log.observacion && typeof log.observacion === 'string' && log.observacion.toLowerCase().includes('auto-cerrada')) || (log.localidad && typeof log.localidad === 'string' && log.localidad.includes('(Auto-cierre)'));
                                    const isEdited = log.isHoraEditada || !!log.horaOriginal;
                                    return (
                                        <tr key={log.id} className="hover:bg-gray-50 transition text-sm">
                                            <td className="p-4 font-bold">{emp.firstName} {emp.lastName}</td>
                                            <td className="p-4 text-gray-500">{log.usuario}</td>
                                            <td className="p-4">
                                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                                    log.tipo === 'Entrada' ? 'bg-green-100 text-green-700' : 
                                                    (log.tipo === 'En Cliente' || log.tipo === 'En Tránsito') ? 'bg-blue-100 text-blue-700 border border-blue-200' :
                                                    'bg-red-100 text-red-700'
                                                }`}>
                                                    {log.tipo === 'En Cliente' ? 'ENTRADA A CLIENTE' : log.tipo === 'En Tránsito' ? 'SALIDA DE CLIENTE' : log.tipo}
                                                </span>
                                                {isAuto && (
                                                    <span className="block text-[9px] text-amber-600 font-semibold tracking-wide mt-0.5">
                                                        Auto-cierre fin de turno
                                                    </span>
                                                )}
                                                {isEdited && (
                                                    <span 
                                                        className="block text-[9px] text-amber-600 font-semibold tracking-wide mt-0.5"
                                                        title={`Hora original: ${log.horaOriginal || '-'}${log.horaEditadaBy ? ` (por ${log.horaEditadaBy})` : ''}`}
                                                    >
                                                        Hora editada manualmente
                                                    </span>
                                                )}
                                            </td>
                                            <td className="p-4">{log.fecha}</td>
                                            <td className="p-4">
                                                <div className="flex items-center gap-1.5">
                                                    <span className={`font-mono text-sm ${isEdited ? 'text-amber-900 font-bold' : 'text-gray-800'}`}>
                                                        {log.hora}
                                                    </span>
                                                    <button
                                                        onClick={() => startEditTime(log)}
                                                        className="p-1 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition active:scale-90"
                                                        title={isEdited
                                                            ? `Hora editada (Original: ${log.horaOriginal || '-'}${log.horaEditadaBy ? ` por ${log.horaEditadaBy}` : ''}). Clic para volver a editar.`
                                                            : "Editar hora de marcación"
                                                        }
                                                    >
                                                        <Pencil size={13} />
                                                    </button>
                                                </div>
                                                {isEdited && (
                                                    <span 
                                                        className="block text-[10px] text-amber-700 font-medium cursor-help"
                                                        title={`Original: ${log.horaOriginal || '-'}${log.motivoEdicionHora ? ` | Motivo: ${log.motivoEdicionHora}` : ''}${log.horaEditadaBy ? ` | Por: ${log.horaEditadaBy}` : ''}`}
                                                    >
                                                        (Orig: {log.horaOriginal})
                                                    </span>
                                                )}
                                            </td>
                                            <td className="p-4 text-xs text-gray-500 max-w-[200px]" title={log.localidad || log.ubicacion}>
                                                {isPendingAddress(log.localidad || log.ubicacion) && (log.latitud || log.longitud || log.latitude || log.longitude) ? (
                                                    <span className="inline-flex items-center gap-1.5 text-blue-600 truncate block">
                                                        <span className="inline-block w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse"></span>
                                                        <span className="truncate">{log.localidad || log.ubicacion || 'Resolviendo dirección...'}</span>
                                                    </span>
                                                ) : (
                                                    <span className="truncate block">{log.localidad || log.ubicacion || 'Sin dirección'}</span>
                                                )}
                                            </td>
                                            {/* Columna Foto */}
                                            <td className="py-4 px-1 text-center w-14">
                                                {log.fotoURL ? (
                                                    <button 
                                                        onClick={() => setPhotoModal({ url: log.fotoURL, employeeName: `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || log.usuario, tipo: log.tipo === 'En Cliente' ? 'Entrada a Cliente' : log.tipo === 'En Tránsito' ? 'Salida de Cliente' : log.tipo, fecha: log.fecha, hora: log.hora, localidad: log.localidad || log.ubicacion || '', retried: false })} 
                                                        className="p-1.5 text-blue-500 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition"
                                                        title="Ver foto"
                                                    >
                                                        <Camera size={20} />
                                                    </button>
                                                ) : ((log.photoPending || log.syncStatus === 'en_vivo_inmediato') && !((latestPhotoTimeByUserMap.get((log.usuario || '').trim().toLowerCase()) || 0) > getLogTime(log) && getLogTime(log) > 0)) ? (
                                                    <div className="flex flex-col items-center justify-center py-0.5" title="Subiendo fotografía en segundo plano...">
                                                        <Loader2 size={16} className="animate-spin text-blue-500" />
                                                        <span className="text-[9px] text-blue-600 font-bold uppercase tracking-tight mt-0.5 leading-none">Cargando</span>
                                                    </div>
                                                ) : isAuto ? (
                                                    <span 
                                                        className="inline-block px-1.5 py-0.5 bg-amber-50 text-amber-700 text-[10px] font-bold rounded border border-amber-200 select-none cursor-help"
                                                        title="Auto-cierre por fin de turno (Sin foto)"
                                                    >
                                                        Auto
                                                    </span>
                                                ) : (
                                                    <span className="text-gray-300 text-xs">-</span>
                                                )}
                                            </td>
                                            
                                            {/* Columna Borrar */}
                                            <td className="py-4 px-1 text-center w-14">
                                                <button 
                                                    onClick={() => confirmDelete(log.id)} 
                                                    className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition"
                                                    title="Borrar registro"
                                                >
                                                    <Trash2 size={20} />
                                                </button>
                                            </td>
                                            
                                            {/* Columna Almuerzo */}
                                            <td className="py-4 px-1 text-center w-20">
                                                {log.tipo === 'Salida' ? (
                                                    (() => {
                                                        if (!systemConfig?.calc_lunch) {
                                                            // Almuerzo desactivado globalmente → no mostrar nada
                                                            return <span className="text-gray-300 text-xs">-</span>;
                                                        }

                                                        const lunchMode = systemConfig?.calc_lunchMode || 'general';

                                                        if (lunchMode === 'empresa') {
                                                            // Modo Control Empresa: solo el admin puede marcar con contraseña desde En Vivo.
                                                            const isLunchApplied = log.applyLunch === true;
                                                            return (
                                                                <button
                                                                    onClick={() => confirmToggleLunch(log.id, isLunchApplied)}
                                                                    title={isLunchApplied
                                                                        ? "Admin marcó descuento: SÍ (clic con contraseña para cambiar)"
                                                                        : "Admin no marcó descuento (clic con contraseña para marcar)"}
                                                                    className={`w-5 h-5 mx-auto rounded-md border flex items-center justify-center transition-all ${
                                                                        isLunchApplied
                                                                            ? 'bg-green-500 border-green-600 text-white shadow-[0_0_8px_rgba(34,197,94,0.35)] hover:scale-105'
                                                                            : 'bg-slate-50 border-slate-300 hover:border-slate-400 text-transparent hover:scale-105'
                                                                    }`}
                                                                >
                                                                    <Check size={12} strokeWidth={2.5} />
                                                                </button>
                                                            );
                                                        }

                                                        if (lunchMode === 'individual') {
                                                            // Solo muestra verde si el empleado explícitamente marcó el descuento
                                                            const isLunchApplied = log.applyLunch === true;
                                                            return (
                                                                <button
                                                                    onClick={() => confirmToggleLunch(log.id, isLunchApplied)}
                                                                    title={isLunchApplied
                                                                        ? "Empleado marcó descuento de almuerzo: SÍ (clic para cambiar)"
                                                                        : "Empleado NO marcó descuento de almuerzo (clic para forzar)"}
                                                                    className={`w-5 h-5 mx-auto rounded-md border flex items-center justify-center transition-all ${
                                                                        isLunchApplied
                                                                            ? 'bg-green-500 border-green-600 text-white shadow-[0_0_8px_rgba(34,197,94,0.35)] hover:scale-105'
                                                                            : 'bg-slate-50 border-slate-300 hover:border-slate-400 text-transparent hover:scale-105'
                                                                    }`}
                                                                >
                                                                    <Check size={12} strokeWidth={2.5} />
                                                                </button>
                                                            );
                                                        }

                                                        // ─── Modo GENERAL (automático por umbral, soporta turnos nocturnos hasta 20h) ───
                                                        const autoApplied = (() => {
                                                            try {
                                                                const endObj = parseStringDate(log.fecha, log.hora);
                                                                if (!endObj) return false;
                                                                const salidaTime = getMillisFromDateTime(log.fecha, log.hora) || endObj.getTime();

                                                                let matchingEntry = null;
                                                                let minDiff = Infinity;
                                                                const MAX_SHIFT_WINDOW_MS = 20 * 60 * 60 * 1000;
                                                                const userEntries = entriesByUserMap.get((log.usuario || '').trim().toLowerCase()) || [];
                                                                for (const ent of userEntries) {
                                                                    const entryTime = getMillisFromDateTime(ent.fecha, ent.hora);
                                                                    if (entryTime > 0) {
                                                                        const diff = salidaTime - entryTime;
                                                                        if (diff > 0 && diff <= MAX_SHIFT_WINDOW_MS && diff < minDiff) {
                                                                            minDiff = diff;
                                                                            matchingEntry = ent;
                                                                        }
                                                                    }
                                                                }
                                                                if (!matchingEntry) return false;

                                                                const startObj = parseStringDate(matchingEntry.fecha, matchingEntry.hora);
                                                                if (!startObj) return false;

                                                                let effStart = startObj;
                                                                let effEnd = endObj;
                                                                if (systemConfig?.calc_rounding && systemConfig?.calc_roundingMins) {
                                                                    const rMins = parseInt(systemConfig.calc_roundingMins, 10);
                                                                    effStart = roundDateToNearest(startObj, rMins);
                                                                    effEnd = roundDateToNearest(endObj, rMins);
                                                                }
                                                                const totalMinutes = Math.max(0, (effEnd.getTime() - effStart.getTime()) / 60000);
                                                                return shouldApplyLunchForShift(totalMinutes, startObj, {
                                                                    ...systemConfig,
                                                                    applyLunchOverride: undefined
                                                                });
                                                            } catch (err) {
                                                                console.warn("Error en evaluación automática de almuerzo:", err);
                                                                return false;
                                                            }
                                                        })();
 
                                                        // Override manual del admin tiene prioridad sobre el automático
                                                        const isLunchApplied = log.applyLunch === true
                                                            ? true
                                                            : log.applyLunch === false
                                                                ? false
                                                                : autoApplied;
 
                                                        return (
                                                            <button
                                                                onClick={() => confirmToggleLunch(log.id, isLunchApplied)}
                                                                title={isLunchApplied
                                                                    ? "Descuento de almuerzo aplicado: SÍ (clic para cambiar)"
                                                                    : "Descuento de almuerzo: NO (clic para forzar)"}
                                                                className={`w-5 h-5 mx-auto rounded-md border flex items-center justify-center transition-all ${
                                                                    isLunchApplied
                                                                        ? 'bg-green-500 border-green-600 text-white shadow-[0_0_8px_rgba(34,197,94,0.35)] hover:scale-105'
                                                                        : 'bg-slate-50 border-slate-300 hover:border-slate-400 text-transparent hover:scale-105'
                                                                }`}
                                                            >
                                                                <Check size={12} strokeWidth={2.5} />
                                                            </button>
                                                        );
                                                    })()
                                                ) : (
                                                    <span className="text-gray-300 text-xs">-</span>
                                                )}
                                            </td>
                                            
                                            {/* Columna Comentario Admin */}
                                            <td className="py-4 px-1 text-center w-24">
                                                {(log.tipo === 'Entrada' || log.tipo === 'Salida') ? (
                                                    <button
                                                        onClick={() => startEditComment(log)}
                                                        title={log.comentarioAdmin 
                                                            ? `Comentario: "${log.comentarioAdmin}" (clic para editar)`
                                                            : "Agregar comentario"
                                                        }
                                                        className={`w-5 h-5 mx-auto rounded-md border flex items-center justify-center transition-all ${
                                                            log.comentarioAdmin
                                                                ? 'bg-green-500 border-green-600 text-white shadow-[0_0_8px_rgba(34,197,94,0.35)] hover:scale-105'
                                                                : 'bg-slate-50 border-slate-300 hover:border-slate-400 text-transparent hover:scale-105'
                                                        }`}
                                                    >
                                                        <Check size={12} strokeWidth={2.5} />
                                                    </button>
                                                ) : (
                                                    <span className="text-gray-300 text-xs">-</span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        {!loading && logs.length > visibleLimit && (
                            <div className="p-3 bg-blue-50/60 border-t border-blue-100 text-center">
                                <button
                                    onClick={() => setVisibleLimit(prev => prev + 1000)}
                                    className="px-4 py-2 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 active:scale-95 transition shadow-sm"
                                >
                                    Mostrar más registros (mostrando {visibleLimit} de {logs.length})
                                </button>
                            </div>
                        )}
                    </div>

                    <div className="p-4 bg-gray-50 flex flex-col sm:flex-row justify-between items-center gap-4 border-t">
                        {/* Información de rango y estado */}
                        <div className="flex items-center gap-3 flex-wrap">
                            <div className="flex items-center gap-2">
                                <span className="text-xs text-gray-500 font-medium">Visualizando:</span>
                                <span className="text-xs font-bold text-gray-800 bg-white px-2.5 py-1 rounded-lg border border-gray-200 shadow-sm">
                                    Todos los {totalFilteredCount} {totalFilteredCount === 1 ? 'registro' : 'registros'} del período
                                </span>
                            </div>
                            {!loading && isSyncingFull && (
                                <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2.5 py-0.5 rounded-full border border-amber-200 inline-flex items-center gap-1.5">
                                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                                    Completando historial del período...
                                </span>
                            )}
                            {searchTerm.trim() !== '' && (
                                <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2.5 py-0.5 rounded-full border border-blue-200">
                                    Filtro: "{searchTerm}"
                                </span>
                            )}
                        </div>

                        {/* Botones de navegación temporal entre períodos */}
                        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                            {/* Botón Período Anterior */}
                            <button
                                onClick={handlePrevPeriod}
                                className="flex items-center gap-1.5 px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-xs font-bold text-gray-700 hover:bg-gray-100 hover:border-blue-400 active:scale-95 transition shadow-sm"
                                title={`Retroceder ${rangeCfg.days} días hacia el pasado`}
                            >
                                <ChevronLeft size={16} /> Período Anterior (-{rangeCfg.days}d)
                            </button>

                            {/* Fechas del Bloque */}
                            <div className="px-3 py-1.5 bg-blue-50 border border-blue-200 text-blue-800 rounded-xl text-xs font-bold shadow-sm select-none text-center">
                                <span>{formatDateShort(windowStart)} – {formatDateShort(windowEnd)}</span>
                            </div>

                            {/* Botón Período Siguiente */}
                            <button
                                onClick={handleNextPeriod}
                                disabled={periodOffset === 0}
                                className="flex items-center gap-1.5 px-3.5 py-2 bg-white border border-gray-300 rounded-xl text-xs font-bold text-gray-700 hover:bg-gray-100 hover:border-blue-400 active:scale-95 disabled:opacity-40 disabled:bg-gray-100 disabled:text-gray-400 disabled:border-gray-200 disabled:cursor-not-allowed transition shadow-sm"
                                title="Avanzar hacia el período siguiente"
                            >
                                Período Siguiente <ChevronRight size={16} />
                            </button>

                            {/* Botón rápido a Hoy */}
                            {periodOffset > 0 && (
                                <button
                                    onClick={handleResetToPresent}
                                    className="px-3 py-2 bg-blue-600 text-white rounded-xl text-xs font-bold hover:bg-blue-700 active:scale-95 shadow-md shadow-blue-200 flex items-center gap-1 transition"
                                    title="Volver directamente al período actual (Hoy)"
                                >
                                    ⚡ Ir a Hoy
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                {/* Entrada Manual al Final */}
                <div className="bg-white rounded-xl shadow-2xl p-6 mt-8 border-l-4 border-blue-500">
                    <h3 className="text-blue-700 font-bold flex items-center gap-2 mb-4">
                        <FileText size={20} />
                        Entrada Manual de Datos
                    </h3>
                    <form onSubmit={handleManualEntry} className="flex flex-wrap gap-4 items-end">
                        {/* Email */}
                        <div className="flex-1 min-w-[180px]">
                            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Usuario (Email)</label>
                            <input
                                type="text"
                                placeholder="ej: faus@bot.com"
                                value={mUser}
                                onChange={e => {
                                    setMUser(e.target.value);
                                    if (mUserError) setMUserError('');
                                }}
                                onBlur={() => {
                                    const emailNormalized = mUser.toLowerCase().trim();
                                    if (emailNormalized && !employeesMap[emailNormalized]) {
                                        setMUserError('Usuario inexistente');
                                    } else {
                                        setMUserError('');
                                    }
                                }}
                                className={`w-full h-[42px] px-3 border rounded-lg text-sm transition-colors ${
                                    mUserError ? 'border-red-500 focus:ring-red-400 bg-red-50 text-red-950 font-semibold' : 'border-gray-300 focus:ring-blue-400'
                                }`}
                                required
                            />
                            {mUserError && (
                                <p className="text-red-600 text-[11px] mt-1.5 font-bold flex items-center gap-1 animate-pulse">
                                    ⚠️ {mUserError}
                                </p>
                            )}
                        </div>
                        {/* Evento */}
                        <div className="w-[120px]">
                            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Evento</label>
                            <select
                                value={mType}
                                onChange={e => setMType(e.target.value)}
                                className="w-full h-[42px] px-3 border rounded-lg text-sm bg-white"
                            >
                                <option value="Entrada">Entrada</option>
                                <option value="Salida">Salida</option>
                                {rutaActive && (
                                    <>
                                        <option value="En Cliente">Llegada Cliente (Visita)</option>
                                        <option value="En Tránsito">Salida Cliente (Visita)</option>
                                    </>
                                )}
                            </select>
                        </div>
                        {/* Fecha */}
                        <div className="w-[160px]">
                            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Fecha</label>
                            <input
                                type="date"
                                max={todayBogota}
                                value={mDate}
                                onChange={e => setMDate(e.target.value)}
                                className="w-full h-[42px] px-3 border rounded-lg text-sm"
                                required
                            />
                        </div>
                        {/* Hora 12h con AM/PM */}
                        <div>
                            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Hora</label>
                            <div className="flex items-center gap-1 h-[42px]">
                                <select
                                    value={mHour}
                                    onChange={e => setMHour(e.target.value)}
                                    className="w-[58px] h-full px-1 border rounded-lg text-sm bg-white text-center"
                                >
                                    {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map(h => (
                                        <option key={h} value={h}>{h}</option>
                                    ))}
                                </select>
                                <span className="font-bold text-gray-400 text-base select-none">:</span>
                                <select
                                    value={mMinute}
                                    onChange={e => setMMinute(e.target.value)}
                                    className="w-[58px] h-full px-1 border rounded-lg text-sm bg-white text-center"
                                >
                                    {Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0')).map(m => (
                                        <option key={m} value={m}>{m}</option>
                                    ))}
                                </select>
                                <select
                                    value={mAmPm}
                                    onChange={e => setMAmPm(e.target.value)}
                                    className="w-[60px] h-full px-1 border rounded-lg text-sm bg-white font-bold text-blue-600 text-center"
                                >
                                    <option value="AM">AM</option>
                                    <option value="PM">PM</option>
                                </select>
                            </div>
                        </div>
                        {/* Razón */}
                        <div className="flex-1 min-w-[200px]">
                            <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Observación</label>
                            <input
                                type="text"
                                placeholder="ej: Olvió registrar al llegar"
                                value={mReason}
                                onChange={e => setMReason(e.target.value)}
                                className="w-full h-[42px] px-3 border rounded-lg text-sm"
                            />
                        </div>
                        {/* Botón */}
                        <button
                            type="submit"
                            disabled={mSaving}
                            className="h-[42px] px-6 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 flex items-center gap-2 whitespace-nowrap"
                        >
                            {mSaving ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle size={16} />} Adicionar
                        </button>
                    </form>
                </div>


                {/* Modal Instantáneo de Evidencia Fotográfica (0ms, sin doble descarga ni bloqueador de popups) */}
                {photoModal && (
                    <div
                        className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
                        onClick={() => setPhotoModal(null)}
                    >
                        <div
                            className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-200"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex items-center justify-between px-4 py-3 bg-gray-900 text-white">
                                <div className="min-w-0">
                                    <h4 className="font-bold text-sm truncate">{photoModal.employeeName}</h4>
                                    <p className="text-[11px] text-gray-300 truncate">
                                        {photoModal.tipo} • {photoModal.fecha} {photoModal.hora}
                                    </p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <a
                                        href={photoModal.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-lg transition"
                                        title="Abrir imagen en pestaña nueva"
                                    >
                                        Abrir original
                                    </a>
                                    <button
                                        onClick={() => setPhotoModal(null)}
                                        className="p-1.5 text-gray-300 hover:text-white hover:bg-white/10 rounded-lg transition"
                                        title="Cerrar"
                                    >
                                        <X size={18} />
                                    </button>
                                </div>
                            </div>
                            <div className="bg-black flex items-center justify-center min-h-[280px] max-h-[75vh] overflow-auto">
                                <img
                                    src={photoModal.url}
                                    alt="Evidencia fotográfica"
                                    className="max-w-full max-h-[75vh] object-contain"
                                    onError={async () => {
                                        if (!photoModal.retried) {
                                            const fresh = await resolveFreshPhotoUrl(photoModal.url);
                                            if (fresh) {
                                                setPhotoModal((prev) => prev ? { ...prev, url: fresh, retried: true } : null);
                                            }
                                        }
                                    }}
                                />
                            </div>
                            {photoModal.localidad && (
                                <div className="px-4 py-2.5 bg-gray-50 border-t text-xs text-gray-600 truncate">
                                    📍 {photoModal.localidad}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div >
    );
}
