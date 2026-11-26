import { isSundayOrHoliday } from './colombiaHolidays.js';

const _stringDateCache = new Map();

/**
 * Convierte las cadenas de fecha (DD/MM/YYYY) y hora (HH:MM:SS) a un objeto Date real.
 * Esto asegura que los cálculos matemáticos cuadren exactamente con lo visualizado, 
 * sin verse afectados por las demoras de latencia de red en serverTimestamp().
 */
export const parseStringDate = (fechaStr, horaStr) => {
    if (!fechaStr || !horaStr) return null;
    const cacheKey = `${fechaStr}|${horaStr}`;
    if (_stringDateCache.has(cacheKey)) {
        return _stringDateCache.get(cacheKey);
    }
    try {
        const separator = fechaStr.includes('/') ? '/' : '-';
        const parts = fechaStr.split(separator);
        if (parts.length !== 3) return null;

        let d, m, y;
        if (parts[0].length === 4) {
            // Formato YYYY-MM-DD
            [y, m, d] = parts;
        } else {
            // Formato DD/MM/YYYY o DD-MM-YYYY
            [d, m, y] = parts;
        }

        const rawHora = String(horaStr);
        const isPM = /p\.?\s*m\.?|pm/i.test(rawHora);
        const isAM = /a\.?\s*m\.?|am/i.test(rawHora);

        const cleanHora = rawHora.replace(/[^0-9:]/g, '');
        const timeParts = cleanHora.split(':');
        if (timeParts.length < 2) return null;

        let h = parseInt(timeParts[0], 10);
        if (isPM && h < 12) h += 12;
        else if (isAM && h === 12) h = 0;

        const min = parseInt(timeParts[1], 10);
        const s = parseInt(timeParts[2] || '00', 10);

        const dateObj = new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10), h, min, s);
        const res = isNaN(dateObj.getTime()) ? null : dateObj;
        if (_stringDateCache.size > 30000) _stringDateCache.clear();
        _stringDateCache.set(cacheKey, res);
        return res;
    } catch {
        return null; // fallback will be used
    }
};

/**
 * Redondea un objeto Date al intervalo de minutos más cercano.
 * Ejemplo (15 min): 07:52 -> 07:45, 07:58 -> 08:00
 * @param {Date} dateObj - Fecha original
 * @param {number} intervalMinutes - Intervalo (ej. 15)
 * @returns {Date} Nueva fecha redondeada
 */
export const roundDateToNearest = (dateObj, intervalMinutes) => {
    if (!intervalMinutes || intervalMinutes < 1) return new Date(dateObj.getTime());

    // Convertir intervalo a milisegundos
    const msInterval = intervalMinutes * 60 * 1000;
    // Redondear tiempo
    const roundedTime = Math.round(dateObj.getTime() / msInterval) * msInterval;
    return new Date(roundedTime);
};

/**
 * Convierte minutos a horas decimales (número real, 2 decimales).
 * Ejemplo: 90 min → 1.5
 * Devuelve un number (no string) para que Excel pueda sumarlo directamente.
 */
const formatMinutesToHHMM = (totalMins) => {
    return parseFloat((totalMins / 60).toFixed(2));
};

/**
 * Empareja los registros cronológicos ('Entrada' / 'Salida') de un empleado,
 * imponiendo un límite máximo de duración por turno (20h por defecto) para evitar
 * turnos anómalos de múltiples días cuando falta una salida.
 */
export const pairAttendanceShifts = (chronoRecords, email, maxShiftHours = 20) => {
    const maxMs = maxShiftHours * 60 * 60 * 1000;
    const userShifts = [];
    let pendingEntry = null;

    for (const rec of (chronoRecords || [])) {
        if (rec.tipo === 'Entrada') {
            if (pendingEntry) userShifts.push({ entry: pendingEntry, exit: null, email });
            pendingEntry = rec;
        } else if (rec.tipo === 'Salida') {
            if (pendingEntry) {
                const entryDt = parseStringDate(pendingEntry.fecha, pendingEntry.hora);
                const exitDt = parseStringDate(rec.fecha, rec.hora);
                const diffMs = (entryDt && exitDt) ? (exitDt.getTime() - entryDt.getTime()) : 0;
                if (!entryDt || !exitDt || diffMs < 0 || diffMs > maxMs) {
                    userShifts.push({ entry: pendingEntry, exit: null, email });
                    userShifts.push({ entry: null, exit: rec, email });
                } else {
                    userShifts.push({ entry: pendingEntry, exit: rec, email });
                }
                pendingEntry = null;
            } else {
                userShifts.push({ entry: null, exit: rec, email });
            }
        }
    }
    if (pendingEntry) userShifts.push({ entry: pendingEntry, exit: null, email });
    return userShifts;
};

/**
 * Recorta un turno [entryDateObj, exitDateObj] a los límites del período de reporte [rangeStart, rangeEnd]
 * evitando doble contabilización de turnos nocturnos en cortes (ej. 25 -> 26 a las 23:59:59).
 */
export const clipShiftToDateRange = (entryDateObj, exitDateObj, rangeStart, rangeEnd) => {
    if (!entryDateObj || !exitDateObj) return null;
    const fullMs = exitDateObj.getTime() - entryDateObj.getTime();
    if (fullMs <= 0) return null;

    const boundStart = rangeStart
        ? new Date(rangeStart.getFullYear(), rangeStart.getMonth(), rangeStart.getDate(), 0, 0, 0, 0)
        : null;
    const boundEndExclusive = rangeEnd
        ? new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate() + 1, 0, 0, 0, 0)
        : null;

    const effStartMs = boundStart ? Math.max(entryDateObj.getTime(), boundStart.getTime()) : entryDateObj.getTime();
    const effEndMs = boundEndExclusive ? Math.min(exitDateObj.getTime(), boundEndExclusive.getTime()) : exitDateObj.getTime();
    if (effEndMs <= effStartMs) return null;

    const clippedMs = effEndMs - effStartMs;
    const outsideMs = fullMs - clippedMs;
    const isClipped = clippedMs < fullMs;
    // Si el turno se partió entre dos períodos de corte, solo la porción más larga (empate a favor del día de entrada) descuenta almuerzo
    const allowLunchInClip = !isClipped || clippedMs > outsideMs || (clippedMs === outsideMs && effStartMs === entryDateObj.getTime());

    return {
        start: new Date(effStartMs),
        end: new Date(effEndMs),
        isClipped,
        allowLunchInClip,
        fullDurationMins: fullMs / 60000
    };
};

/**
 * Fuente única de verdad para evaluar si a un turno o segmento le aplica descuento de almuerzo.
 */
export const shouldApplyLunchForShift = (totalMinutes, refDateObj, config = {}) => {
    if (!config?.calc_lunch) return false;
    const lunchMode = config.calc_lunchMode || 'general';
    if (lunchMode === 'individual') {
        return !!config.applyLunchOverride;
    }
    if (lunchMode === 'empresa') {
        return config.applyLunchOverride === true;
    }
    if (config.applyLunchOverride === true) return true;
    if (config.applyLunchOverride === false) return false;
    if (!refDateObj || !(refDateObj instanceof Date) || isNaN(refDateObj.getTime())) return false;

    const dayOfWeek = refDateObj.getDay() === 0 ? '7' : String(refDateObj.getDay());
    let dailyConfig = config.calc_dailyWorkdayConfig?.[dayOfWeek];
    if (dayOfWeek === '7' && dailyConfig && (dailyConfig.hours || 0) === 0) {
        const saturdayConfig = config.calc_dailyWorkdayConfig?.['6'];
        if (saturdayConfig && (saturdayConfig.hours || 0) > 0) {
            dailyConfig = saturdayConfig;
        }
    }
    const workdayHours = dailyConfig ? dailyConfig.hours : (config.calc_workdayHours !== undefined ? parseInt(config.calc_workdayHours, 10) : 8);
    const workdayMins = dailyConfig ? (dailyConfig.mins || 0) : (config.calc_workdayMins !== undefined ? parseInt(config.calc_workdayMins, 10) : 0);
    const requiredThresholdMins = (workdayHours * 60) + workdayMins;
    const lunchMinsToDeduct = parseInt(config.calc_lunchMins, 10) || 60;
    const envVal = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_LUNCH_TOLERANCE_MINS : undefined;
    const LUNCH_TOLERANCE_MINS = parseInt(envVal, 10) || 0;

    return requiredThresholdMins > 0 &&
        totalMinutes >= (requiredThresholdMins + lunchMinsToDeduct - LUNCH_TOLERANCE_MINS);
};

/**
 * Calcula las 4 categorías de horas según legislación colombiana.
 * - Diurnas: 06:00 a 19:00
 * - Nocturnas: 19:00 a 06:00
 * - Dominicales Diurnas: Festivos / Domingos 06:00 a 19:00
 * - Dominicales Nocturnas: Festivos / Domingos 19:00 a 06:00
 *
 * @param {Date} entry - FechaHora de entrada
 * @param {Date} exit - FechaHora de salida
 * @param {Object} config - Configuración (rounding, roundingMins, lunch, lunchMins)
 * @returns {Object} { diurnas, nocturnas, domDiurnas, domNocturnas, format: { diurnas, nocturnas, ... }, error: string }
 */
export const calculateLaborHours = (entry, exit, config = {}) => {
    if (!entry || !exit) {
        return { error: 'Faltan fechas de entrada o salida' };
    }

    let start = new Date(entry.getTime());
    let end = new Date(exit.getTime());

    // 1. Aplicar Redondeo
    if (config.calc_rounding && config.calc_roundingMins) {
        start = roundDateToNearest(start, config.calc_roundingMins);
        end = roundDateToNearest(end, config.calc_roundingMins);
    }

    // Calcular duración total real redondeada
    let totalDurationMs = end.getTime() - start.getTime();
    if (totalDurationMs <= 0) {
        return { error: 'Duración cero o negativa' };
    }

    // Baldes de minutos (Acumuladores)
    let buckets = {
        diurnas: 0,
        nocturnas: 0,
        domDiurnas: 0,
        domNocturnas: 0
    };

    // 2. Intersección directa por franjas horarias del día (00:00-06:00, 06:00-19:00, 19:00-24:00)
    // Exactitud de milisegundos idéntica al bucle minuto a minuto pero en O(1) saltos por turno (1 a 3 iteraciones)
    let currentMs = start.getTime();
    const endMs = end.getTime();

    while (currentMs < endMs) {
        const d = new Date(currentMs);
        const isDomFest = isSundayOrHoliday(d);
        const hour = d.getHours();

        // Diurno en Colombia: 6 AM (inclusive) a 7 PM (exclusivo -> hasta las 18:59:59.999)
        const isDiurnal = hour >= 6 && hour < 19;

        // Calcular el siguiente límite de franja horaria dentro del día calendario
        let boundaryMs;
        if (hour < 6) {
            boundaryMs = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 6, 0, 0, 0).getTime();
        } else if (hour < 19) {
            boundaryMs = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 19, 0, 0, 0).getTime();
        } else {
            boundaryMs = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
        }

        let nextMs = boundaryMs < endMs ? boundaryMs : endMs;
        if (nextMs <= currentMs) {
            nextMs = Math.min(currentMs + 60000, endMs);
        }

        const fractionOfMinute = (nextMs - currentMs) / 60000;

        if (isDomFest) {
            if (isDiurnal) buckets.domDiurnas += fractionOfMinute;
            else buckets.domNocturnas += fractionOfMinute;
        } else {
            if (isDiurnal) buckets.diurnas += fractionOfMinute;
            else buckets.nocturnas += fractionOfMinute;
        }

        currentMs = nextMs;
    }

    // Total en minutos para validar el almuerzo
    const totalMinutes = buckets.diurnas + buckets.nocturnas + buckets.domDiurnas + buckets.domNocturnas;
    const lunchMinsToDeduct = parseInt(config.calc_lunchMins, 10) || 60;

    // 3. Descuento de Almuerzo (usando la función única compartida)
    let appliedLunchDeduction = false;
    let actualLunchDeductedMins = 0;

    const evalMinutes = config._lunchEvaluationMinutes !== undefined
        ? Math.max(totalMinutes, Number(config._lunchEvaluationMinutes) || 0)
        : totalMinutes;

    const shouldDeduct = config._disableLunchForClip === true
        ? false
        : shouldApplyLunchForShift(evalMinutes, start, config);

    if (shouldDeduct && totalMinutes > 0) {
        appliedLunchDeduction = true;
        let lunchToDeduct = lunchMinsToDeduct;

        // Prioridad de descuento: Diurnas ordinarias > Nocturnas ordinarias > Dom/Fest Diurnas > Dom/Fest Nocturnas
        const categories = ['diurnas', 'nocturnas', 'domDiurnas', 'domNocturnas'];

        for (const cat of categories) {
            if (lunchToDeduct <= 0) break;

            if (buckets[cat] > 0) {
                if (buckets[cat] >= lunchToDeduct) {
                    buckets[cat] -= lunchToDeduct;
                    actualLunchDeductedMins += lunchToDeduct;
                    lunchToDeduct = 0;
                } else {
                    actualLunchDeductedMins += buckets[cat];
                    lunchToDeduct -= buckets[cat];
                    buckets[cat] = 0;
                }
            }
        }
    }

    const totalEjecutadoMins = buckets.diurnas + buckets.nocturnas + buckets.domDiurnas + buckets.domNocturnas;

    // 4. Formatear y retornar
    return {
        raw: {
            diurnas: buckets.diurnas,
            nocturnas: buckets.nocturnas,
            domDiurnas: buckets.domDiurnas,
            domNocturnas: buckets.domNocturnas,
            totalMins: totalEjecutadoMins,
            totalSinDescontarMins: totalMinutes,
            actualLunchDeductedMins
        },
        format: {
            diurnas: formatMinutesToHHMM(buckets.diurnas),
            nocturnas: formatMinutesToHHMM(buckets.nocturnas),
            domDiurnas: formatMinutesToHHMM(buckets.domDiurnas),
            domNocturnas: formatMinutesToHHMM(buckets.domNocturnas),
            totalHHMM: formatMinutesToHHMM(totalEjecutadoMins)
        },
        appliedLunchDeduction,
        error: null
    };
};

/**
 * Divide un turno que cruza la medianoche en dos segmentos.
 * Si no cruza la medianoche, devuelve un array con un solo segmento.
 */
export const splitShiftByMidnight = (entryDate, exitDate) => {
    if (!entryDate || !exitDate) return [];
    
    const segments = [];
    let currentStart = new Date(entryDate.getTime());
    const finalEnd = new Date(exitDate.getTime());

    while (currentStart < finalEnd) {
        // Encontrar el final del día actual (23:59:59.999)
        const currentEndOfDay = new Date(currentStart.getFullYear(), currentStart.getMonth(), currentStart.getDate(), 23, 59, 59, 999);
        
        if (finalEnd <= currentEndOfDay) {
            // El turno termina el mismo día
            segments.push({ start: new Date(currentStart), end: new Date(finalEnd) });
            break;
        } else {
            // El turno cruza a otro día: guardar segmento hasta medianoche
            segments.push({ start: new Date(currentStart), end: new Date(currentEndOfDay.getTime() + 1) }); // +1ms para que sea 00:00:00 del sig dia
            currentStart = new Date(currentEndOfDay.getTime() + 1);
        }
    }
    return segments;
};

/**
 * Procesa turnos emparejados y visitas para generar el reporte detallado por días.
 * 
 * PRINCIPIO: Una fila = un segmento de turno (ya dividido por medianoche).
 * Si un turno cruza la medianoche, genera dos filas (una por día).
 * Si un empleado tiene dos turnos en el mismo día, genera dos filas para ese día.
 * Las visitas se asocian por solapamiento temporal con el segmento (no por fecha).
 * Las visitas que cruzan medianoche se cortan igual que los turnos.
 */
export const processDetailedDailyReport = (shifts, visitas, config) => {
    const expandedRegistros = [];
    
    shifts.forEach(s => {
        if (!s.entry) return;
        
        const entry = parseStringDate(s.entry.fecha, s.entry.hora);
        const exit  = s.exit ? parseStringDate(s.exit.fecha, s.exit.hora) : entry;
        if (!entry || !exit) return;

        // Si el turno ya tiene salida, se parte en medianoche normalmente.
        // Si el turno sigue abierto (!s.exit), se conserva el segmento de entrada para mostrar ENTRADA 1/2/3 con SALIDA en blanco.
        const segments = s.exit
            ? splitShiftByMidnight(entry, exit)
            : [{ start: new Date(entry.getTime()), end: new Date(entry.getTime()) }];
        
        // El almuerzo se aplica solo al segmento más largo del turno
        let longestIdx = 0;
        let maxDur = 0;
        segments.forEach((seg, idx) => {
            const dur = seg.end - seg.start;
            if (dur > maxDur) { maxDur = dur; longestIdx = idx; }
        });

        segments.forEach((seg, idx) => {
            expandedRegistros.push({
                email: s.email,
                nombre: s.nombre || '',
                segmentStart: seg.start,
                segmentEnd:   seg.end,
                isLongestSegment: idx === longestIdx,
                applyLunchInThisSegment: idx === longestIdx && (s.exit?.applyLunch || s.entry?.applyLunch || false),
                originalShift: s
            });
        });
    });

    // ─────────────────────────────────────────────────────────────────────────────
    // Helpers
    // ─────────────────────────────────────────────────────────────────────────────
    const midnightOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);

    /**
     * Corta una visita en medianoche (igual que splitShiftByMidnight).
     * Devuelve array de pares { fecha, horaLlegada, fechaSalida, horaSalida, ...resto }
     * donde ningún par cruza la medianoche.
     */
    const splitVisitByMidnight = (v) => {
        const entryDt = parseStringDate(v.fecha, v.horaLlegada);
        const exitDt  = parseStringDate(v.fechaSalida || v.fecha, v.horaSalida);
        if (!entryDt || !exitDt || exitDt <= entryDt) return [{ ...v }];

        const segments = splitShiftByMidnight(entryDt, exitDt);
        const fmt     = (d) => `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
        const fmtTime = (d) => `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
        return segments.map(seg => ({
            ...v,
            fecha:       fmt(seg.start),
            horaLlegada: fmtTime(seg.start),
            fechaSalida: fmt(seg.end),
            horaSalida:  fmtTime(seg.end)
        }));
    };

    // Pre-expandir visitas cortadas en medianoche e indexarlas por usuario en un Map O(1)
    const visitasByUser = new Map();
    visitas.forEach(v => {
        const vUser = (v.usuario || v.email || '').toLowerCase().trim();
        if (!vUser) return;
        let list = visitasByUser.get(vUser);
        if (!list) {
            list = [];
            visitasByUser.set(vUser, list);
        }
        splitVisitByMidnight(v).forEach(vs => {
            vs._entryDt = parseStringDate(vs.fecha, vs.horaLlegada);
            list.push(vs);
        });
    });

    // Pre-calcular total bruto diario por empleado + fecha calendario, total por turno completo e identificar el segmento más largo del día
    const dayTotalRawMinsMap = new Map();
    const shiftTotalRawMinsMap = new Map();
    const longestSegByEmpDay = new Map();
    expandedRegistros.forEach(seg => {
        const segDate = midnightOf(seg.segmentStart);
        const empDayKey = `${seg.email.toLowerCase().trim()}_${segDate.getTime()}`;
        const rawDurMins = Math.max(0, Math.round((seg.segmentEnd - seg.segmentStart) / 60000));
        dayTotalRawMinsMap.set(empDayKey, (dayTotalRawMinsMap.get(empDayKey) || 0) + rawDurMins);
        if (seg.originalShift) {
            shiftTotalRawMinsMap.set(seg.originalShift, (shiftTotalRawMinsMap.get(seg.originalShift) || 0) + rawDurMins);
        }

        const prevBest = longestSegByEmpDay.get(empDayKey);
        if (!prevBest || rawDurMins > prevBest.dur) {
            longestSegByEmpDay.set(empDayKey, { seg, dur: rawDurMins });
        }
    });

    const lunchAppliedByEmpDay = new Set();
    const lunchAppliedByShift = new Set();

    // ─────────────────────────────────────────────────────────────────────────────
    // UNA FILA POR SEGMENTO
    // ─────────────────────────────────────────────────────────────────────────────
    return expandedRegistros.map(seg => {
        const segStart = seg.segmentStart;
        const segEnd   = seg.segmentEnd;
        const segDate  = midnightOf(segStart);
        const userEmail = seg.email.toLowerCase().trim();
        const empDayKey = `${userEmail}_${segDate.getTime()}`;

        // Visitas de este segmento: búsqueda directa O(1) por usuario y horaLlegada dentro de la ventana
        // Si el turno está abierto sin salida (segStart === segEnd), incluir las visitas del mismo día desde segStart.
        const isOpenSegment = !seg.originalShift?.exit || segStart.getTime() === segEnd.getTime();
        const openEndBound = new Date(segDate.getFullYear(), segDate.getMonth(), segDate.getDate() + 1, 0, 0, 0, 0);
        const effectiveSearchEnd = isOpenSegment ? openEndBound : segEnd;

        const userVisitas = visitasByUser.get(userEmail) || [];
        const segVisitas = userVisitas.filter(v => {
            const vEntry = v._entryDt || parseStringDate(v.fecha, v.horaLlegada);
            if (!vEntry) return false;
            return vEntry >= segStart && vEntry < effectiveSearchEnd;
        });

        // Ordenar cronológicamente (soportando HH:MM, HH:MM:SS y AM/PM)
        segVisitas.sort((a, b) => {
            const toSecs = (t) => {
                if (!t) return 0;
                const s = String(t).trim();
                const isPM = /p\.?\s*m\.?|pm/i.test(s);
                const isAM = /a\.?\s*m\.?|am/i.test(s);
                const p = s.replace(/[^0-9:]/g, '').split(':');
                let h = parseInt(p[0], 10) || 0;
                if (isPM && h < 12) h += 12;
                else if (isAM && h === 12) h = 0;
                return h * 3600 + (parseInt(p[1] || 0, 10) * 60) + parseInt(p[2] || 0, 10);
            };
            return toSecs(a.horaLlegada) - toSecs(b.horaLlegada);
        });

        // ── Auto-Auditoría y Acotamiento de Visitas al Turno ──────────────────────
        const auditComments = [];
        const fmtTimeHHMM = (d) => `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;

        const validVisits = [];
        const isOpenShift = !seg.originalShift?.exit;
        segVisitas.forEach(v => {
            const entryDt = parseStringDate(v.fecha, v.horaLlegada);
            let exitDt = parseStringDate(v.fechaSalida || v.fecha, v.horaSalida);

            if (!entryDt) return;

            // Si el turno aún está abierto (sin salida), no mutar horaSalida de visitas reales
            // ni inventar intervalos de traslado/servicio hasta que exista hora de salida.
            if (isOpenShift) {
                return;
            }

            // 1. Acotar inicio al turno: si empezó antes de segStart, inicia en segStart
            const effectiveEntry = entryDt < segStart ? new Date(segStart.getTime()) : entryDt;

            // 2. Si no hay salida o la salida es posterior al fin del turno (o cruzó de día por error):
            // Auto-cerrar exactamente 1 minuto antes de segEnd (o en segEnd si la visita fue de menos de 1 min)
            if (!exitDt || exitDt > segEnd || exitDt <= entryDt) {
                const oneMinBefore = new Date(segEnd.getTime() - 60000);
                exitDt = oneMinBefore > effectiveEntry ? oneMinBefore : new Date(segEnd.getTime());
                v.horaSalida = fmtTimeHHMM(exitDt);
                v.fechaSalida = v.fecha;
                v.autoClosed = true;

                const auditMsg = `Salida de visita auto-cerrada por fin de turno (${fmtTimeHHMM(exitDt)})`;
                if (!auditComments.includes(auditMsg)) {
                    auditComments.push(auditMsg);
                }
            }

            // 3. Acotar fin de la visita al fin del turno
            const effectiveExit = exitDt > segEnd ? new Date(segEnd.getTime()) : exitDt;

            if (effectiveExit > effectiveEntry) {
                validVisits.push({
                    entry: effectiveEntry,
                    exit: effectiveExit,
                    original: v
                });
            }
        });

        // Ordenar visitas validadas por hora de entrada
        validVisits.sort((a, b) => a.entry - b.entry);

        // Guardar comentarios de auditoría en el segmento para los reportes
        if (auditComments.length > 0) {
            if (!seg.auditComments) seg.auditComments = [];
            seg.auditComments.push(...auditComments);
        }

        // ── Intervalos tipificados (servicio / traslado) ──────────────────────────
        const timeIntervals = [];

        if (validVisits.length === 0) {
            timeIntervals.push({ start: segStart, end: segEnd, type: 'servicio' });
        } else {
            let cursor = new Date(segStart);
            validVisits.forEach(v => {
                // Si hay espacio antes de la visita (o entre visitas), computa como traslado
                if (v.entry > cursor) {
                    timeIntervals.push({ start: new Date(cursor), end: new Date(v.entry), type: 'traslado' });
                    cursor = new Date(v.entry);
                }
                // Intervalo de visita a cliente (servicio) acotado estrictamente a [cursor, segEnd]
                const vStart = new Date(Math.max(v.entry.getTime(), cursor.getTime()));
                const vEnd   = new Date(Math.min(v.exit.getTime(), segEnd.getTime()));
                if (vEnd > vStart) {
                    timeIntervals.push({ start: vStart, end: vEnd, type: 'servicio' });
                    cursor = new Date(vEnd);
                }
            });
            // Si el turno no ha terminado tras la última visita, el resto es traslado hasta la salida del turno
            if (segEnd > cursor) {
                timeIntervals.push({ start: new Date(cursor), end: new Date(segEnd), type: 'traslado' });
            }
        }

        // ── Motor de cálculo ──────────────────────────────────────────────────────
        let servicioMinsRaw = 0;
        let trasladoMinsRaw = 0;
        let segBuckets = { diurnas: 0, nocturnas: 0, domDiurnas: 0, domNocturnas: 0 };

        // Aplicar redondeo solo a los extremos reales del turno si calc_rounding está activo
        const rawRoundingOn = Boolean(config?.calc_rounding && config?.calc_roundingMins);
        const effIntervalEnd = (idx, total) => {
            if (!rawRoundingOn) return null;
            return { isFirst: idx === 0, isLast: idx === total - 1 };
        };
        const noLunchConfig = { ...config, calc_lunch: false };
        timeIntervals.forEach((interval, idx) => {
            const bounds = effIntervalEnd(idx, timeIntervals.length);
            const intervalStart = (bounds?.isFirst && rawRoundingOn)
                ? roundDateToNearest(interval.start, config.calc_roundingMins)
                : interval.start;
            const intervalEnd = (bounds?.isLast && rawRoundingOn)
                ? roundDateToNearest(interval.end, config.calc_roundingMins)
                : interval.end;
            const res = calculateLaborHours(intervalStart, intervalEnd, { ...noLunchConfig, calc_rounding: false });
            if (res.error) return;
            const mins = res.raw.diurnas + res.raw.nocturnas + res.raw.domDiurnas + res.raw.domNocturnas;
            if (interval.type === 'servicio') servicioMinsRaw += mins;
            else trasladoMinsRaw += mins;
            segBuckets.diurnas      += res.raw.diurnas;
            segBuckets.nocturnas    += res.raw.nocturnas;
            segBuckets.domDiurnas   += res.raw.domDiurnas;
            segBuckets.domNocturnas += res.raw.domNocturnas;
        });

        // ── Almuerzo ──────────────────────────────────────────────────────────────
        const totalSinDescontarMins = servicioMinsRaw + trasladoMinsRaw;
        let appliedLunch = false;
        let actualLunchDeducted = 0;
        const alreadyAppliedForDayOrShift = lunchAppliedByEmpDay.has(empDayKey) || (seg.originalShift && lunchAppliedByShift.has(seg.originalShift));

        if (config.calc_lunch && !alreadyAppliedForDayOrShift && totalSinDescontarMins > 0) {
            const totalRaw = totalSinDescontarMins;
            const dayTotalRaw = Math.max(totalRaw, dayTotalRawMinsMap.get(empDayKey) || totalRaw);
            const shiftTotalRaw = seg.originalShift ? (shiftTotalRawMinsMap.get(seg.originalShift) || totalRaw) : totalRaw;
            const evalTotalRaw = Math.max(totalRaw, dayTotalRaw, shiftTotalRaw);
            const lunchMins = parseInt(config.calc_lunchMins, 10) || 60;
            let shouldDeduct = false;
            const isLongestInShift = seg.isLongestSegment ?? true;
            const isLongestInDay = longestSegByEmpDay.get(empDayKey)?.seg === seg;
            const isTargetSegment = isLongestInShift && isLongestInDay;
            const explicitOverride = seg.originalShift?.exit?.applyLunch !== undefined
                ? seg.originalShift.exit.applyLunch
                : seg.originalShift?.entry?.applyLunch;

            if (config.calc_lunchMode === 'individual') {
                shouldDeduct = seg.applyLunchInThisSegment;
            } else if (config.calc_lunchMode === 'empresa') {
                shouldDeduct = isLongestInShift && explicitOverride === true;
            } else {
                if (explicitOverride === true) {
                    shouldDeduct = isLongestInShift;
                } else if (explicitOverride === false) {
                    shouldDeduct = false;
                } else {
                    const shiftEntryDate = seg.originalShift?.entry?.fecha
                        ? parseStringDate(seg.originalShift.entry.fecha, '00:00:00')
                        : null;
                    const lunchRefDate = shiftEntryDate || segDate;
                    shouldDeduct = isTargetSegment &&
                        totalRaw >= lunchMins &&
                        shouldApplyLunchForShift(evalTotalRaw, lunchRefDate, { ...config, applyLunchOverride: undefined });
                }
            }
            if (shouldDeduct) {
                appliedLunch = true;
                lunchAppliedByEmpDay.add(empDayKey);
                if (seg.originalShift) lunchAppliedByShift.add(seg.originalShift);
                let rem = lunchMins;
                const fromServicio = Math.min(servicioMinsRaw, rem);
                servicioMinsRaw -= fromServicio; rem -= fromServicio;
                if (rem > 0) trasladoMinsRaw = Math.max(0, trasladoMinsRaw - rem);
                let remB = lunchMins;
                for (const cat of ['diurnas', 'nocturnas', 'domDiurnas', 'domNocturnas']) {
                    if (remB <= 0) break;
                    const take = Math.min(segBuckets[cat], remB);
                    segBuckets[cat] -= take;
                    actualLunchDeducted += take;
                    remB -= take;
                }
            }
        }

        const totalEjecutadaMins = segBuckets.diurnas + segBuckets.nocturnas + segBuckets.domDiurnas + segBuckets.domNocturnas;
        const dayNum = segDate.getDay() === 0 ? '7' : String(segDate.getDay());
        let dayConfig = config.calc_dailyWorkdayConfig?.[dayNum] || { hours: 8, mins: 0 };
        if (dayNum === '7' && (dayConfig.hours || 0) === 0) {
            const satConf = config.calc_dailyWorkdayConfig?.['6'];
            if (satConf && (satConf.hours || 0) > 0) dayConfig = satConf;
        }
        const workdayThresholdMins = (dayConfig.hours * 60) + (dayConfig.mins || 0);

        return {
            email:   seg.email,
            nombre:  seg.nombre,
            fecha:   `${segStart.getDate()}/${segStart.getMonth() + 1}/${segStart.getFullYear()}`,
            dateObj: segDate,
            // Array de un elemento por compatibilidad con detailedReportExporter
            segmentos: [seg],
            visitas:   segVisitas,
            auditComments,
            totalServicioHHMM: formatMinutesToHHMM(servicioMinsRaw),
            totalTrasladoHHMM: formatMinutesToHHMM(trasladoMinsRaw),
            buckets: {
                diurnas:      formatMinutesToHHMM(segBuckets.diurnas),
                nocturnas:    formatMinutesToHHMM(segBuckets.nocturnas),
                domDiurnas:   formatMinutesToHHMM(segBuckets.domDiurnas),
                domNocturnas: formatMinutesToHHMM(segBuckets.domNocturnas),
                totalHHMM:    formatMinutesToHHMM(totalEjecutadaMins)
            },
            rawBuckets: {
                diurnas:      segBuckets.diurnas,
                nocturnas:    segBuckets.nocturnas,
                domDiurnas:   segBuckets.domDiurnas,
                domNocturnas: segBuckets.domNocturnas,
                totalMins:    totalEjecutadaMins,
                servicioMins: servicioMinsRaw,
                trasladoMins: trasladoMinsRaw,
                lunchMins:    appliedLunch ? actualLunchDeducted : 0,
                totalSinDescontarMins: totalSinDescontarMins
            },
            workdayThresholdHHMM: formatMinutesToHHMM(workdayThresholdMins),
            appliedLunch,
            visitasExcel: segVisitas
        };
    }).sort((a, b) => a.dateObj - b.dateObj || (a.nombre || '').localeCompare(b.nombre || ''));
};
