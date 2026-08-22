// Módulo de Liquidación de Horas y Recargos según Legislación Colombiana
// Ley 2101 / Ley 1846: Jornada Diurna (06:00 a 19:00), Jornada Nocturna (19:00 a 06:00)
import { isSundayOrHoliday } from './holidays.js';

/**
 * Calcula la nómina de un vigilante en un rango de fechas ajustable.
 * @param {Object} guard - Objeto vigilante
 * @param {Object} shiftsMap - Mapa de turnos { 'YYYY-MM-DD': 'D'|'N'|'X'|... }
 * @param {Date|string} startDate - Fecha inicio del período (inclusive)
 * @param {Date|string} endDate   - Fecha fin del período (inclusive)
 */
export function calculateGuardPayroll(guard, shiftsMap, startDate, endDate) {
    // Normalizar a objetos Date a medianoche local
    const start = new Date(startDate instanceof Date ? startDate : startDate + 'T00:00:00');
    const end   = new Date(endDate   instanceof Date ? endDate   : endDate   + 'T00:00:00');
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);

    let totalWorkedHours = 0;
    let totalRestDays = 0;
    let ordinarias = 0;
    let hed = 0; // Hora Extra Diurna
    let hen = 0; // Hora Extra Nocturna
    let rn = 0;  // Recargo Nocturno (19:00 - 06:00 en días ordinarios)
    let rdfd = 0; // Recargo Dominical/Festivo Diurno (06:00 - 19:00)
    let rdfn = 0; // Recargo Dominical/Festivo Nocturno (19:00 - 06:00)
    let noveltiesCount = 0;

    let currentWeekHours = 0;

    // Iterar día a día dentro del rango
    const cursor = new Date(start);
    while (cursor <= end) {
        const year  = cursor.getFullYear();
        const month = cursor.getMonth();
        const day   = cursor.getDate();
        const dayStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const dayOfWeek = cursor.getDay(); // 0 = Domingo
        const isSunOrHol = isSundayOrHoliday(cursor, dayStr);

        // Día siguiente (para evaluar el tramo 00:00–06:00 del turno nocturno al cruzar medianoche)
        const nextCursor = new Date(cursor);
        nextCursor.setDate(nextCursor.getDate() + 1);
        const nextDayStr = `${nextCursor.getFullYear()}-${String(nextCursor.getMonth() + 1).padStart(2, '0')}-${String(nextCursor.getDate()).padStart(2, '0')}`;
        const isNextSunOrHol = isSundayOrHoliday(nextCursor, nextDayStr);

        const shiftCode = shiftsMap[dayStr] || 'X';

        if (shiftCode === 'X') {
            totalRestDays++;
        } else if (['D', 'N', 'D-REL', 'N-REL'].includes(shiftCode)) {
            const isNight = shiftCode.includes('N');
            const shiftHours = 12;
            totalWorkedHours += shiftHours;
            currentWeekHours += shiftHours;

            if (isNight) {
                // Turno Noche 18:00 a 06:00 (12 Horas):
                // 1) 18:00 a 19:00 (1h Diurna en el día de inicio)
                if (isSunOrHol) {
                    rdfd += 1;
                }

                // 2) 19:00 a 24:00 (5h Nocturnas en el día de inicio)
                if (isSunOrHol) {
                    rdfn += 5;
                } else {
                    rn += 5;
                }

                // 3) 00:00 a 06:00 (6h Nocturnas en el día siguiente al cruzar medianoche)
                if (isNextSunOrHol) {
                    rdfn += 6;
                } else {
                    rn += 6;
                }

                // Horas extras según límite semanal legal (42h)
                if (currentWeekHours > 42) {
                    const extraInShift = Math.min(shiftHours, currentWeekHours - 42);
                    hen += extraInShift;
                } else {
                    ordinarias += shiftHours;
                }
            } else {
                // Turno Día 06:00 a 18:00 (12 Horas 100% Diurnas):
                if (isSunOrHol) {
                    rdfd += shiftHours;
                }

                if (currentWeekHours > 42) {
                    const extraInShift = Math.min(shiftHours, currentWeekHours - 42);
                    hed += extraInShift;
                } else {
                    ordinarias += shiftHours;
                }
            }
        } else {
            // Novedad (INC, VAC, PRM, etc.)
            noveltiesCount++;
        }

        // Reinicio del acumulador semanal los domingos al finalizar la jornada
        if (dayOfWeek === 0) {
            currentWeekHours = 0;
        }

        // Avanzar al siguiente día
        cursor.setDate(cursor.getDate() + 1);
    }

    return {
        totalWorkedHours,
        totalRestDays,
        ordinarias,
        hed,
        hen,
        rn,
        rdfd,
        rdfn,
        noveltiesCount
    };
}
