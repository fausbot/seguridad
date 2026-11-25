import { processDetailedDailyReport, parseStringDate } from './timeCalculator';
import { getTodayColombiaISO } from './timezone';
import { exportToExcelHTML } from './exportUtils';
import { isSundayOrHoliday } from './colombiaHolidays';
import { getAllVisitLogs } from '../services/attendanceService';

const dateToISO = (d) => (d instanceof Date && !isNaN(d.getTime()))
    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    : null;

/**
 * Informe #8 — Control Consolidado por Jornada y Ruta (Por Empleado)
 * Comprime todos los días del periodo en UNA sola fila por empleado.
 * Ideal para liquidar nómina.
 */
export const handleExportConsolidated = async (shifts, employeesMap, csvUserFilter, timeConfig, exportFormatAttendance, rangeStart, rangeEnd, preloadedVisitas = null) => {
    try {
        // ── 1. Cargar visitas (reutilizando precarga paralela o filtradas en servidor) ─────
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

        // ── 2. Ordenar y emparejar visitas ─────────────────────────────────────────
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

        // ── 3. Procesar por días (mismo motor que el informe detallado) ────────────
        const allDailyData = processDetailedDailyReport(filteredShifts, visitasEmparejadas, timeConfig).filter(day =>
            day.segmentos && day.segmentos.length > 0 && day.buckets
        );

        // Filtrar filas por rango solicitado (turnos nocturnos generan segmentos
        // en dos días; aquí solo conservamos los que caen en el periodo pedido)
        const rangeStartDay = rangeStart ? new Date(rangeStart.getFullYear(), rangeStart.getMonth(), rangeStart.getDate()) : null;
        const rangeEndDay   = rangeEnd   ? new Date(rangeEnd.getFullYear(),   rangeEnd.getMonth(),   rangeEnd.getDate())   : null;
        const dailyData = allDailyData.filter(day => {
            if (rangeStartDay && day.dateObj < rangeStartDay) return false;
            if (rangeEndDay   && day.dateObj > rangeEndDay)   return false;
            return true;
        });

        if (!dailyData || dailyData.length === 0) {
            alert('No se encontraron turnos en el rango seleccionado.');
            return;
        }


        // ── 4. Calcular BASE MES (igual que el informe detallado) ──────────────────
        let totalBaseHours = 0;
        let actualStart = rangeStart;
        let actualEnd = rangeEnd;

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
        totalBaseHours = parseFloat(totalBaseHours.toFixed(2));

        // ── 5. CONSOLIDAR por empleado ─────────────────────────────────────────────
        const byEmployee = {};
        // Set por empleado para contar días calendario únicos (no segmentos)
        const diasSet = {};

        dailyData.forEach(day => {
            const email = day.email;
            if (!byEmployee[email]) {
                const emp = employeesMap[email] || {};
                byEmployee[email] = {
                    email,
                    nombre: `${emp.nombre || emp.firstName || ''} ${emp.apellido || emp.lastName || ''}`.trim() || day.nombre || email,
                    diasTrabajados: 0,
                    totalServicioMins: 0,
                    totalTrasladoMins: 0,
                    totalLunchMins: 0,
                    totalSinDescontarMins: 0,
                    totalLaboradoMins: 0,
                    diurnasMins: 0,
                    nocturnasMins: 0,
                    domDiurnasMins: 0,
                    domNocturnasMins: 0,
                    totalVisitas: 0,
                    comments: []
                };
                diasSet[email] = new Set();
            }

            const acc = byEmployee[email];
            // Contar día calendario único (un turno nocturno da 2 segmentos pero 2 días distintos)
            diasSet[email].add(day.fecha);


            
            // Servicio y Traslado vienen directamente del motor (mismos minutos que Laborado)
            acc.totalServicioMins += Math.max(0, day.rawBuckets?.servicioMins || 0);
            acc.totalTrasladoMins += Math.max(0, day.rawBuckets?.trasladoMins || 0);
            acc.totalLaboradoMins += (day.rawBuckets?.totalMins || 0);
            acc.totalLunchMins += (day.rawBuckets?.lunchMins || 0);
            acc.totalSinDescontarMins += (day.rawBuckets?.totalSinDescontarMins || 0);
            acc.diurnasMins += (day.rawBuckets?.diurnas || 0);
            acc.nocturnasMins += (day.rawBuckets?.nocturnas || 0);
            acc.domDiurnasMins += (day.rawBuckets?.domDiurnas || 0);
            acc.domNocturnasMins += (day.rawBuckets?.domNocturnas || 0);
            acc.totalVisitas += (day.visitasExcel?.length || 0);
            if (day.segmentos) {
                day.segmentos.forEach(seg => {
                    if (seg.originalShift?.entry?.comentarioAdmin) acc.comments.push(seg.originalShift.entry.comentarioAdmin);
                    if (seg.originalShift?.exit?.comentarioAdmin) acc.comments.push(seg.originalShift.exit.comentarioAdmin);
                });
            }
        });

        // ── 6. Convertir minutos a horas decimales para mostrar en Excel ──────────
        const minsToDecimal = (mins) => parseFloat(Math.max(0, mins / 60).toFixed(2));

        const fmtNum = (num) => {
            const n = Number(num);
            return isNaN(n) ? 0 : parseFloat(n.toFixed(2));
        };

        // ── 7. Construir Headers ───────────────────────────────────────────────────
        const headers = [
            'NOMBRE DEL TÉCNICO',
            'CORREO',
            'DÍAS TRABAJADOS',
            'HORAS TOTALES DE ALMUERZO',
            'TOTAL VISITAS',
            'TIEMPO TOTAL EN VISITA A CLIENTES',
            'TIEMPO TOTAL EN TRASLADO',
            'TIEMPO TOTAL LABORADO (SIN DESCONTAR ALMUERZO)',
            'TIEMPO TOTAL LABORADO (DESCONTANDO ALMUERZO)',
            'BASE MES',
            'HORA DIURNA',
            'HORA NOCTURNA',
            'HORA DOMINICAL DIURNA',
            'HORA DOMINICAL NOCTURNA',
            'Comentario Admin 1',
            'Comentario Admin 2',
        ];

        // ── 8. Construir filas (una por empleado) ──────────────────────────────────
        const rows = Object.values(byEmployee)
            .sort((a, b) => a.nombre.localeCompare(b.nombre))
            .map(acc => [
                acc.nombre,
                acc.email,
                diasSet[acc.email]?.size || 0,   // días calendario únicos
                minsToDecimal(acc.totalLunchMins),
                acc.totalVisitas,
                minsToDecimal(acc.totalServicioMins),
                minsToDecimal(acc.totalTrasladoMins),
                minsToDecimal(acc.totalSinDescontarMins),
                minsToDecimal(acc.totalLaboradoMins),
                fmtNum(totalBaseHours),
                minsToDecimal(acc.diurnasMins),
                minsToDecimal(acc.nocturnasMins),
                minsToDecimal(acc.domDiurnasMins),
                minsToDecimal(acc.domNocturnasMins),
                ([...new Set(acc.comments)].filter(Boolean)[0] || '-'),
                ([...new Set(acc.comments)].filter(Boolean).slice(1).join(' | ') || '-')
            ]);

        if (rows.length === 0) {
            alert('No se encontraron empleados con registros en el periodo seleccionado.');
            return;
        }

        // ── 9. Exportar ────────────────────────────────────────────────────────────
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
            exportToExcelHTML(`control_consolidado_${ts}.xlsx`, headers, rows);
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
            link.download = `control_consolidado_${ts}.csv`;
            link.click();
        }

    } catch (err) {
        console.error('Crash en handleExportConsolidated:', err);
        alert('CRASH: ' + err.message + '\n' + err.stack);
        throw err;
    }
};
