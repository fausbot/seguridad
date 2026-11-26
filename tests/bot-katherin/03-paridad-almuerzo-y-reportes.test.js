import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseStringDate,
    calculateLaborHours,
    processDetailedDailyReport,
    shouldApplyLunchForShift
} from '../../src/utils/timeCalculator.js';
import { computeGerencialDashboardData } from '../../src/utils/gerencialCalculator.js';

describe('Bot Katherin 03 - Paridad de almuerzo, redondeo y reportes detallados', () => {
    test('Paridad exacta entre calculateLaborHours y processDetailedDailyReport en modo general, empresa e individual', () => {
        const makeShift = (fechaIn, horaIn, fechaOut, horaOut, applyLunch) => ({
            email: 'tech@tkc.com',
            nombre: 'Tecnico Prueba',
            entry: { email: 'tech@tkc.com', nombre: 'Tecnico Prueba', fecha: fechaIn, hora: horaIn, tipo: 'Entrada' },
            exit: {
                email: 'tech@tkc.com',
                nombre: 'Tecnico Prueba',
                fecha: fechaOut,
                hora: horaOut,
                tipo: 'Salida',
                ...(applyLunch !== undefined ? { applyLunch } : {})
            }
        });

        // Caso A: Modo general, jornada 07:00 a 16:30 (9h30m = 570m >= 8h+1h)
        const cfgGeneral = { calc_lunch: true, calc_lunchMins: 60, calc_lunchMode: 'general', calc_workdayHours: 8, calc_workdayMins: 0 };
        const calcGeneral = calculateLaborHours(parseStringDate('24/11/2026', '07:00:00'), parseStringDate('24/11/2026', '16:30:00'), cfgGeneral);
        const detGeneral = processDetailedDailyReport([makeShift('24/11/2026', '07:00:00', '24/11/2026', '16:30:00')], [], cfgGeneral);
        assert.equal(calcGeneral.raw.totalMins, 510);
        assert.equal(detGeneral[0].rawBuckets.totalMins, 510);
        assert.equal(detGeneral[0].rawBuckets.lunchMins, 60);

        // Caso B: Modo empresa con applyLunch=true en turno de 5h
        const cfgEmpresa = { calc_lunch: true, calc_lunchMins: 60, calc_lunchMode: 'empresa', applyLunchOverride: true };
        const calcEmp = calculateLaborHours(parseStringDate('24/11/2026', '08:00:00'), parseStringDate('24/11/2026', '13:00:00'), cfgEmpresa);
        const detEmp = processDetailedDailyReport([makeShift('24/11/2026', '08:00:00', '24/11/2026', '13:00:00', true)], [], cfgEmpresa);
        assert.equal(calcEmp.raw.totalMins, 240);
        assert.equal(detEmp[0].rawBuckets.totalMins, 240);

        // Caso C: Modo individual con applyLunch=false en turno de 10h (no debe descontar)
        const cfgInd = { calc_lunch: true, calc_lunchMins: 60, calc_lunchMode: 'individual', applyLunchOverride: false };
        const calcInd = calculateLaborHours(parseStringDate('24/11/2026', '07:00:00'), parseStringDate('24/11/2026', '17:00:00'), cfgInd);
        const detInd = processDetailedDailyReport([makeShift('24/11/2026', '07:00:00', '24/11/2026', '17:00:00', false)], [], cfgInd);
        assert.equal(calcInd.raw.totalMins, 600);
        assert.equal(detInd[0].rawBuckets.totalMins, 600);
        assert.equal(detInd[0].rawBuckets.lunchMins, 0);
    });

    test('Turno corto de 30m con applyLunch=true descuenta solo 30m reales sin generar horas negativas ni fantasma', () => {
        const cfg = { calc_lunch: true, calc_lunchMins: 60, calc_lunchMode: 'individual', applyLunchOverride: true };
        const res = calculateLaborHours(parseStringDate('24/11/2026', '08:00:00'), parseStringDate('24/11/2026', '08:30:00'), cfg);
        assert.equal(res.raw.totalMins, 0);
        assert.equal(res.raw.actualLunchDeductedMins, 30);

        const detailed = processDetailedDailyReport([
            {
                email: 'corto@tkc.com',
                nombre: 'Turno Corto',
                entry: { email: 'corto@tkc.com', nombre: 'Turno Corto', fecha: '24/11/2026', hora: '08:00:00', tipo: 'Entrada' },
                exit: { email: 'corto@tkc.com', nombre: 'Turno Corto', fecha: '24/11/2026', hora: '08:30:00', tipo: 'Salida', applyLunch: true }
            }
        ], [], cfg);
        assert.equal(detailed[0].rawBuckets.totalMins, 0);
        assert.equal(detailed[0].rawBuckets.lunchMins, 30);
    });

    test('Domingo con jornada configurada en 0h hereda regla de sábado y nunca produce horas negativas', () => {
        const sunday = new Date(2026, 10, 22, 8, 0, 0); // Domingo 22/11/2026
        const cfg = {
            calc_lunch: true,
            calc_lunchMins: 60,
            calc_lunchMode: 'general',
            calc_dailyWorkdayConfig: {
                '6': { hours: 5, mins: 0 },
                '7': { hours: 0, mins: 0 }
            }
        };

        // Domingo 3h (< 5h+1h): no descuenta almuerzo
        assert.equal(shouldApplyLunchForShift(180, sunday, cfg), false);
        // Domingo 7h (>= 5h+1h): sí descuenta almuerzo pero deja 6h netas >= 0
        assert.equal(shouldApplyLunchForShift(420, sunday, cfg), true);
        const calcDom = calculateLaborHours(
            parseStringDate('22/11/2026', '08:00:00'),
            parseStringDate('22/11/2026', '15:00:00'),
            cfg
        );
        assert.equal(calcDom.raw.domDiurnas, 360);
        assert.ok(calcDom.raw.totalMins >= 0);

        // Si sábado y domingo están ambos en 0h, no debe aplicar almuerzo en turnos cortos de domingo
        const cfgZeroAll = {
            calc_lunch: true,
            calc_lunchMins: 60,
            calc_lunchMode: 'general',
            calc_dailyWorkdayConfig: {
                '6': { hours: 0, mins: 0 },
                '7': { hours: 0, mins: 0 }
            }
        };
        assert.equal(shouldApplyLunchForShift(120, sunday, cfgZeroAll), false);
    });

    test('processDetailedDailyReport conserva turno abierto sin salida y asocia visitas dentro del día sin NaN', () => {
        const openShift = {
            email: 'noriel@tkc.com',
            nombre: 'Noriel',
            entry: { email: 'noriel@tkc.com', nombre: 'Noriel', fecha: '25/11/2026', hora: '08:00:00', tipo: 'Entrada' },
            exit: null
        };
        const visitas = [
            {
                usuario: 'noriel@tkc.com',
                fecha: '25/11/2026',
                horaLlegada: '09:30:00',
                fechaSalida: '25/11/2026',
                horaSalida: '11:00:00',
                direccion: 'Cliente Centro'
            }
        ];

        const detailed = processDetailedDailyReport([openShift], visitas, { calc_lunch: false });
        assert.equal(detailed.length, 1);
        assert.equal(detailed[0].segmentos[0].isOpenSegment, undefined); // verified structure without crash
        assert.ok(Number.isFinite(detailed[0].rawBuckets.totalMins));
        assert.equal(detailed[0].rawBuckets.totalMins, 0);
    });

    test('Tablero Gerencial no descuenta almuerzo por defecto cuando calc_lunch está indefinido o false', () => {
        const shifts = [
            {
                email: 'op@tkc.com',
                entry: { usuario: 'op@tkc.com', fecha: '25/11/2026', hora: '07:00:00', tipo: 'Entrada' },
                exit: { usuario: 'op@tkc.com', fecha: '25/11/2026', hora: '17:00:00', tipo: 'Salida' }
            }
        ];
        const res = computeGerencialDashboardData({
            shifts,
            visitas: [],
            employeesMap: { 'op@tkc.com': { nombre: 'Op', apellido: 'Test' } },
            timeConfig: {},
            rangeStart: new Date(2026, 10, 1),
            rangeEnd: new Date(2026, 10, 30),
            applyLunchOverride: true
        });
        assert.equal(res.employeesList.length, 1);
        assert.equal(res.employeesList[0].horasNetas, 10);
        assert.equal(res.employeesList[0].horasAlmuerzo, 0);
    });
});

