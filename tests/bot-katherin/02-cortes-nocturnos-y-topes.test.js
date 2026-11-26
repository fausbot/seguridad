import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseStringDate,
    calculateLaborHours,
    pairAttendanceShifts,
    clipShiftToDateRange,
    processDetailedDailyReport
} from '../../src/utils/timeCalculator.js';
import {
    pairAttendanceLogs,
    shiftCustomDateRangeByMonths
} from '../../src/utils/gerencialCalculator.js';

describe('Bot Katherin 02 - Cortes de nómina (26-25), turnos nocturnos y tope 20h', () => {
    test('Corte 25/11 23:59:59 -> 26/11: un turno nocturno 25/11 21:00 a 26/11 06:00 no se duplica entre períodos', () => {
        const entry = parseStringDate('25/11/2026', '21:00:00');
        const exit = parseStringDate('26/11/2026', '06:00:00');

        // Período anterior: 26/10/2026 al 25/11/2026
        const cutOctNov = clipShiftToDateRange(entry, exit, new Date(2026, 9, 26), new Date(2026, 10, 25));
        assert.ok(cutOctNov);
        assert.equal(cutOctNov.end.getTime(), new Date(2026, 10, 26, 0, 0, 0, 0).getTime());
        assert.equal((cutOctNov.end - cutOctNov.start) / 3600000, 3); // 21:00 -> 24:00 = 3h
        assert.equal(cutOctNov.allowLunchInClip, false, 'La fracción menor (3h vs 6h) no debe descontar almuerzo');

        // Período siguiente: 26/11/2026 al 25/12/2026
        const cutNovDec = clipShiftToDateRange(entry, exit, new Date(2026, 10, 26), new Date(2026, 11, 25));
        assert.ok(cutNovDec);
        assert.equal(cutNovDec.start.getTime(), new Date(2026, 10, 26, 0, 0, 0, 0).getTime());
        assert.equal((cutNovDec.end - cutNovDec.start) / 3600000, 6); // 00:00 -> 06:00 = 6h
        assert.equal(cutNovDec.allowLunchInClip, true, 'La fracción mayor (6h vs 3h) conserva la evaluación de almuerzo');

        // Suma exacta sin horas duplicadas ni perdidas (3h + 6h = 9h)
        assert.equal(
            ((cutOctNov.end - cutOctNov.start) + (cutNovDec.end - cutNovDec.start)) / 3600000,
            9
        );
    });

    test('Caso real Stiwar: turno nocturno 24/11 19:00 a 25/11 06:00 suma 10h netas con 1h de almuerzo', () => {
        const shift = {
            email: 'stiwar@tkc.com',
            entry: {
                email: 'stiwar@tkc.com',
                nombre: 'Stiwar Rodriguez',
                fecha: '24/11/2026',
                hora: '19:00:00',
                tipo: 'Entrada'
            },
            exit: {
                email: 'stiwar@tkc.com',
                nombre: 'Stiwar Rodriguez',
                fecha: '25/11/2026',
                hora: '06:00:00',
                tipo: 'Salida'
            }
        };

        const config = {
            calc_lunch: true,
            calc_lunchMins: 60,
            calc_lunchMode: 'general',
            calc_workdayHours: 8,
            calc_workdayMins: 0
        };

        const detailed = processDetailedDailyReport([shift], [], config);
        assert.equal(detailed.length, 2, 'Turno nocturno que cruza medianoche genera 2 segmentos (24/11 y 25/11)');

        const totalNocturnasDetailed = detailed.reduce((sum, r) => sum + r.rawBuckets.nocturnas, 0);
        const totalMinsDetailed = detailed.reduce((sum, r) => sum + r.rawBuckets.totalMins, 0);
        const totalLunchDetailed = detailed.reduce((sum, r) => sum + r.rawBuckets.lunchMins, 0);

        assert.equal(totalNocturnasDetailed, 600, '11h nocturnas menos 1h de almuerzo = 600 min (10h)');
        assert.equal(totalMinsDetailed, 600);
        assert.equal(totalLunchDetailed, 60);

        // Comparar paridad directa con calculateLaborHours
        const entryDt = parseStringDate('24/11/2026', '19:00:00');
        const exitDt = parseStringDate('25/11/2026', '06:00:00');
        const resCalc = calculateLaborHours(entryDt, exitDt, config);
        assert.equal(resCalc.raw.nocturnas, 600);
        assert.equal(resCalc.raw.actualLunchDeductedMins, 60);
    });

    test('pairAttendanceShifts rompe emparejamientos > 20h cuando falta una salida', () => {
        const records = [
            { tipo: 'Entrada', fecha: '20/11/2026', hora: '07:00:00', email: 'op@tkc.com' },
            // Olvidó marcar salida el 20/11; vuelve a marcar salida el 22/11 (55 horas después)
            { tipo: 'Salida', fecha: '22/11/2026', hora: '14:00:00', email: 'op@tkc.com' },
            { tipo: 'Entrada', fecha: '23/11/2026', hora: '08:00:00', email: 'op@tkc.com' },
            { tipo: 'Salida', fecha: '23/11/2026', hora: '17:00:00', email: 'op@tkc.com' }
        ];

        const shifts = pairAttendanceShifts(records, 'op@tkc.com', 20);
        assert.equal(shifts.length, 3, 'Debe separar la entrada huérfana y la salida tardía, y emparejar el turno del 23/11');
        assert.equal(shifts[0].exit, null);
        assert.equal(shifts[1].entry, null);
        assert.ok(shifts[2].entry && shifts[2].exit);
    });

    test('Tablero Gerencial aplica tope de 20h y desplaza cortes 26-25 incluso en cambio de año 2026->2027', () => {
        const logs = [
            { usuario: 'op@tkc.com', tipo: 'Entrada', fecha: '20/11/2026', hora: '07:00:00' },
            { usuario: 'op@tkc.com', tipo: 'Salida', fecha: '22/11/2026', hora: '14:00:00' }
        ];
        const paired = pairAttendanceLogs(logs);
        assert.equal(paired.length, 2, 'gerencialCalculator debe romper turnos > 20h igual que /informes');

        const nextCut = shiftCustomDateRangeByMonths('2026-11-26', '2026-12-25', 1);
        assert.deepEqual(nextCut, { startDate: '2026-12-26', endDate: '2027-01-25' });

        const backCut = shiftCustomDateRangeByMonths('2026-12-26', '2027-01-25', -1);
        assert.deepEqual(backCut, { startDate: '2026-11-26', endDate: '2026-12-25' });

        const febClamp = shiftCustomDateRangeByMonths('2026-01-31', '2026-01-31', 1);
        assert.deepEqual(febClamp, { startDate: '2026-02-28', endDate: '2026-02-28' });
    });
});

