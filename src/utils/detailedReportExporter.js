import { processDetailedDailyReport, parseStringDate } from './timeCalculator';
import { getTodayColombiaISO } from './timezone';
import { exportToExcelHTML } from './exportUtils';
import { isSundayOrHoliday } from './colombiaHolidays';
import { getAllVisitLogs } from '../services/attendanceService';

const dateToISO = (d) => (d instanceof Date && !isNaN(d.getTime()))
    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    : null;

export const handleExportDetailedDaily = async (shifts, employeesMap, csvUserFilter, timeConfig, exportFormatAttendance, rangeStart, rangeEnd, preloadedVisitas = null) => {
    try {
        // Iniciando exportación (reutilizando visitas precargadas en paralelo o consultando en el servidor)
    const allVisitas = Array.isArray(preloadedVisitas)
        ? preloadedVisitas
        : await getAllVisitLogs({ startISO: dateToISO(rangeStart), endISO: dateToISO(rangeEnd) });

    const filteredShifts = csvUserFilter 
        ? shifts.filter(s => {
            if (!s.email) return false;
            const email = s.email.toLowerCase();
            const emp = employeesMap[email] || {};
            const fullName = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.toLowerCase();
            const searchStr = csvUserFilter.trim().toLowerCase();
            return email.includes(searchStr) || fullName.includes(searchStr);
        })
        : shifts;

    let filteredVisitas = allVisitas;
    if (csvUserFilter && csvUserFilter.trim()) {
        const term = csvUserFilter.trim().toLowerCase();
        filteredVisitas = allVisitas.filter(v => {
            const email = (v.usuario || '').toLowerCase();
            const emp = employeesMap[email] || {};
            const fullName = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.toLowerCase();
            return email.includes(term) || fullName.includes(term);
        });
    }

    // Agrupar visitas en pares (Llegada Cliente / Salida Cliente)
    filteredVisitas.sort((a, b) => {
        const msA = a._computedTime || parseStringDate(a.fecha, a.hora)?.getTime() || 0;
        const msB = b._computedTime || parseStringDate(b.fecha, b.hora)?.getTime() || 0;
        return msA - msB;
    });

    const byUserV = {};
    filteredVisitas.forEach(log => {
        const key = (log.usuario || '').toLowerCase().trim();
        if (!byUserV[key]) byUserV[key] = [];
        byUserV[key].push(log);
    });

    const visitasEmparejadas = [];
    Object.keys(byUserV).forEach(email => {
        let pendingEntry = null;
        byUserV[email].forEach(rec => {
            if (rec.tipo === 'Llegada Cliente') {
                if (pendingEntry) visitasEmparejadas.push({ email, fecha: pendingEntry.fecha, horaLlegada: pendingEntry.hora, fechaSalida: null, horaSalida: null, usuario: email });
                pendingEntry = rec;
            } else if (rec.tipo === 'Salida Cliente') {
                if (pendingEntry) {
                    const dEntry = parseStringDate(pendingEntry.fecha, pendingEntry.hora) || (pendingEntry.timestamp?.toDate ? pendingEntry.timestamp.toDate() : null);
                    const dExit  = parseStringDate(rec.fecha, rec.hora) || (rec.timestamp?.toDate ? rec.timestamp.toDate() : null);
                    const diffHours = (dEntry && dExit) ? (dExit - dEntry) / (1000 * 60 * 60) : 0;

                    // Si la salida excede 16h o es negativa respecto a la llegada, desacoplar
                    if (diffHours < 0 || diffHours > 16) {
                        visitasEmparejadas.push({ email, fecha: pendingEntry.fecha, horaLlegada: pendingEntry.hora, fechaSalida: null, horaSalida: null, usuario: email });
                        visitasEmparejadas.push({ email, fecha: rec.fecha, horaLlegada: null, fechaSalida: rec.fecha, horaSalida: rec.hora, usuario: email });
                    } else {
                        visitasEmparejadas.push({ email, fecha: pendingEntry.fecha, horaLlegada: pendingEntry.hora, fechaSalida: rec.fecha, horaSalida: rec.hora, usuario: email });
                    }
                    pendingEntry = null; 
                } else {
                    visitasEmparejadas.push({ email, fecha: rec.fecha, horaLlegada: null, fechaSalida: rec.fecha, horaSalida: rec.hora, usuario: email });
                }
            }
        });
        if (pendingEntry) visitasEmparejadas.push({ email, fecha: pendingEntry.fecha, horaLlegada: pendingEntry.hora, fechaSalida: null, horaSalida: null, usuario: email });
    });

    const allDailyData = processDetailedDailyReport(filteredShifts, visitasEmparejadas, timeConfig).filter(day =>
        day.segmentos && day.segmentos.length > 0 && day.buckets
    );

    // Filtrar filas por rango solicitado (importante para turnos nocturnos
    // que generan segmentos en dos días calendario distintos)
    const rangeStartDay = rangeStart ? new Date(rangeStart.getFullYear(), rangeStart.getMonth(), rangeStart.getDate()) : null;
    const rangeEndDay   = rangeEnd   ? new Date(rangeEnd.getFullYear(),   rangeEnd.getMonth(),   rangeEnd.getDate())   : null;
    const dailyData = allDailyData.filter(day => {
        if (rangeStartDay && day.dateObj < rangeStartDay) return false;
        if (rangeEndDay   && day.dateObj > rangeEndDay)   return false;
        return true;
    });

    if (!dailyData || dailyData.length === 0) {
        alert("No se encontraron turnos en el rango seleccionado.");
        return;
    }

    // ── CÁLCULO DE LA COLUMNA "BASE MES" SEGÚN EL RANGO SELECCIONADO ──
    let totalBaseHours = 0;
    let actualStart = rangeStart;
    let actualEnd = rangeEnd;
    
    // Si no enviaron rango explícito, tomamos el rango de los turnos filtrados
    if (!actualStart || !actualEnd) {
        let minTime = Infinity;
        let maxTime = -Infinity;
        dailyData.forEach(day => {
            const ms = day.dateObj.getTime();
            if (ms < minTime) minTime = ms;
            if (ms > maxTime) maxTime = ms;
        });
        if (!actualStart && minTime !== Infinity) actualStart = new Date(minTime);
        if (!actualEnd && maxTime !== -Infinity) actualEnd = new Date(maxTime);
    }

    if (actualStart && actualEnd) {
        let currentIter = new Date(actualStart.getFullYear(), actualStart.getMonth(), actualStart.getDate());
        const lastIter = new Date(actualEnd.getFullYear(), actualEnd.getMonth(), actualEnd.getDate());
        
        while (currentIter <= lastIter) {
            if (!isSundayOrHoliday(currentIter)) {
                const dayOfWeek = currentIter.getDay() === 0 ? '7' : String(currentIter.getDay());
                const dailyConfig = timeConfig.calc_dailyWorkdayConfig?.[dayOfWeek];
                
                const workdayHours = dailyConfig ? Number(dailyConfig.hours || 0) : (timeConfig.calc_workdayHours !== undefined ? Number(timeConfig.calc_workdayHours) : 8);
                const workdayMins = dailyConfig ? Number(dailyConfig.mins || 0) : (timeConfig.calc_workdayMins !== undefined ? Number(timeConfig.calc_workdayMins) : 0);
                
                totalBaseHours += workdayHours + (workdayMins / 60);
            }
            currentIter.setDate(currentIter.getDate() + 1);
        }
    }
    // Redondear a 2 decimales para estética
    totalBaseHours = parseFloat(totalBaseHours.toFixed(2));

    // 1. Agrupar por empleado y día calendario
    const groupedMap = new Map();
    dailyData.forEach(day => {
        const key = `${day.email}_${day.dateObj.getTime()}`;
        if (!groupedMap.has(key)) {
            groupedMap.set(key, {
                email: day.email,
                nombre: day.nombre,
                dateObj: day.dateObj,
                segmentosDato: [],
                visitasExcel: [],
                totalServicioHHMM: 0,
                totalTrasladoHHMM: 0,
                bucketsTotalHHMM: 0,
                rawBuckets: { diurnas: 0, nocturnas: 0, domDiurnas: 0, domNocturnas: 0 },
                appliedLunch: false,
                lunchMinsTotal: 0,
                totalSinDescontarMinsTotal: 0,
                comments: []
            });
        }
        const group = groupedMap.get(key);
        // Guardamos el segmento
        const seg = day.segmentos[0];
        if (seg?.originalShift?.entry?.comentarioAdmin) group.comments.push(seg.originalShift.entry.comentarioAdmin);
        if (seg?.originalShift?.exit?.comentarioAdmin) group.comments.push(seg.originalShift.exit.comentarioAdmin);
        if (seg?.auditComments && seg.auditComments.length > 0) group.comments.push(...seg.auditComments);
        else if (day.auditComments && day.auditComments.length > 0) group.comments.push(...day.auditComments);
        group.segmentosDato.push({
            start: seg.segmentStart,
            end: seg.segmentEnd,
            hasRealExit: !!seg.originalShift.exit,
            laborado: day.buckets.totalHHMM
        });
        
        // Unificamos las visitas
        if (day.visitasExcel && day.visitasExcel.length > 0) {
            group.visitasExcel.push(...day.visitasExcel);
        }
        
        // Sumamos los totales (priorizando minutos crudos para evitar desviaciones por doble redondeo)
        group.totalServicioHHMM += day.totalServicioHHMM;
        group.totalTrasladoHHMM += day.totalTrasladoHHMM;
        group.rawServicioMins = (group.rawServicioMins || 0) + (day.rawBuckets?.servicioMins !== undefined ? day.rawBuckets.servicioMins : (day.totalServicioHHMM * 60));
        group.rawTrasladoMins = (group.rawTrasladoMins || 0) + (day.rawBuckets?.trasladoMins !== undefined ? day.rawBuckets.trasladoMins : (day.totalTrasladoHHMM * 60));
        group.bucketsTotalHHMM += day.buckets.totalHHMM;
        
        group.rawBuckets.diurnas += (day.rawBuckets?.diurnas || 0);
        group.rawBuckets.nocturnas += (day.rawBuckets?.nocturnas || 0);
        group.rawBuckets.domDiurnas += (day.rawBuckets?.domDiurnas || 0);
        group.rawBuckets.domNocturnas += (day.rawBuckets?.domNocturnas || 0);
        
        group.lunchMinsTotal += (day.rawBuckets?.lunchMins || 0);
        group.totalSinDescontarMinsTotal += (day.rawBuckets?.totalSinDescontarMins || 0);
        
        if (day.appliedLunch) group.appliedLunch = true;
    });

    const groupedDailyData = Array.from(groupedMap.values());

    // Ordenar los segmentos de cada día cronológicamente
    const timeStrToSeconds = (t) => {
        if (!t) return 999999;
        const s = String(t).trim();
        const isPM = /p\.?\s*m\.?|pm/i.test(s);
        const isAM = /a\.?\s*m\.?|am/i.test(s);
        const p = s.replace(/[^0-9:]/g, '').split(':');
        if (p.length < 2) return 999999;
        let h = parseInt(p[0], 10) || 0;
        if (isPM && h < 12) h += 12;
        else if (isAM && h === 12) h = 0;
        const m = parseInt(p[1], 10) || 0;
        const sec = parseInt(p[2], 10) || 0;
        return h * 3600 + m * 60 + sec;
    };

    groupedDailyData.forEach(group => {
        group.segmentosDato.sort((a, b) => a.start - b.start);
        // También ordenar visitas del día cronológicamente (soportando HH:MM y HH:MM:SS)
        group.visitasExcel.sort((a, b) => timeStrToSeconds(a.horaLlegada) - timeStrToSeconds(b.horaLlegada));
    });

    // 2. Calcular el máximo de visitas y segmentos para dimensionar las columnas
    let maxVisits = 0;
    let maxSegments = 0;
    groupedDailyData.forEach(group => {
        if (group.visitasExcel.length > maxVisits) maxVisits = group.visitasExcel.length;
        if (group.segmentosDato.length > maxSegments) maxSegments = group.segmentosDato.length;
    });

    // ⚡ ESTRUCTURA FIJA DE COLUMNAS A..M:
    // Garantizar que SIEMPRE existan como mínimo 3 segmentos (Entrada/Salida/Tiempo Laborado 1, 2 y 3).
    // Si ningún empleado hizo entrada 3, o si se filtra por empleados que no hicieron entrada 3,
    // las columnas K, L y M se mantienen fijas con celdas en blanco para preservar
    // la compatibilidad con las plantillas de nómina y fórmulas de Excel del cliente.
    const effectiveSegments = Math.max(3, maxSegments);

    // 3. Construir Headers (Columnas A a M fijas e inamovibles)
    const headers = [
        'NOMBRE DEL TÉCNICO', 'DÍA', 'FECHA', 'ALMUERZO'
    ];
    for (let i = 1; i <= effectiveSegments; i++) {
        headers.push(`ENTRADA ${i}`, `SALIDA ${i}`, `TIEMPO LABORADO ${i}`);
    }

    for (let i = 1; i <= maxVisits; i++) {
        headers.push(`ENTRADA CLIENTE ${i}`, `SALIDA CLIENTE ${i}`);
    }
    headers.push(
        'TIEMPO TOTAL EN VISITA A CLIENTES', 
        'TIEMPO TOTAL EN TRASLADO',
        'TIEMPO TOTAL LABORADO (SIN DESCONTAR ALMUERZO)', 
        'TIEMPO TOTAL LABORADO (DESCONTANDO ALMUERZO)', 
        'BASE MES',
        'HORA DIURNA', 'HORA NOCTURNA', 'HORA DOMINICAL DIURNA', 'HORA DOMINICAL NOCTURNA',
        'Comentario Admin 1', 'Comentario Admin 2'
    );

    // 4. Construir Filas
    const rows = groupedDailyData.map(group => {
        const emp = employeesMap[group.email] || {};
        const nombreCompleto = `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.trim() || group.nombre || group.email;
        
        const dayNames = ['DOMINGO', 'LUNES', 'MARTES', 'MIÉRCOLES', 'JUEVES', 'VIERNES', 'SÁBADO'];
        const diaNombre = dayNames[group.dateObj.getDay()];

        const formatDate       = (d) => `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
        const formatTime       = (d) => `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
        const formatStringTime = (t) => {
            if (!t) return '00:00';
            const s = String(t).trim();
            const isPM = /p\.?\s*m\.?|pm/i.test(s);
            const isAM = /a\.?\s*m\.?|am/i.test(s);
            const p = s.replace(/[^0-9:]/g, '').split(':');
            if (p.length < 2) return t;
            let h = parseInt(p[0], 10) || 0;
            if (isPM && h < 12) h += 12;
            else if (isAM && h === 12) h = 0;
            return `${String(h).padStart(2, '0')}:${p[1].padStart(2, '0')}`;
        };

        const displayDate = formatDate(group.dateObj);

        // Celdas de segmentos (mínimo 3 segmentos para fijar columnas E a M)
        const segmentCells = [];
        for (let i = 0; i < effectiveSegments; i++) {
            const seg = group.segmentosDato[i];
            if (seg) {
                segmentCells.push(formatTime(seg.start));
                segmentCells.push(seg.hasRealExit ? formatTime(seg.end) : '');
                segmentCells.push(Number(seg.laborado));
            } else {
                segmentCells.push('');
                segmentCells.push('');
                segmentCells.push('');
            }
        }

        const visitasCells = [];
        for (let i = 0; i < maxVisits; i++) {
            const v = group.visitasExcel[i];
            visitasCells.push(v && v.horaLlegada ? formatStringTime(v.horaLlegada) : '00:00');
            visitasCells.push(v && v.horaSalida  ? formatStringTime(v.horaSalida)  : '00:00');
        }

        const formatNumber = (num) => {
            const n = Number(num);
            return isNaN(n) ? 0 : parseFloat(n.toFixed(2));
        };

        const totalServicio = formatNumber((group.rawServicioMins || 0) / 60);
        const totalTraslado = formatNumber((group.rawTrasladoMins || 0) / 60);

        const rawLaboradoTotal = (group.rawBuckets?.diurnas || 0) + (group.rawBuckets?.nocturnas || 0) + (group.rawBuckets?.domDiurnas || 0) + (group.rawBuckets?.domNocturnas || 0);

        return [
            nombreCompleto,
            diaNombre,
            displayDate,
            formatNumber(group.lunchMinsTotal / 60),
            ...segmentCells,
            ...visitasCells,
            totalServicio,
            totalTraslado,
            formatNumber(group.totalSinDescontarMinsTotal / 60),
            formatNumber(rawLaboradoTotal / 60),
            formatNumber(totalBaseHours), 
            formatNumber((group.rawBuckets?.diurnas || 0) / 60),
            formatNumber((group.rawBuckets?.nocturnas || 0) / 60),
            formatNumber((group.rawBuckets?.domDiurnas || 0) / 60),
            formatNumber((group.rawBuckets?.domNocturnas || 0) / 60),
            ([...new Set(group.comments)].filter(Boolean)[0] || '-'),
            ([...new Set(group.comments)].filter(Boolean).slice(1).join(' | ') || '-')
        ];
    });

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

    const ts = getTodayColombiaISO();
    if (exportFormatAttendance === 'xlsx') {
        exportToExcelHTML(`control_jornada_${ts}.xlsx`, headers, rows);
    } else {
        const escapeCell = (cell) => {
            if (typeof cell === 'number') return cell.toFixed(2).replace('.', ',');
            const str = String(cell ?? '');
            if (str.includes(';') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
                return `"${str.replace(/"/g, '""')}"`;
            }
            return str;
        };
        const csvContent = '\ufeff' + [headers.map(escapeCell).join(';'), ...rows.map(r => r.map(escapeCell).join(';'))].join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `control_jornada_${ts}.csv`;
        link.click();
    }
    } catch (err) {
        console.error("Crash en handleExportDetailedDaily:", err);
        alert("CRASH: " + err.message + "\n" + err.stack);
        throw err;
    }
};
