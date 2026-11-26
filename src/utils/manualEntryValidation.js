// Utilidad pura para validar conflictos de Entrada Manual de Datos evaluando los turnos emparejados del día.

export const timeToMinutes = (tStr) => {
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

/**
 * Evalúa si adicionar una marcación manual (`newType`, `newTimeStr`) sobre `existingLogs` del mismo día
 * genera una colisión real o si simplemente cierra un turno abierto / abre un turno nuevo válido.
 *
 * Regla clave: si ya hubo una `Salida` en la mañana (p. ej. fin de turno nocturno) seguida de una
 * `Entrada` abierta, adicionar la `Salida` correspondiente NO debe alertar "Turno Adicional" ni ofrecer
 * reemplazar la salida manual de otro turno.
 */
export const evaluateManualAttendanceConflict = ({
    existingLogs = [],
    newType,
    newTimeStr,
    skipReplaceCheck = false
} = {}) => {
    const shiftLogs = (existingLogs || [])
        .filter((log) => log && (log.tipo === 'Entrada' || log.tipo === 'Salida'))
        .slice()
        .sort((a, b) => timeToMinutes(a.hora) - timeToMinutes(b.hora));

    if (shiftLogs.length === 0) {
        return { action: 'allow' };
    }

    // 1. Coincidencia exacta de tipo y hora
    const exactMatch = shiftLogs.find((log) => log.tipo === newType && log.hora === newTimeStr);
    if (exactMatch) {
        return { action: 'exact_match', match: exactMatch };
    }

    const newTimeMins = timeToMinutes(newTimeStr);

    // 2. Reconstruir turnos emparejados cronológicamente en la fecha
    const existingShifts = [];
    let currentEntry = null;
    for (let i = 0; i < shiftLogs.length; i++) {
        const log = shiftLogs[i];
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
    }
    if (currentEntry) {
        existingShifts.push({ entry: currentEntry, exit: null });
    }

    // 3. Buscar solapamiento dentro de un turno ya cerrado
    let overlapShift = null;
    for (let i = 0; i < existingShifts.length; i++) {
        const shift = existingShifts[i];
        if (shift.entry && shift.exit) {
            const entryMins = timeToMinutes(shift.entry.hora);
            const exitMins = timeToMinutes(shift.exit.hora);
            if (newTimeMins > entryMins && newTimeMins < exitMins) {
                overlapShift = shift;
                break;
            }
        }
    }

    // 4. Si se está registrando una Salida que cierra una Entrada abierta inmediatamente anterior
    //    (sin solaparse con un turno cerrado ni existir otro evento intermedio), permitir directamente.
    let closesOpenEntry = false;
    if (newType === 'Salida' && !overlapShift) {
        let prevEvent = null;
        for (let i = 0; i < shiftLogs.length; i++) {
            if (timeToMinutes(shiftLogs[i].hora) < newTimeMins) {
                prevEvent = shiftLogs[i];
            }
        }
        if (prevEvent && prevEvent.tipo === 'Entrada') {
            const openShift = existingShifts.find((s) => s.entry === prevEvent && !s.exit);
            if (openShift) {
                closesOpenEntry = true;
            }
        }
    }

    if (closesOpenEntry) {
        return { action: 'allow', closesOpenEntry: true };
    }

    // 5. Verificar reemplazo de marcación manual previa del mismo tipo
    if (!skipReplaceCheck) {
        const prevManualSameType = shiftLogs.find(
            (log) => log.tipo === newType && (log.localidad || '') === 'ENTRADA MANUAL DE DATOS'
        );
        if (prevManualSameType) {
            return { action: 'replace_manual', prevManual: prevManualSameType };
        }
    }

    // 6. Reportar solapamiento dentro de turno ya existente
    if (overlapShift) {
        return { action: 'overlap', overlapShift };
    }

    // 7. Evaluar duplicación real de Entrada o Salida sin turno complementario abierto
    const sameTypeLogs = shiftLogs.filter((log) => log.tipo === newType);
    if (sameTypeLogs.length > 0) {
        return { action: 'additional_shift', sameTypeCount: sameTypeLogs.length };
    }

    return { action: 'allow' };
};
