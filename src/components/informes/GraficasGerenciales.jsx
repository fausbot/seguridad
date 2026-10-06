// src/components/informes/GraficasGerenciales.jsx
import React, { useState, useMemo } from 'react';
import {
    BarChart3, PieChart, TrendingUp, TrendingDown, Clock,
    Truck, Award, Users, Info, ChevronDown, ChevronUp,
    Compass, CheckCircle2, AlertCircle, Sparkles, Filter,
    Sun, Moon, Calendar, Zap, MapPin, Search, Coffee, X, Download
} from 'lucide-react';
import {
    exportSvgAsVector,
    exportSvgAsPngHD,
    exportRankingChart,
    exportDonaRecargosChart,
    exportRecargosEmpleadosChart,
    exportDonaComposicionChart,
    exportComposicionEmpleadosChart,
    exportRutasChart
} from '../../utils/chartExportUtils';

/**
 * Botón desplegable para exportar gráfica individual a SVG vectorial o PNG HD
 */
function BotonExportarGrafica({ svgId, onExportCustom, filename, title, subtitle, className = '', label = 'Exportar' }) {
    const [open, setOpen] = useState(false);

    const handleExport = (type) => {
        setOpen(false);
        if (onExportCustom) {
            onExportCustom(type);
            return;
        }
        const svgEl = document.getElementById(svgId);
        if (!svgEl) {
            alert('No se encontró el elemento de la gráfica');
            return;
        }
        if (type === 'svg') {
            exportSvgAsVector(svgEl, `${filename}.svg`, title);
        } else {
            exportSvgAsPngHD(svgEl, `${filename}.png`, title, subtitle);
        }
    };

    return (
        <div className="relative inline-block text-left no-export">
            <button
                type="button"
                onClick={() => setOpen(!open)}
                className={`px-3 py-1.5 font-bold rounded-xl flex items-center gap-1.5 transition shadow-xs ${className || 'bg-gray-50 hover:bg-gray-100 text-gray-700 text-xs border border-gray-200'}`}
                title="Exportar gráfica a Word/PowerPoint (SVG) o imagen (PNG HD)"
            >
                <Download size={13} className="opacity-80" />
                <span>{label}</span>
                <ChevronDown size={12} className="opacity-70" />
            </button>

            {open && (
                <>
                    <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
                    <div className="absolute right-0 top-full mt-1.5 w-64 bg-white rounded-2xl shadow-xl border border-gray-100 py-2 z-40 animate-in fade-in zoom-in-95 duration-100 text-left">
                        <div className="px-3 py-1 text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                            Formato de Gráfica
                        </div>
                        <button
                            type="button"
                            onClick={() => handleExport('svg')}
                            className="w-full px-3 py-2 text-left hover:bg-purple-50 flex items-center gap-2.5 text-xs text-gray-800 font-semibold group transition"
                        >
                            <div className="p-1.5 bg-purple-100 text-purple-700 rounded-lg group-hover:bg-purple-200">
                                <Sparkles size={14} />
                            </div>
                            <div>
                                <p className="font-bold">Descargar SVG (Vectores)</p>
                                <p className="text-[10px] text-gray-500">Para insertar y editar en Word / PowerPoint</p>
                            </div>
                        </button>

                        <button
                            type="button"
                            onClick={() => handleExport('png')}
                            className="w-full px-3 py-2 text-left hover:bg-blue-50 flex items-center gap-2.5 text-xs text-gray-800 font-semibold group transition border-t border-gray-50"
                        >
                            <div className="p-1.5 bg-blue-100 text-blue-700 rounded-lg group-hover:bg-blue-200">
                                <Download size={14} />
                            </div>
                            <div>
                                <p className="font-bold">Descargar PNG HD (300 DPI)</p>
                                <p className="text-[10px] text-gray-500">Imagen nítida con membrete</p>
                            </div>
                        </button>
                    </div>
                </>
            )}
        </div>
    );
}

/**
 * Módulo de Gráficas Gerenciales Interactivas Livianas
 * Diseñado con SVG Nativo + TailwindCSS sin dependencias pesadas.
 */
export default function GraficasGerenciales({
    employeesList = [],
    kpis = null,
    basePeriodHours = 0,
    monthLabel = '',
    startDate = '',
    endDate = '',
    onOcultar = null
}) {
    // ── Sub-pestaña o filtro de vista activa ──────────────────────────────────────
    const [tabGrafica, setTabGrafica] = useState('ranking'); // 'ranking' | 'dona' | 'composicion' | 'rutas'

    // ── Controles para el Gráfico de Ranking ────────────────────────────────────
    const [ordenRanking, setOrdenRanking] = useState('desc'); // 'desc' (más horas) | 'asc' (menos horas)
    const [filtroCantidad, setFiltroCantidad] = useState('top10'); // 'top5' | 'top10' | 'todos'
    const [hoveredEmp, setHoveredEmp] = useState(null);

    // ── Controles para la pestaña Composición de Jornada ───────────────────────
    const [subVistaComposicion, setSubVistaComposicion] = useState('dona'); // 'dona' | 'empleados'
    const [criterioComposicion, setCriterioComposicion] = useState('servicio'); // 'servicio' | 'almuerzo' | 'traslado' | 'total'
    const [filtroCantidadComposicion, setFiltroCantidadComposicion] = useState('todos'); // 'todos' | 'top10_max' | 'top10_min' | 'top5'
    const [busquedaComposicion, setBusquedaComposicion] = useState('');
    const [hoveredSliceComposicion, setHoveredSliceComposicion] = useState(null);
    const [hoveredComposicionEmp, setHoveredComposicionEmp] = useState(null);

    // ── Controles para la pestaña Recargos ──────────────────────────────────────
    const [subVistaRecargos, setSubVistaRecargos] = useState('dona'); // 'dona' | 'empleados'
    const [ordenRecargosEmp, setOrdenRecargosEmp] = useState('total'); // 'total' | 'nocturnas' | 'festivas'
    const [hoveredSlice, setHoveredSlice] = useState(null);
    const [hoveredRecargoEmp, setHoveredRecargoEmp] = useState(null);
    const [expandedRecargoEmpId, setExpandedRecargoEmpId] = useState(null);

    // ── Controles para el Gráfico de Rutas (Barras Dobles) ──────────────────────
    const [ordenRutas, setOrdenRutas] = useState('visitas'); // 'visitas' | 'traslados' | 'eficiencia'

    // ── 1. Procesar Lista para el Ranking ───────────────────────────────────────
    const rankingData = useMemo(() => {
        if (!employeesList.length) return { list: [], maxHoras: 100 };

        let sorted = [...employeesList].sort((a, b) => {
            return ordenRanking === 'desc'
                ? b.horasNetas - a.horasNetas
                : a.horasNetas - b.horasNetas;
        });

        if (filtroCantidad === 'top5') sorted = sorted.slice(0, 5);
        else if (filtroCantidad === 'top10') sorted = sorted.slice(0, 10);

        const maxVal = Math.max(
            basePeriodHours * 1.15,
            ...employeesList.map(e => e.horasNetas || 0),
            10
        );

        return { list: sorted, maxHoras: maxVal };
    }, [employeesList, ordenRanking, filtroCantidad, basePeriodHours]);

    // ── 1b. Procesar Datos para la Dona General de Composición de Jornada ──────
    const composicionDonaData = useMemo(() => {
        let totalServicio = 0;
        let totalTraslado = 0;
        let totalAlmuerzo = 0;

        employeesList.forEach(e => {
            totalServicio += (e.horasServicio || 0);
            totalTraslado += (e.horasTraslado || 0);
            totalAlmuerzo += (e.horasAlmuerzo || 0);
        });

        totalServicio = parseFloat(totalServicio.toFixed(2));
        totalTraslado = parseFloat(totalTraslado.toFixed(2));
        totalAlmuerzo = parseFloat(totalAlmuerzo.toFixed(2));
        const total = parseFloat((totalServicio + totalTraslado + totalAlmuerzo).toFixed(2));

        if (total === 0) {
            return {
                items: [],
                total: 0,
                activeCount: 0,
                totalServicio: 0,
                totalTraslado: 0,
                totalAlmuerzo: 0
            };
        }

        const items = [
            {
                id: 'servicio',
                label: 'Atención en Clientes',
                sublabel: 'Tiempo en sede del cliente',
                horas: totalServicio,
                color: '#10B981', // Verde Esmeralda (emerald-500)
                icon: Sparkles,
                porcentaje: parseFloat(((totalServicio / total) * 100).toFixed(1))
            },
            {
                id: 'traslado',
                label: 'Traslados en Ruta',
                sublabel: 'Desplazamientos y carretera',
                horas: totalTraslado,
                color: '#6366F1', // Índigo Moderno (indigo-500)
                icon: Truck,
                porcentaje: parseFloat(((totalTraslado / total) * 100).toFixed(1))
            },
            {
                id: 'almuerzo',
                label: 'Almuerzo / Descanso',
                sublabel: 'Pausas y reposo laboral',
                horas: totalAlmuerzo,
                color: '#F59E0B', // Ámbar Cálido (amber-500)
                icon: Coffee,
                porcentaje: parseFloat(((totalAlmuerzo / total) * 100).toFixed(1))
            }
        ];

        const activeCount = items.filter(i => i.horas > 0).length;

        return {
            items,
            total,
            activeCount,
            totalServicio,
            totalTraslado,
            totalAlmuerzo
        };
    }, [employeesList]);

    // ── 1c. Procesar Datos de Composición de Jornada por Colaborador ───────────
    const composicionEmpleadosData = useMemo(() => {
        if (!employeesList.length) {
            return {
                list: [],
                totalFiltrados: 0,
                totalCount: 0,
                liderServicio: null,
                liderTraslado: null,
                liderAlmuerzo: null,
                maxTotalHoras: 10
            };
        }

        const mapped = employeesList.map((emp, idx) => {
            const servicio = parseFloat((emp.horasServicio || 0).toFixed(2));
            const traslado = parseFloat((emp.horasTraslado || 0).toFixed(2));
            const almuerzo = parseFloat((emp.horasAlmuerzo || 0).toFixed(2));
            const total = parseFloat((servicio + traslado + almuerzo).toFixed(2));

            const pServicio = total > 0 ? Math.round((servicio / total) * 100) : 0;
            const pTraslado = total > 0 ? Math.round((traslado / total) * 100) : 0;
            const pAlmuerzo = total > 0 ? Math.max(0, 100 - pServicio - pTraslado) : 0;

            return {
                ...emp,
                id: emp.id || emp.email || emp.documento || emp.nombre || `emp-${idx}`,
                horasServicioCalc: servicio,
                horasTrasladoCalc: traslado,
                horasAlmuerzoCalc: almuerzo,
                totalJornadaCalc: total,
                pServicio,
                pTraslado,
                pAlmuerzo
            };
        });

        // Identificar líderes sobre la totalidad de empleados
        const liderServicio = [...mapped].filter(e => e.horasServicioCalc > 0).sort((a, b) => b.horasServicioCalc - a.horasServicioCalc)[0] || null;
        const liderTraslado = [...mapped].filter(e => e.horasTrasladoCalc > 0).sort((a, b) => b.horasTrasladoCalc - a.horasTrasladoCalc)[0] || null;
        const liderAlmuerzo = [...mapped].filter(e => e.horasAlmuerzoCalc > 0).sort((a, b) => b.horasAlmuerzoCalc - a.horasAlmuerzoCalc)[0] || null;
        const maxTotalHoras = Math.max(...mapped.map(e => e.totalJornadaCalc), 10);

        // Búsqueda en tiempo real si el usuario escribe en el buscador
        let filtrados = mapped;
        if (busquedaComposicion && busquedaComposicion.trim()) {
            const q = busquedaComposicion.toLowerCase().trim();
            filtrados = filtrados.filter(e =>
                (e.nombre && e.nombre.toLowerCase().includes(q)) ||
                (e.cargo && e.cargo.toLowerCase().includes(q)) ||
                (e.departamento && e.departamento.toLowerCase().includes(q)) ||
                (e.documento && String(e.documento).includes(q))
            );
        }

        // Ordenamiento según el criterio seleccionado
        let sorted = [...filtrados].sort((a, b) => {
            let valA = 0;
            let valB = 0;
            if (criterioComposicion === 'servicio') {
                valA = a.horasServicioCalc;
                valB = b.horasServicioCalc;
            } else if (criterioComposicion === 'almuerzo') {
                valA = a.horasAlmuerzoCalc;
                valB = b.horasAlmuerzoCalc;
            } else if (criterioComposicion === 'traslado') {
                valA = a.horasTrasladoCalc;
                valB = b.horasTrasladoCalc;
            } else {
                valA = a.totalJornadaCalc;
                valB = b.totalJornadaCalc;
            }

            if (filtroCantidadComposicion === 'top10_min') {
                // Menor a mayor (los 10 menos)
                if (valA !== valB) return valA - valB;
                return (a.nombre || '').localeCompare(b.nombre || '');
            } else {
                // Mayor a menor (los 10 más o ranking general)
                if (valB !== valA) return valB - valA;
                return (a.nombre || '').localeCompare(b.nombre || '');
            }
        });

        // Aplicar corte de cantidad si aplica
        if (filtroCantidadComposicion === 'top10_max' || filtroCantidadComposicion === 'top10_min') {
            sorted = sorted.slice(0, 10);
        } else if (filtroCantidadComposicion === 'top5') {
            sorted = sorted.slice(0, 5);
        }
        // Cuando es 'todos', no se corta: ¡se muestran los 80 colaboradores completos!

        return {
            list: sorted,
            totalFiltrados: sorted.length,
            totalCount: mapped.length,
            liderServicio,
            liderTraslado,
            liderAlmuerzo,
            maxTotalHoras
        };
    }, [employeesList, criterioComposicion, filtroCantidadComposicion, busquedaComposicion]);

    // ── 2. Procesar Datos para la Dona de Recargos ──────────────────────────────
    const recargosData = useMemo(() => {
        const diurnas = kpis?.totalDiurnas || 0;
        const nocturnas = kpis?.totalNocturnas || 0;
        const domDiurnas = kpis?.totalDomDiurnas || 0;
        const domNocturnas = kpis?.totalDomNocturnas || 0;
        const total = diurnas + nocturnas + domDiurnas + domNocturnas;

        if (total === 0) return { items: [], total: 0, activeCount: 0 };

        const items = [
            {
                id: 'diurna',
                label: 'Diurna Ordinaria',
                sublabel: 'Jornada diurna legal',
                recargoText: 'Tarifa base (100%)',
                horas: diurnas,
                color: '#2563EB', // Azul Rey Vibrante (blue-600)
                icon: Sun,
                porcentaje: parseFloat(((diurnas / total) * 100).toFixed(1))
            },
            {
                id: 'nocturna',
                label: 'Nocturna (35%)',
                sublabel: 'Recargo noche ordinario',
                recargoText: '+35% sobre hora ordinaria',
                horas: nocturnas,
                color: '#C026D3', // Fucsia / Magenta Neón Eléctrico (fuchsia-600)
                icon: Moon,
                porcentaje: parseFloat(((nocturnas / total) * 100).toFixed(1))
            },
            {
                id: 'domDiurna',
                label: 'Dominical/Fest. Diurna (75%)',
                sublabel: 'Domingo o festivo diurno',
                recargoText: '+75% recargo legal',
                horas: domDiurnas,
                color: '#EA580C', // Naranja Fuego Solar (orange-600)
                icon: Calendar,
                porcentaje: parseFloat(((domDiurnas / total) * 100).toFixed(1))
            },
            {
                id: 'domNocturna',
                label: 'Dominical/Fest. Nocturna (110%)',
                sublabel: 'Domingo o festivo nocturno',
                recargoText: '+110% recargo nocturno festivo',
                horas: domNocturnas,
                color: '#DC2626', // Rojo Carmesí Intenso (red-600)
                icon: Zap,
                porcentaje: parseFloat(((domNocturnas / total) * 100).toFixed(1))
            }
        ];

        const activeCount = items.filter(i => i.horas > 0).length;

        return { items, total: parseFloat(total.toFixed(2)), activeCount };
    }, [kpis]);

    // ── 2b. Procesar Datos de Recargos por Colaborador (Barras Apiladas) ────────
    const recargosEmpleadosData = useMemo(() => {
        if (!employeesList.length) {
            return { list: [], maxHoras: 100, liderNocturnas: null, liderFestivas: null, liderTotal: null };
        }

        const mapped = employeesList.map(e => {
            const d = parseFloat((e.diurnas || 0).toFixed(2));
            const n = parseFloat((e.nocturnas || 0).toFixed(2));
            const dd = parseFloat((e.domDiurnas || 0).toFixed(2));
            const dn = parseFloat((e.domNocturnas || 0).toFixed(2));
            const total = parseFloat((d + n + dd + dn).toFixed(2));
            const totalFestivas = parseFloat((dd + dn).toFixed(2));
            const totalRecargosEspeciales = parseFloat((n + dd + dn).toFixed(2));

            return {
                ...e,
                id: e.id || e.email || e.documento || e.nombre,
                diurnas: d,
                nocturnas: n,
                domDiurnas: dd,
                domNocturnas: dn,
                totalRecargosHoras: total,
                totalFestivas,
                totalRecargosEspeciales
            };
        });

        let sorted = [...mapped].sort((a, b) => {
            if (ordenRecargosEmp === 'nocturnas') return b.nocturnas - a.nocturnas;
            if (ordenRecargosEmp === 'festivas') return b.totalFestivas - a.totalFestivas;
            return b.totalRecargosHoras - a.totalRecargosHoras;
        });

        const maxHoras = Math.max(...mapped.map(e => e.totalRecargosHoras), 10);
        const liderNocturnas = [...mapped].filter(e => e.nocturnas > 0).sort((a, b) => b.nocturnas - a.nocturnas)[0] || null;
        const liderFestivas = [...mapped].filter(e => e.totalFestivas > 0).sort((a, b) => b.totalFestivas - a.totalFestivas)[0] || null;
        const liderTotal = [...mapped].filter(e => e.totalRecargosHoras > 0).sort((a, b) => b.totalRecargosHoras - a.totalRecargosHoras)[0] || null;

        return {
            list: sorted,
            maxHoras,
            liderNocturnas,
            liderFestivas,
            liderTotal
        };
    }, [employeesList, ordenRecargosEmp]);

    // ── 3. Procesar Datos para Gráfica de Rutas (Barras Dobles) ───────────────
    const rutasData = useMemo(() => {
        // Filtrar colaboradores con actividad en campo
        const enRuta = employeesList.filter(e => (e.horasTraslado > 0 || e.totalVisitas > 0));

        const mapped = enRuta.map(e => {
            const visitas = e.totalVisitas || 0;
            const traslados = e.horasTraslado || 0;
            const servicio = e.horasServicio || 0;

            // Tiempo promedio de viaje por cliente visitado (en horas o minutos según corresponda)
            let textoViajePromedio = '0 h de viaje por cliente visitado';
            let horasViajePorVisita = 0;
            if (visitas > 0) {
                horasViajePorVisita = traslados / visitas;
                if (horasViajePorVisita >= 1) {
                    textoViajePromedio = `${horasViajePorVisita.toFixed(1)} h de viaje por cliente visitado`;
                } else {
                    const mins = Math.round(horasViajePorVisita * 60);
                    textoViajePromedio = `${mins} min de viaje por cliente visitado`;
                }
            } else if (traslados > 0) {
                textoViajePromedio = `${traslados} h de viaje (sin visitas)`;
            }

            // Tiempo promedio de atención en cliente por visita
            const minsPromedioVisita = visitas > 0 
                ? Math.round((servicio * 60) / visitas)
                : 0;

            const textoAtencionPromedio = `${minsPromedioVisita} min en cliente por visita (${servicio} h servicio)`;

            return {
                ...e,
                visitas,
                traslados,
                servicio,
                horasViajePorVisita,
                minsPromedioVisita,
                textoViajePromedio,
                textoAtencionPromedio
            };
        });

        // Ordenamiento dinámico según pestaña/control activo
        const sorted = [...mapped].sort((a, b) => {
            if (ordenRutas === 'visitas') return b.visitas - a.visitas;
            if (ordenRutas === 'traslados') return b.traslados - a.traslados;
            // Para 'eficiencia': quienes invierten menor tiempo de viaje por cliente atendido
            if (a.visitas === 0) return 1;
            if (b.visitas === 0) return -1;
            return a.horasViajePorVisita - b.horasViajePorVisita;
        });

        // Escalas máximas relativas para que las barras aprovechen todo el ancho
        const maxVisitas = Math.max(...mapped.map(e => e.visitas), 10);
        const maxTraslados = Math.max(...mapped.map(e => e.traslados), 5);

        // Identificar líderes para las tarjetas resumen inferiores
        const liderVisitas = [...mapped].sort((a, b) => b.visitas - a.visitas)[0] || null;
        const liderTraslados = [...mapped].sort((a, b) => b.traslados - a.traslados)[0] || null;
        const liderEficiencia = [...mapped].filter(e => e.visitas > 0).sort((a, b) => a.horasViajePorVisita - b.horasViajePorVisita)[0] || null;

        return {
            list: sorted,
            totalEnRuta: mapped.length,
            maxVisitas,
            maxTraslados,
            liderVisitas,
            liderTraslados,
            liderEficiencia
        };
    }, [employeesList, ordenRutas]);

    const rutasEficienciaData = rutasData.list;

    // Si no hay colaboradores cargados
    if (!employeesList.length) {
        return (
            <div className="bg-white rounded-2xl p-8 shadow-md border border-gray-100 text-center">
                <BarChart3 className="mx-auto text-gray-300 mb-3" size={40} />
                <p className="text-gray-500 text-sm font-medium">
                    No hay datos suficientes en el periodo seleccionado para generar las gráficas.
                </p>
            </div>
        );
    }

    const handleExportActiveChart = (type) => {
        if (tabGrafica === 'ranking') {
            exportRankingChart({
                list: rankingData.list,
                basePeriodHours,
                maxHoras: rankingData.maxHoras,
                monthLabel,
                format: type,
                filename: `ranking_horas_${startDate}_a_${endDate}`
            });
        } else if (tabGrafica === 'composicion') {
            if (subVistaComposicion === 'dona') {
                exportDonaComposicionChart({
                    composicionDonaData,
                    monthLabel,
                    format: type,
                    filename: `composicion_jornada_dona_${startDate}_a_${endDate}`
                });
            } else {
                exportComposicionEmpleadosChart({
                    list: composicionEmpleadosData.list,
                    maxTotalHoras: composicionEmpleadosData.maxTotalHoras,
                    monthLabel,
                    format: type,
                    filename: `composicion_por_colaborador_${startDate}_a_${endDate}`
                });
            }
        } else if (tabGrafica === 'dona') {
            if (subVistaRecargos === 'dona') {
                exportDonaRecargosChart({
                    recargosData,
                    monthLabel,
                    format: type,
                    filename: `recargos_nomina_dona_${startDate}_a_${endDate}`
                });
            } else {
                exportRecargosEmpleadosChart({
                    list: recargosEmpleadosData.list,
                    maxHoras: recargosEmpleadosData.maxHoras,
                    monthLabel,
                    format: type,
                    filename: `recargos_por_colaborador_${startDate}_a_${endDate}`
                });
            }
        } else if (tabGrafica === 'rutas') {
            exportRutasChart({
                list: rutasEficienciaData,
                monthLabel,
                format: type,
                filename: `eficiencia_rutas_${startDate}_a_${endDate}`
            });
        }
    };

    const getActiveChartLabel = () => {
        if (tabGrafica === 'ranking') return 'Ranking';
        if (tabGrafica === 'composicion') {
            return subVistaComposicion === 'dona' ? 'Dona Composición' : 'Composición Colaboradores';
        }
        if (tabGrafica === 'dona') {
            return subVistaRecargos === 'dona' ? 'Dona Recargos' : 'Recargos Colaboradores';
        }
        return 'Eficiencia Rutas';
    };

    return (
        <div className="space-y-6">
            {/* ── BARRA SUPERIOR: NAVEGADOR DE GRÁFICAS ─────────────────────────── */}
            <div className="bg-white rounded-2xl p-4 shadow-md border border-gray-100 flex flex-wrap items-center justify-between gap-3">
                {/* Selector de pestañas gráficas */}
                <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                        type="button"
                        onClick={() => setTabGrafica('ranking')}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition duration-200 ${
                            tabGrafica === 'ranking'
                                ? 'bg-blue-600 text-white shadow-md shadow-blue-200'
                                : 'bg-gray-50 text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                        }`}
                    >
                        <BarChart3 size={16} />
                        Ranking de Horas vs Base
                    </button>

                    <button
                        type="button"
                        onClick={() => setTabGrafica('composicion')}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition duration-200 ${
                            tabGrafica === 'composicion'
                                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-200'
                                : 'bg-gray-50 text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                        }`}
                    >
                        <Clock size={16} />
                        Composición de Jornada
                    </button>

                    <button
                        type="button"
                        onClick={() => setTabGrafica('dona')}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition duration-200 ${
                            tabGrafica === 'dona'
                                ? 'bg-purple-600 text-white shadow-md shadow-purple-200'
                                : 'bg-gray-50 text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                        }`}
                    >
                        <PieChart size={16} />
                        Recargos
                    </button>

                    <button
                        type="button"
                        onClick={() => setTabGrafica('rutas')}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition duration-200 ${
                            tabGrafica === 'rutas'
                                ? 'bg-emerald-600 text-white shadow-md shadow-emerald-200'
                                : 'bg-gray-50 text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                        }`}
                    >
                        <Truck size={16} />
                        Eficiencia de Rutas
                        {rutasEficienciaData.length > 0 && (
                            <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-black ${
                                tabGrafica === 'rutas' ? 'bg-white/20 text-white' : 'bg-emerald-100 text-emerald-700'
                            }`}>
                                {rutasEficienciaData.length}
                            </span>
                        )}
                    </button>
                </div>

                {/* Acciones y navegación rápida */}
                <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="flex items-center gap-1.5 bg-gray-50 border border-gray-200 px-3 py-1.5 rounded-xl text-xs text-gray-600 font-medium">
                        <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
                        Periodo: <b className="text-gray-800">{monthLabel || 'Activo'}</b>
                    </span>
                    <span className="flex items-center gap-1 bg-purple-50 text-purple-700 border border-purple-200 px-3 py-1.5 rounded-xl text-xs font-bold">
                        Línea Base: {basePeriodHours} h
                    </span>

                    {/* Botón Principal y Notorio de Exportación de Gráfica */}
                    <BotonExportarGrafica
                        label={`Descargar Gráfica (${getActiveChartLabel()})`}
                        className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold border-none shadow-md shadow-indigo-200"
                        onExportCustom={handleExportActiveChart}
                    />

                    <button
                        type="button"
                        onClick={() => document.getElementById('tablero-controles-top')?.scrollIntoView({ behavior: 'smooth' })}
                        className="text-xs text-blue-600 hover:text-blue-800 font-bold px-3 py-1.5 rounded-xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100 transition flex items-center gap-1 ml-1"
                        title="Volver a la parte superior de la tabla"
                    >
                        ↑ Ir a la Tabla
                    </button>

                    {onOcultar && (
                        <button
                            type="button"
                            onClick={onOcultar}
                            className="text-xs text-gray-400 hover:text-gray-700 font-bold px-2.5 py-1.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 transition"
                            title="Ocultar sección de gráficas"
                        >
                            Ocultar
                        </button>
                    )}
                </div>
            </div>

            {/* ══════════════════════════════════════════════════════════════════════ */}
            {/* 1. GRÁFICA: RANKING DE HORAS VS LÍNEA BASE DEL PERIODO                 */}
            {/* ══════════════════════════════════════════════════════════════════════ */}
            {tabGrafica === 'ranking' && (
                <div className="bg-white rounded-2xl p-5 shadow-lg border border-gray-100 space-y-5 animate-in fade-in duration-200">
                    {/* Encabezado y Controles */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
                        <div>
                            <div className="flex items-center gap-2">
                                <h3 className="text-lg font-black text-gray-800">
                                    Ranking de Horas Laboradas por Colaborador
                                </h3>
                                <span className="bg-blue-100 text-blue-800 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                                    {rankingData.list.length} en pantalla
                                </span>
                            </div>
                            <p className="text-xs text-gray-500 mt-0.5">
                                Compara las horas reales ejecutadas frente a la meta legal del periodo establecida en <b className="text-purple-700">{basePeriodHours} h</b>.
                            </p>
                        </div>

                        {/* Controles de orden y cantidad */}
                        <div className="flex items-center gap-2 flex-wrap text-xs">
                            {/* Orden */}
                            <div className="flex items-center bg-gray-100 p-1 rounded-xl font-bold">
                                <button
                                    type="button"
                                    onClick={() => setOrdenRanking('desc')}
                                    className={`px-3 py-1 rounded-lg transition flex items-center gap-1 ${
                                        ordenRanking === 'desc'
                                            ? 'bg-blue-600 text-white shadow-sm'
                                            : 'text-gray-600 hover:text-gray-900'
                                    }`}
                                >
                                    <TrendingUp size={13} />
                                    Más horas (Top)
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setOrdenRanking('asc')}
                                    className={`px-3 py-1 rounded-lg transition flex items-center gap-1 ${
                                        ordenRanking === 'asc'
                                            ? 'bg-blue-600 text-white shadow-sm'
                                            : 'text-gray-600 hover:text-gray-900'
                                    }`}
                                >
                                    <TrendingDown size={13} />
                                    Menos horas (Déficit)
                                </button>
                            </div>

                            {/* Filtro Cantidad */}
                            <div className="flex items-center bg-gray-100 p-1 rounded-xl font-bold">
                                <button
                                    type="button"
                                    onClick={() => setFiltroCantidad('top5')}
                                    className={`px-2.5 py-1 rounded-lg transition ${
                                        filtroCantidad === 'top5' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'
                                    }`}
                                >
                                    Top 5
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setFiltroCantidad('top10')}
                                    className={`px-2.5 py-1 rounded-lg transition ${
                                        filtroCantidad === 'top10' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'
                                    }`}
                                >
                                    Top 10
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setFiltroCantidad('todos')}
                                    className={`px-2.5 py-1 rounded-lg transition ${
                                        filtroCantidad === 'todos' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'
                                    }`}
                                >
                                    Todos ({employeesList.length})
                                </button>
                            </div>

                            {/* Botón Exportar Ranking */}
                            <BotonExportarGrafica
                                label="Exportar Ranking"
                                className="bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs border border-blue-200"
                                onExportCustom={(type) => {
                                    exportRankingChart({
                                        list: rankingData.list,
                                        basePeriodHours,
                                        maxHoras: rankingData.maxHoras,
                                        monthLabel,
                                        format: type,
                                        filename: `ranking_horas_${startDate}_a_${endDate}`
                                    });
                                }}
                                filename={`ranking_horas_${startDate}_a_${endDate}`}
                                title="Ranking de Horas Laboradas por Colaborador"
                                subtitle={`Periodo: ${monthLabel} • Base: ${basePeriodHours}h`}
                            />
                        </div>
                    </div>

                    {/* Leyenda de la gráfica */}
                    <div className="flex flex-wrap items-center justify-between gap-3 text-xs bg-gray-50 p-3 rounded-xl border border-gray-200/70">
                        <div className="flex items-center gap-4 flex-wrap">
                            <span className="flex items-center gap-1.5 font-medium text-gray-700">
                                <span className="w-3 h-3 rounded-md bg-emerald-500"></span>
                                Superó Meta (+Horas Extras)
                            </span>
                            <span className="flex items-center gap-1.5 font-medium text-gray-700">
                                <span className="w-3 h-3 rounded-md bg-rose-500"></span>
                                Por debajo (-Déficit de Horas)
                            </span>
                            <span className="flex items-center gap-1.5 font-medium text-gray-700">
                                <span className="w-3 h-3 rounded-md bg-purple-700 flex items-center justify-center">
                                    <span className="w-0.5 h-2 bg-white"></span>
                                </span>
                                Marca de Meta del Periodo ({basePeriodHours}h)
                            </span>
                        </div>
                        <span className="text-gray-400 italic text-[11px]">
                            Pasa el cursor sobre una barra para ver detalles
                        </span>
                    </div>

                    {/* Contenedor Gráfico con Eje Superior y Marcador Integrado */}
                    <div className="relative pt-2 pb-2 space-y-2">
                        {/* ── Regleta / Eje de Escala Superior ──────────────────────────────── */}
                        {(() => {
                            const basePercent = Math.min(100, Math.max(5, (basePeriodHours / rankingData.maxHoras) * 100));
                            return (
                                <div className="flex items-center gap-3 px-1.5 pt-2 pb-1 text-[10px] font-bold text-gray-400 border-b border-gray-100">
                                    {/* Columna Izquierda: Encabezado */}
                                    <div className="w-[180px] shrink-0 text-gray-500 uppercase tracking-wider text-[9px]">
                                        Colaborador
                                    </div>

                                    {/* Columna Central: Regleta de Escala */}
                                    <div className="flex-1 relative h-6 flex items-end">
                                        {/* Origen 0h */}
                                        <span className="absolute left-0 bottom-0 text-gray-400 font-bold">0h</span>

                                        {/* Indicador de Meta Superior */}
                                        <div
                                            className="absolute top-0 flex flex-col items-center pointer-events-none transform -translate-x-1/2"
                                            style={{ left: `${basePercent}%` }}
                                        >
                                            <span className="bg-purple-700 text-white text-[9px] font-black px-2 py-0.5 rounded-md shadow-xs flex items-center gap-0.5 whitespace-nowrap">
                                                Meta: {basePeriodHours}h
                                            </span>
                                            <span className="w-1.5 h-1.5 bg-purple-700 rotate-45 -mt-0.5"></span>
                                        </div>

                                        {/* Máximo del Periodo */}
                                        <span className="absolute right-0 bottom-0 text-gray-400 font-bold">
                                            Max: {Math.round(rankingData.maxHoras)}h
                                        </span>
                                    </div>

                                    {/* Columna Derecha: Encabezado */}
                                    <div className="w-[90px] shrink-0 text-right text-gray-500 uppercase tracking-wider text-[9px]">
                                        Balance
                                    </div>
                                </div>
                            );
                        })()}

                        {/* ── Lista de Barras por Empleado ─────────────────────────────────── */}
                        <div className="space-y-2.5">
                            {rankingData.list.map((emp, index) => {
                                const netas = emp.horasNetas || 0;
                                const isSupero = netas >= basePeriodHours;
                                const balance = emp.balance || 0;
                                const barPercent = Math.min(100, Math.max(3, (netas / rankingData.maxHoras) * 100));
                                const basePercent = Math.min(100, Math.max(5, (basePeriodHours / rankingData.maxHoras) * 100));

                                return (
                                    <div
                                        key={emp.email}
                                        onMouseEnter={() => setHoveredEmp(emp)}
                                        onMouseLeave={() => setHoveredEmp(null)}
                                        className="group relative flex items-center gap-3 p-1.5 rounded-xl hover:bg-gray-50/80 transition duration-150"
                                    >
                                        {/* Columna Izquierda: Información del Empleado */}
                                        <div className="w-[180px] shrink-0 flex items-center gap-2 overflow-hidden">
                                            <span className="w-5 text-center text-[11px] font-black text-gray-400 group-hover:text-blue-600">
                                                #{index + 1}
                                            </span>
                                            <div className="truncate">
                                                <p className="text-xs font-bold text-gray-800 truncate group-hover:text-blue-700" title={emp.nombre}>
                                                    {emp.nombre}
                                                </p>
                                                <p className="text-[10px] text-gray-400 truncate">
                                                    {emp.cargo || emp.departamento || 'Operativo'}
                                                </p>
                                            </div>
                                        </div>

                                        {/* Columna Centro: Barra de Horas con Marcador de Meta integrado */}
                                        <div className="flex-1 relative h-7 bg-gray-100/90 rounded-lg overflow-hidden flex items-center">
                                            {/* Barra Rellena */}
                                            <div
                                                className={`h-full rounded-lg transition-all duration-500 flex items-center justify-end pr-2.5 text-[10px] font-black text-white shadow-xs ${
                                                    isSupero
                                                        ? 'bg-gradient-to-r from-emerald-500 to-teal-500'
                                                        : 'bg-gradient-to-r from-rose-500 to-amber-500'
                                                }`}
                                                style={{ width: `${barPercent}%` }}
                                            >
                                                {barPercent > 18 && `${netas}h`}
                                            </div>

                                            {/* Si la barra es muy corta, texto afuera */}
                                            {barPercent <= 18 && (
                                                <span className="ml-2 text-[11px] font-black text-gray-700">
                                                    {netas}h
                                                </span>
                                            )}

                                            {/* MARCADOR DE META INTEGRADO DENTRO DEL PROPIO TRACK */}
                                            <div
                                                className="absolute top-0 bottom-0 w-0.5 bg-purple-700 z-10 pointer-events-none shadow-sm flex flex-col justify-between items-center"
                                                style={{ left: `${basePercent}%` }}
                                                title={`Meta: ${basePeriodHours}h`}
                                            >
                                                <div className="w-1.5 h-1 bg-purple-700 rounded-full"></div>
                                                <div className="w-1.5 h-1 bg-purple-700 rounded-full"></div>
                                            </div>
                                        </div>

                                        {/* Columna Derecha: Balance y Badge (+/-) */}
                                        <div className="w-[90px] shrink-0 text-right">
                                            <span
                                                className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[11px] font-black ${
                                                    balance >= 0
                                                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                                                }`}
                                            >
                                                {balance >= 0 ? `+${balance}h` : `${balance}h`}
                                            </span>
                                        </div>

                                        {/* Tooltip Flotante en Hover */}
                                        {hoveredEmp?.email === emp.email && (
                                            <div className="absolute left-[190px] -top-10 z-30 bg-gray-900 text-white text-xs rounded-xl py-2 px-3 shadow-2xl pointer-events-none flex items-center gap-4 animate-in fade-in duration-150">
                                                <div>
                                                    <span className="text-gray-400 block text-[10px]">Horas Netas:</span>
                                                    <b className="text-white text-sm">{netas} h</b>
                                                </div>
                                                <div className="border-l border-gray-700 pl-3">
                                                    <span className="text-gray-400 block text-[10px]">Días Trab.:</span>
                                                    <b>{emp.diasTrabajados} días</b>
                                                </div>
                                                <div className="border-l border-gray-700 pl-3">
                                                    <span className="text-gray-400 block text-[10px]">Brutas:</span>
                                                    <b>{emp.horasBrutas} h</b>
                                                </div>
                                                {emp.horasTraslado > 0 && (
                                                    <div className="border-l border-gray-700 pl-3">
                                                        <span className="text-gray-400 block text-[10px]">En Ruta:</span>
                                                        <b className="text-indigo-400">{emp.horasTraslado} h</b>
                                                    </div>
                                                )}
                                                <div className="border-l border-gray-700 pl-3">
                                                    <span className="text-gray-400 block text-[10px]">Balance:</span>
                                                    <b className={balance >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                                        {balance >= 0 ? `+${balance} h (Extras)` : `${balance} h (Déficit)`}
                                                    </b>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Resumen inferior del Ranking */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-gray-100 text-xs">
                        <div className="p-3 bg-emerald-50/70 border border-emerald-200/70 rounded-xl flex items-center justify-between">
                            <div>
                                <p className="text-emerald-800 font-bold">Con Horas Extras</p>
                                <p className="text-emerald-600 text-[11px]">Superaron la base ({basePeriodHours}h)</p>
                            </div>
                            <span className="text-lg font-black text-emerald-700">
                                {employeesList.filter(e => e.balance > 0).length}
                            </span>
                        </div>

                        <div className="p-3 bg-rose-50/70 border border-rose-200/70 rounded-xl flex items-center justify-between">
                            <div>
                                <p className="text-rose-800 font-bold">Con Déficit de Horas</p>
                                <p className="text-rose-600 text-[11px]">Faltaron horas para la base</p>
                            </div>
                            <span className="text-lg font-black text-rose-700">
                                {employeesList.filter(e => e.balance < 0).length}
                            </span>
                        </div>

                        <div className="p-3 bg-blue-50/70 border border-blue-200/70 rounded-xl flex items-center justify-between">
                            <div>
                                <p className="text-blue-800 font-bold">Cumplieron Exacto</p>
                                <p className="text-blue-600 text-[11px]">Balance neutro (0.0h)</p>
                            </div>
                            <span className="text-lg font-black text-blue-700">
                                {employeesList.filter(e => e.balance === 0).length}
                            </span>
                        </div>
                    </div>
                </div>
            )}

            {/* ══════════════════════════════════════════════════════════════════════ */}
            {/* 2. GRÁFICA: COMPOSICIÓN DE LA JORNADA (DONA GENERAL & POR COLABORADOR) */}
            {/* ══════════════════════════════════════════════════════════════════════ */}
            {tabGrafica === 'composicion' && (
                <div className="bg-white rounded-2xl p-5 shadow-lg border border-gray-100 space-y-6 animate-in fade-in duration-200">
                    {/* Encabezado con selector de sub-vista tipo pastilla */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
                        <div>
                            <div className="flex items-center gap-2">
                                <h3 className="text-lg font-black text-gray-800">
                                    {subVistaComposicion === 'dona'
                                        ? 'Distribución General de la Jornada Laboral'
                                        : 'Composición de Jornada por Colaborador'}
                                </h3>
                                {subVistaComposicion === 'empleados' && (
                                    <span className="bg-indigo-100 text-indigo-800 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                                        {composicionEmpleadosData.list.length} de {composicionEmpleadosData.totalCount} colaboradores
                                    </span>
                                )}
                            </div>
                            <p className="text-xs text-gray-500 mt-0.5">
                                {subVistaComposicion === 'dona'
                                    ? 'Proporción global de todas las horas acumuladas: Atención a Clientes, Traslados en Ruta y Pausas de Almuerzo.'
                                    : 'Detalle de inversión del tiempo de cada colaborador: Clientes, Carretera y Pausas de Descanso.'}
                            </p>
                        </div>

                        {/* Controles de vista: [Dona General] / [Por Colaborador] */}
                        <div className="flex items-center gap-3">
                            <div className="flex items-center bg-gray-100 p-1 rounded-xl text-xs font-bold gap-1 shadow-inner">
                                <button
                                    type="button"
                                    onClick={() => setSubVistaComposicion('dona')}
                                    className={`px-3.5 py-1.5 rounded-lg transition-all duration-150 flex items-center gap-1.5 ${
                                        subVistaComposicion === 'dona'
                                            ? 'bg-indigo-600 text-white shadow-sm font-black'
                                            : 'text-gray-600 hover:text-gray-900'
                                    }`}
                                >
                                    <PieChart size={14} />
                                    Dona General
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSubVistaComposicion('empleados')}
                                    className={`px-3.5 py-1.5 rounded-lg transition-all duration-150 flex items-center gap-1.5 ${
                                        subVistaComposicion === 'empleados'
                                            ? 'bg-indigo-600 text-white shadow-sm font-black'
                                            : 'text-gray-600 hover:text-gray-900'
                                    }`}
                                >
                                    <Users size={14} />
                                    Por Colaborador
                                </button>
                            </div>

                            {subVistaComposicion === 'dona' ? (
                                <BotonExportarGrafica
                                    label="Exportar Dona"
                                    className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs border border-indigo-200"
                                    onExportCustom={(type) => {
                                        exportDonaComposicionChart({
                                            composicionDonaData,
                                            monthLabel,
                                            format: type,
                                            filename: `composicion_jornada_dona_${startDate}_a_${endDate}`
                                        });
                                    }}
                                />
                            ) : (
                                <BotonExportarGrafica
                                    label="Exportar Barras"
                                    className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs border border-indigo-200"
                                    onExportCustom={(type) => {
                                        exportComposicionEmpleadosChart({
                                            list: composicionEmpleadosData.list,
                                            maxTotalHoras: composicionEmpleadosData.maxTotalHoras,
                                            monthLabel,
                                            format: type,
                                            filename: `composicion_por_colaborador_${startDate}_a_${endDate}`
                                        });
                                    }}
                                />
                            )}

                            <div className="hidden sm:block text-right pl-3 border-l border-gray-100">
                                <span className="text-[10px] text-gray-400 font-bold block uppercase tracking-wider">Total Jornada</span>
                                <span className="text-lg font-black text-gray-800">{composicionDonaData.total} h</span>
                            </div>
                        </div>
                    </div>

                    {/* ── SUB-VISTA 1: DONA GENERAL DE COMPOSICIÓN ──────────────── */}
                    {subVistaComposicion === 'dona' && (
                        <div className="space-y-6 animate-in fade-in duration-150">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
                                {/* Dona SVG Interactiva */}
                                <div className="relative flex justify-center items-center py-4">
                                    {(() => {
                                        const size = 200;
                                        const strokeWidth = 28;
                                        const radius = (size - strokeWidth) / 2;
                                        const circumference = 2 * Math.PI * radius;
                                        let accumulatedPercent = 0;

                                        return (
                                            <div className="relative w-[200px] h-[200px]">
                                                <svg id="svg-dona-composicion" width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="transform -rotate-90">
                                                    {/* Fondo circular */}
                                                    <circle
                                                        cx={size / 2}
                                                        cy={size / 2}
                                                        r={radius}
                                                        stroke="#F3F4F6"
                                                        strokeWidth={strokeWidth}
                                                        fill="transparent"
                                                    />
                                                    {composicionDonaData.items.map(item => {
                                                        if (item.horas === 0) return null;
                                                        const gap = composicionDonaData.activeCount > 1 ? 3.5 : 0;
                                                        const arcLength = Math.max(2, ((item.porcentaje / 100) * circumference) - gap);
                                                        const strokeDasharray = `${arcLength} ${circumference}`;
                                                        const strokeDashoffset = -((accumulatedPercent / 100) * circumference + (gap / 2));
                                                        accumulatedPercent += item.porcentaje;
                                                        const isHovered = hoveredSliceComposicion?.id === item.id;

                                                        return (
                                                            <circle
                                                                key={item.id}
                                                                cx={size / 2}
                                                                cy={size / 2}
                                                                r={radius}
                                                                stroke={item.color}
                                                                strokeWidth={isHovered ? strokeWidth + 6 : strokeWidth}
                                                                strokeDasharray={strokeDasharray}
                                                                strokeDashoffset={strokeDashoffset}
                                                                fill="transparent"
                                                                className="transition-all duration-200 cursor-pointer"
                                                                onMouseEnter={() => setHoveredSliceComposicion(item)}
                                                                onMouseLeave={() => setHoveredSliceComposicion(null)}
                                                            />
                                                        );
                                                    })}
                                                </svg>

                                                {/* Centro de la Dona */}
                                                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center p-2">
                                                    {hoveredSliceComposicion ? (
                                                        <>
                                                            <span
                                                                className="text-[10px] font-black uppercase tracking-wider"
                                                                style={{ color: hoveredSliceComposicion.color }}
                                                            >
                                                                {hoveredSliceComposicion.label}
                                                            </span>
                                                            <span className="text-2xl font-black text-gray-800">
                                                                {hoveredSliceComposicion.horas} h
                                                            </span>
                                                            <span
                                                                className="text-xs font-black px-2 py-0.5 rounded-full border mt-0.5"
                                                                style={{
                                                                    color: hoveredSliceComposicion.color,
                                                                    borderColor: `${hoveredSliceComposicion.color}40`,
                                                                    backgroundColor: `${hoveredSliceComposicion.color}15`
                                                                }}
                                                            >
                                                                {hoveredSliceComposicion.porcentaje}% del total
                                                            </span>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                                                                Total Jornada
                                                            </span>
                                                            <span className="text-2xl font-black text-gray-800">
                                                                {composicionDonaData.total} h
                                                            </span>
                                                            <span className="text-[10px] text-gray-400 font-medium">
                                                                100% de horas
                                                            </span>
                                                        </>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                </div>

                                {/* Tarjetas de Desglose de Composición */}
                                <div className="space-y-3">
                                    {composicionDonaData.items.map(item => {
                                        const isHovered = hoveredSliceComposicion?.id === item.id;
                                        const IconComponent = item.icon;

                                        return (
                                            <div
                                                key={item.id}
                                                onMouseEnter={() => setHoveredSliceComposicion(item)}
                                                onMouseLeave={() => setHoveredSliceComposicion(null)}
                                                className={`p-3.5 rounded-2xl border transition duration-200 cursor-pointer flex items-center justify-between border-l-[6px] shadow-sm ${
                                                    isHovered
                                                        ? 'bg-gray-50/90 shadow-md scale-[1.01]'
                                                        : 'bg-white border-gray-100 hover:bg-gray-50/50'
                                                }`}
                                                style={{ borderLeftColor: item.color }}
                                            >
                                                <div className="flex items-center gap-3">
                                                    <div
                                                        className="w-9 h-9 rounded-xl flex items-center justify-center shadow-sm text-white shrink-0"
                                                        style={{ backgroundColor: item.color }}
                                                    >
                                                        <IconComponent size={18} />
                                                    </div>
                                                    <div>
                                                        <div className="flex items-center gap-2">
                                                            <p className="text-xs font-black text-gray-800">{item.label}</p>
                                                            <span
                                                                className="text-[10px] font-black px-2 py-0.5 rounded-full border"
                                                                style={{
                                                                    color: item.color,
                                                                    borderColor: `${item.color}40`,
                                                                    backgroundColor: `${item.color}15`
                                                                }}
                                                            >
                                                                {item.porcentaje}%
                                                            </span>
                                                        </div>
                                                        <p className="text-[11px] text-gray-400 mt-0.5">{item.sublabel}</p>
                                                    </div>
                                                </div>
                                                <div className="text-right">
                                                    <span className="text-sm font-black text-gray-800 block">{item.horas} h</span>
                                                    <span className="text-[10px] text-gray-400 font-medium">acumuladas</span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Tarjetas Resumen Inferiores de la Dona */}
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-gray-100 text-xs">
                                <div className="p-3.5 bg-emerald-50/70 border border-emerald-200/70 rounded-2xl flex items-center justify-between">
                                    <div className="truncate pr-2">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700 block">Líder en Atención Clientes</span>
                                        <p className="font-black text-gray-800 truncate" title={composicionEmpleadosData.liderServicio?.nombre}>
                                            {composicionEmpleadosData.liderServicio?.nombre || 'Sin registros'}
                                        </p>
                                        <p className="text-[11px] text-emerald-600 font-medium">
                                            {composicionEmpleadosData.liderServicio ? `${composicionEmpleadosData.liderServicio.horasServicioCalc}h en servicio (${composicionEmpleadosData.liderServicio.pServicio}%)` : '0h'}
                                        </p>
                                    </div>
                                    <div className="w-9 h-9 rounded-xl bg-emerald-500 text-white flex items-center justify-center shrink-0 shadow-xs">
                                        <Sparkles size={18} />
                                    </div>
                                </div>

                                <div className="p-3.5 bg-indigo-50/70 border border-indigo-200/70 rounded-2xl flex items-center justify-between">
                                    <div className="truncate pr-2">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-indigo-700 block">Líder en Traslados / Ruta</span>
                                        <p className="font-black text-gray-800 truncate" title={composicionEmpleadosData.liderTraslado?.nombre}>
                                            {composicionEmpleadosData.liderTraslado?.nombre || 'Sin desplazamientos'}
                                        </p>
                                        <p className="text-[11px] text-indigo-600 font-medium">
                                            {composicionEmpleadosData.liderTraslado ? `${composicionEmpleadosData.liderTraslado.horasTrasladoCalc}h en ruta (${composicionEmpleadosData.liderTraslado.pTraslado}%)` : '0h'}
                                        </p>
                                    </div>
                                    <div className="w-9 h-9 rounded-xl bg-indigo-500 text-white flex items-center justify-center shrink-0 shadow-xs">
                                        <Truck size={18} />
                                    </div>
                                </div>

                                <div className="p-3.5 bg-amber-50/70 border border-amber-200/70 rounded-2xl flex items-center justify-between">
                                    <div className="truncate pr-2">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-amber-700 block">Mayor Pausa de Almuerzo</span>
                                        <p className="font-black text-gray-800 truncate" title={composicionEmpleadosData.liderAlmuerzo?.nombre}>
                                            {composicionEmpleadosData.liderAlmuerzo?.nombre || 'Sin registros'}
                                        </p>
                                        <p className="text-[11px] text-amber-600 font-medium">
                                            {composicionEmpleadosData.liderAlmuerzo ? `${composicionEmpleadosData.liderAlmuerzo.horasAlmuerzoCalc}h almuerzo (${composicionEmpleadosData.liderAlmuerzo.pAlmuerzo}%)` : '0h'}
                                        </p>
                                    </div>
                                    <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-xs">
                                        <Coffee size={18} />
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* ── SUB-VISTA 2: POR COLABORADOR (LISTA COMPLETA 80 EMPLEADOS & FILTROS) ── */}
                    {subVistaComposicion === 'empleados' && (
                        <div className="space-y-5 animate-in fade-in duration-150">
                            {/* Barra de Filtros y Ordenamiento */}
                            <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50/80 p-3 rounded-2xl border border-gray-100">
                                {/* Botones de Ordenamiento por Criterio */}
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-xs font-bold text-gray-500 mr-1 flex items-center gap-1">
                                        <Filter size={13} />
                                        Ordenar por:
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setCriterioComposicion('servicio')}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                                            criterioComposicion === 'servicio'
                                                ? 'bg-emerald-600 text-white shadow-sm font-black'
                                                : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                                        }`}
                                    >
                                        <Sparkles size={13} />
                                        Mayor Atención a Clientes
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setCriterioComposicion('almuerzo')}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                                            criterioComposicion === 'almuerzo'
                                                ? 'bg-amber-600 text-white shadow-sm font-black'
                                                : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                                        }`}
                                    >
                                        <Coffee size={13} />
                                        Mayor Almuerzo
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setCriterioComposicion('traslado')}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                                            criterioComposicion === 'traslado'
                                                ? 'bg-indigo-600 text-white shadow-sm font-black'
                                                : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                                        }`}
                                    >
                                        <Truck size={13} />
                                        Mayor Traslado
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setCriterioComposicion('total')}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                                            criterioComposicion === 'total'
                                                ? 'bg-blue-600 text-white shadow-sm font-black'
                                                : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                                        }`}
                                    >
                                        <Clock size={13} />
                                        Total Horas
                                    </button>
                                </div>

                                {/* Controles de Cantidad: 10 Más / 10 Menos / Todos */}
                                <div className="flex items-center gap-2 flex-wrap text-xs">
                                    <div className="flex items-center bg-gray-100 p-1 rounded-xl font-bold">
                                        <button
                                            type="button"
                                            onClick={() => setFiltroCantidadComposicion('todos')}
                                            className={`px-3 py-1 rounded-lg transition flex items-center gap-1 ${
                                                filtroCantidadComposicion === 'todos'
                                                    ? 'bg-indigo-600 text-white shadow-sm font-black'
                                                    : 'text-gray-600 hover:text-gray-900'
                                            }`}
                                            title="Ver la totalidad de los colaboradores sin límite"
                                        >
                                            <Users size={12} />
                                            Todos ({composicionEmpleadosData.totalCount})
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setFiltroCantidadComposicion('top10_max')}
                                            className={`px-3 py-1 rounded-lg transition flex items-center gap-1 ${
                                                filtroCantidadComposicion === 'top10_max'
                                                    ? 'bg-indigo-600 text-white shadow-sm font-black'
                                                    : 'text-gray-600 hover:text-gray-900'
                                            }`}
                                        >
                                            <TrendingUp size={12} />
                                            10 Más
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setFiltroCantidadComposicion('top10_min')}
                                            className={`px-3 py-1 rounded-lg transition flex items-center gap-1 ${
                                                filtroCantidadComposicion === 'top10_min'
                                                    ? 'bg-indigo-600 text-white shadow-sm font-black'
                                                    : 'text-gray-600 hover:text-gray-900'
                                            }`}
                                        >
                                            <TrendingDown size={12} />
                                            10 Menos
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setFiltroCantidadComposicion('top5')}
                                            className={`px-2.5 py-1 rounded-lg transition ${
                                                filtroCantidadComposicion === 'top5'
                                                    ? 'bg-indigo-600 text-white shadow-sm font-black'
                                                    : 'text-gray-500 hover:text-gray-900'
                                            }`}
                                        >
                                            Top 5
                                        </button>
                                    </div>

                                    {/* Buscador Rápido por Nombre */}
                                    <div className="relative">
                                        <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                                        <input
                                            type="text"
                                            value={busquedaComposicion}
                                            onChange={(e) => setBusquedaComposicion(e.target.value)}
                                            placeholder="Buscar colaborador..."
                                            className="pl-8 pr-7 py-1 text-xs rounded-xl border border-gray-200 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500 w-36 sm:w-44 transition"
                                        />
                                        {busquedaComposicion && (
                                            <button
                                                type="button"
                                                onClick={() => setBusquedaComposicion('')}
                                                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                                            >
                                                <X size={12} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Leyenda y Pista */}
                            <div className="flex flex-wrap items-center justify-between gap-3 text-xs bg-gray-50 p-3 rounded-xl border border-gray-200/70">
                                <div className="flex items-center gap-4 flex-wrap">
                                    <span className="flex items-center gap-1.5 font-bold text-gray-700">
                                        <span className="w-3 h-3 rounded-md bg-emerald-500"></span>
                                        Atención en Clientes (Servicio)
                                    </span>
                                    <span className="flex items-center gap-1.5 font-bold text-gray-700">
                                        <span className="w-3 h-3 rounded-md bg-indigo-500"></span>
                                        Traslados en Ruta (Carretera)
                                    </span>
                                    <span className="flex items-center gap-1.5 font-bold text-gray-700">
                                        <span className="w-3 h-3 rounded-md bg-amber-500"></span>
                                        Almuerzo / Descanso
                                    </span>
                                </div>
                                <span className="text-gray-400 italic text-[11px]">
                                    Pasa el cursor sobre cualquier barra para ver el desglose exacto
                                </span>
                            </div>

                            {/* Encabezado de Columnas */}
                            <div className="hidden sm:flex items-center gap-3 px-2 text-[10px] font-black text-gray-400 uppercase tracking-wider border-b border-gray-100 pb-2">
                                <div className="w-[190px] shrink-0">Colaborador</div>
                                <div className="flex-1 text-center">Distribución de la Jornada (100%)</div>
                                <div className="w-[210px] shrink-0 text-right">Desglose de Horas & Total</div>
                            </div>

                            {/* Lista de Colaboradores (Todos los 80 sin restricción de slice) */}
                            <div className="space-y-2.5">
                                {composicionEmpleadosData.list.length === 0 ? (
                                    <div className="text-center py-8 text-gray-400 text-xs">
                                        No se encontraron colaboradores con los filtros seleccionados.
                                    </div>
                                ) : (
                                    composicionEmpleadosData.list.map((emp, index) => {
                                        const servicio = emp.horasServicioCalc;
                                        const traslado = emp.horasTrasladoCalc;
                                        const almuerzo = emp.horasAlmuerzoCalc;
                                        const total = emp.totalJornadaCalc;
                                        const pServicio = emp.pServicio;
                                        const pTraslado = emp.pTraslado;
                                        const pAlmuerzo = emp.pAlmuerzo;

                                        const empKey = String(emp.id || emp.email || emp.documento || emp.nombre || index);
                                        const isHovered = hoveredComposicionEmp === empKey;

                                        return (
                                            <div
                                                key={empKey}
                                                onMouseEnter={() => setHoveredComposicionEmp(empKey)}
                                                onMouseLeave={() => setHoveredComposicionEmp(null)}
                                                className={`group relative flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 p-2 rounded-xl transition duration-150 ${
                                                    isHovered ? 'bg-indigo-50/40 shadow-xs' : 'hover:bg-gray-50/80'
                                                }`}
                                            >
                                                {/* Columna Izquierda: Información del Colaborador */}
                                                <div className="w-full sm:w-[190px] shrink-0 flex items-center gap-2 overflow-hidden">
                                                    <span className={`w-6 text-center text-[11px] font-black shrink-0 ${
                                                        index < 3 && filtroCantidadComposicion !== 'top10_min'
                                                            ? 'text-indigo-600 bg-indigo-50 rounded-md py-0.5'
                                                            : 'text-gray-400 group-hover:text-indigo-600'
                                                    }`}>
                                                        #{index + 1}
                                                    </span>
                                                    <div className="truncate">
                                                        <p className="text-xs font-bold text-gray-800 truncate group-hover:text-indigo-700" title={emp.nombre}>
                                                            {emp.nombre}
                                                        </p>
                                                        <p className="text-[10px] text-gray-400 truncate">
                                                            {emp.cargo || emp.departamento || 'Operativo'}
                                                        </p>
                                                    </div>
                                                </div>

                                                {/* Columna Centro: Barra Apilada al 100% */}
                                                <div className="flex-1 relative h-6 bg-gray-100 rounded-lg overflow-hidden flex shadow-inner">
                                                    {pServicio > 0 && (
                                                        <div
                                                            className="bg-emerald-500 h-full transition-all duration-300 flex items-center justify-center text-[10px] font-black text-white px-1 overflow-hidden"
                                                            style={{ width: `${pServicio}%` }}
                                                            title={`Servicio: ${servicio}h (${pServicio}%)`}
                                                        >
                                                            {pServicio >= 12 && `${pServicio}%`}
                                                        </div>
                                                    )}
                                                    {pTraslado > 0 && (
                                                        <div
                                                            className="bg-indigo-500 h-full transition-all duration-300 flex items-center justify-center text-[10px] font-black text-white px-1 overflow-hidden"
                                                            style={{ width: `${pTraslado}%` }}
                                                            title={`Traslado: ${traslado}h (${pTraslado}%)`}
                                                        >
                                                            {pTraslado >= 12 && `${pTraslado}%`}
                                                        </div>
                                                    )}
                                                    {pAlmuerzo > 0 && (
                                                        <div
                                                            className="bg-amber-400 h-full transition-all duration-300 flex items-center justify-center text-[10px] font-black text-white px-1 overflow-hidden"
                                                            style={{ width: `${pAlmuerzo}%` }}
                                                            title={`Almuerzo: ${almuerzo}h (${pAlmuerzo}%)`}
                                                        >
                                                            {pAlmuerzo >= 10 && `${pAlmuerzo}%`}
                                                        </div>
                                                    )}
                                                </div>

                                                {/* Columna Derecha: Badges de Horas y Total */}
                                                <div className="w-full sm:w-[210px] shrink-0 flex items-center justify-between sm:justify-end gap-1.5 text-[11px]">
                                                    <span
                                                        className={`px-1.5 py-0.5 rounded-md font-bold text-[10px] ${
                                                            criterioComposicion === 'servicio'
                                                                ? 'bg-emerald-100 text-emerald-800 font-black ring-1 ring-emerald-300'
                                                                : 'bg-emerald-50 text-emerald-700'
                                                        }`}
                                                        title="Horas en Servicio"
                                                    >
                                                        {servicio}h
                                                    </span>
                                                    <span
                                                        className={`px-1.5 py-0.5 rounded-md font-bold text-[10px] ${
                                                            criterioComposicion === 'traslado'
                                                                ? 'bg-indigo-100 text-indigo-800 font-black ring-1 ring-indigo-300'
                                                                : 'bg-indigo-50 text-indigo-700'
                                                        }`}
                                                        title="Horas en Ruta"
                                                    >
                                                        {traslado}h
                                                    </span>
                                                    <span
                                                        className={`px-1.5 py-0.5 rounded-md font-bold text-[10px] ${
                                                            criterioComposicion === 'almuerzo'
                                                                ? 'bg-amber-100 text-amber-800 font-black ring-1 ring-amber-300'
                                                                : 'bg-amber-50 text-amber-700'
                                                        }`}
                                                        title="Horas de Almuerzo"
                                                    >
                                                        {almuerzo}h
                                                    </span>
                                                    <span className="font-black text-gray-700 text-xs pl-1">
                                                        {total}h
                                                    </span>
                                                </div>

                                                {/* Tooltip Flotante en Hover */}
                                                {isHovered && (
                                                    <div className="hidden sm:flex absolute left-1/2 -translate-x-1/2 -top-11 z-30 bg-gray-900/95 backdrop-blur-md text-white text-xs rounded-xl py-2 px-3.5 shadow-2xl pointer-events-none items-center gap-3 border border-gray-700/80 animate-in fade-in duration-150 whitespace-nowrap">
                                                        <div className="flex items-center gap-1.5">
                                                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                                                            <span className="text-[11px] text-gray-300">Servicio:</span>
                                                            <b className="text-white text-xs">{servicio}h</b>
                                                            <span className="text-[10px] text-emerald-400 font-bold">({pServicio}%)</span>
                                                        </div>
                                                        <div className="border-l border-gray-700 pl-3 flex items-center gap-1.5">
                                                            <span className="w-2.5 h-2.5 rounded-full bg-indigo-500 shrink-0" />
                                                            <span className="text-[11px] text-gray-300">Ruta:</span>
                                                            <b className="text-white text-xs">{traslado}h</b>
                                                            <span className="text-[10px] text-indigo-400 font-bold">({pTraslado}%)</span>
                                                        </div>
                                                        <div className="border-l border-gray-700 pl-3 flex items-center gap-1.5">
                                                            <span className="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0" />
                                                            <span className="text-[11px] text-gray-300">Almuerzo:</span>
                                                            <b className="text-white text-xs">{almuerzo}h</b>
                                                            <span className="text-[10px] text-amber-300 font-bold">({pAlmuerzo}%)</span>
                                                        </div>
                                                        <div className="border-l border-gray-700 pl-3">
                                                            <span className="text-[11px] text-gray-400">Total: </span>
                                                            <b className="text-white text-xs">{total}h</b>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })
                                )}
                            </div>

                            {/* Tarjetas Resumen Inferiores */}
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-gray-100 text-xs">
                                <div className="p-3.5 bg-emerald-50/70 border border-emerald-200/70 rounded-2xl flex items-center justify-between">
                                    <div className="truncate pr-2">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700 block">Líder en Servicio a Clientes</span>
                                        <p className="font-black text-gray-800 truncate" title={composicionEmpleadosData.liderServicio?.nombre}>
                                            {composicionEmpleadosData.liderServicio?.nombre || 'Sin registros'}
                                        </p>
                                        <p className="text-[11px] text-emerald-600 font-medium">
                                            {composicionEmpleadosData.liderServicio ? `${composicionEmpleadosData.liderServicio.horasServicioCalc}h (${composicionEmpleadosData.liderServicio.pServicio}% de su jornada)` : '0h'}
                                        </p>
                                    </div>
                                    <div className="w-9 h-9 rounded-xl bg-emerald-500 text-white flex items-center justify-center shrink-0 shadow-xs">
                                        <Sparkles size={18} />
                                    </div>
                                </div>

                                <div className="p-3.5 bg-indigo-50/70 border border-indigo-200/70 rounded-2xl flex items-center justify-between">
                                    <div className="truncate pr-2">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-indigo-700 block">Líder en Traslados en Ruta</span>
                                        <p className="font-black text-gray-800 truncate" title={composicionEmpleadosData.liderTraslado?.nombre}>
                                            {composicionEmpleadosData.liderTraslado?.nombre || 'Sin desplazamientos'}
                                        </p>
                                        <p className="text-[11px] text-indigo-600 font-medium">
                                            {composicionEmpleadosData.liderTraslado ? `${composicionEmpleadosData.liderTraslado.horasTrasladoCalc}h (${composicionEmpleadosData.liderTraslado.pTraslado}% de su jornada)` : '0h'}
                                        </p>
                                    </div>
                                    <div className="w-9 h-9 rounded-xl bg-indigo-500 text-white flex items-center justify-center shrink-0 shadow-xs">
                                        <Truck size={18} />
                                    </div>
                                </div>

                                <div className="p-3.5 bg-amber-50/70 border border-amber-200/70 rounded-2xl flex items-center justify-between">
                                    <div className="truncate pr-2">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-amber-700 block">Mayor Tiempo de Almuerzo</span>
                                        <p className="font-black text-gray-800 truncate" title={composicionEmpleadosData.liderAlmuerzo?.nombre}>
                                            {composicionEmpleadosData.liderAlmuerzo?.nombre || 'Sin registros'}
                                        </p>
                                        <p className="text-[11px] text-amber-600 font-medium">
                                            {composicionEmpleadosData.liderAlmuerzo ? `${composicionEmpleadosData.liderAlmuerzo.horasAlmuerzoCalc}h (${composicionEmpleadosData.liderAlmuerzo.pAlmuerzo}% de su jornada)` : '0h'}
                                        </p>
                                    </div>
                                    <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-xs">
                                        <Coffee size={18} />
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* ══════════════════════════════════════════════════════════════════════ */}
            {/* 3. GRÁFICA: RECARGOS DE NÓMINA (DONA GENERAL & POR COLABORADOR)       */}
            {/* ══════════════════════════════════════════════════════════════════════ */}
            {tabGrafica === 'dona' && (
                <div className="bg-white rounded-2xl p-5 shadow-lg border border-gray-100 space-y-6 animate-in fade-in duration-200">
                    {/* Encabezado con selector de sub-vista tipo pastilla */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
                        <div>
                            <div className="flex items-center gap-2">
                                <h3 className="text-lg font-black text-gray-800">
                                    {subVistaRecargos === 'dona' ? 'Distribución General de Recargos' : 'Recargos por Colaborador'}
                                </h3>
                                {subVistaRecargos === 'empleados' && (
                                    <span className="bg-purple-100 text-purple-800 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                                        {recargosEmpleadosData.list.length} colaboradores
                                    </span>
                                )}
                            </div>
                            <p className="text-xs text-gray-500 mt-0.5">
                                {subVistaRecargos === 'dona'
                                    ? 'Proporción global de horas ordinarias, nocturnas y festivas de la empresa según ley colombiana.'
                                    : 'Desglose detallado de horas diurnas ordinarias, nocturnas y festivas acumuladas por colaborador.'}
                            </p>
                        </div>

                        {/* Controles de vista: [Dona General] / [Por Colaborador] */}
                        <div className="flex items-center gap-3">
                            <div className="flex items-center bg-gray-100 p-1 rounded-xl text-xs font-bold gap-1 shadow-inner">
                                <button
                                    type="button"
                                    onClick={() => setSubVistaRecargos('dona')}
                                    className={`px-3.5 py-1.5 rounded-lg transition-all duration-150 flex items-center gap-1.5 ${
                                        subVistaRecargos === 'dona'
                                            ? 'bg-purple-600 text-white shadow-sm font-black'
                                            : 'text-gray-600 hover:text-gray-900'
                                    }`}
                                >
                                    <PieChart size={14} />
                                    Dona General
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSubVistaRecargos('empleados')}
                                    className={`px-3.5 py-1.5 rounded-lg transition-all duration-150 flex items-center gap-1.5 ${
                                        subVistaRecargos === 'empleados'
                                            ? 'bg-purple-600 text-white shadow-sm font-black'
                                            : 'text-gray-600 hover:text-gray-900'
                                    }`}
                                >
                                    <Users size={14} />
                                    Por Colaborador
                                </button>
                            </div>

                            {subVistaRecargos === 'dona' ? (
                                <BotonExportarGrafica
                                    label="Exportar Dona"
                                    className="bg-purple-50 hover:bg-purple-100 text-purple-700 text-xs border border-purple-200"
                                    onExportCustom={(type) => {
                                        exportDonaRecargosChart({
                                            recargosData,
                                            monthLabel,
                                            format: type,
                                            filename: `recargos_nomina_dona_${startDate}_a_${endDate}`
                                        });
                                    }}
                                />
                            ) : (
                                <BotonExportarGrafica
                                    label="Exportar Barras"
                                    className="bg-purple-50 hover:bg-purple-100 text-purple-700 text-xs border border-purple-200"
                                    onExportCustom={(type) => {
                                        exportRecargosEmpleadosChart({
                                            list: recargosEmpleadosData.list,
                                            maxHoras: recargosEmpleadosData.maxHoras,
                                            monthLabel,
                                            format: type,
                                            filename: `recargos_por_colaborador_${startDate}_a_${endDate}`
                                        });
                                    }}
                                />
                            )}

                            <div className="hidden sm:block text-right pl-3 border-l border-gray-100">
                                <span className="text-[10px] text-gray-400 font-bold block uppercase tracking-wider">Total Nómina</span>
                                <span className="text-lg font-black text-gray-800">{recargosData.total} h</span>
                            </div>
                        </div>
                    </div>

                    {/* ── SUB-VISTA 1: DONA GENERAL ──────────────────────────────── */}
                    {subVistaRecargos === 'dona' && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center animate-in fade-in duration-150">
                            {/* Dona SVG Interactiva */}
                            <div className="relative flex justify-center items-center py-4">
                                {(() => {
                                    const size = 200;
                                    const strokeWidth = 28;
                                    const radius = (size - strokeWidth) / 2;
                                    const circumference = 2 * Math.PI * radius;

                                    let accumulatedPercent = 0;

                                    return (
                                        <div className="relative w-[200px] h-[200px]">
                                            <svg id="svg-dona-recargos" width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="transform -rotate-90">
                                                {/* Fondo de la dona */}
                                                <circle
                                                    cx={size / 2}
                                                    cy={size / 2}
                                                    r={radius}
                                                    stroke="#F3F4F6"
                                                    strokeWidth={strokeWidth}
                                                    fill="transparent"
                                                />
                                                {/* Segmentos de recargos con separación nítida */}
                                                {recargosData.items.map(item => {
                                                    if (item.horas === 0) return null;
                                                    const gap = recargosData.activeCount > 1 ? 3.5 : 0;
                                                    const arcLength = Math.max(2, ((item.porcentaje / 100) * circumference) - gap);
                                                    const strokeDasharray = `${arcLength} ${circumference}`;
                                                    const strokeDashoffset = -((accumulatedPercent / 100) * circumference + (gap / 2));
                                                    accumulatedPercent += item.porcentaje;

                                                    const isHovered = hoveredSlice?.id === item.id;

                                                    return (
                                                        <circle
                                                            key={item.id}
                                                            cx={size / 2}
                                                            cy={size / 2}
                                                            r={radius}
                                                            stroke={item.color}
                                                            strokeWidth={isHovered ? strokeWidth + 6 : strokeWidth}
                                                            strokeDasharray={strokeDasharray}
                                                            strokeDashoffset={strokeDashoffset}
                                                            fill="transparent"
                                                            className="transition-all duration-200 cursor-pointer"
                                                            onMouseEnter={() => setHoveredSlice(item)}
                                                            onMouseLeave={() => setHoveredSlice(null)}
                                                        />
                                                    );
                                                })}
                                            </svg>

                                            {/* Centro de la Dona */}
                                            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center p-2">
                                                {hoveredSlice ? (
                                                    <>
                                                        <span
                                                            className="text-[10px] font-black uppercase tracking-wider"
                                                            style={{ color: hoveredSlice.color }}
                                                        >
                                                            {hoveredSlice.label}
                                                        </span>
                                                        <span className="text-2xl font-black text-gray-800">
                                                            {hoveredSlice.horas} h
                                                        </span>
                                                        <span
                                                            className="text-xs font-black px-2 py-0.5 rounded-full border mt-0.5"
                                                            style={{
                                                                color: hoveredSlice.color,
                                                                borderColor: `${hoveredSlice.color}40`,
                                                                backgroundColor: `${hoveredSlice.color}15`
                                                            }}
                                                        >
                                                            {hoveredSlice.porcentaje}% del total
                                                        </span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                                                            Total Nómina
                                                        </span>
                                                        <span className="text-2xl font-black text-gray-800">
                                                            {recargosData.total} h
                                                        </span>
                                                        <span className="text-[10px] text-gray-400 font-medium">
                                                            100% horas
                                                        </span>
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })()}
                            </div>

                            {/* Tarjetas de Detalle de Recargos con Alto Contraste */}
                            <div className="space-y-3">
                                {recargosData.items.map(item => {
                                    const isHovered = hoveredSlice?.id === item.id;
                                    const IconComponent = item.icon;

                                    return (
                                        <div
                                            key={item.id}
                                            onMouseEnter={() => setHoveredSlice(item)}
                                            onMouseLeave={() => setHoveredSlice(null)}
                                            className={`p-3.5 rounded-2xl border transition duration-200 cursor-pointer flex items-center justify-between border-l-[6px] shadow-sm ${
                                                isHovered
                                                    ? 'bg-gray-50/90 shadow-md scale-[1.01]'
                                                    : 'bg-white border-gray-100 hover:bg-gray-50/50'
                                            }`}
                                            style={{ borderLeftColor: item.color }}
                                        >
                                            <div className="flex items-center gap-3">
                                                <div
                                                    className="w-9 h-9 rounded-xl flex items-center justify-center shadow-sm text-white shrink-0"
                                                    style={{ backgroundColor: item.color }}
                                                >
                                                    <IconComponent size={18} />
                                                </div>
                                                <div>
                                                    <div className="flex items-center gap-2">
                                                        <p className="text-xs font-black text-gray-800">{item.label}</p>
                                                        <span
                                                            className="text-[10px] font-black px-2 py-0.5 rounded-full border"
                                                            style={{
                                                                color: item.color,
                                                                borderColor: `${item.color}40`,
                                                                backgroundColor: `${item.color}15`
                                                            }}
                                                        >
                                                            {item.porcentaje}%
                                                        </span>
                                                    </div>
                                                    <p className="text-[11px] text-gray-400 mt-0.5">{item.recargoText}</p>
                                                </div>
                                            </div>
                                            <div className="text-right">
                                                <span className="text-sm font-black text-gray-800 block">{item.horas} h</span>
                                                <span className="text-[10px] text-gray-400 font-medium">acumuladas</span>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* ── SUB-VISTA 2: POR COLABORADOR (BARRAS APILADAS - IDEA A) ── */}
                    {subVistaRecargos === 'empleados' && (
                        <div className="space-y-5 animate-in fade-in duration-150">
                            {/* Barra de Filtros, Ordenamiento y Leyenda */}
                            <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50/80 p-3 rounded-2xl border border-gray-100">
                                {/* Botones de Ordenamiento */}
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-xs font-bold text-gray-500 mr-1 flex items-center gap-1">
                                        <Filter size={13} />
                                        Ordenar por:
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setOrdenRecargosEmp('total')}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                                            ordenRecargosEmp === 'total'
                                                ? 'bg-purple-600 text-white shadow-sm'
                                                : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                                        }`}
                                    >
                                        <Clock size={13} />
                                        Total Horas
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setOrdenRecargosEmp('nocturnas')}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                                            ordenRecargosEmp === 'nocturnas'
                                                ? 'bg-fuchsia-600 text-white shadow-sm'
                                                : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                                        }`}
                                    >
                                        <Moon size={13} />
                                        Más Nocturnas (35%)
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setOrdenRecargosEmp('festivas')}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 ${
                                            ordenRecargosEmp === 'festivas'
                                                ? 'bg-orange-600 text-white shadow-sm'
                                                : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                                        }`}
                                    >
                                        <Calendar size={13} />
                                        Más Festivas (75%/110%)
                                    </button>
                                </div>

                                {/* Leyenda de Colores */}
                                <div className="flex items-center gap-3 text-[11px] font-bold text-gray-600 flex-wrap">
                                    <div className="flex items-center gap-1.5">
                                        <div className="w-3 h-3 rounded-md bg-blue-600 shadow-sm" />
                                        <span>Diurna (100%)</span>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        <div className="w-3 h-3 rounded-md bg-fuchsia-600 shadow-sm" />
                                        <span>Nocturna (35%)</span>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        <div className="w-3 h-3 rounded-md bg-orange-600 shadow-sm" />
                                        <span>Fest. Diurna (75%)</span>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        <div className="w-3 h-3 rounded-md bg-red-600 shadow-sm" />
                                        <span>Fest. Nocturna (110%)</span>
                                    </div>
                                </div>
                            </div>

                            {/* Pista o ayuda visual */}
                            <div className="flex items-center justify-between text-xs px-2 text-gray-500">
                                <span className="text-[11px] text-gray-500 flex items-center gap-1">
                                    💡 <b>Tip:</b> Pasa el cursor sobre cualquier barra para ver el cuadro informativo o <b>haz clic en la fila</b> para desplegar su desglose completo.
                                </span>
                            </div>

                            {/* Regla Superior de Escala de Horas */}
                            <div className="hidden sm:grid sm:grid-cols-12 gap-3 px-3 text-[11px] font-black text-gray-400 uppercase tracking-wider border-b border-gray-100 pb-2">
                                <div className="col-span-3">Colaborador</div>
                                <div className="col-span-7 flex justify-between">
                                    <span>0 h</span>
                                    <span>Escala Proporcional de Horas Reales</span>
                                    <span>Máx: {recargosEmpleadosData.maxHoras} h</span>
                                </div>
                                <div className="col-span-2 text-right">Total & Recargos</div>
                            </div>

                            {/* Lista de Colaboradores con Barras Apiladas */}
                            <div className="space-y-2.5">
                                {recargosEmpleadosData.list.map((emp, idx) => {
                                    const total = emp.totalRecargosHoras;
                                    const pctBarra = total > 0
                                        ? Math.max(8, Math.min(100, (total / recargosEmpleadosData.maxHoras) * 100))
                                        : 0;

                                    const pctD = total > 0 ? (emp.diurnas / total) * 100 : 0;
                                    const pctN = total > 0 ? (emp.nocturnas / total) * 100 : 0;
                                    const pctDD = total > 0 ? (emp.domDiurnas / total) * 100 : 0;
                                    const pctDN = total > 0 ? (emp.domNocturnas / total) * 100 : 0;

                                    const empKey = String(emp.id || emp.email || emp.documento || emp.nombre || idx);
                                    const isHovered = Boolean(hoveredRecargoEmp && hoveredRecargoEmp === empKey);
                                    const isExpanded = Boolean(expandedRecargoEmpId && expandedRecargoEmpId === empKey);

                                    return (
                                        <div
                                            key={empKey}
                                            onMouseEnter={() => setHoveredRecargoEmp(empKey)}
                                            onMouseLeave={() => setHoveredRecargoEmp(null)}
                                            onClick={() => setExpandedRecargoEmpId(isExpanded ? null : empKey)}
                                            className={`relative p-3 rounded-2xl border transition-all duration-200 cursor-pointer ${
                                                isExpanded
                                                    ? 'bg-purple-50/50 border-purple-300 shadow-md ring-1 ring-purple-200'
                                                    : isHovered
                                                        ? 'bg-purple-50/30 border-purple-200 shadow-sm z-20'
                                                        : 'bg-white border-gray-100 hover:border-gray-200 hover:shadow-xs'
                                            }`}
                                        >
                                            {/* Tooltip Flotante en Hover (Similar a la primera gráfica, sin alterar altura ni layout) */}
                                            {isHovered && !isExpanded && (
                                                <div className="absolute left-1/2 -translate-x-1/2 -top-11 z-30 bg-gray-900/95 backdrop-blur-md text-white text-xs rounded-xl py-2 px-3.5 shadow-2xl pointer-events-none flex items-center gap-3 border border-gray-700/80 animate-in fade-in duration-150 whitespace-nowrap">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="w-2.5 h-2.5 rounded-full bg-blue-500 shrink-0" />
                                                        <span className="text-[11px] text-gray-300">Diurna:</span>
                                                        <b className="text-white text-xs">{emp.diurnas}h</b>
                                                        <span className="text-[10px] text-blue-400 font-bold">({total > 0 ? Math.round(pctD) : 0}%)</span>
                                                    </div>
                                                    <div className="border-l border-gray-700 pl-3 flex items-center gap-1.5">
                                                        <span className="w-2.5 h-2.5 rounded-full bg-fuchsia-500 shrink-0" />
                                                        <span className="text-[11px] text-gray-300">Noc (35%):</span>
                                                        <b className="text-white text-xs">{emp.nocturnas}h</b>
                                                        <span className="text-[10px] text-fuchsia-400 font-bold">({total > 0 ? Math.round(pctN) : 0}%)</span>
                                                    </div>
                                                    <div className="border-l border-gray-700 pl-3 flex items-center gap-1.5">
                                                        <span className="w-2.5 h-2.5 rounded-full bg-orange-500 shrink-0" />
                                                        <span className="text-[11px] text-gray-300">Fest. Diu (75%):</span>
                                                        <b className="text-white text-xs">{emp.domDiurnas}h</b>
                                                        <span className="text-[10px] text-orange-400 font-bold">({total > 0 ? Math.round(pctDD) : 0}%)</span>
                                                    </div>
                                                    <div className="border-l border-gray-700 pl-3 flex items-center gap-1.5">
                                                        <span className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
                                                        <span className="text-[11px] text-gray-300">Fest. Noc (110%):</span>
                                                        <b className="text-white text-xs">{emp.domNocturnas}h</b>
                                                        <span className="text-[10px] text-red-400 font-bold">({total > 0 ? Math.round(pctDN) : 0}%)</span>
                                                    </div>
                                                    {/* Flechita orientadora hacia la barra */}
                                                    <div className="absolute left-1/2 -translate-x-1/2 -bottom-1 w-2 h-2 bg-gray-900 border-r border-b border-gray-700 rotate-45" />
                                                </div>
                                            )}

                                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                                                {/* Columna Colaborador */}
                                                <div className="sm:col-span-3 flex items-center gap-2.5 min-w-0">
                                                    <span className="text-xs font-black text-gray-400 w-5 shrink-0 text-center">
                                                        #{idx + 1}
                                                    </span>
                                                    <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-purple-600 to-indigo-500 text-white font-black text-xs flex items-center justify-center shrink-0 shadow-sm">
                                                        {emp.nombre ? emp.nombre.substring(0, 2).toUpperCase() : 'CO'}
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                        <p className="text-xs font-black text-gray-800 truncate" title={emp.nombre}>
                                                            {emp.nombre}
                                                        </p>
                                                        <p className="text-[10px] text-gray-400 truncate">
                                                            {emp.cargo || emp.cedula || 'Operativo'}
                                                        </p>
                                                    </div>
                                                </div>

                                                {/* Columna Barra Apilada */}
                                                <div className="sm:col-span-7">
                                                    <div className="w-full bg-gray-100/90 rounded-xl h-8 relative flex items-center p-1 border border-gray-200/60 shadow-inner">
                                                        {total > 0 ? (
                                                            <div
                                                                style={{ width: `${pctBarra}%` }}
                                                                className="flex h-full rounded-lg overflow-hidden shadow-sm transition-all duration-300 relative"
                                                            >
                                                                {/* Segmento Diurna */}
                                                                {pctD > 0 && (
                                                                    <div
                                                                        style={{ width: `${pctD}%` }}
                                                                        className="bg-blue-600 h-full flex items-center justify-center text-[10px] text-white font-black overflow-hidden select-none hover:brightness-110 transition"
                                                                        title={`Diurna Ordinaria: ${emp.diurnas} h (${Math.round(pctD)}%)`}
                                                                    >
                                                                        {pctD >= 14 && <span>{emp.diurnas}h</span>}
                                                                    </div>
                                                                )}
                                                                {/* Segmento Nocturna */}
                                                                {pctN > 0 && (
                                                                    <div
                                                                        style={{ width: `${pctN}%` }}
                                                                        className="bg-fuchsia-600 h-full flex items-center justify-center text-[10px] text-white font-black overflow-hidden select-none hover:brightness-110 transition"
                                                                        title={`Nocturna (+35%): ${emp.nocturnas} h (${Math.round(pctN)}%)`}
                                                                    >
                                                                        {pctN >= 14 && <span>{emp.nocturnas}h</span>}
                                                                    </div>
                                                                )}
                                                                {/* Segmento Dom. Diurna */}
                                                                {pctDD > 0 && (
                                                                    <div
                                                                        style={{ width: `${pctDD}%` }}
                                                                        className="bg-orange-600 h-full flex items-center justify-center text-[10px] text-white font-black overflow-hidden select-none hover:brightness-110 transition"
                                                                        title={`Dom./Fest. Diurna (+75%): ${emp.domDiurnas} h (${Math.round(pctDD)}%)`}
                                                                    >
                                                                        {pctDD >= 14 && <span>{emp.domDiurnas}h</span>}
                                                                    </div>
                                                                )}
                                                                {/* Segmento Dom. Nocturna */}
                                                                {pctDN > 0 && (
                                                                    <div
                                                                        style={{ width: `${pctDN}%` }}
                                                                        className="bg-red-600 h-full flex items-center justify-center text-[10px] text-white font-black overflow-hidden select-none hover:brightness-110 transition"
                                                                        title={`Dom./Fest. Nocturna (+110%): ${emp.domNocturnas} h (${Math.round(pctDN)}%)`}
                                                                    >
                                                                        {pctDN >= 14 && <span>{emp.domNocturnas}h</span>}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        ) : (
                                                            <div className="w-full text-center text-[11px] text-gray-400 font-medium">
                                                                Sin horas en este periodo
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>

                                                {/* Columna Total y Chips de Recargos */}
                                                <div className="sm:col-span-2 flex sm:flex-col items-center sm:items-end justify-between sm:justify-center gap-1">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="text-xs font-black text-gray-800 bg-gray-100 px-2 py-0.5 rounded-lg">
                                                            {total} h
                                                        </span>
                                                        <ChevronDown
                                                            size={14}
                                                            className={`text-gray-400 transition-transform duration-200 shrink-0 ${
                                                                isExpanded ? 'rotate-180 text-purple-600' : ''
                                                            }`}
                                                        />
                                                    </div>
                                                    <div className="flex items-center gap-1 flex-wrap justify-end">
                                                        {emp.nocturnas > 0 && (
                                                            <span className="text-[10px] font-black px-1.5 py-0.2 rounded bg-fuchsia-50 text-fuchsia-700 border border-fuchsia-200">
                                                                N: {emp.nocturnas}h
                                                            </span>
                                                        )}
                                                        {emp.totalFestivas > 0 && (
                                                            <span className="text-[10px] font-black px-1.5 py-0.2 rounded bg-orange-50 text-orange-700 border border-orange-200">
                                                                F: {emp.totalFestivas}h
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Panel desplegado solo cuando el usuario toca / hace click en la barra */}
                                            {isExpanded && (
                                                <div className="mt-3 pt-3 border-t border-purple-100 grid grid-cols-2 sm:grid-cols-4 gap-2 animate-in fade-in duration-150">
                                                    <div className="bg-white/90 p-2.5 rounded-xl border border-blue-100 flex items-center justify-between shadow-xs">
                                                        <span className="text-[11px] text-blue-700 font-bold flex items-center gap-1">
                                                            <Sun size={12} /> Diurna (100%):
                                                        </span>
                                                        <span className="text-xs font-black text-gray-800">
                                                            {emp.diurnas} h <span className="text-[10px] text-gray-400 font-normal">({total > 0 ? Math.round(pctD) : 0}%)</span>
                                                        </span>
                                                    </div>
                                                    <div className="bg-white/90 p-2.5 rounded-xl border border-fuchsia-100 flex items-center justify-between shadow-xs">
                                                        <span className="text-[11px] text-fuchsia-700 font-bold flex items-center gap-1">
                                                            <Moon size={12} /> Noc. (+35%):
                                                        </span>
                                                        <span className="text-xs font-black text-gray-800">
                                                            {emp.nocturnas} h <span className="text-[10px] text-gray-400 font-normal">({total > 0 ? Math.round(pctN) : 0}%)</span>
                                                        </span>
                                                    </div>
                                                    <div className="bg-white/90 p-2.5 rounded-xl border border-orange-100 flex items-center justify-between shadow-xs">
                                                        <span className="text-[11px] text-orange-700 font-bold flex items-center gap-1">
                                                            <Calendar size={12} /> Fest. Diu (+75%):
                                                        </span>
                                                        <span className="text-xs font-black text-gray-800">
                                                            {emp.domDiurnas} h <span className="text-[10px] text-gray-400 font-normal">({total > 0 ? Math.round(pctDD) : 0}%)</span>
                                                        </span>
                                                    </div>
                                                    <div className="bg-white/90 p-2.5 rounded-xl border border-red-100 flex items-center justify-between shadow-xs">
                                                        <span className="text-[11px] text-red-700 font-bold flex items-center gap-1">
                                                            <Zap size={12} /> Fest. Noc (+110%):
                                                        </span>
                                                        <span className="text-xs font-black text-gray-800">
                                                            {emp.domNocturnas} h <span className="text-[10px] text-gray-400 font-normal">({total > 0 ? Math.round(pctDN) : 0}%)</span>
                                                        </span>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>

                            {/* ── TARJETAS RESUMEN DE LÍDERES DE RECARGOS ──────────────── */}
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-gray-100">
                                {/* 1. Mayor Carga Nocturna */}
                                <div className="p-4 rounded-2xl bg-fuchsia-50/50 border border-fuchsia-200/80 flex items-center gap-3 shadow-sm">
                                    <div className="w-11 h-11 rounded-xl bg-fuchsia-600 text-white flex items-center justify-center shadow-md shadow-fuchsia-200 shrink-0">
                                        <Moon size={20} />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-fuchsia-700 block">
                                            Mayor Carga Nocturna (35%)
                                        </span>
                                        <p className="text-sm font-black text-gray-800 truncate">
                                            {recargosEmpleadosData.liderNocturnas?.nombre || 'Sin registros'}
                                        </p>
                                        <p className="text-xs text-gray-600 mt-0.5">
                                            <b className="text-fuchsia-700">{recargosEmpleadosData.liderNocturnas?.nocturnas || 0} h</b> nocturnas acumuladas
                                        </p>
                                    </div>
                                </div>

                                {/* 2. Mayor Carga Festiva / Dominical */}
                                <div className="p-4 rounded-2xl bg-orange-50/50 border border-orange-200/80 flex items-center gap-3 shadow-sm">
                                    <div className="w-11 h-11 rounded-xl bg-orange-600 text-white flex items-center justify-center shadow-md shadow-orange-200 shrink-0">
                                        <Calendar size={20} />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-orange-700 block">
                                            Mayor Carga Dominical/Festiva
                                        </span>
                                        <p className="text-sm font-black text-gray-800 truncate">
                                            {recargosEmpleadosData.liderFestivas?.nombre || 'Sin registros'}
                                        </p>
                                        <p className="text-xs text-gray-600 mt-0.5">
                                            <b className="text-orange-700">{recargosEmpleadosData.liderFestivas?.totalFestivas || 0} h</b> en domingos y festivos
                                        </p>
                                    </div>
                                </div>

                                {/* 3. Mayor Volumen Total de Horas */}
                                <div className="p-4 rounded-2xl bg-blue-50/50 border border-blue-200/80 flex items-center gap-3 shadow-sm">
                                    <div className="w-11 h-11 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-md shadow-blue-200 shrink-0">
                                        <Award size={20} />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-blue-700 block">
                                            Mayor Volumen Total
                                        </span>
                                        <p className="text-sm font-black text-gray-800 truncate">
                                            {recargosEmpleadosData.liderTotal?.nombre || 'Sin registros'}
                                        </p>
                                        <p className="text-xs text-gray-600 mt-0.5">
                                            <b className="text-blue-700">{recargosEmpleadosData.liderTotal?.totalRecargosHoras || 0} h</b> laboradas en el periodo
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* ══════════════════════════════════════════════════════════════════════ */}
            {/* 4. GRÁFICA: RENDIMIENTO EN RUTA (BARRAS DOBLES: VISITAS VS VIAJE)       */}
            {/* ══════════════════════════════════════════════════════════════════════ */}
            {tabGrafica === 'rutas' && (
                <div className="bg-white rounded-2xl p-5 shadow-lg border border-gray-100 space-y-5 animate-in fade-in duration-200">
                    {/* Encabezado y Controles de Ordenamiento */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
                        <div>
                            <div className="flex items-center gap-2">
                                <h3 className="text-lg font-black text-gray-800">
                                    Rendimiento en Ruta: Visitas vs. Horas de Viaje
                                </h3>
                                <span className="bg-emerald-100 text-emerald-800 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full">
                                    {rutasData.totalEnRuta} colaboradores con visitas
                                </span>
                            </div>
                            <p className="text-xs text-gray-500 mt-0.5">
                                Compara el volumen de <b>visitas atendidas</b> frente a las <b>horas en carretera</b> para identificar rutas ágiles o con exceso de desplazamiento.
                            </p>
                        </div>

                        {/* Botones de Ordenamiento */}
                        <div className="flex items-center bg-gray-100 p-1 rounded-xl text-xs font-bold gap-1 flex-wrap">
                            <button
                                type="button"
                                onClick={() => setOrdenRutas('visitas')}
                                className={`px-3 py-1.5 rounded-lg transition flex items-center gap-1.5 ${
                                    ordenRutas === 'visitas'
                                        ? 'bg-emerald-600 text-white shadow-sm'
                                        : 'text-gray-600 hover:text-gray-900'
                                }`}
                            >
                                <Award size={13} />
                                Más Visitas
                            </button>
                            <button
                                type="button"
                                onClick={() => setOrdenRutas('traslados')}
                                className={`px-3 py-1.5 rounded-lg transition flex items-center gap-1.5 ${
                                    ordenRutas === 'traslados'
                                        ? 'bg-amber-600 text-white shadow-sm'
                                        : 'text-gray-600 hover:text-gray-900'
                                }`}
                            >
                                <Truck size={13} />
                                Más Horas de Viaje
                            </button>
                            <button
                                type="button"
                                onClick={() => setOrdenRutas('eficiencia')}
                                className={`px-3 py-1.5 rounded-lg transition flex items-center gap-1.5 ${
                                    ordenRutas === 'eficiencia'
                                        ? 'bg-indigo-600 text-white shadow-sm'
                                        : 'text-gray-600 hover:text-gray-900'
                                }`}
                            >
                                <Zap size={13} />
                                Viaje Más Corto (Ágiles)
                            </button>

                            <BotonExportarGrafica
                                label="Exportar Eficiencia"
                                className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs border border-emerald-200"
                                onExportCustom={(type) => {
                                    exportRutasChart({
                                        list: rutasEficienciaData,
                                        monthLabel,
                                        format: type,
                                        filename: `eficiencia_rutas_${startDate}_a_${endDate}`
                                    });
                                }}
                            />
                        </div>
                    </div>

                    {/* Leyenda Visual de Barras Dobles y Explicación */}
                    <div className="bg-gray-50 border border-gray-200/80 p-3.5 rounded-xl space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-5 flex-wrap">
                                <span className="flex items-center gap-2 font-bold text-gray-800">
                                    <span className="w-3.5 h-3.5 rounded-md bg-gradient-to-r from-emerald-500 to-teal-500 shadow-xs"></span>
                                    Barra Verde: Visitas Realizadas (Clientes Atendidos)
                                </span>
                                <span className="flex items-center gap-2 font-bold text-gray-800">
                                    <span className="w-3.5 h-3.5 rounded-md bg-gradient-to-r from-amber-500 to-orange-500 shadow-xs"></span>
                                    Barra Naranja: Horas de Viaje (Desplazamientos)
                                </span>
                            </div>
                            <span className="text-gray-400 italic text-[11px]">
                                Escala proporcional al líder del periodo
                            </span>
                        </div>
                        <p className="text-[11px] text-gray-500 border-t border-gray-200/60 pt-2 leading-relaxed">
                            💡 <b>Interpretación:</b> Compara de forma directa el tiempo en carretera que requirió cada colaborador para atender a sus clientes y el tiempo dedicado en sitio.
                        </p>
                    </div>

                    {/* Contenedor de Barras Dobles por Colaborador */}
                    {rutasData.list.length === 0 ? (
                        <p className="text-gray-400 text-xs text-center py-8">
                            No hay colaboradores con registros de visitas o traslados en este periodo.
                        </p>
                    ) : (
                        <div className="space-y-3">
                            {rutasData.list.map((emp, idx) => {
                                const pVisitas = Math.min(100, Math.max(6, (emp.visitas / rutasData.maxVisitas) * 100));
                                const pTraslados = Math.min(100, Math.max(6, (emp.traslados / rutasData.maxTraslados) * 100));

                                return (
                                    <div
                                        key={emp.email}
                                        className="p-3.5 bg-white hover:bg-gray-50/70 border border-gray-200/80 rounded-2xl transition duration-150 shadow-sm flex flex-col md:flex-row md:items-center gap-4"
                                    >
                                        {/* Columna 1: Información del Colaborador (Limpia en 2 filas) */}
                                        <div className="w-full md:w-52 shrink-0 space-y-0.5">
                                            <div className="flex items-center gap-2">
                                                <span className="w-6 h-6 rounded-lg bg-gray-100 text-gray-700 text-xs font-black flex items-center justify-center shrink-0">
                                                    #{idx + 1}
                                                </span>
                                                <p className="text-xs font-bold text-gray-800 truncate" title={emp.nombre}>
                                                    {emp.nombre}
                                                </p>
                                            </div>
                                            <p className="text-[10px] text-gray-400 pl-8 truncate">
                                                {emp.cargo || emp.departamento || 'Operativo de Campo'}
                                            </p>
                                        </div>

                                        {/* Columna 2: Las Dos Barras Paralelas (Visitas vs Viaje) */}
                                        <div className="flex-1 space-y-2">
                                            {/* Barra 1: Visitas Realizadas */}
                                            <div className="flex items-center gap-2">
                                                <div className="w-16 shrink-0 flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                                                    <MapPin size={12} className="shrink-0" />
                                                    <span>Visitas:</span>
                                                </div>
                                                <div className="flex-1 h-6 bg-emerald-50/70 border border-emerald-100 rounded-lg overflow-hidden flex items-center px-1">
                                                    <div
                                                        className="h-4 rounded-md bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-500 flex items-center justify-end pr-2 text-[10px] font-black text-white shadow-xs"
                                                        style={{ width: `${pVisitas}%` }}
                                                    >
                                                        {pVisitas > 22 && `${emp.visitas} vis`}
                                                    </div>
                                                    {pVisitas <= 22 && (
                                                        <span className="ml-2 text-[10px] font-black text-emerald-800">
                                                            {emp.visitas} vis
                                                        </span>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Barra 2: Horas en Carretera (Traslados) */}
                                            <div className="flex items-center gap-2">
                                                <div className="w-16 shrink-0 flex items-center gap-1 text-[11px] font-bold text-amber-700">
                                                    <Truck size={12} className="shrink-0" />
                                                    <span>Viaje:</span>
                                                </div>
                                                <div className="flex-1 h-6 bg-amber-50/70 border border-amber-100 rounded-lg overflow-hidden flex items-center px-1">
                                                    <div
                                                        className="h-4 rounded-md bg-gradient-to-r from-amber-500 to-orange-500 transition-all duration-500 flex items-center justify-end pr-2 text-[10px] font-black text-white shadow-xs"
                                                        style={{ width: `${pTraslados}%` }}
                                                    >
                                                        {pTraslados > 22 && `${emp.traslados} h`}
                                                    </div>
                                                    {pTraslados <= 22 && (
                                                        <span className="ml-2 text-[10px] font-black text-amber-800">
                                                            {emp.traslados} h
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        {/* Columna 3: Tiempos promedio por visita y servicio solicitados */}
                                        <div className="w-full md:w-auto shrink-0 flex flex-col items-start md:items-end justify-center gap-1 border-t md:border-t-0 md:border-l border-gray-100 pt-2 md:pt-0 md:pl-5 text-left md:text-right">
                                            <div className="text-xs font-bold text-gray-800 flex items-center gap-1.5">
                                                <span className="text-gray-400 font-medium text-[11px]">prom.:</span>
                                                <span className="text-indigo-700 font-extrabold">{emp.textoViajePromedio}</span>
                                            </div>
                                            <div className="text-[11px] text-gray-500">
                                                {emp.textoAtencionPromedio}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    {/* Resumen Inferior: 3 Tarjetas KPI de Líderes de Ruta */}
                    {rutasData.list.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-4 border-t border-gray-100 text-xs">
                            {/* 1. Líder en Visitas */}
                            <div className="p-3.5 bg-emerald-50/80 border border-emerald-200 rounded-xl space-y-1">
                                <div className="flex items-center justify-between">
                                    <span className="font-bold text-emerald-800 flex items-center gap-1">
                                        <Award size={14} className="text-emerald-600" />
                                        Mayor Cobertura
                                    </span>
                                    <span className="text-base font-black text-emerald-700">
                                        {rutasData.liderVisitas?.visitas || 0} visitas
                                    </span>
                                </div>
                                <p className="text-xs font-bold text-gray-800 truncate">
                                    {rutasData.liderVisitas?.nombre || 'N/A'}
                                </p>
                                <p className="text-[11px] text-emerald-700">
                                    {rutasData.liderVisitas?.servicio || 0} h de atención directa en clientes.
                                </p>
                            </div>

                            {/* 2. Mayor Recorrido / Desplazamiento */}
                            <div className="p-3.5 bg-amber-50/80 border border-amber-200 rounded-xl space-y-1">
                                <div className="flex items-center justify-between">
                                    <span className="font-bold text-amber-800 flex items-center gap-1">
                                        <Truck size={14} className="text-amber-600" />
                                        Mayor Desplazamiento
                                    </span>
                                    <span className="text-base font-black text-amber-700">
                                        {rutasData.liderTraslados?.traslados || 0} h
                                    </span>
                                </div>
                                <p className="text-xs font-bold text-gray-800 truncate">
                                    {rutasData.liderTraslados?.nombre || 'N/A'}
                                </p>
                                <p className="text-[11px] text-amber-700">
                                    Completó {rutasData.liderTraslados?.visitas || 0} visitas en sus trayectos.
                                </p>
                            </div>

                            {/* 3. Ruta Más Ágil */}
                            <div className="p-3.5 bg-indigo-50/80 border border-indigo-200 rounded-xl space-y-1">
                                <div className="flex items-center justify-between">
                                    <span className="font-bold text-indigo-800 flex items-center gap-1">
                                        <Zap size={14} className="text-indigo-600" />
                                        Ruta Más Ágil
                                    </span>
                                    <span className="text-sm font-black text-indigo-700">
                                        {rutasData.liderEficiencia?.textoViajePromedio.replace(' de viaje por cliente visitado', '') || '0 h'} / cliente
                                    </span>
                                </div>
                                <p className="text-xs font-bold text-gray-800 truncate">
                                    {rutasData.liderEficiencia?.nombre || 'N/A'}
                                </p>
                                <p className="text-[11px] text-indigo-700">
                                    {rutasData.liderEficiencia?.minsPromedioVisita || 0} min prom. en cliente por visita.
                                </p>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
