// src/pages/Informes.jsx
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Calendar, Trash2, AlertTriangle, TriangleAlert, Image, Loader2, UserMinus, FileText, Printer, Image as ImageIcon, Navigation, ArrowLeft, TrendingUp } from 'lucide-react';
import DeleteEmployeeModal from '../components/DeleteEmployeeModal';
import TableroGerencial from '../components/informes/TableroGerencial';
import { listPhotosByFilter, downloadPhotosAsZip, cleanOldPhotos } from '../services/storageService';
import { httpsCallable } from 'firebase/functions';
import { functions, db } from '../firebaseConfig';
import { exportToExcelHTML } from '../utils/exportUtils';
import {
    calculateLaborHours,
    parseStringDate,
    pairAttendanceShifts,
    clipShiftToDateRange,
    shouldApplyLunchForShift
} from '../utils/timeCalculator';
import { getTodayColombiaISO } from '../utils/timezone';
import { handleExportDetailedDaily } from '../utils/detailedReportExporter';
import { handleExportConsolidated } from '../utils/consolidatedReportExporter';
import { useAuth } from '../contexts/AuthContext';

import { collection, getDocs, query, getDoc, doc, where } from 'firebase/firestore';

// ✅ Importamos desde los servicios
import {
    bulkDeleteByDateRange,
    bulkDeleteIncidentsByDateRange,
    bulkDeleteVisitasByDateRange,
    parseSpanishDate,
    getAllAttendanceLogs,
    getAllVisitLogs,
    getAllIncidentLogs,
    getDocsInTimestampRange,
    getMillisFromDateTime,
    syncVaultCollection
} from '../services/attendanceService';

import { getEmployeesMap, ensureEmployeesForLogs } from '../services/employeeService';
import { getCloudSentinelState, getCachedSettingsData } from '../services/reportVault';

const FIELD_DEFS = [
    { key: 'documentoIdentidad', label: 'Documento de identidad', type: 'text', group: 'Identificación' },
    { key: 'fechaNacimiento', label: 'Fecha de nacimiento', type: 'date', group: 'Identificación' },
    { key: 'fechaIngreso', label: 'Fecha de ingreso', type: 'date', group: 'Identificación' },
    { key: 'infoBancaria', label: 'Información bancaria', type: 'text', group: 'Identificación' },
    { key: 'licenciaConducir', label: 'Licencia de conducir', type: 'text', group: 'Identificación' },
    { key: 'tallaUniforme', label: 'Talla de uniformes', type: 'text', group: 'Identificación' },
    { key: 'tallaCalzado', label: 'Talla de calzado', type: 'text', group: 'Identificación' },
    { key: 'alergias', label: 'Alergias / cond. médicas', type: 'text', group: 'Identificación' },
    { key: 'estadoCivil', label: 'Estado civil', type: 'text', group: 'Identificación' },
    { key: 'hijos', label: 'Hijos y edades', type: 'text', group: 'Identificación' },
    { key: 'grupoSanguineo', label: 'Grupo sanguíneo', type: 'text', group: 'Identificación' },
    { key: 'eps', label: 'EPS', type: 'text', group: 'Identificación' },
    { key: 'arl', label: 'ARL', type: 'text', group: 'Identificación' },
    { key: 'direccion', label: 'Dirección de residencia', type: 'text', group: 'Contacto' },
    { key: 'telefono', label: 'Teléfono personal', type: 'tel', group: 'Contacto' },
    { key: 'correoPersonal', label: 'Correo electrónico personal', type: 'email', group: 'Contacto' },
    { key: 'contactoEmergenciaNombre', label: 'Contacto emergencia (Nombre)', type: 'text', group: 'Contacto' },
    { key: 'contactoEmergenciaTelefono', label: 'Contacto emergencia (Tel.)', type: 'text', group: 'Contacto' },
    { key: 'contactoEmergencia', label: 'Contacto de emergencia', type: 'text', group: 'Contacto' },
    { key: 'cargo', label: 'Cargo o posición', type: 'text', group: 'Laboral' },
    { key: 'departamento', label: 'Departamento / Área', type: 'text', group: 'Laboral' },
    { key: 'tipoContrato', label: 'Tipo de contrato', type: 'text', group: 'Laboral' },
    { key: 'salario', label: 'Salario / Remuneración', type: 'text', group: 'Laboral' },
    { key: 'horario', label: 'Horario de trabajo', type: 'text', group: 'Laboral' },
    { key: 'nivelEstudios', label: 'Nivel educativo', type: 'text', group: 'Otros' },
    { key: 'nivelEducativo', label: 'Nivel educativo', type: 'text', group: 'Formación' },
    { key: 'idiomas', label: 'Idiomas y nivel', type: 'text', group: 'Formación' },
    { key: 'certificaciones', label: 'Certificaciones relevantes', type: 'text', group: 'Otros' },
    { key: 'tallaCamisa', label: 'Talla de camisa/polo', type: 'text', group: 'Otros' },
    { key: 'tallaPantalon', label: 'Talla de pantalón', type: 'text', group: 'Otros' }
];

const ERR_NOMBRES = {
    'ERR-01': 'Altitud ausente/nula',
    'ERR-02': 'Precisión artificial (Fake GPS)',
    'ERR-03': 'Salto imposible / coords congeladas',
    'ERR-04': 'Altitud no coincide con terreno (DEM)',
    'ERR-05': 'Velocidad estática 0.0',
    'ERR-06': 'Rumbo estático',
    'ERR-07': 'Foto de pantalla/papel (liveness)',
    'ERR-07_BIOMETRIA': 'Rostro no coincide con el registrado',
    'ERR-08': 'Reloj del dispositivo manipulado',
    'ERR-09': 'GPS apagado / Ubicación desactivada',
    'ERR-09_GEOCERCO': 'Fuera del geocerco del sitio',
    'ERR-10_IP_GPS': 'IP no coincide con ubicación GPS'
};

const normalizarCodigo = (c) => {
    const s = String(c);
    const m = s.match(/^ERROR\s*(\d+)$/i);
    return m ? `ERR-0${m[1]}` : s;
};

const getLaya = (log) =>
    log.audit_laya || log.audit_sombra || log.auditVerdict || log.metadata?.audit_laya || null;

const formatExportError = (prefix, error) => {
    const msg = error?.message || (typeof error === 'string' ? error : 'Error desconocido');
    const code = error?.code ? ` [Código: ${error.code}]` : '';
    let hint = '';
    const lower = (msg + ' ' + (error?.code || '')).toLowerCase();
    if (lower.includes('permission') || lower.includes('insufficient')) {
        hint = '\n\n💡 Causa probable: La sesión de administrador ha expirado o no tiene permisos suficientes en Firebase. Por favor recarga la página o reingresa la clave de administrador.';
    } else if (lower.includes('network') || lower.includes('unavailable') || lower.includes('failed to fetch')) {
        hint = '\n\n💡 Causa probable: Falla de conexión a internet o red inestable.';
    }
    return `⚠️ ${prefix}${code}:\n\n${msg}${hint}`;
};

// Helper para pre-cargar los últimos 30 días continuos por defecto
const getDefault30DaysRange = () => {
    try {
        const now = new Date();
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const formatYMD = (d) => {
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            return `${y}-${m}-${day}`;
        };
        return { start: formatYMD(thirtyDaysAgo), end: formatYMD(now) };
    } catch {
        return { start: '', end: '' };
    }
};

export default function Informes() {
    // Controlado desde Configuración → Modos Adicionales (tablero_gerencial_active)
    const [modoGerencialActivo, setModoGerencialActivo] = useState(() => {
        try {
            const cached = JSON.parse(localStorage.getItem('company_storageSettings') || '{}');
            return cached.tablero_gerencial_active === true;
        } catch {
            return false;
        }
    });

    const [pestanaActiva, setPestanaActiva] = useState(() => {
        try {
            return localStorage.getItem('CF_PESTANA_INFORMES') || 'descargas';
        } catch {
            return 'descargas';
        }
    });

    const cambiarPestana = (p) => {
        setPestanaActiva(p);
        try {
            localStorage.setItem('CF_PESTANA_INFORMES', p);
        } catch {
            // Ignorar error de almacenamiento local
        }
    };

    const [loading, setLoading] = useState(true);
    const [exporting, setExporting] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const defaultDateRange = React.useMemo(() => getDefault30DaysRange(), []);
    const [startDate, setStartDate] = useState(defaultDateRange.start);
    const [endDate, setEndDate] = useState(defaultDateRange.end);

    // Incidentes export
    const [exportingIncidents, setExportingIncidents] = useState(false);
    const [incidentStartDate, setIncidentStartDate] = useState(defaultDateRange.start);
    const [incidentEndDate, setIncidentEndDate] = useState(defaultDateRange.end);
    const [incidentCsvUserFilter, setIncidentCsvUserFilter] = useState('');
    const [deletingIncidents, setDeletingIncidents] = useState(false);

    // CSV Asistencia export
    const [csvUserFilter, setCsvUserFilter] = useState('');
    const [exportFormatAttendance, setExportFormatAttendance] = useState('csv');
    const [attendanceReportType, setAttendanceReportType] = useState('estandar');
    const [timeConfig, setTimeConfig] = useState({});

    // Módulo Gestión Empleados
    const [showDeleteModal, setShowDeleteModal] = useState(false);
    const [filterEmail, setFilterEmail] = useState('');
    const [exportingEmployees, setExportingEmployees] = useState(false);
    const [exportFormatEmployees, setExportFormatEmployees] = useState('csv');
    const [exportFormatIncidents, setExportFormatIncidents] = useState('csv');

    // Descargador de fotos (pre-cargado con el rango de 30 días por defecto para evitar escanear histórico completo)
    const [photoTipo, setPhotoTipo] = useState('ambos');
    const [photoDesde, setPhotoDesde] = useState(defaultDateRange.start);
    const [photoHasta, setPhotoHasta] = useState(defaultDateRange.end);
    const [photoFiltroUser, setPhotoFiltroUser] = useState('');
    const [photoSearching, setPhotoSearching] = useState(false);
    const [photoProgress, setPhotoProgress] = useState({ current: 0, total: 0 });
    const [photoMsg, setPhotoMsg] = useState('');
    const [cleaningStorage, setCleaningStorage] = useState(false);
    const [storageConfig, setStorageConfig] = useState(null);

    // Visitas export
    const [visitStartDate, setVisitStartDate] = useState(defaultDateRange.start);
    const [visitEndDate, setVisitEndDate] = useState(defaultDateRange.end);
    const [visitCsvUserFilter, setVisitCsvUserFilter] = useState('');
    const [exportingVisits, setExportingVisits] = useState(false);
    const [deletingVisits, setDeletingVisits] = useState(false);
    const [exportFormatVisits, setExportFormatVisits] = useState('csv');

    // Inconsistencias (Seguridad GPS) export
    const [incStartDate, setIncStartDate] = useState(defaultDateRange.start);
    const [incEndDate, setIncEndDate] = useState(defaultDateRange.end);
    const [incCsvUserFilter, setIncCsvUserFilter] = useState('');
    const [exportingInc, setExportingInc] = useState(false);
    const [exportFormatInc, setExportFormatInc] = useState('csv');

    const navigate = useNavigate();
    const { adminAccess } = useAuth();

    const loadInitialData = async () => {
        // Timeout de seguridad para no bloquearse offline
        const timer = setTimeout(() => {
            setLoading(false);
        }, 5000);

        try {
            // ⚡ Ya no se descarga toda la colección 'attendance' al abrir la página:
            // cada exportación consulta solo el rango de fechas elegido.

            // Cargar config
            const snap = await getDoc(doc(db, 'settings', 'employeeFields'));
            if (snap.exists()) {
                const d = snap.data();
                const isTableroActivo = d.tablero_gerencial_active === true;
                setStorageConfig({
                    retentionAsistencia: d.storage_retentionAsistencia ?? 90,
                    retentionIncidentes: d.storage_retentionIncidentes ?? 540,
                    retentionRuta: d.storage_retentionRuta ?? 30,
                    saveAsistencia: d.storage_saveAsistencia !== false,
                    saveIncidentes: d.storage_saveIncidentes !== false,
                    saveRuta: d.storage_saveRuta !== false,
                    ruta_active: d.ruta_active === true,
                    tablero_gerencial_active: isTableroActivo
                });
                setModoGerencialActivo(isTableroActivo);
                if (!isTableroActivo) {
                    setPestanaActiva('descargas');
                    try { localStorage.setItem('CF_PESTANA_INFORMES', 'descargas'); } catch { /* ignore */ }
                }
                setTimeConfig(d);
                // Pre-calentamiento silencioso en segundo plano de la bóveda oculta (60 días) y directorio de empleados
                syncVaultCollection('attendance').catch(() => {});
                syncVaultCollection('incidents').catch(() => {});
                getEmployeesMap().catch(() => {});
                if (d.ruta_active === true) {
                    syncVaultCollection('visitas').catch(() => {});
                }
            }
        } catch (err) {
            console.error(err);
        } finally {
            clearTimeout(timer);
            setLoading(false);
        }
    };

    useEffect(() => {
        if (!adminAccess['/informes']) {
            navigate('/login');
            return;
        }
        Promise.resolve().then(() => {
            loadInitialData();
        });
    }, [adminAccess, navigate]);

    const handleManualCleanup = async () => {
        if (!storageConfig) return;
        if (!window.confirm(`¿Ejecutar limpieza manual de fotos más antiguas de:\n- ${storageConfig.retentionAsistencia} días (Asistencia)\n- ${storageConfig.retentionIncidentes} días (Incidentes)${storageConfig.ruta_active ? `\n- ${storageConfig.retentionRuta} días (Visitas)` : ''}?`)) return;

        setCleaningStorage(true);
        try {
            const deleted = await cleanOldPhotos({
                asistencia: storageConfig.retentionAsistencia,
                incidentes: storageConfig.retentionIncidentes,
                visitas: storageConfig.retentionRuta
            });
            alert(`✅ Limpieza completada.Se liberó espacio de ${deleted} fotos.`);
        } catch (err) {
            alert('❌ Error en la limpieza: ' + err.message);
        } finally {
            setCleaningStorage(false);
        }
    };

    const handleBulkDelete = async () => {
        if (!startDate || !endDate) {
            alert('Selecciona un rango de fechas para limpiar datos.');
            return;
        }
        if (!window.confirm(`⚠️ Se borrarán TODOS los registros entre ${startDate} y ${endDate}. ¿Continuar ? `)) return;

        setDeleting(true);
        try {
            const count = await bulkDeleteByDateRange(startDate, endDate);
            alert(`Se han borrado ${count} registros con éxito.`);
            loadInitialData();
        } catch (error) {
            console.error(error);
            alert('Error al realizar la limpieza.');
        } finally {
            setDeleting(false);
        }
    };

    const handleBulkDeleteIncidents = async () => {
        if (!incidentStartDate || !incidentEndDate) {
            alert('Debes seleccionar fecha de inicio y fin para borrar en lote.');
            return;
        }
        const confirm1 = window.confirm(`⚠️ PELIGRO: Vas a borrar PERMANENTEMENTE las NOVEDADES desde ${incidentStartDate} hasta ${incidentEndDate}.\n\nEsta acción NO se puede deshacer.\n¿Deseas continuar ? `);
        if (!confirm1) return;

        setDeletingIncidents(true);
        try {
            const deletedCount = await bulkDeleteIncidentsByDateRange(incidentStartDate, incidentEndDate);
            alert(`✅ Se borraron ${deletedCount} registros de novedades exitosamente.`);
        } catch (error) {
            console.error(error);
            alert('Error al eliminar novedades: ' + (error?.message || 'Error desconocido'));
        } finally {
            setDeletingIncidents(false);
        }
    };

    const handleBulkDeleteVisitas = async () => {
        if (!visitStartDate || !visitEndDate) {
            alert('Debes seleccionar rango de fechas para borrar visitas.');
            return;
        }
        if (!window.confirm(`⚠️ Se borrarán TODAS las VISITAS entre ${visitStartDate} y ${visitEndDate}. ¿Continuar?`)) return;

        setDeletingVisits(true);
        try {
            const count = await bulkDeleteVisitasByDateRange(visitStartDate, visitEndDate);
            alert(`✅ Se borraron ${count} registros de visitas.`);
            loadInitialData();
        } catch (error) {
            console.error(error);
            alert('Error al borrar visitas.');
        } finally {
            setDeletingVisits(false);
        }
    };

    const handleExportVisitas = async () => {
        setExportingVisits(true);
        try {
            await getCloudSentinelState(true).catch(() => null);
            const [rawVisits, initialEmpMap] = await Promise.all([
                getAllVisitLogs({ startISO: visitStartDate || null, endISO: visitEndDate || null }),
                getEmployeesMap()
            ]);
            const employeesMap = await ensureEmployeesForLogs(rawVisits, initialEmpMap);

            // Emparejar primero cronológicamente para soportar visitas nocturnas sin quedar "Pendiente" al filtrar por fecha
            const sortedAsc = [...rawVisits].sort((a, b) => {
                const tA = a._computedTime || getMillisFromDateTime(a.fecha, a.hora);
                const tB = b._computedTime || getMillisFromDateTime(b.fecha, b.hora);
                return tA - tB;
            });
            
            const paired = [];
            const userState = {};
            const MAX_VISIT_PAIR_MS = 16 * 60 * 60 * 1000;

            sortedAsc.forEach(v => {
                const email = (v.usuario || '').trim().toLowerCase();
                if (!email) return;
                const emp = employeesMap[email] || {};
                const visitMode = v.tipo || v.mode;
                
                if (visitMode === 'Llegada Cliente') {
                    if (userState[email]) {
                        const prev = userState[email];
                        paired.push({
                            usuario: email,
                            nombre: emp.nombre || emp.firstName || '',
                            apellido: emp.apellido || emp.lastName || '',
                            fecha: prev.fecha,
                            llegada: prev.hora,
                            salida: 'Pendiente',
                            ubicacion: prev.localidad || (prev.latitud ? `${prev.latitud}, ${prev.longitud}` : '---'),
                            obsEntrada: prev.observacion || '',
                            obsSalida: ''
                        });
                    }
                    userState[email] = v;
                } else if (visitMode === 'Salida Cliente') {
                    const llegada = userState[email];
                    let validPair = Boolean(llegada);
                    if (llegada) {
                        const tL = llegada._computedTime || getMillisFromDateTime(llegada.fecha, llegada.hora);
                        const tS = v._computedTime || getMillisFromDateTime(v.fecha, v.hora);
                        if (tL && tS && (tS - tL < 0 || (tS - tL) > MAX_VISIT_PAIR_MS)) {
                            validPair = false;
                            paired.push({
                                usuario: email,
                                nombre: emp.nombre || emp.firstName || '',
                                apellido: emp.apellido || emp.lastName || '',
                                fecha: llegada.fecha,
                                llegada: llegada.hora,
                                salida: 'Pendiente',
                                ubicacion: llegada.localidad || (llegada.latitud ? `${llegada.latitud}, ${llegada.longitud}` : '---'),
                                obsEntrada: llegada.observacion || '',
                                obsSalida: ''
                            });
                        }
                    }
                    const refLlegada = validPair ? llegada : null;
                    const locLlegada = (refLlegada && refLlegada.localidad && refLlegada.localidad !== 'Cliente') ? refLlegada.localidad : null;
                    const locSalida = (v.localidad && v.localidad !== 'Cliente' && !v.localidad.includes('Auto-cierre')) ? v.localidad : null;
                    const resolvedLocation = locLlegada || locSalida || v.localidad || (v.latitud ? `${v.latitud}, ${v.longitud}` : '---');

                    paired.push({
                        usuario: email,
                        nombre: emp.nombre || emp.firstName || '',
                        apellido: emp.apellido || emp.lastName || '',
                        fecha: refLlegada ? refLlegada.fecha : v.fecha,
                        llegada: refLlegada ? refLlegada.hora : '---',
                        salida: v.hora,
                        ubicacion: resolvedLocation,
                        obsEntrada: refLlegada?.observacion || '',
                        obsSalida: v.observacion || ''
                    });
                    delete userState[email];
                }
            });

            Object.entries(userState).forEach(([email, v]) => {
                const emp = employeesMap[email] || {};
                paired.push({
                    usuario: email,
                    nombre: emp.nombre || emp.firstName || '',
                    apellido: emp.apellido || emp.lastName || '',
                    fecha: v.fecha,
                    llegada: v.hora,
                    salida: 'Pendiente',
                    ubicacion: v.localidad || '---',
                    obsEntrada: v.observacion || '',
                    obsSalida: ''
                });
            });

            // 3. AHORA filtrar el array 'paired' por el rango de fechas y usuario seleccionados
            let finalPaired = paired;
            if (visitCsvUserFilter && visitCsvUserFilter.trim()) {
                const term = visitCsvUserFilter.trim().toLowerCase();
                finalPaired = finalPaired.filter(p => {
                    const fullName = `${p.nombre || ''} ${p.apellido || ''}`.toLowerCase();
                    return (p.usuario || '').toLowerCase().includes(term) || fullName.includes(term);
                });
            }
            if (visitStartDate || visitEndDate) {
                const parseISOToLocal = (isoStr) => {
                    if (!isoStr) return null;
                    const [y, m, d] = isoStr.split('-').map(Number);
                    return new Date(y, m - 1, d);
                };
                const start = visitStartDate ? parseISOToLocal(visitStartDate) : null;
                const end = visitEndDate ? parseISOToLocal(visitEndDate) : null;

                finalPaired = finalPaired.filter(p => {
                    const d = parseSpanishDate(p.fecha);
                    if (!d) return false;
                    if (start && d < start) return false;
                    if (end && d > end) return false;
                    return true;
                });
            }

            if (finalPaired.length === 0) {
                alert('No se encontraron registros de visitas con los filtros seleccionados.');
                setExportingVisits(false);
                return;
            }

            const escapeCSVField = (val) => {
                if (val === null || val === undefined) return '""';
                const str = String(val).replace(/"/g, '""');
                return `"${str}"`;
            };

            if (exportFormatVisits === 'csv') {
                const headers = ['Usuario', 'Nombre', 'Apellido', 'Fecha', 'Hora Entrada', 'Hora Salida', 'Ubicación', 'Observaciones Entrada', 'Observaciones Salida'];
                const rows = finalPaired.map(p => [
                    p.usuario, p.nombre, p.apellido, p.fecha, p.llegada, p.salida, p.ubicacion, p.obsEntrada, p.obsSalida
                ]);
                const csvContent = '\ufeff' + [
                    headers.map(escapeCSVField).join(','),
                    ...rows.map(r => r.map(escapeCSVField).join(','))
                ].join('\n'); // Agregado BOM y escape de celdas
                const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = `reporte_visitas_${getTodayColombiaISO()}.csv`;
                link.click();
            } else {
                const headers = ['Usuario', 'Nombre', 'Apellido', 'Fecha', 'Hora Entrada', 'Hora Salida', 'Ubicación', 'Observaciones Entrada', 'Observaciones Salida'];
                const rows = finalPaired.map(p => [
                    p.usuario, p.nombre, p.apellido, p.fecha, p.llegada, p.salida, p.ubicacion, p.obsEntrada, p.obsSalida
                ]);
                exportToExcelHTML(`reporte_visitas_${getTodayColombiaISO()}.xlsx`, headers, rows);
            }
        } catch (err) {
            console.error('Error detallado exportando visitas:', err);
            alert(formatExportError('Error exportando visitas', err));
        } finally {
            setExportingVisits(false);
        }
    };

    const handleExportInconsistencias = async () => {
        setExportingInc(true);
        try {
            await getCloudSentinelState(true).catch(() => null);
            // Recolectar asistencias, visitas (si aplica) y mapa de empleados en PARALELO
            const incRange = { startISO: incStartDate || null, endISO: incEndDate || null };
            const [freshLogs, rawVisits, initialEmpMap] = await Promise.all([
                getAllAttendanceLogs(incRange),
                storageConfig?.ruta_active ? getAllVisitLogs(incRange) : Promise.resolve([]),
                getEmployeesMap()
            ]);
            const combinedMap = new Map();
            freshLogs.forEach(l => {
                if (l?.id) combinedMap.set(l.id, l);
            });
            if (storageConfig?.ruta_active) {
                rawVisits.forEach(v => {
                    if (!v?.id) return;
                    if (!combinedMap.has(v.id)) {
                        combinedMap.set(v.id, v);
                    } else {
                        const prev = combinedMap.get(v.id);
                        combinedMap.set(v.id, {
                            ...v,
                            ...prev,
                            fotoURL: prev.fotoURL || v.fotoURL,
                            audit_laya: prev.audit_laya || v.audit_laya,
                            audit_sombra: prev.audit_sombra || v.audit_sombra,
                            auditVerdict: prev.auditVerdict || v.auditVerdict,
                            laya: prev.laya || v.laya
                        });
                    }
                });
            }
            const combinedLogs = Array.from(combinedMap.values());
            const employeesMap = await ensureEmployeesForLogs(combinedLogs, initialEmpMap);

            // Incluye todo lo que Laya marque distinto de AUTENTICO + el flag legado
            let suspiciousLogs = combinedLogs.filter(log => {
                const l = getLaya(log);
                const porLaya = l && l.veredicto_definitivo && l.veredicto_definitivo !== 'AUTENTICO'
                    && l.veredicto_definitivo !== 'ERROR_AUDITORIA';
                return porLaya || log.isSuspiciousGPS === true || log.metadata?.isSuspiciousGPS === true;
            });

            // Filtros de fecha
            if (incStartDate || incEndDate) {
                const start = incStartDate ? new Date(incStartDate + 'T00:00:00') : null;
                const end = incEndDate ? new Date(incEndDate + 'T23:59:59.999') : null;
                suspiciousLogs = suspiciousLogs.filter(log => {
                    let d = parseSpanishDate(log.fecha);
                    if (!d && log.timestamp) {
                        try { d = log.timestamp.toDate(); } catch { /* noop */ }
                    }
                    if (!d) return false;
                    if (start && d < start) return false;
                    if (end && d > end) return false;
                    return true;
                });
            }

            // Filtro por usuario
            if (incCsvUserFilter && incCsvUserFilter.trim()) {
                const term = incCsvUserFilter.trim().toLowerCase();
                suspiciousLogs = suspiciousLogs.filter(log => {
                    const email = (log.usuario || '').toLowerCase();
                    const emp = employeesMap[email] || {};
                    const fullName = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.toLowerCase();
                    return email.includes(term) || fullName.includes(term);
                });
            }

            if (suspiciousLogs.length === 0) {
                alert('No se encontraron reportes con inconsistencias de seguridad bajo estos filtros.');
                setExportingInc(false);
                return;
            }

            // Evidencia fotográfica emparejada por email_fecha_hora
            try {
                // Con rango de fechas: solo fotos subidas en ese rango (margen de 7 días por sincronización offline)
                const fotosDocs = (incStartDate || incEndDate)
                    ? (await getDocsInTimestampRange('fotos', { startISO: incStartDate || null, endISO: incEndDate || null, bufferBeforeDays: 2, bufferAfterDays: 7 }))
                        .docs.filter(d => ['asistencia', 'incidente', 'visita'].includes(d.data().tipo))
                    : await Promise.all([
                        getDocs(query(collection(db, 'fotos'), where('tipo', '==', 'asistencia'))),
                        getDocs(query(collection(db, 'fotos'), where('tipo', '==', 'incidente'))),
                        getDocs(query(collection(db, 'fotos'), where('tipo', '==', 'visita')))
                    ]).then(([snapA, snapI, snapV]) => [...snapA.docs, ...snapI.docs, ...snapV.docs]);
                const photoMap = new Map();
                fotosDocs.forEach(d => {
                    const data = d.data();
                    if (data.email && data.fecha && data.hora && data.url) {
                        photoMap.set(`${data.email.trim().toLowerCase()}_${data.fecha.trim()}_${data.hora.trim()}`, data.url);
                    }
                });
                suspiciousLogs.forEach(log => {
                    if (!log.fotoURL && !log.imageUrl && !log.foto_url && !log.image_url) {
                        const logEmail = (log.usuario || log.email || '').trim().toLowerCase();
                        const fechaClean = (log.fecha || '').trim();
                        const key = `${logEmail}_${fechaClean}_${(log.hora || '').trim()}`;
                        if (photoMap.has(key)) {
                            log.fotoURL = photoMap.get(key);
                        } else if (log.horaOriginal) {
                            const keyOrig = `${logEmail}_${fechaClean}_${String(log.horaOriginal).trim()}`;
                            if (photoMap.has(keyOrig)) log.fotoURL = photoMap.get(keyOrig);
                        }
                    }
                });
            } catch (photoErr) {
                console.error('Error recuperando las fotos para inconsistencias:', photoErr);
            }

            const headers = [
                'Empleado',
                'Fecha',
                'Hora',
                'Tipo de Marcación',
                'Ubicación Reportada',
                'Dictamen',
                'Motivo de la Falta',
                'Nivel de Alerta',
                'Explicación de los Hechos',
                'Foto de Evidencia'
            ];

            const rows = suspiciousLogs.map(log => {
                const email = (log.usuario || log.email || '').trim();
                const emp = employeesMap[email.toLowerCase()] || {};
                const nombreCompleto = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.trim();
                const empleadoStr = nombreCompleto ? `${nombreCompleto} (${email})` : (email || 'No identificado');

                const fechaStr = log.fecha || '-';
                const horaStr = log.hora || '-';
                const tipoStr = log.tipo || log.tipoRegistro || (log.cliente ? 'Visita en Ruta' : 'Marcación');

                let ubicacionStr = log.localidad || (log.metadata && log.metadata.localidad) || log.ubicacion || log.cliente || '';
                if (!ubicacionStr && (log.latitud || log.longitud)) {
                    ubicacionStr = `Coords: ${Number(log.latitud).toFixed(4)}, ${Number(log.longitud).toFixed(4)}`;
                }
                if (!ubicacionStr) ubicacionStr = 'No registrada';

                const l = getLaya(log) || {};
                const veredictoLaya = l.veredicto_definitivo || l.veredicto;

                // Dictamen claro y categórico para RRHH
                let dictamen = 'Inconsistencia Detectada';
                if (veredictoLaya === 'FRAUDE_PROBABLE') {
                    dictamen = 'Fraude Detectado';
                } else if (veredictoLaya === 'REVISION_SUGERIDA') {
                    dictamen = 'Revisión Requerida';
                } else if (veredictoLaya === 'AUTENTICO') {
                    dictamen = 'Auténtico';
                } else if (log.isSuspiciousGPS || log.metadata?.isSuspiciousGPS) {
                    dictamen = 'Inconsistencia Detectada';
                }

                // Códigos de seguridad
                const codigos = (l.codigos_error || l.anomalies_detectadas
                    || log.gpsAnomalies || log.metadata?.gpsAnomalies || []).map(normalizarCodigo);
                const codUnico = l.codigo_unico || '';

                // Motivo de la Falta tipificado para diligencia laboral
                let motivo = 'Inconsistencia en Registro';
                if (codUnico === 'ERR_MANIPULACION_HORARIA' || (!codUnico && codigos.includes('ERR-08'))) {
                    motivo = 'Hora del Celular Alterada';
                } else if (codUnico === 'ERR_DESPLAZAMIENTO_IMPOSIBLE' || (!codUnico && codigos.includes('ERR-03'))) {
                    motivo = 'Salto de Ubicación Imposible';
                } else if (codUnico === 'ERR_UBICACION_SIMULADA' || (!codUnico && (codigos.includes('ERR-02') || codigos.includes('ERR-04')))) {
                    motivo = 'Ubicación Simulada (Fake GPS)';
                } else if (codUnico === 'ERR_FRAUDE_BIOMETRICO' || (!codUnico && (codigos.includes('ERR-07') || codigos.includes('ERR-07_BIOMETRIA')))) {
                    motivo = 'Suplantación con Foto/Pantalla';
                } else if (codUnico === 'ERR_GPS_DESACTIVADO' || (!codUnico && codigos.includes('ERR-09'))) {
                    motivo = 'GPS del Dispositivo Apagado / Desactivado';
                } else if (codUnico === 'ERR_FUERA_DE_GEOCERCO' || (!codUnico && codigos.includes('ERR-09_GEOCERCO'))) {
                    motivo = 'Fuera de Zona Permitida';
                } else if (codUnico === 'OBS_INCONSISTENCIA_AMBIENTAL' || (!codUnico && (codigos.includes('ERR-01') || codigos.includes('ERR-05') || codigos.includes('ERR-06')))) {
                    motivo = 'Telemetría GPS Inconsistente';
                } else if (codigos.length > 0) {
                    motivo = ERR_NOMBRES[codigos[0]] || 'Alerta de Seguridad Móvil';
                }

                // Nivel de Alerta
                let nivelAlerta = 'Media';
                const riesgo = l.score_riesgo ?? l.probabilidad_trampa_pct;
                const gravedad = (l.gravedad || '').toUpperCase();
                if (gravedad === 'ALTA' || gravedad === 'CRITICA' || (typeof riesgo === 'number' && riesgo >= 80)) {
                    nivelAlerta = 'Alta';
                } else if (gravedad === 'MEDIA' || (typeof riesgo === 'number' && riesgo >= 40)) {
                    nivelAlerta = 'Media';
                } else if (gravedad === 'BAJA' || (typeof riesgo === 'number' && riesgo < 40)) {
                    nivelAlerta = 'Baja';
                } else if (codigos.includes('ERR-02') || codigos.includes('ERR-07') || codigos.includes('ERR-09') || codUnico === 'ERR_GPS_DESACTIVADO') {
                    nivelAlerta = 'Alta';
                }

                // Explicación de los Hechos (argumento probatorio en español diáfano)
                let explicacion = '';
                if (l.diagnostico_unificado && typeof l.diagnostico_unificado === 'string') {
                    explicacion = l.diagnostico_unificado.replace(/^(?:🚨|⚠️|ℹ️|\s)+/u, '').trim();
                }

                if (!explicacion || explicacion.includes('sistema legado')) {
                    if (motivo.includes('Apagado') || motivo.includes('Desactivado') || codigos.includes('ERR-09')) {
                        explicacion = 'El colaborador realizó la marcación con los servicios de localización desactivados o los permisos de GPS denegados en su dispositivo móvil, impidiendo auditar su presencia física en el puesto asignado.';
                    } else if (motivo.includes('Fake GPS')) {
                        explicacion = 'El dispositivo del empleado utilizó una aplicación para alterar la ubicación GPS satelital. La altura del terreno no concuerda con el mapa satelital.';
                    } else if (motivo.includes('Foto/Pantalla')) {
                        explicacion = 'La fotografía capturada corresponde a una pantalla digital o fotografía impresa y no a la presencia en vivo del colaborador.';
                    } else if (motivo.includes('Hora')) {
                        explicacion = 'El reloj del teléfono fue modificado manualmente o presenta un desfase significativo respecto a la hora oficial de la red.';
                    } else if (motivo.includes('Salto')) {
                        explicacion = 'La distancia entre esta marcación y la anterior representa una velocidad físicamente imposible de recorrer en ese lapso de tiempo.';
                    } else if (motivo.includes('Telemetría')) {
                        explicacion = 'El sensor GPS del teléfono presentó valores anómalos o congelados (altitud o movimiento nulo durante el marcaje).';
                    } else {
                        explicacion = 'Inconsistencia de seguridad registrada por los sensores del dispositivo móvil al momento de la marcación.';
                    }
                }

                // Foto de Evidencia
                const fotoUrl = log.fotoURL || log.imageUrl || log.foto_url || log.image_url
                    || (log.metadata && (log.metadata.imageUrl || log.metadata.fotoURL || log.metadata.foto_url)) || '';
                const evidenciaStr = fotoUrl ? fotoUrl : 'Sin Fotografía';

                return [
                    empleadoStr,
                    fechaStr,
                    horaStr,
                    tipoStr,
                    ubicacionStr,
                    dictamen,
                    motivo,
                    nivelAlerta,
                    explicacion,
                    evidenciaStr
                ];
            });

            const timestampStr = getTodayColombiaISO();

            if (exportFormatInc === 'csv') {
                const escape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
                const csvContent = '\ufeff' + [headers.map(escape).join(','), ...rows.map(r => r.map(escape).join(','))].join('\n');
                const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = `inconsistencias_${timestampStr}.csv`;
                link.click();
            } else {
                exportToExcelHTML(`inconsistencias_${timestampStr}.xlsx`, headers, rows);
            }

        } catch (err) {
            console.error('Error detallado exportando inconsistencias:', err);
            alert(formatExportError('Error exportando inconsistencias', err));
        } finally {
            setExportingInc(false);
        }
    };

    const exportEmployeesToCSV = async () => {
        setExportingEmployees(true);
        try {
            const getUsersListFn = httpsCallable(functions, 'getUsersList');
            const result = await getUsersListFn();
            let authUsers = (result.data.users || []).filter(u => u.uid !== 'admin_session_user' && u.email !== 'admin@controlface.internal');
            if (!authUsers || authUsers.length === 0) { alert('No hay empleados para exportar.'); return; }

            if (filterEmail.trim()) {
                const needle = filterEmail.trim().toLowerCase();
                authUsers = authUsers.filter(emp => (emp.email || '').toLowerCase().includes(needle));
                if (authUsers.length === 0) { alert(`No se encontró ningún empleado con el correo "${filterEmail.trim()}".`); return; }
            }

            const fsMap = await getEmployeesMap(true);

            const activeOptionalKeys = FIELD_DEFS
                .filter(({ key }) => authUsers.some(u => {
                    const fs = fsMap[(u.email || '').toLowerCase()];
                    return fs && fs[key] !== undefined && fs[key] !== '';
                }))
                .map(({ key, label }) => ({ key, label }));



            const headers = [
                'Email/ID', 'Nombres', 'Apellidos', 'Fecha de Creacion', 'Ultimo Acceso', 'UID',
                'Aceptó Política Habeas Data', 'Fecha de Aceptación',
                ...activeOptionalKeys.map(f => f.label)
            ];
            const rows = authUsers.map(emp => {
                const fs = fsMap[(emp.email || '').toLowerCase()] || {};
                const acepta = (fs.aceptaPoliticaDatos || fs.extraFields?.aceptaPoliticaDatos) ? 'SÍ' : 'NO';
                const fecha = fs.fechaAceptacionPolitica || fs.extraFields?.fechaAceptacionPolitica;
                const fechaStr = fecha ? new Date(fecha).toLocaleString('es-ES') : 'N/A';
                return [
                    emp.email || '', fs.firstName || '', fs.lastName || '',
                    emp.creationTime ? new Date(emp.creationTime).toLocaleString('es-ES') : 'N/A',
                    emp.lastSignInTime ? new Date(emp.lastSignInTime).toLocaleString('es-ES') : 'N/A',
                    emp.uid || '',
                    acepta,
                    fechaStr,
                    ...activeOptionalKeys.map(({ key }) => fs[key] || fs.extraFields?.[key] || '')
                ];
            });

            const ts = `${getTodayColombiaISO().replace(/-/g, '')}_${String(new Date().getHours()).padStart(2, '0')}${String(new Date().getMinutes()).padStart(2, '0')}`;
            if (exportFormatEmployees === 'xlsx') {
                exportToExcelHTML(`empleados_${ts}.xlsx`, headers, rows);
            } else {
                const escape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
                const csvContent = '\ufeff' + [headers.join(','), ...rows.map(r => r.map(escape).join(','))].join('\n');
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }));
                link.download = `empleados_${ts}.csv`;
                link.click();
            }
        } catch (err) {
            console.error('Error detallado exportando empleados:', err);
            alert(formatExportError('Error al exportar empleados', err));
        } finally {
            setExportingEmployees(false);
        }
    };

    const exportToCSV = async () => {
        setExporting(true);
        try {

            // Recargar datos en PARALELO para el rango elegido (incluyendo visitas si el tipo de reporte las requiere)
            const needsVisitas = [
                'control_detallado_jornada',
                'control_consolidado_jornada',
                'tiempo_efectivo_cliente',
                'tiempo_efectivo_cliente_resumen',
                'tiempo_efectivo_cliente_dias'
            ].includes(attendanceReportType);

            await Promise.race([
                getCloudSentinelState(true),
                new Promise((resolve) => setTimeout(() => resolve(null), 2500))
            ]).catch(() => null);

            const [freshLogs, initialEmpMap, preloadedVisitas] = await Promise.all([
                getAllAttendanceLogs({ startISO: startDate || null, endISO: endDate || null }),
                getEmployeesMap(),
                needsVisitas
                    ? getAllVisitLogs({ startISO: startDate || null, endISO: endDate || null })
                    : Promise.resolve(null)
            ]);
            let cachedSettings = getCachedSettingsData();
            if (!cachedSettings) {
                const freshCfgSnap = await Promise.race([
                    getDoc(doc(db, 'settings', 'employeeFields')),
                    new Promise((resolve) => setTimeout(() => resolve(null), 2500))
                ]).catch(() => null);
                if (freshCfgSnap && freshCfgSnap.exists()) cachedSettings = freshCfgSnap.data();
            }
            const effectiveTimeConfig = cachedSettings || { ...timeConfig };
            if (cachedSettings) {
                setTimeConfig(effectiveTimeConfig);
            }
            const employeesMap = await ensureEmployeesForLogs(freshLogs, initialEmpMap);

            // Filtrar primero únicamente registros de turno ('Entrada' y 'Salida'), descartando los miles de registros espejo de visitas ('En Cliente' / 'En Tránsito')
            let logsToProcess = freshLogs.filter(l => l.tipo === 'Entrada' || l.tipo === 'Salida');
            if (csvUserFilter.trim()) {
                const searchStr = csvUserFilter.trim().toLowerCase();
                logsToProcess = logsToProcess.filter(log => {
                    const email = (log.usuario || '').toLowerCase();
                    const emp = employeesMap[email] || {};
                    const fullName = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.toLowerCase();
                    return email.includes(searchStr) || fullName.includes(searchStr);
                });
            }



            const dayFormatter = new Intl.DateTimeFormat('es-ES', { weekday: 'long' });

            const sorted = [...logsToProcess].sort((a, b) => (a._computedTime || 0) - (b._computedTime || 0));

            const byUser = {};
            sorted.forEach(log => {
                const key = (log.usuario || '').toLowerCase().trim();
                if (!byUser[key]) byUser[key] = [];
                byUser[key].push(log);
            });

            let allShifts = [];
            // Ordenamos las llaves de byUser (emails) alfabéticamente
            const sortedEmails = Object.keys(byUser).sort();

            sortedEmails.forEach(email => {
                const chronoRecords = byUser[email];
                // Emparejar con límite máximo de 20h por turno para impedir turnos anómalos multi-día
                allShifts.push(...pairAttendanceShifts(chronoRecords, email, 20));
            });

            // 5. AHORA aplicar el filtro de fecha sobre los turnos ya emparejados
            let shifts = allShifts;
            
            const parseISOToLocal = (isoStr) => {
                if (!isoStr) return null;
                const [y, m, d] = isoStr.split('-').map(Number);
                return new Date(y, m - 1, d);
            };
            
            const start = startDate ? parseISOToLocal(startDate) : null;
            const end = endDate ? parseISOToLocal(endDate) : null;

            if (startDate || endDate) {
                shifts = allShifts.filter(s => {
                    // Incluir el turno si su ENTRADA o su SALIDA caen en el rango.
                    // Esto garantiza que turnos nocturnos (ej: entrada 11/05 23:13,
                    // salida 12/05 06:37) aparezcan al consultar el día 12/05.
                    const entryDateStr = s.entry?.fecha;
                    const exitDateStr = s.exit?.fecha;

                    const entryDate = parseSpanishDate(entryDateStr);
                    const exitDate = parseSpanishDate(exitDateStr);

                    // Al menos una fecha de referencia debe existir
                    if (!entryDate && !exitDate) return false;

                    // La entrada cae en el rango
                    const entryInRange = entryDate &&
                        (!start || entryDate >= start) &&
                        (!end || entryDate <= end);

                    // La salida cae en el rango
                    const exitInRange = exitDate &&
                        (!start || exitDate >= start) &&
                        (!end || exitDate <= end);

                    // El turno cruza el rango completo (entrada antes del start, salida después del end)
                    const shiftSpansRange = entryDate && exitDate && start && end &&
                        entryDate <= start && exitDate >= end;

                    return entryInRange || exitInRange || shiftSpansRange;
                });
            }

            // Invertimos para mostrar los más recientes arriba (usando _computedTime pre-calculado en O(1))
            shifts.sort((a, b) => {
                const msA = a.entry?._computedTime || a.exit?._computedTime || parseStringDate(a.entry?.fecha || a.exit?.fecha, a.entry?.hora || a.exit?.hora)?.getTime() || 0;
                const msB = b.entry?._computedTime || b.exit?._computedTime || parseStringDate(b.entry?.fecha || b.exit?.fecha, b.entry?.hora || b.exit?.hora)?.getTime() || 0;
                return msB - msA;
            });

                        if (attendanceReportType === 'control_detallado_jornada') {
                await handleExportDetailedDaily(shifts, employeesMap, csvUserFilter, effectiveTimeConfig, exportFormatAttendance, start, end, preloadedVisitas);
                setExporting(false);
                return;
            }

            if (attendanceReportType === 'control_consolidado_jornada') {
                await handleExportConsolidated(shifts, employeesMap, csvUserFilter, effectiveTimeConfig, exportFormatAttendance, start, end, preloadedVisitas);
                setExporting(false);
                return;
            }

            if (shifts.length === 0) { alert('No hay registros en este rango.'); setExporting(false); return; }


            let headers = [];
            let rows = [];

            const calcClippedDurationHrs = (startDateObj, endDateObj, doRound = true) => {
                if (!startDateObj || !endDateObj) return 0;
                let s = new Date(startDateObj.getTime());
                let e = new Date(endDateObj.getTime());
                if (doRound && effectiveTimeConfig.calc_rounding && effectiveTimeConfig.calc_roundingMins) {
                    const roundMs = effectiveTimeConfig.calc_roundingMins * 60 * 1000;
                    s = new Date(Math.round(s.getTime() / roundMs) * roundMs);
                    e = new Date(Math.round(e.getTime() / roundMs) * roundMs);
                }
                const diffMs = e.getTime() - s.getTime();
                return diffMs > 0 ? diffMs / 3600000 : 0;
            };

            const calcClippedVisitDurationHrs = (startStrDate, startStrTime, endStrDate, endStrTime) => {
                const s = parseStringDate(startStrDate, startStrTime);
                const e = parseStringDate(endStrDate, endStrTime);
                if (!s || !e) return 0;
                const clipped = (start || end) ? clipShiftToDateRange(s, e, start, end) : { start: s, end: e };
                if (!clipped) return 0;
                return calcClippedDurationHrs(clipped.start, clipped.end, false);
            };

            const matchesUserFilter = (logEmail, needle) => {
                if (!needle) return true;
                const emailLow = (logEmail || '').toLowerCase();
                const emp = employeesMap[emailLow] || {};
                const fullName = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.toLowerCase();
                return emailLow.includes(needle) || fullName.includes(needle);
            };

            const pairVisitasConLimite = (visitasList) => {
                const MAX_VISIT_MS = 16 * 60 * 60 * 1000;
                const byU = {};
                visitasList.forEach(log => {
                    const key = (log.usuario || '').toLowerCase().trim();
                    if (!key) return;
                    if (!byU[key]) byU[key] = [];
                    byU[key].push(log);
                });
                const pairedV = [];
                Object.keys(byU).sort().forEach(email => {
                    let pendingEntry = null;
                    byU[email].forEach(rec => {
                        if (rec.tipo === 'Llegada Cliente') {
                            if (pendingEntry) pairedV.push({ entry: pendingEntry, exit: null, email });
                            pendingEntry = rec;
                        } else if (rec.tipo === 'Salida Cliente') {
                            if (pendingEntry) {
                                const d1 = parseStringDate(pendingEntry.fecha, pendingEntry.hora);
                                const d2 = parseStringDate(rec.fecha, rec.hora);
                                const diff = (d1 && d2) ? (d2.getTime() - d1.getTime()) : 0;
                                if (!d1 || !d2 || diff < 0 || diff > MAX_VISIT_MS) {
                                    pairedV.push({ entry: pendingEntry, exit: null, email });
                                    pairedV.push({ entry: null, exit: rec, email });
                                } else {
                                    pairedV.push({ entry: pendingEntry, exit: rec, email });
                                }
                                pendingEntry = null;
                            } else {
                                pairedV.push({ entry: null, exit: rec, email });
                            }
                        }
                    });
                    if (pendingEntry) pairedV.push({ entry: pendingEntry, exit: null, email });
                });
                return pairedV;
            };

            const evaluateLunchForDuration = (fullHours, refDateObj, exitObj, allowLunchInClip = true) => {
                const lunchMins = parseInt(effectiveTimeConfig.calc_lunchMins, 10) || 60;
                const applyOverride = exitObj?.applyLunch;
                if (!allowLunchInClip || fullHours <= 0) {
                    return { shouldDeduct: false, lunchMins };
                }
                const shouldDeduct = shouldApplyLunchForShift(fullHours * 60, refDateObj, {
                    ...effectiveTimeConfig,
                    applyLunchOverride: applyOverride
                });
                return { shouldDeduct, lunchMins };
            };

            if (attendanceReportType === 'tiempo_efectivo_cliente') {
                let visitasLogs = preloadedVisitas || await getAllVisitLogs({ startISO: startDate || null, endISO: endDate || null });

                if (csvUserFilter.trim()) {
                    const needle = csvUserFilter.trim().toLowerCase();
                    visitasLogs = visitasLogs.filter(log => matchesUserFilter(log.usuario, needle));
                }
                if (visitasLogs.length === 0) { alert('No hay registros de visitas en este rango.'); setExporting(false); return; }

                visitasLogs.sort((a, b) => {
                    const msA = a._computedTime || parseStringDate(a.fecha, a.hora)?.getTime() || 0;
                    const msB = b._computedTime || parseStringDate(b.fecha, b.hora)?.getTime() || 0;
                    return msA - msB;
                });

                const visitasShifts = pairVisitasConLimite(visitasLogs);

                let filteredVisitasShifts = visitasShifts;
                if (start || end) {
                    const startBound = start ? new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0) : null;
                    const endBound = end ? new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59, 59, 999) : null;
                    filteredVisitasShifts = visitasShifts.filter(vs => {
                        const sV = vs.entry ? parseStringDate(vs.entry.fecha, vs.entry.hora) : null;
                        const eV = vs.exit ? parseStringDate(vs.exit.fecha, vs.exit.hora) : sV;
                        if (!sV) return false;
                        if (startBound && eV < startBound) return false;
                        if (endBound && sV > endBound) return false;
                        return true;
                    });
                }

                // Agrupar por bloques de Turno (pre-calculando _startMs y _endMs una sola vez)
                const userShiftBlocks = {};
                shifts.forEach(shift => {
                    const { entry, exit, email } = shift;
                    if (!email || !entry) return;
                    if (!userShiftBlocks[email]) userShiftBlocks[email] = [];
                    const _startMs = entry._computedTime || parseStringDate(entry.fecha, entry.hora)?.getTime() || 0;
                    const _endMs = exit ? (exit._computedTime || parseStringDate(exit.fecha, exit.hora)?.getTime() || Infinity) : Infinity;
                    userShiftBlocks[email].push({ entry, exit, email, visits: [], _startMs, _endMs });
                });

                filteredVisitasShifts.forEach(visitShift => {
                    const { entry, exit, email } = visitShift;
                    if (!email || !entry) return;
                    if (!userShiftBlocks[email]) userShiftBlocks[email] = [];
                    
                    const visitStartMs = entry._computedTime || parseStringDate(entry.fecha, entry.hora)?.getTime() || 0;
                    
                    let foundBlock = userShiftBlocks[email].find(b => {
                        return visitStartMs >= (b._startMs - 120000) && visitStartMs <= b._endMs;
                    });
                    
                    if (foundBlock) {
                        foundBlock.visits.push(visitShift);
                    } else {
                        const orphanEndMs = exit ? (exit._computedTime || parseStringDate(exit.fecha, exit.hora)?.getTime() || visitStartMs) : visitStartMs;
                        userShiftBlocks[email].push({
                            entry: { fecha: entry.fecha, hora: entry.hora, localidad: 'Turno Huérfano' },
                            exit: { fecha: exit?.fecha || entry.fecha, hora: exit?.hora || entry.hora, localidad: 'Turno Huérfano' },
                            email,
                            visits: [visitShift],
                            _startMs: visitStartMs,
                            _endMs: orphanEndMs,
                            isOrphanVisitBlock: true
                        });
                    }
                });

                const maxVisits = Math.max(
                    1,
                    ...Object.values(userShiftBlocks).flatMap(blocks => blocks.map(b => b.visits.length))
                );

                const visitHeaders = [];
                for (let i = 1; i <= maxVisits; i++) {
                    visitHeaders.push(
                        `Hora Ingreso (Cliente ${i})`, 
                        `Localidad (Ingreso ${i})`, 
                        `Hora Salida (Cliente ${i})`, 
                        `Localidad (Salida ${i})`,
                        `Tiempo Trabajado Cliente ${i} (Horas)`
                    );
                }

                headers = [
                    'Usuario', 'Nombres', 'Apellidos', 'Día',
                    'Fecha Entrada (Turno)', 'Hora Entrada', 'Localidad Entrada',
                    'Fecha Salida (Turno)', 'Hora Salida', 'Localidad Salida',
                    ...visitHeaders,
                    'Total Horas Efectivas (Suma Clientes)', 'Tiempo en Transporte (Horas)', 'Total Horas Trabajadas (Bruto)', 'Descuento Almuerzo', 'Total Horas Trabajadas (Neto)', 'Comentario Admin 1', 'Comentario Admin 2'
                ];

                Object.keys(userShiftBlocks).forEach(email => {
                    const emp = employeesMap[email] || { firstName: '', lastName: '' };
                    const blocks = userShiftBlocks[email];
                    
                    blocks.forEach(block => {
                        if (block.visits.length === 0) return; // Solo turnos con visitas en detalles
                        
                        let diaStr = '-';
                        if (block.entry?.fecha) {
                            const d = parseSpanishDate(block.entry.fecha);
                            diaStr = (d && !isNaN(d.getTime())) ? dayFormatter.format(d) : block.entry.fecha;
                        }

                        let totalHorasTrabajadas = 0;
                        let clipInfo = null;
                        const sDt = block.entry ? parseStringDate(block.entry.fecha, block.entry.hora) : null;
                        const eDt = block.exit ? parseStringDate(block.exit.fecha, block.exit.hora) : null;
                        if (!block.isOrphanVisitBlock && sDt && eDt) {
                            clipInfo = (start || end) ? clipShiftToDateRange(sDt, eDt, start, end) : { start: sDt, end: eDt, allowLunchInClip: true, fullDurationMins: (eDt - sDt) / 60000 };
                            if (clipInfo) {
                                totalHorasTrabajadas = calcClippedDurationHrs(clipInfo.start, clipInfo.end, true);
                            }
                        }

                        let sumOfVisitsHrs = 0;
                        const visitRowsData = block.visits.map(v => {
                            let visitTimeHrs = 0;
                            if (v.entry && v.exit) {
                                visitTimeHrs = calcClippedVisitDurationHrs(v.entry.fecha, v.entry.hora, v.exit.fecha, v.exit.hora);
                                sumOfVisitsHrs += visitTimeHrs;
                            }
                            return { ...v, visitTimeHrs: parseFloat(visitTimeHrs.toFixed(2)) };
                        });

                        let horasTransporte = totalHorasTrabajadas - sumOfVisitsHrs;
                        if (horasTransporte < 0) horasTransporte = 0;

                        const rowData = [
                            email, emp.firstName, emp.lastName, diaStr,
                            block.entry?.fecha || '-', block.entry?.hora || '-', (block.entry?.localidad || block.entry?.ubicacion) || '-',
                            block.exit?.fecha || '-', block.exit?.hora || '-', (block.exit?.localidad || block.exit?.ubicacion) || '-'
                        ];

                        for (let i = 0; i < maxVisits; i++) {
                            const v = visitRowsData[i];
                            if (v) {
                                rowData.push(
                                    v.entry?.hora || '-', 
                                    (v.entry?.localidad || v.entry?.ubicacion) || '-',
                                    v.exit?.hora || '-', 
                                    (v.exit?.localidad || v.exit?.ubicacion) || '-',
                                    v.visitTimeHrs
                                );
                            } else {
                                rowData.push('-', '-', '-', '-', '-');
                            }
                        }

                        let totalHorasNeto = totalHorasTrabajadas;
                        let lunchDeducted = 'No';
                        if (clipInfo && totalHorasTrabajadas > 0) {
                            const fullRoundedHrs = calcClippedDurationHrs(sDt, eDt, true);
                            const { shouldDeduct, lunchMins } = evaluateLunchForDuration(
                                fullRoundedHrs,
                                sDt,
                                block.exit,
                                clipInfo.allowLunchInClip
                            );
                            if (shouldDeduct) {
                                const actualDeductionHrs = Math.min(totalHorasTrabajadas, lunchMins / 60);
                                totalHorasNeto = Math.max(0, totalHorasTrabajadas - actualDeductionHrs);
                                lunchDeducted = `Sí (${Math.round(actualDeductionHrs * 60)} min)`;
                            }
                        }

                        rowData.push(
                            parseFloat(sumOfVisitsHrs.toFixed(2)),
                            parseFloat(horasTransporte.toFixed(2)),
                            parseFloat(totalHorasTrabajadas.toFixed(2)),
                            lunchDeducted,
                            parseFloat(totalHorasNeto.toFixed(2)),
                            (block.entry?.comentarioAdmin && block.exit?.comentarioAdmin) ? block.entry.comentarioAdmin : (block.entry?.comentarioAdmin || block.exit?.comentarioAdmin || '-'),
                            (block.entry?.comentarioAdmin && block.exit?.comentarioAdmin) ? block.exit.comentarioAdmin : '-'
                        );
                        rows.push(rowData);
                    });
                });

            } else if (attendanceReportType === 'tiempo_efectivo_cliente_resumen') {
                let visitasLogs = preloadedVisitas || await getAllVisitLogs({ startISO: startDate || null, endISO: endDate || null });

                if (csvUserFilter.trim()) {
                    const needle = csvUserFilter.trim().toLowerCase();
                    visitasLogs = visitasLogs.filter(log => matchesUserFilter(log.usuario, needle));
                }

                visitasLogs.sort((a, b) => {
                    const msA = a._computedTime || parseStringDate(a.fecha, a.hora)?.getTime() || 0;
                    const msB = b._computedTime || parseStringDate(b.fecha, b.hora)?.getTime() || 0;
                    return msA - msB;
                });

                const visitasShifts = pairVisitasConLimite(visitasLogs);
                const summaryObj = {};
                const ensureSummaryUser = (emailKey) => {
                    if (!summaryObj[emailKey]) {
                        summaryObj[emailKey] = {
                            clientesVisitados: 0,
                            tiempoClientesHrs: 0,
                            horasTotalesHrs: 0,
                            horasAlmuerzoHrs: 0,
                            tiempoRealHrs: 0,
                            comments: []
                        };
                    }
                    return summaryObj[emailKey];
                };

                visitasShifts.forEach(({ entry, exit, email }) => {
                    if (!entry || !exit) return;
                    const sV = parseStringDate(entry.fecha, entry.hora);
                    const eV = parseStringDate(exit.fecha, exit.hora);
                    if (!sV || !eV) return;
                    const clippedV = (start || end) ? clipShiftToDateRange(sV, eV, start, end) : { start: sV, end: eV };
                    if (!clippedV) return;
                    const sUser = ensureSummaryUser(email);
                    sUser.clientesVisitados++;
                    sUser.tiempoClientesHrs += calcClippedDurationHrs(clippedV.start, clippedV.end, false);
                });

                shifts.forEach(({ entry, exit, email }) => {
                    if (entry && exit) {
                        const sDt = parseStringDate(entry.fecha, entry.hora);
                        const eDt = parseStringDate(exit.fecha, exit.hora);
                        const clipInfo = (start || end) ? clipShiftToDateRange(sDt, eDt, start, end) : { start: sDt, end: eDt, allowLunchInClip: true, fullDurationMins: (eDt - sDt) / 60000 };
                        if (!clipInfo) return;
                        const brutoHrs = calcClippedDurationHrs(clipInfo.start, clipInfo.end, true);
                        let netoHrs = brutoHrs;
                        let lunchHrs = 0;
                        const fullRoundedHrs = calcClippedDurationHrs(sDt, eDt, true);
                        const { shouldDeduct, lunchMins } = evaluateLunchForDuration(
                            fullRoundedHrs,
                            sDt,
                            exit,
                            clipInfo.allowLunchInClip
                        );
                        if (shouldDeduct && brutoHrs > 0) {
                            lunchHrs = Math.min(brutoHrs, lunchMins / 60);
                            netoHrs = Math.max(0, brutoHrs - lunchHrs);
                        }
                        const sUser = ensureSummaryUser(email);
                        sUser.horasTotalesHrs += brutoHrs;
                        sUser.horasAlmuerzoHrs += lunchHrs;
                        sUser.tiempoRealHrs += netoHrs;
                        if (entry?.comentarioAdmin) sUser.comments.push(entry.comentarioAdmin);
                        if (exit?.comentarioAdmin) sUser.comments.push(exit.comentarioAdmin);
                    }
                });

                if (Object.keys(summaryObj).length === 0) {
                    alert('No hay registros en este rango para armar el resumen.');
                    setExporting(false);
                    return;
                }

                headers = ['Usuario', 'Nombres', 'Apellidos', 'Clientes Visitados', 'Total Horas Efectivas (Suma Clientes)', 'Horas Totales Trabajadas (Bruto)', 'Tiempo en Transporte (Horas)', 'Total Horas Almuerzo', 'Total Horas Trabajadas (Neto)', 'Comentario Admin 1', 'Comentario Admin 2'];
                rows = Object.keys(summaryObj).sort().map(email => {
                    const emp = employeesMap[email] || { firstName: '', lastName: '' };
                    const s = summaryObj[email];
                    
                    let horasTransporte = s.horasTotalesHrs - s.tiempoClientesHrs;
                    if (horasTransporte < 0) horasTransporte = 0;

                    return [
                        email, emp.firstName, emp.lastName,
                        s.clientesVisitados,
                        parseFloat(s.tiempoClientesHrs.toFixed(2)),
                        parseFloat(s.horasTotalesHrs.toFixed(2)),
                        parseFloat(horasTransporte.toFixed(2)),
                        parseFloat(s.horasAlmuerzoHrs.toFixed(2)),
                        parseFloat(s.tiempoRealHrs.toFixed(2)),
                        ([...new Set(s.comments)].filter(Boolean)[0] || '-'),
                        ([...new Set(s.comments)].filter(Boolean).slice(1).join(' | ') || '-')
                    ];
                });

            } else if (attendanceReportType === 'tiempo_efectivo_cliente_dias') {
                let visitasLogs = preloadedVisitas || await getAllVisitLogs({ startISO: startDate || null, endISO: endDate || null });

                if (csvUserFilter.trim()) {
                    const needle = csvUserFilter.trim().toLowerCase();
                    visitasLogs = visitasLogs.filter(log => matchesUserFilter(log.usuario, needle));
                }
                if (visitasLogs.length === 0) { alert('No hay registros de visitas en este rango para armar el reporte.'); setExporting(false); return; }

                visitasLogs.sort((a, b) => {
                    const msA = a._computedTime || parseStringDate(a.fecha, a.hora)?.getTime() || 0;
                    const msB = b._computedTime || parseStringDate(b.fecha, b.hora)?.getTime() || 0;
                    return msA - msB;
                });

                const visitasShifts = pairVisitasConLimite(visitasLogs);

                let filteredVisitasShifts = visitasShifts;
                if (start || end) {
                    const startBound = start ? new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0) : null;
                    const endBound = end ? new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59, 59, 999) : null;
                    filteredVisitasShifts = visitasShifts.filter(vs => {
                        const sV = vs.entry ? parseStringDate(vs.entry.fecha, vs.entry.hora) : null;
                        const eV = vs.exit ? parseStringDate(vs.exit.fecha, vs.exit.hora) : sV;
                        if (!sV) return false;
                        if (startBound && eV < startBound) return false;
                        if (endBound && sV > endBound) return false;
                        return true;
                    });
                }

                const userShiftBlocks = {};
                shifts.forEach(shift => {
                    const { entry, exit, email } = shift;
                    if (!email || !entry) return;
                    if (!userShiftBlocks[email]) userShiftBlocks[email] = [];
                    const _startMs = entry._computedTime || parseStringDate(entry.fecha, entry.hora)?.getTime() || 0;
                    const _endMs = exit ? (exit._computedTime || parseStringDate(exit.fecha, exit.hora)?.getTime() || Infinity) : Infinity;
                    userShiftBlocks[email].push({ entry, exit, email, visits: [], _startMs, _endMs });
                });

                filteredVisitasShifts.forEach(visitShift => {
                    const { entry, exit, email } = visitShift;
                    if (!email || !entry) return;
                    if (!userShiftBlocks[email]) userShiftBlocks[email] = [];
                    
                    const visitStartMs = entry._computedTime || parseStringDate(entry.fecha, entry.hora)?.getTime() || 0;
                    
                    let foundBlock = userShiftBlocks[email].find(b => {
                        return visitStartMs >= (b._startMs - 120000) && visitStartMs <= b._endMs;
                    });
                    
                    if (foundBlock) {
                        foundBlock.visits.push(visitShift);
                    } else {
                        const orphanEndMs = exit ? (exit._computedTime || parseStringDate(exit.fecha, exit.hora)?.getTime() || visitStartMs) : visitStartMs;
                        userShiftBlocks[email].push({
                            entry: { fecha: entry.fecha, hora: entry.hora, localidad: 'Turno Huérfano' },
                            exit: { fecha: exit?.fecha || entry.fecha, hora: exit?.hora || entry.hora, localidad: 'Turno Huérfano' },
                            email,
                            visits: [visitShift],
                            _startMs: visitStartMs,
                            _endMs: orphanEndMs,
                            isOrphanVisitBlock: true
                        });
                    }
                });

                headers = ['Usuario', 'Nombres', 'Apellidos', 'Día', 'Fecha Entrada (Turno)', 'Clientes Visitados', 'Total Horas Efectivas (Suma Clientes)', 'Horas Totales Trabajadas (Bruto)', 'Tiempo en Transporte (Horas)', 'Descuento Almuerzo', 'Horas Totales Trabajadas (Neto)', 'Comentario Admin 1', 'Comentario Admin 2'];

                Object.keys(userShiftBlocks).forEach(email => {
                    const emp = employeesMap[email] || { firstName: '', lastName: '' };
                    const blocks = userShiftBlocks[email];
                    
                    blocks.forEach(block => {
                        let diaStr = '-';
                        if (block.entry?.fecha) {
                            const d = parseSpanishDate(block.entry.fecha);
                            diaStr = (d && !isNaN(d.getTime())) ? dayFormatter.format(d) : block.entry.fecha;
                        }

                        let totalVisitasHrs = 0;
                        block.visits.forEach(({ entry, exit }) => {
                            if (entry && exit) {
                                totalVisitasHrs += calcClippedVisitDurationHrs(entry.fecha, entry.hora, exit.fecha, exit.hora);
                            }
                        });

                        let horasTotalesBruto = 0;
                        let horasNeto = 0;
                        let lunchActualMins = 0;
                        if (!block.isOrphanVisitBlock && block.entry && block.exit) {
                            const sDt = parseStringDate(block.entry.fecha, block.entry.hora);
                            const eDt = parseStringDate(block.exit.fecha, block.exit.hora);
                            const clipInfo = (start || end) ? clipShiftToDateRange(sDt, eDt, start, end) : { start: sDt, end: eDt, allowLunchInClip: true, fullDurationMins: (eDt - sDt) / 60000 };
                            if (clipInfo) {
                                horasTotalesBruto = calcClippedDurationHrs(clipInfo.start, clipInfo.end, true);
                                horasNeto = horasTotalesBruto;
                                const fullRoundedHrs = calcClippedDurationHrs(sDt, eDt, true);
                                const { shouldDeduct, lunchMins } = evaluateLunchForDuration(
                                    fullRoundedHrs,
                                    sDt,
                                    block.exit,
                                    clipInfo.allowLunchInClip
                                );
                                if (shouldDeduct && horasTotalesBruto > 0) {
                                    const actualDeductionHrs = Math.min(horasTotalesBruto, lunchMins / 60);
                                    horasNeto = Math.max(0, horasTotalesBruto - actualDeductionHrs);
                                    lunchActualMins = Math.round(actualDeductionHrs * 60);
                                }
                            }
                        }

                        let horasTransporte = horasTotalesBruto - totalVisitasHrs;
                        if (horasTransporte < 0) horasTransporte = 0;

                        if (horasTotalesBruto === 0 && totalVisitasHrs === 0) return;

                        rows.push([
                            email, emp.firstName, emp.lastName, diaStr, block.entry?.fecha || '-',
                            block.visits.length,
                            parseFloat(totalVisitasHrs.toFixed(2)),
                            parseFloat(horasTotalesBruto.toFixed(2)),
                            parseFloat(horasTransporte.toFixed(2)),
                            lunchActualMins > 0 ? `Sí (${lunchActualMins} min)` : 'No',
                            parseFloat(horasNeto.toFixed(2)),
                            (block.entry?.comentarioAdmin && block.exit?.comentarioAdmin) ? block.entry.comentarioAdmin : (block.entry?.comentarioAdmin || block.exit?.comentarioAdmin || '-'),
                            (block.entry?.comentarioAdmin && block.exit?.comentarioAdmin) ? block.exit.comentarioAdmin : '-'
                        ]);
                    });
                });

            } else if (attendanceReportType === 'estandar') {
                headers = ['Usuario', 'Nombres', 'Apellidos', 'Dia Entrada', 'Fecha Entrada', 'Hora Entrada', 'Localidad Entrada', 'Fecha Salida', 'Hora Salida', 'Localidad Salida', 'Almuerzo', 'Horas (sin descontar almuerzo)', 'Horas (descontando almuerzo)', 'Observación', 'Comentario Admin 1', 'Comentario Admin 2'];
                rows = shifts.map(({ entry, exit, email }) => {
                    const emp = employeesMap[email] || { firstName: '', lastName: '' };
                    let dia = '-';
                    if (entry?.fecha) {
                        const d = parseSpanishDate(entry.fecha);
                        dia = (d && !isNaN(d.getTime())) ? dayFormatter.format(d) : '-';
                    }
                    let horasSinDescontar = 0;
                    let horasDescontando = 0;
                    let lunch = 'No';
                    if (entry && exit) {
                        const sDt = parseStringDate(entry.fecha, entry.hora);
                        const eDt = parseStringDate(exit.fecha, exit.hora);
                        const clipInfo = (start || end) ? clipShiftToDateRange(sDt, eDt, start, end) : { start: sDt, end: eDt, allowLunchInClip: true, fullDurationMins: (eDt - sDt) / 60000 };
                        if (clipInfo) {
                            const calc = calculateLaborHours(clipInfo.start, clipInfo.end, {
                                ...effectiveTimeConfig,
                                applyLunchOverride: exit?.applyLunch,
                                _lunchRefDate: sDt,
                                _lunchEvaluationMinutes: clipInfo.fullDurationMins,
                                _disableLunchForClip: !clipInfo.allowLunchInClip
                            });
                            if (!calc.error) {
                                horasSinDescontar = parseFloat((calc.raw.totalSinDescontarMins / 60).toFixed(2));
                                horasDescontando = parseFloat((calc.raw.totalMins / 60).toFixed(2));
                                if (calc.appliedLunchDeduction && calc.raw.actualLunchDeductedMins > 0) {
                                    lunch = `Sí (${Math.round(calc.raw.actualLunchDeductedMins)} min)`;
                                }
                            }
                        }
                    }
                    const obsEnv = [entry?.observacion, exit?.observacion].filter(Boolean).join(' | ') || '-';
                    return [
                        email, emp.firstName, emp.lastName, dia,
                        entry?.fecha || '-', entry?.hora || '-', (entry?.localidad || entry?.ubicacion) || '-',
                        exit?.fecha || '-', exit?.hora || '-', (exit?.localidad || exit?.ubicacion) || '-',
                        lunch, horasSinDescontar, horasDescontando, obsEnv,
                        (entry?.comentarioAdmin && exit?.comentarioAdmin) ? entry.comentarioAdmin : (entry?.comentarioAdmin || exit?.comentarioAdmin || '-'),
                        (entry?.comentarioAdmin && exit?.comentarioAdmin) ? exit.comentarioAdmin : '-'
                    ];
                });
            } else if (attendanceReportType === 'detallado_horas') {
                headers = ['Usuario', 'Nombres', 'Apellidos', 'Dia', 'F. Ingreso', 'H. Ingreso', 'F. Salida', 'H. Salida', 'Almuerzo Aplicado', 'Diurnas', 'Nocturnas', 'Dom Diu', 'Dom Noc', 'Total (sin descontar almuerzo)', 'Total (descontando almuerzo)', 'Observación', 'Comentario Admin 1', 'Comentario Admin 2'];
                rows = shifts.map(({ entry, exit, email }) => {
                    const emp = employeesMap[email] || { firstName: '', lastName: '' };
                    let dia = '-';
                    if (entry?.fecha) {
                        const d = parseSpanishDate(entry.fecha);
                        dia = (d && !isNaN(d.getTime())) ? dayFormatter.format(d) : '-';
                    }
                    let h = { diurnas: '-', nocturnas: '-', domDiurnas: '-', domNocturnas: '-', totalHHMM: '-' };
                    let lunchApplied = 'No';
                    let totalSinDescontar = '-';
                    let totalDescontando = '-';
                    if (entry && exit) {
                        const sDt = parseStringDate(entry.fecha, entry.hora);
                        const eDt = parseStringDate(exit.fecha, exit.hora);
                        const clipInfo = (start || end) ? clipShiftToDateRange(sDt, eDt, start, end) : { start: sDt, end: eDt, allowLunchInClip: true, fullDurationMins: (eDt - sDt) / 60000 };
                        if (clipInfo) {
                            const calc = calculateLaborHours(clipInfo.start, clipInfo.end, {
                                ...effectiveTimeConfig,
                                applyLunchOverride: exit?.applyLunch,
                                _lunchRefDate: sDt,
                                _lunchEvaluationMinutes: clipInfo.fullDurationMins,
                                _disableLunchForClip: !clipInfo.allowLunchInClip
                            });
                            if (!calc.error) {
                                h = calc.format;
                                if (calc.appliedLunchDeduction && calc.raw.actualLunchDeductedMins > 0) {
                                    lunchApplied = `Sí (${Math.round(calc.raw.actualLunchDeductedMins)} min)`;
                                }
                                totalSinDescontar = parseFloat((calc.raw.totalSinDescontarMins / 60).toFixed(2));
                                totalDescontando = parseFloat((calc.raw.totalMins / 60).toFixed(2));
                            }
                        }
                    }
                    const obsEnv = [entry?.observacion, exit?.observacion].filter(Boolean).join(' | ') || '-';
                    return [
                        email, emp.firstName, emp.lastName, dia,
                        entry?.fecha || '-', entry?.hora || '-', exit?.fecha || '-', exit?.hora || '-',
                        lunchApplied, h.diurnas, h.nocturnas, h.domDiurnas, h.domNocturnas, totalSinDescontar, totalDescontando, obsEnv,
                        (entry?.comentarioAdmin && exit?.comentarioAdmin) ? entry.comentarioAdmin : (entry?.comentarioAdmin || exit?.comentarioAdmin || '-'),
                        (entry?.comentarioAdmin && exit?.comentarioAdmin) ? exit.comentarioAdmin : '-'
                    ];
                });
            } else {
                // Resumen
                headers = ['Usuario', 'Nombres', 'Apellidos', 'Diu', 'Noc', 'Dom Diu', 'Dom Noc', 'Total Horas Almuerzo', 'Total (sin descontar almuerzo)', 'Total (descontando almuerzo)', 'Comentario Admin 1', 'Comentario Admin 2'];
                const summary = {};
                shifts.forEach(({ entry, exit, email }) => {
                    if (!summary[email]) summary[email] = { u: email, fn: employeesMap[email]?.firstName || '', ln: employeesMap[email]?.lastName || '', d: 0, n: 0, dd: 0, dn: 0, lunchMinsTotal: 0, totalSinDescontarMins: 0, comments: [] };
                    if (entry && exit) {
                        const sDt = parseStringDate(entry.fecha, entry.hora);
                        const eDt = parseStringDate(exit.fecha, exit.hora);
                        const clipInfo = (start || end) ? clipShiftToDateRange(sDt, eDt, start, end) : { start: sDt, end: eDt, allowLunchInClip: true, fullDurationMins: (eDt - sDt) / 60000 };
                        if (!clipInfo) return;
                        const calc = calculateLaborHours(clipInfo.start, clipInfo.end, {
                            ...effectiveTimeConfig,
                            applyLunchOverride: exit?.applyLunch,
                            _lunchRefDate: sDt,
                            _lunchEvaluationMinutes: clipInfo.fullDurationMins,
                            _disableLunchForClip: !clipInfo.allowLunchInClip
                        });
                        if (!calc.error) {
                            summary[email].d += calc.raw.diurnas;
                            summary[email].n += calc.raw.nocturnas;
                            summary[email].dd += calc.raw.domDiurnas;
                            summary[email].dn += calc.raw.domNocturnas;
                            summary[email].lunchMinsTotal += calc.raw.actualLunchDeductedMins;
                            summary[email].totalSinDescontarMins += calc.raw.totalSinDescontarMins;
                            if (entry?.comentarioAdmin) summary[email].comments.push(entry.comentarioAdmin);
                            if (exit?.comentarioAdmin) summary[email].comments.push(exit.comentarioAdmin);
                        }
                    }
                });
                rows = Object.values(summary).map(s => [
                    s.u, s.fn, s.ln,
                    parseFloat((s.d / 60).toFixed(2)),
                    parseFloat((s.n / 60).toFixed(2)),
                    parseFloat((s.dd / 60).toFixed(2)),
                    parseFloat((s.dn / 60).toFixed(2)),
                    parseFloat((s.lunchMinsTotal / 60).toFixed(2)),
                    parseFloat((s.totalSinDescontarMins / 60).toFixed(2)),
                    parseFloat(((s.d + s.n + s.dd + s.dn) / 60).toFixed(2)),
                    ([...new Set(s.comments)].filter(Boolean)[0] || '-'),
                    ([...new Set(s.comments)].filter(Boolean).slice(1).join(' | ') || '-')
                ]);
            }

            // Post-procesar comentarios: Cambiar títulos a "Comentario 1" y "Comentario 2"
            // y remover columna 2 si en ningún día se registró un segundo comentario.
            if (headers && headers.length >= 2) {
                const h1 = headers[headers.length - 2];
                const h2 = headers[headers.length - 1];
                if (h1 === 'Comentario Admin 1' && h2 === 'Comentario Admin 2') {
                    const hasComment2 = rows.some(row => {
                        const val = row[row.length - 1];
                        return val && val !== '-';
                    });

                    if (hasComment2) {
                        headers[headers.length - 2] = 'Comentario 1';
                        headers[headers.length - 1] = 'Comentario 2';
                    } else {
                        headers.pop();
                        headers[headers.length - 1] = 'Comentario 1';
                        rows.forEach(row => {
                            row.pop();
                        });
                    }
                }
            }

            const ts = `${getTodayColombiaISO().replace(/-/g, '')}_${String(new Date().getHours()).padStart(2, '0')}${String(new Date().getMinutes()).padStart(2, '0')}`;
            if (exportFormatAttendance === 'xlsx') {
                exportToExcelHTML(`turnos_${ts}.xlsx`, headers, rows);
            } else {
                const escape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
                const csvContent = '\ufeff' + [headers.join(','), ...rows.map(r => r.map(escape).join(','))].join('\n');
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }));
                link.download = `turnos_${ts}.csv`;
                link.click();
            }
        } catch (error) {
            console.error('Error detallado exportando asistencia:', error);
            alert(formatExportError('Error al exportar informe de asistencia', error));
        } finally {
            setExporting(false);
        }
    };

    const exportIncidentsToCSV = async () => {
        setExportingIncidents(true);
        try {
            await getCloudSentinelState(true).catch(() => null);
            const incidentRange = { startISO: incidentStartDate || null, endISO: incidentEndDate || null };
            let incidents = await getAllIncidentLogs(incidentRange);

            // NEW: Fetch photo URLs from the 'fotos' collection to match legacy online records
            // Since the app saves the incident first and uploads the photo asynchronously, 
            // the 'incidents' doc often lacks the 'fotoURL'. The 'fotos' collection holds the truth.
            try {
                const photosDocs = (incidentStartDate || incidentEndDate)
                    ? (await getDocsInTimestampRange('fotos', { ...incidentRange, bufferBeforeDays: 2, bufferAfterDays: 7 }))
                        .docs.filter(d => d.data().tipo === 'incidente')
                    : (await getDocs(query(collection(db, 'fotos'), where('tipo', '==', 'incidente')))).docs;
                const photosSnap = { docs: photosDocs };
                const photoMap = new Map();
                console.log(`[DEBUG] Se extrajeron ${photosSnap.docs.length} fotos con tipo 'incidente' de Firebase.`);
                photosSnap.docs.forEach(d => {
                    const data = d.data();
                    if (data.email && data.fecha && data.hora && data.url) {
                        const key = `${data.email.trim().toLowerCase()}_${data.fecha.trim()}_${data.hora.trim()}`;
                        photoMap.set(key, data.url);
                    }
                });
                
                console.log(`[DEBUG] Mapa de fotos creado con ${photoMap.size} elementos únicas.`);
                // Assign to incidents
                let emparejados = 0;
                incidents.forEach(inc => {
                    if (!inc.fotoURL) {
                        const incEmail = (inc.usuario || '').trim().toLowerCase();
                        const incFecha = (inc.fecha || '').trim();
                        const key = `${incEmail}_${incFecha}_${(inc.hora || '').trim()}`;
                        if (photoMap.has(key)) {
                            inc.fotoURL = photoMap.get(key);
                            emparejados++;
                        } else if (inc.horaOriginal) {
                            const keyOrig = `${incEmail}_${incFecha}_${String(inc.horaOriginal).trim()}`;
                            if (photoMap.has(keyOrig)) {
                                inc.fotoURL = photoMap.get(keyOrig);
                                emparejados++;
                            }
                        }
                    }
                });
                console.log(`[DEBUG] Total Novedades: ${incidents.length}. Emparejadas con éxito: ${emparejados}`);
            } catch (photoErr) {
                console.error("Error recuperando las fotos vinculadas a las novedades:", photoErr);
            }


            // Ordenamiento por Usuario(A-Z) y luego Fecha(Desc)
            incidents.sort((a, b) => {
                const userA = (a.usuario || '').toLowerCase();
                const userB = (b.usuario || '').toLowerCase();
                if (userA !== userB) return userA.localeCompare(userB);

                const timeA = a.timestamp ? (a.timestamp.toMillis ? a.timestamp.toMillis() : new Date(a.timestamp).getTime()) : 0;
                const timeB = b.timestamp ? (b.timestamp.toMillis ? b.timestamp.toMillis() : new Date(b.timestamp).getTime()) : 0;
                return timeB - timeA;
            });

            if (incidentStartDate || incidentEndDate) {
                incidents = incidents.filter(inc => {
                    const d = parseSpanishDate(inc.fecha);
                    if (!d) return false;
                    const t = d.getTime();
                    const start = incidentStartDate ? new Date(incidentStartDate + 'T00:00:00').getTime() : 0;
                    const end = incidentEndDate ? new Date(incidentEndDate + 'T23:59:59').getTime() : Infinity;
                    return t >= start && t <= end;
                });
            }
            if (incidentCsvUserFilter.trim()) {
                const needle = incidentCsvUserFilter.trim().toLowerCase();
                const initialEmpMap = await getEmployeesMap();
                const employeesMap = await ensureEmployeesForLogs(incidents, initialEmpMap);
                incidents = incidents.filter(inc => {
                    const email = (inc.usuario || '').toLowerCase();
                    const emp = employeesMap[email] || {};
                    const fullName = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.toLowerCase();
                    return email.includes(needle) || fullName.includes(needle);
                });
            }
            if (incidents.length === 0) { alert('No hay novedades.'); return; }

            const headers = ['Usuario', 'Fecha', 'Hora', 'Localidad', 'Descripcion', 'Foto'];
            const rows = incidents.map(inc => [inc.usuario || '', inc.fecha || '', inc.hora || '', inc.localidad || inc.ubicacion || '', inc.descripcion || '', inc.fotoURL || 'Sin foto']);
            const ts = `${getTodayColombiaISO().replace(/-/g, '')}_${String(new Date().getHours()).padStart(2, '0')}${String(new Date().getMinutes()).padStart(2, '0')}`;
            if (exportFormatIncidents === 'xlsx') {
                exportToExcelHTML(`novedades_${ts}.xlsx`, headers, rows);
            } else {
                const escape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
                const csvContent = '\ufeff' + [headers.join(','), ...rows.map(r => r.map(escape).join(','))].join('\n');
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }));
                link.download = `novedades_${ts}.csv`;
                link.click();
            }
        } catch (error) {
            console.error('Error detallado exportando novedades:', error);
            alert(formatExportError('Error al exportar novedades', error));
        } finally {
            setExportingIncidents(false);
        }
    };

    if (loading && !storageConfig) {
        return <div className="min-h-screen flex items-center justify-center"><Loader2 size={40} className="animate-spin text-blue-600" /></div>;
    }

    return (
        <div className="min-h-screen bg-gradient-to-b from-[#3C7DA6] to-[#6FAF6B] p-6">
            <div className={modoGerencialActivo && pestanaActiva === 'gerencial' ? "max-w-7xl mx-auto transition-all" : "max-w-6xl mx-auto transition-all"}>
                <div className="flex flex-wrap justify-between items-center mb-8 gap-4">
                    <h1 className="text-3xl font-bold text-gray-800 flex items-center gap-2">
                        <FileText size={30} className="text-blue-600" />
                        Centro de Informes y Reportes
                        <span className="text-[10px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full font-mono ml-2 border border-gray-200">v{import.meta.env.VITE_APP_VERSION}</span>
                    </h1>

                    {/* 🔐 PESTAÑAS CONDICIONALES: Solo visibles si modoGerencialActivo está encendido */}
                    {modoGerencialActivo && (
                        <div className="flex items-center bg-white/90 backdrop-blur p-1 rounded-2xl shadow-lg border border-white/60 gap-1 animate-in fade-in duration-300">
                            <button
                                onClick={() => cambiarPestana('descargas')}
                                className={`px-4 py-2 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-2 transition ${
                                    pestanaActiva === 'descargas'
                                        ? 'bg-blue-600 text-white shadow-md'
                                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100/70'
                                }`}
                            >
                                <FileText size={16} /> Descargas y Archivos
                            </button>
                            <button
                                onClick={() => cambiarPestana('gerencial')}
                                className={`px-4 py-2 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-2 transition ${
                                    pestanaActiva === 'gerencial'
                                        ? 'bg-blue-600 text-white shadow-md'
                                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100/70'
                                }`}
                            >
                                <TrendingUp size={16} /> Tablero Gerencial
                            </button>
                        </div>
                    )}

                    <button onClick={() => navigate('/login')} className="px-6 py-2.5 bg-white text-gray-800 font-bold flex items-center gap-2 rounded-xl border border-gray-100 shadow-lg hover:bg-gray-50 transition whitespace-nowrap">
                        <ArrowLeft size={20} /> Volver
                    </button>
                </div>

                {/* CONTENIDO: Alterna entre el nuevo Tablero Gerencial o el centro actual de descargas */}
                {modoGerencialActivo && pestanaActiva === 'gerencial' ? (
                    <TableroGerencial />
                ) : (
                    <>
                        {/* 1. EXPORTAR FOTOS / EVIDENCIAS */}
                        <div className="bg-white rounded-xl shadow-2xl p-6 mb-6 border-l-4 border-blue-500">
                            <div className="flex justify-between items-start mb-4">
                                <h2 className="text-xl font-bold text-gray-800 flex items-center gap-2">
                                    <Image size={24} className="text-blue-600" /> Evidencias Fotográficas
                                </h2>
                                {storageConfig && (storageConfig.saveAsistencia || storageConfig.saveIncidentes || storageConfig.saveRuta) && (
                                    <button onClick={handleManualCleanup} disabled={cleaningStorage} className="text-xs bg-red-50 text-red-600 px-3 py-1.5 rounded-lg border border-red-200 hover:bg-red-100 font-bold flex items-center gap-1">
                                        {cleaningStorage ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />} Limpiar Fotos Antiguas
                                    </button>
                                )}
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4 items-end">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Fecha Inicio</label>
                                    <input type="date" value={photoDesde} onChange={e => setPhotoDesde(e.target.value)} className="w-full px-4 py-2 border rounded-lg" />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Fecha Fin</label>
                                    <input type="date" value={photoHasta} onChange={e => setPhotoHasta(e.target.value)} className="w-full px-4 py-2 border rounded-lg" />
                                </div>
                                <button
                                    disabled={photoSearching || !photoDesde || !photoHasta}
                                    onClick={async () => {
                                        setPhotoSearching(true); setPhotoMsg('Buscando...'); setPhotoProgress({ current: 0, total: 0 });
                                        try {
                                            const lista = await listPhotosByFilter({ tipo: photoTipo, desde: new Date(photoDesde + 'T00:00:00'), hasta: new Date(photoHasta + 'T23:59:59'), filtroUsuario: photoFiltroUser });
                                            if (lista.length === 0) { setPhotoMsg('No se encontraron fotos.'); return; }
                                            setPhotoMsg(`Descargando ${lista.length} fotos...`);
                                            const { zipBlob, addedCount } = await downloadPhotosAsZip(lista, (c, t) => setPhotoProgress({ current: c, total: t }));
                                            const link = document.createElement('a'); link.href = URL.createObjectURL(zipBlob); link.download = `fotos_${photoDesde}_${photoHasta}.zip`; link.click();
                                            setPhotoMsg(`✅ Descargadas ${addedCount} fotos.`);
                                        } catch (e) { setPhotoMsg('❌ Error: ' + e.message); console.error('Error en descarga de fotos:', e); } finally { setPhotoSearching(false); }
                                    }}
                                    className="w-full py-2 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 flex items-center justify-center gap-2"
                                >
                                    {photoSearching ? <Loader2 size={20} className="animate-spin" /> : <Download size={20} />} Descargar Fotos
                                </button>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <select value={photoTipo} onChange={e => setPhotoTipo(e.target.value)} className="w-full px-4 py-2 border rounded-lg">
                                    <option value="ambos">Todo (Asistencia + Novedades)</option>
                                    <option value="asistencia">Solo Asistencia</option>
                                    <option value="incidentes">Solo Novedades</option>
                                    {storageConfig?.ruta_active && (
                                        <option value="visitas">Solo Visitas en Clientes (Ruta)</option>
                                    )}
                                </select>
                                <input type="text" placeholder="Correo o dominio (opcional)" value={photoFiltroUser} onChange={e => setPhotoFiltroUser(e.target.value)} className="w-full px-4 py-2 border rounded-lg" />
                            </div>
                            {photoSearching && photoProgress.total > 0 && (
                                <div className="mt-4"><div className="w-full bg-gray-100 h-2 rounded-full overflow-hidden"><div className="bg-blue-600 h-full transition-all" style={{ width: `${(photoProgress.current / photoProgress.total) * 100}%` }}></div></div><p className="text-xs text-gray-500 mt-1">Progreso: {photoProgress.current} / {photoProgress.total}</p></div>
                            )}
                            <p className="text-sm text-gray-500 mt-2">{photoMsg}</p>
                        </div>

                        {/* 2. EXPORTAR ASISTENCIA */}
                        <div className="bg-white rounded-xl shadow-2xl p-6 mb-6 border-l-4 border-green-500">
                            <h2 className="text-xl font-bold text-gray-800 mb-4 flex items-center gap-2"><Download size={24} className="text-green-600" /> Reportes de Asistencia</h2>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                                <div><label className="text-sm">Desde</label><input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                                <div><label className="text-sm">Hasta</label><input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                                <div><label className="text-sm">Filtro Usuario</label><input type="text" value={csvUserFilter} onChange={e => setCsvUserFilter(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                            </div>
                            <div className="flex gap-4 flex-wrap">
                                <select value={attendanceReportType} onChange={e => setAttendanceReportType(e.target.value)} className="flex-1 px-4 py-2 border rounded-lg min-w-[200px]">
                                    <option value="estandar">Detallado Estándar</option>
                                    <option value="detallado_horas">Discriminado por tipos de horas (Colombia)</option>
                                    <option value="resumen">Resumen General por Empleado</option>
                                    {storageConfig?.ruta_active && (
                                        <>
                                            <option value="tiempo_efectivo_cliente">Tiempo Efectivo en Cliente (Modo Ruta) - Detallado</option>
                                            <option value="tiempo_efectivo_cliente_resumen">Tiempo Efectivo en Cliente (Modo Ruta) - Resumido</option>
                                            <option value="tiempo_efectivo_cliente_dias">Tiempo Efectivo en Cliente (Modo Ruta) - Por Días</option>
                                            <option value="control_detallado_jornada">Control Detallado de Jornada y Ruta (Por Días)</option>
                                            <option value="control_consolidado_jornada">Control Consolidado por Jornada y Ruta (Por Empleado)</option>
                                        </>
                                    )}
                                </select>
                                <select value={exportFormatAttendance} onChange={e => setExportFormatAttendance(e.target.value)} className="px-4 py-2 border rounded-lg">
                                    <option value="csv">CSV</option>
                                    <option value="xlsx">Excel</option>
                                </select>
                                <button onClick={exportToCSV} disabled={exporting} className="px-8 py-2 bg-green-600 text-white font-bold rounded-lg hover:bg-green-700 flex items-center gap-2 shadow-md">
                                    {exporting ? <Loader2 size={20} className="animate-spin" /> : <FileText size={20} />} Generar Reporte
                                </button>
                            </div>

                            <div className="mt-8 pt-6 border-t border-red-50 flex items-center justify-between">
                                <div><h3 className="text-red-700 font-bold text-sm">Limpieza de Historial</h3><p className="text-xs text-gray-500">Borra definitivamente los registros en el rango de fechas seleccionado.</p></div>
                                <button onClick={handleBulkDelete} disabled={deleting || !startDate || !endDate} className="px-4 py-2 bg-red-100 text-red-700 rounded-lg font-bold hover:bg-red-200 transition">
                                    {deleting ? 'Borrando...' : 'Borrar Rango'}
                                </button>
                            </div>
                        </div>

                        {/* 3. EXPORTAR NOVEDADES */}
                        <div className="bg-white rounded-xl shadow-2xl p-6 mb-6 border-l-4 border-orange-400">
                            <h2 className="text-xl font-bold text-gray-800 mb-4 flex items-center gap-2"><TriangleAlert size={24} className="text-orange-500" /> Reporte de Novedades</h2>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                                <div><label className="text-sm">Desde</label><input type="date" value={incidentStartDate} onChange={e => setIncidentStartDate(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                                <div><label className="text-sm">Hasta</label><input type="date" value={incidentEndDate} onChange={e => setIncidentEndDate(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                                <div><label className="text-sm">Usuario</label><input type="text" value={incidentCsvUserFilter} onChange={e => setIncidentCsvUserFilter(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                            </div>
                            <div className="flex gap-4 flex-wrap justify-end">
                                <select value={exportFormatIncidents} onChange={e => setExportFormatIncidents(e.target.value)} className="px-4 py-2 border rounded-lg">
                                    <option value="csv">CSV</option>
                                    <option value="xlsx">XLSX</option>
                                </select>
                                <button onClick={exportIncidentsToCSV} disabled={exportingIncidents} className="px-8 py-2 bg-orange-600 text-white font-bold rounded-lg hover:bg-orange-700 flex items-center gap-2 shadow-md">
                                    {exportingIncidents ? <Loader2 size={20} className="animate-spin" /> : <Download size={20} />} Exportar
                                </button>
                            </div>
                            <div className="mt-4 pt-4 border-t border-red-50 flex items-center justify-between">
                                <p className="text-xs text-gray-500">Borrar novedades permanentemente en el rango de fechas.</p>
                                <button onClick={handleBulkDeleteIncidents} disabled={deletingIncidents || !incidentStartDate || !incidentEndDate} className="px-4 py-2 bg-red-100 text-red-700 rounded-lg font-bold hover:bg-red-200 transition">Borrar Rango</button>
                            </div>
                        </div>
                        
                        {/* 3.1. EXPORTAR VISITAS (MODO RUTA) */}
                        {storageConfig?.ruta_active && (
                            <div className="bg-white rounded-xl shadow-2xl p-6 mb-6 border-l-4 border-blue-400">
                                <h2 className="text-xl font-bold text-gray-800 mb-4 flex items-center gap-2"><Navigation size={24} className="text-blue-500" /> Reporte de Visitas a Clientes</h2>
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                                    <div><label className="text-sm">Desde</label><input type="date" value={visitStartDate} onChange={e => setVisitStartDate(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                                    <div><label className="text-sm">Hasta</label><input type="date" value={visitEndDate} onChange={e => setVisitEndDate(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                                    <div><label className="text-sm">Usuario</label><input type="text" value={visitCsvUserFilter} onChange={e => setVisitCsvUserFilter(e.target.value)} className="w-full px-4 py-2 border rounded-lg" /></div>
                                </div>
                                <div className="flex gap-4 flex-wrap justify-end">
                                    <select value={exportFormatVisits} onChange={e => setExportFormatVisits(e.target.value)} className="px-4 py-2 border rounded-lg">
                                        <option value="csv">CSV</option>
                                        <option value="xlsx">XLSX</option>
                                    </select>
                                    <button onClick={handleExportVisitas} disabled={exportingVisits} className="px-8 py-2 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 flex items-center gap-2 shadow-md">
                                        {exportingVisits ? <Loader2 size={20} className="animate-spin" /> : <Download size={20} />} Exportar
                                    </button>
                                </div>
                                <div className="mt-4 pt-4 border-t border-red-50 flex items-center justify-between">
                                    <p className="text-xs text-gray-500">Borrar visitas permanentemente en el rango de fechas.</p>
                                    <button onClick={handleBulkDeleteVisitas} disabled={deletingVisits || !visitStartDate || !visitEndDate} className="px-4 py-2 bg-red-100 text-red-700 rounded-lg font-bold hover:bg-red-200 transition">
                                        {deletingVisits ? 'Borrando...' : 'Borrar Rango'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* 3.2 REPORTE DE INCONSISTENCIAS (SEGURIDAD Y RRHH) */}
                        <div className="bg-white rounded-xl shadow-2xl p-6 mb-6 border-l-4 border-red-600">
                            <h2 className="text-xl font-bold text-gray-800 mb-2 flex items-center gap-2">
                                <AlertTriangle size={24} className="text-red-600" /> Reporte de Inconsistencias (Evidencia Laboral y Seguridad)
                            </h2>
                            <p className="text-xs text-gray-500 mb-4">
                                Genera un informe ejecutivo de 10 columnas en español claro, listo para análisis de Gestión Humana y confrontación en descargos (Fake GPS, fotos de pantallas, manipulación horaria y evidencias fotográficas).
                            </p>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                                <div><label className="text-sm">Desde</label><input type="date" value={incStartDate} onChange={e => setIncStartDate(e.target.value)} className="w-full px-4 py-2 border border-red-300 rounded-lg focus:ring-red-500" /></div>
                                <div><label className="text-sm">Hasta</label><input type="date" value={incEndDate} onChange={e => setIncEndDate(e.target.value)} className="w-full px-4 py-2 border border-red-300 rounded-lg focus:ring-red-500" /></div>
                                <div><label className="text-sm">Usuario</label><input type="text" value={incCsvUserFilter} onChange={e => setIncCsvUserFilter(e.target.value)} className="w-full px-4 py-2 border border-red-300 rounded-lg focus:ring-red-500" placeholder="Opcional..." /></div>
                            </div>
                            <div className="flex gap-4 flex-wrap justify-end">
                                <select value={exportFormatInc} onChange={e => setExportFormatInc(e.target.value)} className="px-4 py-2 border border-red-300 rounded-lg">
                                    <option value="csv">CSV</option>
                                    <option value="xlsx">Excel</option>
                                </select>
                                <button onClick={handleExportInconsistencias} disabled={exportingInc} className="px-8 py-2 bg-red-600 text-white font-bold rounded-lg hover:bg-red-700 flex items-center gap-2 shadow-md">
                                    {exportingInc ? <Loader2 size={20} className="animate-spin" /> : <Download size={20} />} Exportar
                                </button>
                            </div>
                        </div>

                        {/* 4. GESTIÓN DE EMPLEADOS */}
                        <div className="bg-white rounded-xl shadow-2xl p-6 mb-12 border-l-4 border-emerald-500">
                            <h2 className="text-xl font-bold text-gray-800 mb-4 flex items-center gap-2"><UserMinus size={24} className="text-emerald-600" /> Personal y Empleados</h2>
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end mb-4">
                                <div className="md:col-span-2">
                                    <label className="text-sm">Usuario</label>
                                    <input type="text" placeholder="Filtrar por email..." value={filterEmail} onChange={e => setFilterEmail(e.target.value)} className="w-full px-4 py-2 border rounded-lg" />
                                </div>
                                <div className="md:col-span-2 flex gap-2">
                                    <select value={exportFormatEmployees} onChange={e => setExportFormatEmployees(e.target.value)} className="border rounded-lg px-2">
                                        <option value="csv">CSV</option>
                                        <option value="xlsx">XLSX</option>
                                    </select>
                                    <button onClick={exportEmployeesToCSV} disabled={exportingEmployees} className="flex-1 bg-blue-600 text-white py-2 rounded-lg font-bold hover:bg-blue-700 flex justify-center gap-2">
                                        {exportingEmployees ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />} Exportar
                                    </button>
                                </div>
                            </div>
                            <div className="mt-4 pt-4 border-t border-red-50 flex items-center justify-between">
                                <p className="text-xs text-gray-500">Eliminar permanentemente a un empleado del sistema.</p>
                                <button onClick={() => setShowDeleteModal(true)} className="px-4 py-2 bg-red-100 text-red-700 rounded-lg font-bold hover:bg-red-200 transition flex items-center gap-2">
                                    <Trash2 size={16} /> Borrar Empleado
                                </button>
                            </div>
                        </div>
                    </>
                )}
            </div>

            <DeleteEmployeeModal isOpen={showDeleteModal} onClose={() => setShowDeleteModal(false)} />
        </div>
    );
}
