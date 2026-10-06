import React, { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
    ArrowLeft, 
    Sparkles, 
    CheckCircle2, 
    Zap, 
    ShieldCheck, 
    MapPin, 
    BarChart3, 
    Briefcase, 
    Cpu, 
    WifiOff, 
    Camera, 
    Clock, 
    Smartphone,
    Layers,
    ChevronDown
} from 'lucide-react';
import changelogData from '../data/changelog.json';

// Mapeo de colores e iconos por categoría
const CATEGORY_STYLES = {
    'Rendimiento': { bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200', icon: Zap },
    'Geolocalización': { bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200', icon: MapPin },
    'Biometría': { bg: 'bg-indigo-50', text: 'text-indigo-700', border: 'border-indigo-200', icon: Cpu },
    'Seguridad': { bg: 'bg-rose-50', text: 'text-rose-700', border: 'border-rose-200', icon: ShieldCheck },
    'Gerencial': { bg: 'bg-blue-50', text: 'text-blue-700', border: 'border-blue-200', icon: BarChart3 },
    'Gestión Laboral': { bg: 'bg-purple-50', text: 'text-purple-700', border: 'border-purple-200', icon: Briefcase },
    'Operaciones': { bg: 'bg-cyan-50', text: 'text-cyan-700', border: 'border-cyan-200', icon: CheckCircle2 },
    'Hardware': { bg: 'bg-slate-100', text: 'text-slate-700', border: 'border-slate-300', icon: Camera },
    'Reportes': { bg: 'bg-teal-50', text: 'text-teal-700', border: 'border-teal-200', icon: BarChart3 },
    'Conectividad': { bg: 'bg-orange-50', text: 'text-orange-700', border: 'border-orange-200', icon: WifiOff },
    'Sincronización': { bg: 'bg-sky-50', text: 'text-sky-700', border: 'border-sky-200', icon: Sparkles },
    'PWA': { bg: 'bg-violet-50', text: 'text-violet-700', border: 'border-violet-200', icon: Smartphone },
    'Integridad': { bg: 'bg-lime-50', text: 'text-lime-700', border: 'border-lime-200', icon: Clock },
    'Administración': { bg: 'bg-blue-50', text: 'text-blue-800', border: 'border-blue-200', icon: Layers },
    'Default': { bg: 'bg-gray-50', text: 'text-gray-700', border: 'border-gray-200', icon: Sparkles }
};

export default function Novedades() {
    const navigate = useNavigate();
    const currentVersion = import.meta.env.VITE_APP_VERSION || '1.9.1';
    const [selectedCategory, setSelectedCategory] = useState('Todas');
    const [searchQuery, setSearchQuery] = useState('');

    // Obtener todas las categorías únicas
    const allCategories = useMemo(() => {
        const cats = new Set();
        changelogData.versiones?.forEach(v => {
            v.cambios?.forEach(c => cats.add(c.categoria));
        });
        return ['Todas', ...Array.from(cats).sort()];
    }, []);

    // Total de mejoras registradas
    const totalChanges = useMemo(() => {
        return changelogData.versiones?.reduce((acc, v) => acc + (v.cambios?.length || 0), 0) || 0;
    }, []);

    // Filtrar versiones y cambios
    const filteredVersions = useMemo(() => {
        return (changelogData.versiones || []).map(v => {
            const matchesChanges = (v.cambios || []).filter(c => {
                const matchesCat = selectedCategory === 'Todas' || c.categoria === selectedCategory;
                const matchesSearch = !searchQuery.trim() || 
                    c.titulo.toLowerCase().includes(searchQuery.toLowerCase()) ||
                    c.descripcion.toLowerCase().includes(searchQuery.toLowerCase()) ||
                    c.categoria.toLowerCase().includes(searchQuery.toLowerCase());
                return matchesCat && matchesSearch;
            });

            return {
                ...v,
                cambiosFiltrados: matchesChanges
            };
        }).filter(v => v.cambiosFiltrados.length > 0);
    }, [selectedCategory, searchQuery]);

    const handleBack = () => {
        if (window.history.length > 1) {
            navigate(-1);
        } else {
            navigate('/login');
        }
    };

    return (
        <div className="min-h-screen bg-slate-50 text-slate-800 flex flex-col antialiased">
            {/* Cabecera compacta y fija */}
            <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-md border-b border-slate-200 shadow-xs">
                <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
                    <button
                        onClick={handleBack}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 active:scale-95 transition-all"
                        title="Volver atrás"
                    >
                        <ArrowLeft size={18} />
                        <span className="hidden sm:inline">Volver</span>
                    </button>

                    <div className="flex items-center gap-2">
                        <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white shadow-sm shadow-blue-500/30">
                            <Sparkles size={18} />
                        </div>
                        <div className="text-left">
                            <h1 className="text-sm sm:text-base font-bold text-slate-900 leading-tight">
                                Novedades y Mejoras
                            </h1>
                            <p className="text-[11px] text-slate-500">
                                ControlFace • Registro de Actualizaciones
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono shadow-2xs">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                            v{currentVersion}
                        </span>
                    </div>
                </div>
            </header>

            {/* Contenido Principal */}
            <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
                {/* Banner de resumen y métricas */}
                <div className="bg-linear-to-br from-blue-600 to-indigo-700 rounded-2xl p-6 text-white shadow-md shadow-blue-900/10 relative overflow-hidden">
                    <div className="absolute right-0 top-0 translate-x-8 -translate-y-8 w-48 h-48 bg-white/10 rounded-full blur-2xl pointer-events-none"></div>
                    
                    <div className="relative z-10 space-y-2">
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-white/20 backdrop-blur-xs text-white uppercase tracking-wider">
                            Versión Activa: v{currentVersion}
                        </div>
                        <h2 className="text-xl sm:text-2xl font-black tracking-tight">
                            Evolución y Mejoras del Sistema
                        </h2>
                        <p className="text-xs sm:text-sm text-blue-100 max-w-2xl leading-relaxed">
                            Registro transparente de optimizaciones de rendimiento, precisión biométrica, geolocalización satelital y nuevas capacidades funcionales implementadas para garantizar la máxima estabilidad.
                        </p>
                        
                        <div className="pt-3 flex flex-wrap items-center gap-4 text-xs text-blue-100/90 font-medium">
                            <div className="flex items-center gap-1.5">
                                <CheckCircle2 size={15} className="text-emerald-300" />
                                <span>{totalChanges} Mejoras Documentadas</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <Clock size={15} className="text-amber-300" />
                                <span>Sincronizado con Producción</span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Barra de Filtros y Búsqueda */}
                <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                        <div className="relative flex-1">
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Buscar novedades por palabra clave..."
                                className="w-full pl-9 pr-4 py-2 bg-white border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-800 placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 shadow-2xs transition-all"
                            />
                            <div className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
                                <Sparkles size={15} />
                            </div>
                            {searchQuery && (
                                <button
                                    onClick={() => setSearchQuery('')}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600"
                                >
                                    ✕
                                </button>
                            )}
                        </div>

                        {selectedCategory !== 'Todas' && (
                            <button
                                onClick={() => setSelectedCategory('Todas')}
                                className="text-xs text-blue-600 hover:text-blue-800 font-medium whitespace-nowrap self-end sm:self-center"
                            >
                                Limpiar filtro ({selectedCategory})
                            </button>
                        )}
                    </div>

                    {/* Chips de categorías scrolleables */}
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs no-scrollbar">
                        {allCategories.map(cat => {
                            const isSelected = selectedCategory === cat;
                            return (
                                <button
                                    key={cat}
                                    onClick={() => setSelectedCategory(cat)}
                                    className={`px-3 py-1.5 rounded-lg whitespace-nowrap font-medium transition-all ${
                                        isSelected
                                            ? 'bg-blue-600 text-white shadow-xs'
                                            : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 hover:text-slate-900'
                                    }`}
                                >
                                    {cat}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Timeline de Versiones */}
                {filteredVersions.length === 0 ? (
                    <div className="bg-white rounded-xl border border-slate-200 p-8 text-center space-y-2 shadow-2xs">
                        <p className="text-slate-500 font-medium text-sm">
                            No se encontraron cambios que coincidan con los filtros.
                        </p>
                        <button
                            onClick={() => { setSelectedCategory('Todas'); setSearchQuery(''); }}
                            className="text-xs text-blue-600 font-semibold hover:underline"
                        >
                            Restablecer todos los filtros
                        </button>
                    </div>
                ) : (
                    <div className="space-y-8">
                        {filteredVersions.map((versionObj) => {
                            const isCurrentRelease = versionObj.version === currentVersion || versionObj.destacado;

                            return (
                                <section 
                                    key={versionObj.version} 
                                    className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden transition-all hover:border-slate-300"
                                >
                                    {/* Cabecera de la versión */}
                                    <div className={`p-4 sm:p-5 border-b border-slate-100 ${isCurrentRelease ? 'bg-linear-to-r from-blue-50/70 via-indigo-50/40 to-transparent' : 'bg-slate-50/50'}`}>
                                        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                                            <div className="flex items-center gap-2.5">
                                                <h3 className="text-lg sm:text-xl font-bold text-slate-900 font-mono tracking-tight">
                                                    v{versionObj.version}
                                                </h3>
                                                {isCurrentRelease && (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-blue-600 text-white shadow-2xs">
                                                        <Sparkles size={10} />
                                                        Versión Actual
                                                    </span>
                                                )}
                                            </div>
                                            <span className="text-xs text-slate-500 font-medium">
                                                {versionObj.fecha}
                                            </span>
                                        </div>
                                        {versionObj.resumen && (
                                            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                                                {versionObj.resumen}
                                            </p>
                                        )}
                                    </div>

                                    {/* Lista de cambios */}
                                    <div className="p-4 sm:p-5 divide-y divide-slate-100">
                                        {versionObj.cambiosFiltrados.map((cambio, idx) => {
                                            const style = CATEGORY_STYLES[cambio.categoria] || CATEGORY_STYLES['Default'];
                                            const IconComponent = style.icon;

                                            return (
                                                <div 
                                                    key={idx} 
                                                    className={`py-3.5 first:pt-0 last:pb-0 flex items-start gap-3 group`}
                                                >
                                                    <div className={`mt-0.5 p-1.5 rounded-lg shrink-0 ${style.bg} ${style.text} border ${style.border}`}>
                                                        <IconComponent size={16} />
                                                    </div>
                                                    
                                                    <div className="flex-1 min-w-0 space-y-1">
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <h4 className="text-xs sm:text-sm font-semibold text-slate-900 group-hover:text-blue-600 transition-colors">
                                                                {cambio.titulo}
                                                            </h4>
                                                            <span className={`text-[10px] px-2 py-0.5 rounded-md font-medium ${style.bg} ${style.text} border ${style.border}`}>
                                                                {cambio.categoria}
                                                            </span>
                                                        </div>
                                                        <p className="text-xs text-slate-600 leading-relaxed">
                                                            {cambio.descripcion}
                                                        </p>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </section>
                            );
                        })}
                    </div>
                )}
            </main>

            {/* Pie de página discreto */}
            <footer className="mt-auto border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-500">
                <div className="max-w-4xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
                    <span>ControlFace © {new Date().getFullYear()} • Todos los derechos reservados</span>
                    <button
                        onClick={handleBack}
                        className="text-blue-600 hover:text-blue-800 font-medium hover:underline"
                    >
                        Volver al Sistema
                    </button>
                </div>
            </footer>
        </div>
    );
}
