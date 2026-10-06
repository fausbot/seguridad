// src/components/informes/ModalInformeEjecutivo.jsx
import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
    X, Printer, FileText, CheckSquare, Square, Building2,
    Clock, Users, TrendingUp, TrendingDown, Truck, Sun,
    Moon, Calendar, SlidersHorizontal, Eye, RefreshCw, AlertCircle,
    MapPin, Phone, Mail, Award, Coffee, BarChart3, PieChart
} from 'lucide-react';

const STORAGE_PREFS_KEY = 'cf_informe_ejecutivo_prefs';

const defaultPrefs = {
    tipoOperacion: 'auto', // 'auto' | 'fijo' | 'ruta'
    incluirPortada: true,
    incluirTablaComparativa: true,
    incluirRanking: true,
    rankingOrden: 'desc', // 'desc' (mas horas) | 'asc' (deficit)
    rankingCantidad: 'top10', // 'top5' | 'top10' | 'todos'
    incluirComposicion: true,
    composicionCriterio: 'servicio', // 'servicio' | 'almuerzo' | 'traslado' | 'total'
    composicionEnfoque: 'top10_max', // 'top10_max' | 'top10_min'
    incluirRecargos: true,
    // ── Selectores de Gráficas para el PDF ──
    graficaRanking: true,          // Gráfica de barras de Ranking vs Base
    graficaComposicionDona: true,  // Gráfica dona de Composición de Jornada
    graficaRecargosDona: true,     // Gráfica dona de Recargos de Ley
    graficaRecargosBarras: false,  // Gráfica barras apiladas de recargos por colaborador
    graficaRutas: false            // Gráfica de eficiencia en rutas
};

/**
 * Dona Visual pura en SVG para el Informe PDF
 */
function DonutVisual({ items = [], total = 0, totalLabel = 'TOTAL', unit = 'h', subtext = '100%' }) {
    const size = 150;
    const strokeWidth = 22;
    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    let accumulated = 0;

    return (
        <div className="relative flex items-center justify-center w-[150px] h-[150px] shrink-0">
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="transform -rotate-90">
                <circle cx={size / 2} cy={size / 2} r={radius} stroke="#F1F5F9" strokeWidth={strokeWidth} fill="transparent" />
                {items.map(item => {
                    if (item.horas === 0) return null;
                    const gap = items.filter(i => i.horas > 0).length > 1 ? 3 : 0;
                    const arcLength = Math.max(2, ((item.porcentaje / 100) * circumference) - gap);
                    const dashArray = `${arcLength} ${circumference}`;
                    const dashOffset = -((accumulated / 100) * circumference + (gap / 2));
                    accumulated += item.porcentaje;
                    return (
                        <circle
                            key={item.id}
                            cx={size / 2}
                            cy={size / 2}
                            r={radius}
                            stroke={item.color}
                            strokeWidth={strokeWidth}
                            strokeDasharray={dashArray}
                            strokeDashoffset={dashOffset}
                            fill="transparent"
                        />
                    );
                })}
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-1 pointer-events-none">
                <span className="text-[8px] font-black text-slate-400 uppercase tracking-tight leading-tight">{totalLabel}</span>
                <span className="text-sm font-black text-slate-900 leading-tight">{total} {unit}</span>
                <span className="text-[8px] text-slate-500 font-medium">{subtext}</span>
            </div>
        </div>
    );
}

/**
 * Membrete Compacto Reutilizable para Páginas Siguientes (2, 3...)
 */
function MembreteCompacto({ company, monthLabel }) {
    return (
        <div className="border-b border-slate-300 pb-2 mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
                <img src={company.logoUrl} alt="Logo" className="h-6 w-auto object-contain rounded" />
                <span className="font-black text-xs text-slate-900 uppercase tracking-tight">{company.nombre}</span>
                <span className="text-[10px] text-slate-500">• NIT: {company.nit}</span>
            </div>
            <span className="text-[10px] font-bold text-slate-600">
                Informe Ejecutivo • Periodo: {monthLabel}
            </span>
        </div>
    );
}

/**
 * Barras Visuales de Ranking vs Meta Base para el PDF
 */
function RankingVisualBars({ list = [], basePeriodHours = 168 }) {
    if (!list || !list.length) return null;
    const maxHoras = Math.max(...list.map(e => e.horasNetas || 0), basePeriodHours * 1.15, 10);

    return (
        <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/40 space-y-2 break-inside-avoid">
            <div className="flex items-center justify-between text-[10px] font-bold text-slate-600 pb-1.5 border-b border-slate-200 flex-wrap gap-2">
                <span className="uppercase tracking-wider font-black text-slate-700 flex items-center gap-1.5">
                    <BarChart3 size={13} className="text-blue-600" /> Comparativa Visual de Horas vs. Meta Base ({basePeriodHours}h)
                </span>
                <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded inline-block" style={{ backgroundColor: '#10B981' }} /> Superó Meta
                    </span>
                    <span className="flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded inline-block" style={{ backgroundColor: '#F43F5E' }} /> Con Déficit
                    </span>
                    <span className="text-purple-700 font-black">Meta Legal: {basePeriodHours}h</span>
                </div>
            </div>
            <div className="space-y-1.5 pt-1">
                {list.map((emp, idx) => {
                    const ratio = Math.min(100, Math.max(3, ((emp.horasNetas || 0) / maxHoras) * 100));
                    const hasExtra = (emp.horasNetas || 0) >= basePeriodHours;
                    const barColorHex = hasExtra ? '#10B981' : '#F43F5E';

                    return (
                        <div key={emp.email || idx} className="flex items-center text-xs gap-2 py-0.5">
                            <span className="w-5 text-[10px] font-bold text-slate-400 text-right">#{idx + 1}</span>
                            <span className="w-36 font-bold text-slate-800 truncate text-[11px]" title={emp.nombre}>{emp.nombre}</span>
                            <div className="flex-1 h-3.5 bg-slate-200 rounded-md overflow-hidden" style={{ backgroundColor: '#E2E8F0' }}>
                                <div
                                    className="h-full rounded-md transition-all"
                                    style={{
                                        width: `${ratio}%`,
                                        backgroundColor: barColorHex,
                                        WebkitPrintColorAdjust: 'exact',
                                        printColorAdjust: 'exact'
                                    }}
                                />
                            </div>
                            <span className="w-16 text-right text-[11px] font-black text-slate-900">{emp.horasNetas} h</span>
                            <span className={`w-14 text-right text-[10px] font-bold ${emp.balance >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                                {emp.balance >= 0 ? `+${emp.balance}h` : `${emp.balance}h`}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

/**
 * Barras Apiladas de Recargos de Nómina por Colaborador para el PDF
 */
function RecargosVisualBars({ list = [] }) {
    if (!list || !list.length) return null;
    const maxHoras = Math.max(...list.map(e => (e.diurnas || 0) + (e.nocturnas || 0) + (e.domDiurnas || 0) + (e.domNocturnas || 0)), 10);

    return (
        <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/40 space-y-2 break-inside-avoid">
            <div className="flex items-center justify-between text-[10px] font-bold text-slate-600 pb-1.5 border-b border-slate-200 flex-wrap gap-2">
                <span className="uppercase tracking-wider font-black text-slate-700 flex items-center gap-1.5">
                    <BarChart3 size={13} className="text-purple-600" /> Recargos de Nómina por Colaborador (Barras Apiladas)
                </span>
                <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded inline-block" style={{ backgroundColor: '#2563EB' }} /> Diurna (100%)</span>
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded inline-block" style={{ backgroundColor: '#C026D3' }} /> Nocturna (35%)</span>
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded inline-block" style={{ backgroundColor: '#EA580C' }} /> Fest. Diurna (75%)</span>
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded inline-block" style={{ backgroundColor: '#DC2626' }} /> Fest. Nocturna (110%)</span>
                </div>
            </div>
            <div className="space-y-1.5 pt-1">
                {list.map((emp, idx) => {
                    const total = (emp.diurnas || 0) + (emp.nocturnas || 0) + (emp.domDiurnas || 0) + (emp.domNocturnas || 0);
                    const pD = ((emp.diurnas || 0) / maxHoras) * 100;
                    const pN = ((emp.nocturnas || 0) / maxHoras) * 100;
                    const pDD = ((emp.domDiurnas || 0) / maxHoras) * 100;
                    const pDN = ((emp.domNocturnas || 0) / maxHoras) * 100;
                    const recargosTotal = (emp.nocturnas || 0) + (emp.domDiurnas || 0) + (emp.domNocturnas || 0);

                    return (
                        <div key={emp.email || idx} className="flex items-center text-xs gap-2 py-0.5">
                            <span className="w-5 text-[10px] font-bold text-slate-400 text-right">#{idx + 1}</span>
                            <span className="w-36 font-bold text-slate-800 truncate text-[11px]" title={emp.nombre}>{emp.nombre}</span>
                            <div className="flex-1 h-3.5 bg-slate-200 rounded-md overflow-hidden flex" style={{ backgroundColor: '#E2E8F0' }}>
                                {pD > 0 && <div className="h-full" style={{ width: `${pD}%`, backgroundColor: '#2563EB' }} title={`Diurnas: ${emp.diurnas}h`} />}
                                {pN > 0 && <div className="h-full" style={{ width: `${pN}%`, backgroundColor: '#C026D3' }} title={`Nocturnas: ${emp.nocturnas}h`} />}
                                {pDD > 0 && <div className="h-full" style={{ width: `${pDD}%`, backgroundColor: '#EA580C' }} title={`Fest. Diurnas: ${emp.domDiurnas}h`} />}
                                {pDN > 0 && <div className="h-full" style={{ width: `${pDN}%`, backgroundColor: '#DC2626' }} title={`Fest. Nocturnas: ${emp.domNocturnas}h`} />}
                            </div>
                            <span className="w-16 text-right text-[11px] font-black text-slate-900">{total.toFixed(1)} h</span>
                            {recargosTotal > 0 ? (
                                <span className="w-16 text-right text-[9px] font-bold text-orange-600">Rec: +{recargosTotal.toFixed(1)}h</span>
                            ) : (
                                <span className="w-16 text-right text-[9px] text-slate-400">Sin recargos</span>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

/**
 * Rendimiento en Ruta para el PDF
 */
function RutasVisual({ list = [] }) {
    if (!list || !list.length) return null;
    const enRuta = list.filter(e => (e.horasTraslado > 0 || e.totalVisitas > 0));
    if (!enRuta.length) return null;

    return (
        <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/40 space-y-2 break-inside-avoid">
            <div className="flex items-center justify-between text-[10px] font-bold text-slate-600 pb-1.5 border-b border-slate-200 flex-wrap gap-2">
                <span className="uppercase tracking-wider font-black text-slate-700 flex items-center gap-1.5">
                    <Truck size={13} className="text-emerald-600" /> Rendimiento en Ruta: Visitas vs. Tiempos de Viaje
                </span>
                <span className="text-slate-500">{enRuta.length} colaboradores con ruta</span>
            </div>
            <div className="space-y-1 pt-1">
                {enRuta.slice(0, 8).map((emp, idx) => (
                    <div key={emp.email || idx} className="flex items-center justify-between text-xs py-1 border-b border-slate-100 last:border-none">
                        <div className="flex items-center gap-2">
                            <span className="w-5 text-[10px] font-bold text-slate-400 text-right">#{idx + 1}</span>
                            <span className="font-bold text-slate-800 text-[11px]">{emp.nombre}</span>
                        </div>
                        <div className="flex items-center gap-4 text-[11px]">
                            <span className="font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                                {emp.totalVisitas || 0} visitas
                            </span>
                            <span className="font-bold text-indigo-700">{emp.horasTraslado || 0} h ruta</span>
                            <span className="font-bold text-slate-700">{emp.horasServicio || 0} h clientes</span>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}

export default function ModalInformeEjecutivo({
    isOpen,
    onClose,
    currentPeriodData,       // { kpis, employeesList, basePeriodHours, monthLabel, startDate, endDate }
    previousPeriodData = null // { kpis, employeesList, basePeriodHours, monthLabel, startDate, endDate }
}) {
    const curKpis = currentPeriodData?.kpis;
    const curMonthLabel = currentPeriodData?.monthLabel || 'Periodo Actual';
    const prevMonthLabel = previousPeriodData?.monthLabel || 'Periodo Anterior';

    // ── Datos Corporativos del .env ──────────────────────────────────────────
    const company = {
        nombre: import.meta.env.VITE_CLIENT_NAME || 'PROPIEDAD HORIZONTAL JJ',
        nit: import.meta.env.VITE_CLIENT_NIT || '999.999.999-6',
        direccion: import.meta.env.VITE_CLIENT_ADDRESS || 'Carrera 28b No 72 - 69',
        telefono: import.meta.env.VITE_CLIENT_PHONE || '3158059309',
        ciudad: import.meta.env.VITE_CLIENT_CITY || 'Bogotá D.C.',
        repLegal: import.meta.env.VITE_CLIENT_REP_LEGAL || 'Mario Maria Mendez Muñoz',
        email: import.meta.env.VITE_CLIENT_EMAIL || 'contacto@empresa.com',
        logoUrl: import.meta.env.VITE_CLIENT_LOGO_URL || '/logo.jpg'
    };

    const fechaEmision = useMemo(() => {
        return new Intl.DateTimeFormat('es-CO', {
            timeZone: 'America/Bogota',
            dateStyle: 'full',
            timeStyle: 'short'
        }).format(new Date());
    }, []);

    // ── Detección Automática de Operación (Puesto Fijo vs. Ruta) ─────────────
    const autoDetectedMode = useMemo(() => {
        const visitas = currentPeriodData?.kpis?.totalVisitas || 0;
        const traslados = currentPeriodData?.kpis?.totalTraslado || 0;
        return (visitas > 0 || traslados > 0) ? 'ruta' : 'fijo';
    }, [currentPeriodData]);

    // ── Preferencias del Informe (Cargadas de localStorage) ──────────────────
    const [prefs, setPrefs] = useState(() => {
        try {
            const saved = localStorage.getItem(STORAGE_PREFS_KEY);
            if (saved) return { ...defaultPrefs, ...JSON.parse(saved) };
        } catch (e) {
            console.error('Error cargando preferencias de informe:', e);
        }
        return defaultPrefs;
    });

    // Guardar cambios en localStorage
    useEffect(() => {
        try {
            localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(prefs));
        } catch (e) {
            console.error('Error guardando preferencias:', e);
        }
    }, [prefs]);

    const activeMode = prefs.tipoOperacion === 'auto' ? autoDetectedMode : prefs.tipoOperacion;

    const updatePref = (key, value) => {
        setPrefs(prev => ({ ...prev, [key]: value }));
    };

    // ── 1. Métricas Comparativas Calculadas (Mes Actual vs. Anterior) ─────────
    const comparativaData = useMemo(() => {
        const curKpi = currentPeriodData?.kpis || {};
        const prevKpi = previousPeriodData?.kpis || {};
        const curList = currentPeriodData?.employeesList || [];
        const prevList = previousPeriodData?.employeesList || [];

        const curTotalDias = curList.reduce((acc, e) => acc + (e.diasTrabajados || 0), 0);
        const prevTotalDias = prevList.reduce((acc, e) => acc + (e.diasTrabajados || 0), 0);

        const curDiurnas = curList.reduce((acc, e) => acc + (e.diurnas || 0), 0);
        const prevDiurnas = prevList.reduce((acc, e) => acc + (e.diurnas || 0), 0);

        const curNocturnas = curList.reduce((acc, e) => acc + (e.nocturnas || 0), 0);
        const prevNocturnas = prevList.reduce((acc, e) => acc + (e.nocturnas || 0), 0);

        const curFestivas = curList.reduce((acc, e) => acc + (e.domDiurnas || 0) + (e.domNocturnas || 0), 0);
        const prevFestivas = prevList.reduce((acc, e) => acc + (e.domDiurnas || 0) + (e.domNocturnas || 0), 0);

        const curPromHoras = curList.length ? (curKpi.totalLaboradas || 0) / curList.length : 0;
        const prevPromHoras = prevList.length ? (prevKpi.totalLaboradas || 0) / prevList.length : 0;

        const curConNocturnas = curList.filter(e => (e.nocturnas || 0) > 0).length;
        const prevConNocturnas = prevList.filter(e => (e.nocturnas || 0) > 0).length;

        // Lista de indicadores
        const rows = [
            {
                categoria: 'I. VOLUMEN LABORAL Y FUERZA DE TRABAJO',
                nombre: 'Colaboradores Activos en Periodo',
                unidad: 'pers.',
                prev: prevList.length,
                cur: curList.length
            },
            {
                categoria: 'I. VOLUMEN LABORAL Y FUERZA DE TRABAJO',
                nombre: 'Total Horas Netas Laboradas',
                unidad: 'h',
                prev: prevKpi.totalLaboradas || 0,
                cur: curKpi.totalLaboradas || 0
            },
            {
                categoria: 'I. VOLUMEN LABORAL Y FUERZA DE TRABAJO',
                nombre: 'Promedio Horas por Colaborador',
                unidad: 'h',
                prev: parseFloat(prevPromHoras.toFixed(2)),
                cur: parseFloat(curPromHoras.toFixed(2))
            },
            {
                categoria: 'I. VOLUMEN LABORAL Y FUERZA DE TRABAJO',
                nombre: 'Total Días de Turno Laborados',
                unidad: 'días',
                prev: prevTotalDias,
                cur: curTotalDias
            },
            {
                categoria: 'I. VOLUMEN LABORAL Y FUERZA DE TRABAJO',
                nombre: 'Total Horas Brutas (Marcadas)',
                unidad: 'h',
                prev: prevKpi.totalBrutas || 0,
                cur: curKpi.totalBrutas || 0
            },
            {
                categoria: 'I. VOLUMEN LABORAL Y FUERZA DE TRABAJO',
                nombre: 'Total Horas de Almuerzo',
                unidad: 'h',
                prev: prevKpi.totalAlmuerzo || 0,
                cur: curKpi.totalAlmuerzo || 0
            }
        ];

        // Si es operación en ruta, agregar métricas de ruta
        if (activeMode === 'ruta') {
            rows.push(
                {
                    categoria: 'II. OPERACIÓN EN RUTA Y CLIENTES (LOGÍSTICA)',
                    nombre: 'Total Visitas a Clientes',
                    unidad: 'visitas',
                    prev: prevKpi.totalVisitas || 0,
                    cur: curKpi.totalVisitas || 0
                },
                {
                    categoria: 'II. OPERACIÓN EN RUTA Y CLIENTES (LOGÍSTICA)',
                    nombre: 'Tiempo Efectivo en Clientes (Servicio)',
                    unidad: 'h',
                    prev: prevKpi.totalServicio || 0,
                    cur: curKpi.totalServicio || 0
                },
                {
                    categoria: 'II. OPERACIÓN EN RUTA Y CLIENTES (LOGÍSTICA)',
                    nombre: 'Tiempo en Traslados (Ruta / Tráfico)',
                    unidad: 'h',
                    prev: prevKpi.totalTraslado || 0,
                    cur: curKpi.totalTraslado || 0
                },
                {
                    categoria: 'II. OPERACIÓN EN RUTA Y CLIENTES (LOGÍSTICA)',
                    nombre: 'Proporción Tiempo en Clientes vs Traslados',
                    unidad: '%',
                    prev: prevKpi.porcentajeEnClientes || 0,
                    cur: curKpi.porcentajeEnClientes || 0
                },
                {
                    categoria: 'II. OPERACIÓN EN RUTA Y CLIENTES (LOGÍSTICA)',
                    nombre: 'Colaboradores con Visitas en Campo',
                    unidad: 'pers.',
                    prev: prevKpi.empleadosEnRuta || 0,
                    cur: curKpi.empleadosEnRuta || 0
                }
            );
        }

        // Métricas de Cumplimiento y Recargos
        rows.push(
            {
                categoria: activeMode === 'ruta' ? 'III. CUMPLIMIENTO Y RECARGOS DE LEY' : 'II. CUMPLIMIENTO Y RECARGOS DE LEY',
                nombre: 'Colaboradores con Horas Extras',
                unidad: 'pers.',
                prev: prevKpi.empleadosConExtras || 0,
                cur: curKpi.empleadosConExtras || 0
            },
            {
                categoria: activeMode === 'ruta' ? 'III. CUMPLIMIENTO Y RECARGOS DE LEY' : 'II. CUMPLIMIENTO Y RECARGOS DE LEY',
                nombre: 'Colaboradores con Déficit de Jornada',
                unidad: 'pers.',
                prev: prevKpi.empleadosConDeficit || 0,
                cur: curKpi.empleadosConDeficit || 0
            },
            {
                categoria: activeMode === 'ruta' ? 'III. CUMPLIMIENTO Y RECARGOS DE LEY' : 'II. CUMPLIMIENTO Y RECARGOS DE LEY',
                nombre: 'Horas Diurnas Ordinarias',
                unidad: 'h',
                prev: parseFloat(prevDiurnas.toFixed(2)),
                cur: parseFloat(curDiurnas.toFixed(2))
            },
            {
                categoria: activeMode === 'ruta' ? 'III. CUMPLIMIENTO Y RECARGOS DE LEY' : 'II. CUMPLIMIENTO Y RECARGOS DE LEY',
                nombre: 'Horas Nocturnas (Recargo 35%)',
                unidad: 'h',
                prev: parseFloat(prevNocturnas.toFixed(2)),
                cur: parseFloat(curNocturnas.toFixed(2))
            },
            {
                categoria: activeMode === 'ruta' ? 'III. CUMPLIMIENTO Y RECARGOS DE LEY' : 'II. CUMPLIMIENTO Y RECARGOS DE LEY',
                nombre: 'Horas Dominicales y Festivas',
                unidad: 'h',
                prev: parseFloat(prevFestivas.toFixed(2)),
                cur: parseFloat(curFestivas.toFixed(2))
            },
            {
                categoria: activeMode === 'ruta' ? 'III. CUMPLIMIENTO Y RECARGOS DE LEY' : 'II. CUMPLIMIENTO Y RECARGOS DE LEY',
                nombre: 'Personal con Turnos o Horas Nocturnas',
                unidad: 'pers.',
                prev: prevConNocturnas,
                cur: curConNocturnas
            }
        );

        return rows.map(r => {
            const diff = parseFloat((r.cur - r.prev).toFixed(2));
            let pct = null;
            if (r.prev > 0) {
                pct = parseFloat(((diff / r.prev) * 100).toFixed(1));
            } else if (r.cur > 0) {
                pct = 100.0;
            } else {
                pct = 0.0;
            }
            return {
                ...r,
                diff,
                pct
            };
        });
    }, [currentPeriodData, previousPeriodData, activeMode]);

    // ── 2. Ranking de Colaboradores para el Informe ───────────────────────────
    const rankingParaInforme = useMemo(() => {
        const list = currentPeriodData?.employeesList || [];
        if (!list.length) return [];

        let sorted = [...list].sort((a, b) => {
            return prefs.rankingOrden === 'desc'
                ? b.horasNetas - a.horasNetas
                : a.horasNetas - b.horasNetas;
        });

        if (prefs.rankingCantidad === 'top5') return sorted.slice(0, 5);
        if (prefs.rankingCantidad === 'top10') return sorted.slice(0, 10);
        return sorted;
    }, [currentPeriodData, prefs.rankingOrden, prefs.rankingCantidad]);

    // ── 3. Composición de Colaboradores para el Informe ────────────────────────
    const composicionParaInforme = useMemo(() => {
        const list = currentPeriodData?.employeesList || [];
        if (!list.length) return [];

        let sorted = [...list].sort((a, b) => {
            let valA = 0;
            let valB = 0;
            if (prefs.composicionCriterio === 'servicio') {
                valA = a.horasServicio || 0;
                valB = b.horasServicio || 0;
            } else if (prefs.composicionCriterio === 'almuerzo') {
                valA = a.horasAlmuerzo || 0;
                valB = b.horasAlmuerzo || 0;
            } else if (prefs.composicionCriterio === 'traslado') {
                valA = a.horasTraslado || 0;
                valB = b.horasTraslado || 0;
            } else {
                valA = a.horasNetas || 0;
                valB = b.horasNetas || 0;
            }

            return prefs.composicionEnfoque === 'top10_max' ? valB - valA : valA - valB;
        });

        return sorted.slice(0, 10);
    }, [currentPeriodData, prefs.composicionCriterio, prefs.composicionEnfoque]);

    // ── 4. Datos Procesados para las Donas y Gráficas Visuales ───────────────
    const composicionDonaData = useMemo(() => {
        const servicio = curKpis?.totalServicio || 0;
        const traslado = curKpis?.totalTraslado || 0;
        const almuerzo = curKpis?.totalAlmuerzo || 0;
        const total = parseFloat((servicio + traslado + almuerzo).toFixed(2));
        if (total === 0) return { total: 0, items: [] };

        const items = [
            {
                id: 'servicio',
                label: activeMode === 'ruta' ? 'Atención a Clientes' : 'Tiempo en Actividad',
                sublabel: 'Tiempo efectivo de servicio',
                horas: servicio,
                color: '#10B981',
                porcentaje: parseFloat(((servicio / total) * 100).toFixed(1))
            },
            {
                id: 'traslado',
                label: 'Traslados en Ruta',
                sublabel: 'Desplazamientos y carretera',
                horas: traslado,
                color: '#6366F1',
                porcentaje: parseFloat(((traslado / total) * 100).toFixed(1))
            },
            {
                id: 'almuerzo',
                label: 'Almuerzo / Pausas',
                sublabel: 'Pausas y reposo laboral',
                horas: almuerzo,
                color: '#F59E0B',
                porcentaje: parseFloat(((almuerzo / total) * 100).toFixed(1))
            }
        ];
        return { total, items };
    }, [curKpis, activeMode]);

    const recargosDonaData = useMemo(() => {
        const diurnas = curKpis?.totalDiurnas || 0;
        const nocturnas = curKpis?.totalNocturnas || 0;
        const domDiurnas = curKpis?.totalDomDiurnas || 0;
        const domNocturnas = curKpis?.totalDomNocturnas || 0;
        const total = parseFloat((diurnas + nocturnas + domDiurnas + domNocturnas).toFixed(2));
        if (total === 0) return { total: 0, items: [] };

        const items = [
            {
                id: 'diurna',
                label: 'Diurna Ordinaria (100%)',
                sublabel: 'Jornada diurna legal 06:00 a 21:00',
                horas: diurnas,
                color: '#2563EB',
                porcentaje: parseFloat(((diurnas / total) * 100).toFixed(1))
            },
            {
                id: 'nocturna',
                label: 'Nocturna (Recargo 35%)',
                sublabel: 'Jornada nocturna 21:00 a 06:00',
                horas: nocturnas,
                color: '#C026D3',
                porcentaje: parseFloat(((nocturnas / total) * 100).toFixed(1))
            },
            {
                id: 'domDiurna',
                label: 'Dominical/Festiva Diurna (75%)',
                sublabel: 'Descanso remunerado diurno',
                horas: domDiurnas,
                color: '#EA580C',
                porcentaje: parseFloat(((domDiurnas / total) * 100).toFixed(1))
            },
            {
                id: 'domNocturna',
                label: 'Dominical/Festiva Nocturna (110%)',
                sublabel: 'Descanso remunerado nocturno',
                horas: domNocturnas,
                color: '#DC2626',
                porcentaje: parseFloat(((domNocturnas / total) * 100).toFixed(1))
            }
        ];
        return { total, items };
    }, [curKpis]);

    // ── 5. Acción de Imprimir ─────────────────────────────────────────────────
    const handlePrint = () => {
        window.print();
    };

    if (!isOpen) return null;

    return createPortal(
        <div id="modal-informe-portal-root" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-2 sm:p-4 overflow-y-auto print:p-0 print:m-0 print:bg-white print:static print:inset-auto">
            {/* Reglas de Impresión Estrictas: Solo se imprime el informe, la web desaparece al 100% */}
            <style>{`
                @media print {
                    *, *::before, *::after {
                        -webkit-print-color-adjust: exact !important;
                        print-color-adjust: exact !important;
                        color-adjust: exact !important;
                    }
                    html, body {
                        background-color: #ffffff !important;
                        color: #0f172a !important;
                        margin: 0 !important;
                        padding: 0 !important;
                    }
                    /* Ocultar toda la aplicación React web (tablas, filtros, botones del dashboard) */
                    #root {
                        display: none !important;
                    }
                    /* Contenedor del Portal en Impresión */
                    #modal-informe-portal-root {
                        position: static !important;
                        display: block !important;
                        padding: 0 !important;
                        margin: 0 !important;
                        background: #ffffff !important;
                        overflow: visible !important;
                    }
                    #modal-informe-portal-root > div {
                        max-height: none !important;
                        overflow: visible !important;
                        border: none !important;
                        box-shadow: none !important;
                        border-radius: 0 !important;
                        padding: 0 !important;
                        margin: 0 !important;
                        width: 100% !important;
                    }
                    /* Hoja Imprimible Principal - Comienza en Página 1 */
                    #seccion-informe-imprimible {
                        display: block !important;
                        position: static !important;
                        width: 100% !important;
                        margin: 0 !important;
                        padding: 0 4mm !important;
                        background: #ffffff !important;
                        color: #0f172a !important;
                        box-shadow: none !important;
                        border: none !important;
                    }
                    @page {
                        size: letter portrait;
                        margin: 8mm 10mm 10mm 10mm;
                    }
                    .break-inside-avoid {
                        break-inside: avoid !important;
                        page-break-inside: avoid !important;
                    }
                    .salto-pagina {
                        break-before: page !important;
                        page-break-before: always !important;
                    }
                }
            `}</style>

            {/* Contenedor del Modal en pantalla */}
            <div className="bg-white rounded-3xl shadow-2xl border border-gray-200 w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden print:max-w-none print:max-h-none print:shadow-none print:border-none print:rounded-none">

                {/* ── BARRA SUPERIOR DE ACCIONES (SE OCULTA AL IMPRIMIR) ─────── */}
                <div className="p-4 sm:p-6 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 print:hidden">
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 bg-blue-600/30 border border-blue-500/40 rounded-2xl text-blue-400">
                            <FileText size={24} />
                        </div>
                        <div>
                            <h3 className="text-lg sm:text-xl font-black tracking-tight">
                                Generador de Informe Ejecutivo Gerencial
                            </h3>
                            <p className="text-xs text-slate-400">
                                {company.nombre} • Periodo: <b>{curMonthLabel}</b> ({currentPeriodData?.startDate} al {currentPeriodData?.endDate})
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-2.5">
                        <button
                            type="button"
                            onClick={handlePrint}
                            className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-bold text-sm rounded-xl shadow-lg shadow-blue-500/25 flex items-center gap-2 transition"
                        >
                            <Printer size={18} />
                            Imprimir / Guardar en PDF
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            className="p-2.5 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white rounded-xl transition"
                            title="Cerrar"
                        >
                            <X size={20} />
                        </button>
                    </div>
                </div>

                {/* ── PANEL DE CONFIGURACIÓN Y SELECTOR (SE OCULTA AL IMPRIMIR) ─ */}
                <div className="p-4 bg-slate-50 border-b border-gray-200 text-xs text-gray-700 space-y-3 print:hidden">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-gray-500 uppercase tracking-wider flex items-center gap-1.5">
                                <SlidersHorizontal size={14} className="text-blue-600" /> Secciones del Informe:
                            </span>

                            {/* Switch Operación */}
                            <div className="flex items-center bg-white border border-gray-300 rounded-xl p-0.5 shadow-2xs">
                                <button
                                    type="button"
                                    onClick={() => updatePref('tipoOperacion', 'auto')}
                                    className={`px-2.5 py-1 rounded-lg font-bold transition ${prefs.tipoOperacion === 'auto' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:text-gray-900'}`}
                                    title="Detecta automáticamente si la empresa tiene visitas en campo o es de puesto fijo"
                                >
                                    Auto ({autoDetectedMode === 'fijo' ? 'Puesto Fijo' : 'En Ruta'})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => updatePref('tipoOperacion', 'fijo')}
                                    className={`px-2.5 py-1 rounded-lg font-bold transition ${prefs.tipoOperacion === 'fijo' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:text-gray-900'}`}
                                >
                                    Puesto Fijo / Sede
                                </button>
                                <button
                                    type="button"
                                    onClick={() => updatePref('tipoOperacion', 'ruta')}
                                    className={`px-2.5 py-1 rounded-lg font-bold transition ${prefs.tipoOperacion === 'ruta' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:text-gray-900'}`}
                                >
                                    En Ruta / Clientes
                                </button>
                            </div>
                        </div>

                        <span className="text-gray-400 italic">
                            * Los cambios se guardan automáticamente para futuras emisiones.
                        </span>
                    </div>

                    {/* Chips de selección de secciones y gráficas */}
                    <div className="space-y-2.5 pt-1">
                        {/* Fila 1: Tablas y Datos */}
                        <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-slate-500 uppercase tracking-wider text-[11px] w-28 shrink-0 flex items-center gap-1">
                                <FileText size={12} className="text-blue-600" /> Tablas y Datos:
                            </span>
                            <button
                                type="button"
                                onClick={() => updatePref('incluirPortada', !prefs.incluirPortada)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.incluirPortada ? 'bg-blue-50 border-blue-300 text-blue-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.incluirPortada ? <CheckSquare size={13} /> : <Square size={13} />}
                                Portada y KPIs
                            </button>
                            <button
                                type="button"
                                onClick={() => updatePref('incluirTablaComparativa', !prefs.incluirTablaComparativa)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.incluirTablaComparativa ? 'bg-blue-50 border-blue-300 text-blue-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.incluirTablaComparativa ? <CheckSquare size={13} /> : <Square size={13} />}
                                Radiografía Comparativa
                            </button>
                            <button
                                type="button"
                                onClick={() => updatePref('incluirRanking', !prefs.incluirRanking)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.incluirRanking ? 'bg-blue-50 border-blue-300 text-blue-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.incluirRanking ? <CheckSquare size={13} /> : <Square size={13} />}
                                Tabla Ranking ({prefs.rankingCantidad === 'todos' ? 'Todos' : (prefs.rankingCantidad === 'top10' ? 'Top 10' : 'Top 5')})
                            </button>
                            <button
                                type="button"
                                onClick={() => updatePref('incluirComposicion', !prefs.incluirComposicion)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.incluirComposicion ? 'bg-blue-50 border-blue-300 text-blue-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.incluirComposicion ? <CheckSquare size={13} /> : <Square size={13} />}
                                Tabla Composición
                            </button>
                            <button
                                type="button"
                                onClick={() => updatePref('incluirRecargos', !prefs.incluirRecargos)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.incluirRecargos ? 'bg-blue-50 border-blue-300 text-blue-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.incluirRecargos ? <CheckSquare size={13} /> : <Square size={13} />}
                                Tarjetas Recargos
                            </button>
                        </div>

                        {/* Fila 2: Gráficas Visuales para el PDF */}
                        <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-slate-200/70">
                            <span className="font-bold text-slate-500 uppercase tracking-wider text-[11px] w-28 shrink-0 flex items-center gap-1">
                                <BarChart3 size={12} className="text-purple-600" /> Gráficas en PDF:
                            </span>
                            <button
                                type="button"
                                onClick={() => updatePref('graficaRanking', !prefs.graficaRanking)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.graficaRanking ? 'bg-purple-50 border-purple-300 text-purple-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.graficaRanking ? <CheckSquare size={13} /> : <Square size={13} />}
                                Gráfica: Ranking vs Base
                            </button>
                            <button
                                type="button"
                                onClick={() => updatePref('graficaComposicionDona', !prefs.graficaComposicionDona)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.graficaComposicionDona ? 'bg-indigo-50 border-indigo-300 text-indigo-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.graficaComposicionDona ? <CheckSquare size={13} /> : <Square size={13} />}
                                Dona: Composición Jornada
                            </button>
                            <button
                                type="button"
                                onClick={() => updatePref('graficaRecargosDona', !prefs.graficaRecargosDona)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.graficaRecargosDona ? 'bg-purple-50 border-purple-300 text-purple-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.graficaRecargosDona ? <CheckSquare size={13} /> : <Square size={13} />}
                                Dona: Recargos de Ley
                            </button>
                            <button
                                type="button"
                                onClick={() => updatePref('graficaRecargosBarras', !prefs.graficaRecargosBarras)}
                                className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.graficaRecargosBarras ? 'bg-purple-50 border-purple-300 text-purple-800' : 'bg-white border-gray-200 text-gray-400'}`}
                            >
                                {prefs.graficaRecargosBarras ? <CheckSquare size={13} /> : <Square size={13} />}
                                Barras: Recargos por Colaborador
                            </button>
                            {activeMode === 'ruta' && (
                                <button
                                    type="button"
                                    onClick={() => updatePref('graficaRutas', !prefs.graficaRutas)}
                                    className={`px-2.5 py-1 rounded-xl font-bold flex items-center gap-1.5 border transition ${prefs.graficaRutas ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-white border-gray-200 text-gray-400'}`}
                                >
                                    {prefs.graficaRutas ? <CheckSquare size={13} /> : <Square size={13} />}
                                    Gráfica: Eficiencia Rutas
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                {/* ── CUERPO IMPRIMIBLE DEL REPORTE EJECUTIVO (ID UNIFICADO DE IMPRESIÓN) ─ */}
                <div
                    id="seccion-informe-imprimible"
                    className="flex-1 overflow-y-auto p-6 sm:p-10 space-y-6 bg-white print:p-0 print:overflow-visible"
                >

                    {/* ════════════════════════════════════════════════════════════════
                        PÁGINA 1: MEMBRETE CORPORATIVO + RESUMEN KPIS + TABLA COMPARATIVA
                       ════════════════════════════════════════════════════════════════ */}
                    <div className="space-y-5">
                        {/* ══ 1. MEMBRETE CORPORATIVO INSTITUCIONAL OFICIAL ══ */}
                        <div className="border-b-2 border-slate-900 pb-4">
                            <div className="flex items-center justify-between gap-6">
                                {/* Logo Corporativo y Datos Fiscales */}
                                <div className="flex items-center gap-4">
                                    <img
                                        src={company.logoUrl}
                                        alt="Logo Corporativo"
                                        className="h-16 w-auto object-contain max-w-[150px] rounded-lg"
                                        onError={(e) => { e.target.style.display = 'none'; }}
                                    />
                                    <div>
                                        <h1 className="text-xl sm:text-2xl font-black text-slate-900 uppercase tracking-tight">
                                            {company.nombre}
                                        </h1>
                                        <p className="text-xs font-bold text-slate-700">
                                            NIT: {company.nit} • {company.ciudad}
                                        </p>
                                        <p className="text-xs text-slate-500">
                                            {company.direccion} {company.telefono && `• Tel: ${company.telefono}`}
                                        </p>
                                        {company.repLegal && (
                                            <p className="text-[11px] text-slate-400">
                                                Rep. Legal: {company.repLegal}
                                            </p>
                                        )}
                                    </div>
                                </div>

                                {/* Metadatos del Informe */}
                                <div className="text-right text-xs space-y-1 shrink-0">
                                    <span className="inline-block px-3 py-1 bg-slate-900 text-white font-black rounded-lg uppercase tracking-wider text-[10px]">
                                        Informe Ejecutivo Gerencial
                                    </span>
                                    <p className="font-bold text-slate-800 pt-1 text-sm">
                                        Periodo: <span className="text-blue-700 font-black">{curMonthLabel}</span>
                                    </p>
                                    <p className="text-slate-500 text-[11px]">
                                        ({currentPeriodData?.startDate} al {currentPeriodData?.endDate})
                                    </p>
                                    <p className="text-[10px] text-slate-400 pt-0.5">
                                        Emisión: {fechaEmision}
                                    </p>
                                </div>
                            </div>
                        </div>

                        {/* ══ 2. TARJETAS KPI RESUMEN DE OPERACIÓN ══ */}
                        {prefs.incluirPortada && (
                            <div className="space-y-3 break-inside-avoid">
                                <div className="flex items-center justify-between">
                                    <h2 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-2">
                                        <Award size={15} className="text-blue-600" /> Resumen Ejecutivo de Operación
                                    </h2>
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                                        Modalidad: {activeMode === 'fijo' ? 'Puesto Fijo / Sede' : 'Operación en Ruta'}
                                    </span>
                                </div>

                                <div className="grid grid-cols-4 gap-3">
                                    {/* KPI 1: Horas Totales */}
                                    <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/50 flex flex-col justify-between">
                                        <span className="text-[10px] font-bold text-slate-500 uppercase">Horas Netas Totales</span>
                                        <h3 className="text-xl font-black text-slate-900 mt-0.5">
                                            {curKpis?.totalLaboradas || 0} h
                                        </h3>
                                        <div className="mt-1 pt-1 border-t border-slate-200 text-[10px] text-slate-600 flex justify-between">
                                            <span>Brutas: <b>{curKpis?.totalBrutas || 0} h</b></span>
                                            <span>{currentPeriodData?.employeesList?.length || 0} pers.</span>
                                        </div>
                                    </div>

                                    {/* KPI 2: Adaptativo */}
                                    {activeMode === 'ruta' ? (
                                        <div className="p-3 rounded-xl border border-indigo-200 bg-indigo-50/30 flex flex-col justify-between">
                                            <span className="text-[10px] font-bold text-indigo-900 uppercase">Tiempo en Traslados</span>
                                            <h3 className="text-xl font-black text-indigo-700 mt-0.5">
                                                {curKpis?.totalTraslado || 0} h
                                            </h3>
                                            <div className="mt-1 pt-1 border-t border-indigo-100 text-[10px] text-indigo-800 flex justify-between">
                                                <span>Ruta: <b>{curKpis?.porcentajeEnTraslado || 0}%</b></span>
                                                <span>Clientes: <b>{curKpis?.porcentajeEnClientes || 0}%</b></span>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="p-3 rounded-xl border border-blue-200 bg-blue-50/30 flex flex-col justify-between">
                                            <span className="text-[10px] font-bold text-blue-900 uppercase">Promedio / Colaborador</span>
                                            <h3 className="text-xl font-black text-blue-700 mt-0.5">
                                                {currentPeriodData?.employeesList?.length
                                                    ? ((curKpis?.totalLaboradas || 0) / currentPeriodData.employeesList.length).toFixed(1)
                                                    : 0} h
                                            </h3>
                                            <div className="mt-1 pt-1 border-t border-blue-100 text-[10px] text-blue-800 flex justify-between">
                                                <span>Jornada Promedio</span>
                                                <span>Estable</span>
                                            </div>
                                        </div>
                                    )}

                                    {/* KPI 3: Adaptativo */}
                                    {activeMode === 'ruta' ? (
                                        <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/30 flex flex-col justify-between">
                                            <span className="text-[10px] font-bold text-emerald-900 uppercase">Visitas a Clientes</span>
                                            <h3 className="text-xl font-black text-emerald-700 mt-0.5">
                                                {curKpis?.totalVisitas || 0}
                                            </h3>
                                            <div className="mt-1 pt-1 border-t border-emerald-100 text-[10px] text-emerald-800 flex justify-between">
                                                <span>En cliente: <b>{curKpis?.totalServicio || 0} h</b></span>
                                                <span>{curKpis?.empleadosEnRuta || 0} en ruta</span>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/30 flex flex-col justify-between">
                                            <span className="text-[10px] font-bold text-emerald-900 uppercase">Días Totales Turno</span>
                                            <h3 className="text-xl font-black text-emerald-700 mt-0.5">
                                                {currentPeriodData?.employeesList?.reduce((acc, e) => acc + (e.diasTrabajados || 0), 0) || 0} d
                                            </h3>
                                            <div className="mt-1 pt-1 border-t border-emerald-100 text-[10px] text-emerald-800 flex justify-between">
                                                <span>Asistencia activa</span>
                                                <span>Turnos cubiertos</span>
                                            </div>
                                        </div>
                                    )}

                                    {/* KPI 4: Base y Balance */}
                                    <div className="p-3 rounded-xl border border-purple-200 bg-purple-50/30 flex flex-col justify-between">
                                        <span className="text-[10px] font-bold text-purple-900 uppercase">Base Periodo ({curKpis?.basePeriodHours || 0}h)</span>
                                        <h3 className="text-xl font-black text-slate-800 mt-0.5 flex items-center gap-1">
                                            <span className="text-emerald-700">+{curKpis?.empleadosConExtras || 0}</span>
                                            <span className="text-slate-400 text-base">/</span>
                                            <span className="text-rose-700">-{curKpis?.empleadosConDeficit || 0}</span>
                                        </h3>
                                        <div className="mt-1 pt-1 border-t border-purple-100 text-[10px] flex justify-between">
                                            <span className="text-emerald-800 font-bold">Con Extras</span>
                                            <span className="text-rose-800 font-bold">Con Déficit</span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* ══ 3. TABLA COMPARATIVA MENSUAL (OBJETIVA, SIN SEMÁFOROS) ══ */}
                        {prefs.incluirTablaComparativa && (
                            <div className="space-y-2 break-inside-avoid">
                                <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                                    <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                                        <Calendar size={14} className="text-blue-600" /> Radiografía Comparativa Mensual
                                    </h3>
                                    <span className="text-[11px] text-slate-500 font-medium">
                                        {prevMonthLabel} vs. {curMonthLabel}
                                    </span>
                                </div>

                                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                    <table className="w-full text-left border-collapse text-[11px]">
                                        <thead>
                                            <tr className="bg-slate-900 text-white font-bold uppercase tracking-wider text-[9px]">
                                                <th className="p-2">Indicador Operativo / Dimensión</th>
                                                <th className="p-2 text-right">{prevMonthLabel}</th>
                                                <th className="p-2 text-right">{curMonthLabel}</th>
                                                <th className="p-2 text-right">Variación (Δ)</th>
                                                <th className="p-2 text-right">Variación (%)</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-200 font-medium text-slate-800">
                                            {comparativaData.map((row, idx) => (
                                                <tr key={idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/60'}>
                                                    <td className="p-2 font-semibold text-slate-900">
                                                        {row.nombre}
                                                    </td>
                                                    <td className="p-2 text-right text-slate-600">
                                                        {row.prev.toLocaleString('es-CO')} {row.unidad}
                                                    </td>
                                                    <td className="p-2 text-right font-bold text-slate-900">
                                                        {row.cur.toLocaleString('es-CO')} {row.unidad}
                                                    </td>
                                                    <td className="p-2 text-right font-bold">
                                                        {row.diff > 0 ? `+${row.diff.toLocaleString('es-CO')}` : row.diff.toLocaleString('es-CO')} {row.unidad}
                                                    </td>
                                                    <td className="p-2 text-right font-bold text-slate-700">
                                                        {row.pct !== null ? (row.pct > 0 ? `+${row.pct}%` : `${row.pct}%`) : '--'}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* ════════════════════════════════════════════════════════════════
                        SECCIÓN 2: RANKING DE HORAS (GRÁFICA Y/O TABLA)
                       ════════════════════════════════════════════════════════════════ */}
                    {(prefs.graficaRanking || prefs.incluirRanking) && (
                        <div className={`${prefs.incluirTablaComparativa ? 'salto-pagina pt-3' : 'pt-2'} space-y-2.5 break-inside-avoid`}>
                            {/* Membrete Compacto solo si empieza en una nueva página */}
                            {prefs.incluirTablaComparativa && (
                                <MembreteCompacto company={company} monthLabel={curMonthLabel} />
                            )}

                            {/* Cabecera de Ranking */}
                            <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                                <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                                    <Clock size={14} className="text-blue-600" />
                                    Ranking de Colaboradores: {prefs.rankingOrden === 'desc' ? 'Mayor Carga Laboral' : 'Menor Cumplimiento / Déficit'}
                                </h3>
                                <span className="text-[11px] text-slate-500">
                                    {rankingParaInforme.length} colaboradores evaluados
                                </span>
                            </div>

                            {/* Gráfica Visual de Barras Ranking vs Base */}
                            {prefs.graficaRanking && (
                                <RankingVisualBars
                                    list={rankingParaInforme}
                                    basePeriodHours={curKpis?.basePeriodHours || 168}
                                />
                            )}

                            {/* Tabla Resumen de Ranking */}
                            {prefs.incluirRanking && (
                                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                    <table className="w-full text-left border-collapse text-[11px]">
                                        <thead>
                                            <tr className="bg-slate-100 text-slate-700 font-bold uppercase tracking-wider text-[9px]">
                                                <th className="p-2 w-8 text-center">#</th>
                                                <th className="p-2">Colaborador</th>
                                                <th className="p-2">Cargo / Dpto</th>
                                                <th className="p-2 text-center">Días</th>
                                                <th className="p-2 text-right">Horas Netas</th>
                                                <th className="p-2 text-right">Base</th>
                                                <th className="p-2 text-right">Balance</th>
                                                <th className="p-2 text-right">Almuerzo</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-200">
                                            {rankingParaInforme.map((emp, idx) => (
                                                <tr key={emp.email || idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}>
                                                    <td className="p-2 text-center font-bold text-slate-400">{idx + 1}</td>
                                                    <td className="p-2 font-bold text-slate-900">{emp.nombre}</td>
                                                    <td className="p-2 text-slate-500">{emp.cargo || '-'}</td>
                                                    <td className="p-2 text-center font-semibold">{emp.diasTrabajados}</td>
                                                    <td className="p-2 text-right font-black text-blue-700">{emp.horasNetas} h</td>
                                                    <td className="p-2 text-right text-slate-500">{emp.baseMes} h</td>
                                                    <td className={`p-2 text-right font-bold ${emp.balance >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                                                        {emp.balance >= 0 ? `+${emp.balance}` : emp.balance} h
                                                    </td>
                                                    <td className="p-2 text-right text-slate-600">{emp.horasAlmuerzo} h</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}

                    {/* ════════════════════════════════════════════════════════════════
                        SECCIÓN 3: COMPOSICIÓN DE JORNADA (DONA Y/O TABLA)
                       ════════════════════════════════════════════════════════════════ */}
                    {(prefs.graficaComposicionDona || prefs.incluirComposicion) && (
                        <div className={`${(prefs.graficaRanking || prefs.incluirRanking || prefs.incluirTablaComparativa) ? 'salto-pagina pt-3' : 'pt-2'} space-y-2.5 break-inside-avoid`}>
                            {/* Membrete Compacto si empieza en nueva página */}
                            {(prefs.graficaRanking || prefs.incluirRanking || prefs.incluirTablaComparativa) && (
                                <MembreteCompacto company={company} monthLabel={curMonthLabel} />
                            )}

                            <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                                <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                                    <Users size={14} className="text-indigo-600" />
                                    Composición de Jornada: Clientes, Traslados y Pausas
                                </h3>
                                <span className="text-[11px] text-slate-500">
                                    Auditoría Operativa
                                </span>
                            </div>

                            {/* Gráfica Visual de Dona de Composición */}
                            {prefs.graficaComposicionDona && composicionDonaData.items.length > 0 && (
                                <div className="p-3.5 border border-slate-200 rounded-xl bg-slate-50/40 break-inside-avoid space-y-2">
                                    <div className="flex items-center justify-between border-b border-slate-200 pb-1">
                                        <h4 className="text-[11px] font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                                            <PieChart size={13} className="text-indigo-600" /> Distribución General de la Jornada
                                        </h4>
                                        <span className="text-[10px] text-slate-500 font-bold">Total: {composicionDonaData.total} h</span>
                                    </div>
                                    <div className="flex flex-col sm:flex-row items-center gap-4 pt-1">
                                        <DonutVisual
                                            items={composicionDonaData.items}
                                            total={composicionDonaData.total}
                                            totalLabel="TOTAL JORNADA"
                                            subtext="100% tiempo"
                                        />
                                        <div className="flex-1 w-full space-y-1.5">
                                            {composicionDonaData.items.map(item => (
                                                <div
                                                    key={item.id}
                                                    className="p-2 rounded-lg border border-slate-200 bg-white flex items-center justify-between border-l-4 shadow-2xs"
                                                    style={{ borderLeftColor: item.color }}
                                                >
                                                    <div className="flex items-center gap-2">
                                                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                                                        <div>
                                                            <span className="text-xs font-bold text-slate-800">{item.label}</span>
                                                            <span
                                                                className="text-[10px] font-bold px-1.5 py-0.2 rounded-full ml-1.5 border"
                                                                style={{
                                                                    color: item.color,
                                                                    borderColor: `${item.color}40`,
                                                                    backgroundColor: `${item.color}15`
                                                                }}
                                                            >
                                                                {item.porcentaje}%
                                                            </span>
                                                            <p className="text-[10px] text-slate-500">{item.sublabel}</p>
                                                        </div>
                                                    </div>
                                                    <div className="text-right">
                                                        <span className="text-xs font-black text-slate-900">{item.horas} h</span>
                                                        <span className="text-[9px] text-slate-400 block">acumuladas</span>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Tabla Resumen de Composición */}
                            {prefs.incluirComposicion && (
                                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                                    <table className="w-full text-left border-collapse text-[11px]">
                                        <thead>
                                            <tr className="bg-slate-100 text-slate-700 font-bold uppercase tracking-wider text-[9px]">
                                                <th className="p-2 w-8 text-center">#</th>
                                                <th className="p-2">Colaborador</th>
                                                <th className="p-2 text-right">Horas Netas</th>
                                                <th className="p-2 text-right">En Clientes</th>
                                                <th className="p-2 text-right">Traslados</th>
                                                <th className="p-2 text-right">Almuerzo</th>
                                                <th className="p-2 text-center">Visitas</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-200">
                                            {composicionParaInforme.map((emp, idx) => (
                                                <tr key={emp.email || idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}>
                                                    <td className="p-2 text-center font-bold text-slate-400">{idx + 1}</td>
                                                    <td className="p-2 font-bold text-slate-900">{emp.nombre}</td>
                                                    <td className="p-2 text-right font-semibold">{emp.horasNetas} h</td>
                                                    <td className="p-2 text-right font-bold text-emerald-700">{emp.horasServicio || 0} h</td>
                                                    <td className="p-2 text-right font-bold text-indigo-700">{emp.horasTraslado || 0} h</td>
                                                    <td className="p-2 text-right font-bold text-amber-700">{emp.horasAlmuerzo || 0} h</td>
                                                    <td className="p-2 text-center font-semibold">{emp.totalVisitas || 0}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}

                    {/* ════════════════════════════════════════════════════════════════
                        PÁGINA 3: RECARGOS DE LEY + RUTAS + PIE DE PÁGINA CORPORATIVO
                       ════════════════════════════════════════════════════════════════ */}
                    {(prefs.incluirRecargos || prefs.graficaRecargosDona || prefs.graficaRecargosBarras || (activeMode === 'ruta' && prefs.graficaRutas)) && (
                        <div className="salto-pagina space-y-4 pt-3 break-inside-avoid">
                            {/* Membrete Compacto Superior */}
                            <MembreteCompacto company={company} monthLabel={curMonthLabel} />

                            {/* ══ 6. RECARGOS DE LEY (DONA, BARRAS APILADAS Y/O TARJETAS) ══ */}
                            {(prefs.graficaRecargosDona || prefs.graficaRecargosBarras || prefs.incluirRecargos) && (
                                <div className="space-y-2.5">
                                    <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                                        <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                                            <Moon size={14} className="text-purple-600" />
                                            Distribución de Recargos de Ley (Diurno, Nocturno y Dominical)
                                        </h3>
                                        <span className="text-[11px] text-slate-500">
                                            Código Sustantivo del Trabajo
                                        </span>
                                    </div>

                                    {/* Gráfica Visual de Dona de Recargos */}
                                    {prefs.graficaRecargosDona && recargosDonaData.items.length > 0 && (
                                        <div className="p-3.5 border border-slate-200 rounded-xl bg-slate-50/40 break-inside-avoid space-y-2">
                                            <div className="flex items-center justify-between border-b border-slate-200 pb-1">
                                                <h4 className="text-[11px] font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                                                    <PieChart size={13} className="text-purple-600" /> Distribución General de Recargos
                                                </h4>
                                                <span className="text-[10px] text-slate-500 font-bold">Total Nómina: {recargosDonaData.total} h</span>
                                            </div>
                                            <div className="flex flex-col sm:flex-row items-center gap-4 pt-1">
                                                <DonutVisual
                                                    items={recargosDonaData.items}
                                                    total={recargosDonaData.total}
                                                    totalLabel="TOTAL NÓMINA"
                                                    subtext="100% horas"
                                                />
                                                <div className="flex-1 w-full grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                                    {recargosDonaData.items.map(item => (
                                                        <div
                                                            key={item.id}
                                                            className="p-2 rounded-lg border border-slate-200 bg-white flex items-center justify-between border-l-4 shadow-2xs"
                                                            style={{ borderLeftColor: item.color }}
                                                        >
                                                            <div className="flex items-center gap-2">
                                                                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                                                                <div>
                                                                    <span className="text-xs font-bold text-slate-800">{item.label}</span>
                                                                    <span
                                                                        className="text-[10px] font-bold px-1.5 py-0.2 rounded-full ml-1.5 border"
                                                                        style={{
                                                                            color: item.color,
                                                                            borderColor: `${item.color}40`,
                                                                            backgroundColor: `${item.color}15`
                                                                        }}
                                                                    >
                                                                        {item.porcentaje}%
                                                                    </span>
                                                                    <p className="text-[10px] text-slate-500">{item.sublabel}</p>
                                                                </div>
                                                            </div>
                                                            <div className="text-right">
                                                                <span className="text-xs font-black text-slate-900">{item.horas} h</span>
                                                                <span className="text-[9px] text-slate-400 block">acumuladas</span>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    {/* Gráfica Visual de Barras de Recargos por Colaborador */}
                                    {prefs.graficaRecargosBarras && (
                                        <RecargosVisualBars list={rankingParaInforme} />
                                    )}

                                    {/* Tarjetas Resumen de Recargos */}
                                    {prefs.incluirRecargos && (
                                        <div className="grid grid-cols-3 gap-3">
                                            <div className="p-3 rounded-xl border border-amber-200 bg-amber-50/30">
                                                <span className="text-[10px] font-bold text-amber-900 uppercase">Horas Diurnas Ordinarias</span>
                                                <h4 className="text-lg font-black text-amber-800 mt-0.5">
                                                    {currentPeriodData?.employeesList?.reduce((acc, e) => acc + (e.diurnas || 0), 0).toFixed(1)} h
                                                </h4>
                                                <p className="text-[10px] text-amber-700 mt-0.5">Jornada 06:00 a 21:00</p>
                                            </div>

                                            <div className="p-3 rounded-xl border border-indigo-200 bg-indigo-50/30">
                                                <span className="text-[10px] font-bold text-indigo-900 uppercase">Horas Nocturnas (35%)</span>
                                                <h4 className="text-lg font-black text-indigo-800 mt-0.5">
                                                    {currentPeriodData?.employeesList?.reduce((acc, e) => acc + (e.nocturnas || 0), 0).toFixed(1)} h
                                                </h4>
                                                <p className="text-[10px] text-indigo-700 mt-0.5">Jornada 21:00 a 06:00</p>
                                            </div>

                                            <div className="p-3 rounded-xl border border-purple-200 bg-purple-50/30">
                                                <span className="text-[10px] font-bold text-purple-900 uppercase">Dominicales y Festivas</span>
                                                <h4 className="text-xl font-black text-purple-800 mt-0.5">
                                                    {currentPeriodData?.employeesList?.reduce((acc, e) => acc + (e.domDiurnas || 0) + (e.domNocturnas || 0), 0).toFixed(1)} h
                                                </h4>
                                                <p className="text-[10px] text-purple-700 mt-0.5">Recargo 75% - 110% de ley</p>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* ══ 7. EFICIENCIA EN RUTAS (SI APLICA) ════════════════════════ */}
                            {activeMode === 'ruta' && prefs.graficaRutas && (
                                <RutasVisual list={rankingParaInforme} />
                            )}

                            {/* ══ PIE DE PÁGINA CORPORATIVO INTEGRADO (NUNCA HUÉRFANO) ══════ */}
                            <div className="pt-6 mt-6 border-t border-slate-200 flex flex-wrap items-center justify-between text-[10px] text-slate-400">
                                <div>
                                    Documento generado automáticamente por <b>ControlFace Analytics</b> para <b>{company.nombre}</b>.
                                </div>
                                <div>
                                    {company.ciudad} • {company.direccion} • Tel: {company.telefono}
                                </div>
                            </div>
                        </div>
                    )}

                </div>
            </div>
        </div>,
        document.body
    );
}
