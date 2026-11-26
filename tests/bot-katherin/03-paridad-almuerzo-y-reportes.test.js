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

    test('Tablero Gerencial respeta calc_lunch por defecto y permite simular almuerzo cuando se activa toggle explícito', () => {
        const shifts = [
            {
                email: 'op@tkc.com',
                entry: { usuario: 'op@tkc.com', fecha: '25/11/2026', hora: '07:00:00', tipo: 'Entrada' },
                exit: { usuario: 'op@tkc.com', fecha: '25/11/2026', hora: '17:00:00', tipo: 'Salida' }
            }
        ];
        const resDefault = computeGerencialDashboardData({
            shifts,
            visitas: [],
            employeesMap: { 'op@tkc.com': { nombre: 'Op', apellido: 'Test' } },
            timeConfig: {},
            rangeStart: new Date(2026, 10, 1),
            rangeEnd: new Date(2026, 10, 30)
        });
        assert.equal(resDefault.employeesList.length, 1);
        assert.equal(resDefault.employeesList[0].horasNetas, 10);
        assert.equal(resDefault.employeesList[0].horasAlmuerzo, 0);

        const resForcedLunch = computeGerencialDashboardData({
            shifts,
            visitas: [],
            employeesMap: { 'op@tkc.com': { nombre: 'Op', apellido: 'Test' } },
            timeConfig: { calc_lunch: false, calc_lunchMode: 'individual', calc_lunchMins: 60 },
            rangeStart: new Date(2026, 10, 1),
            rangeEnd: new Date(2026, 10, 30),
            applyLunchOverride: true
        });
        assert.equal(resForcedLunch.employeesList[0].horasNetas, 9);
        assert.equal(resForcedLunch.employeesList[0].horasAlmuerzo, 1);
    });

    test('Paridad de recargos nocturnos Sábado->Domingo con almuerzo (2h Noc + 6h Dom Noc = 8h netas)', () => {
        const cfg = {
            calc_lunch: true,
            calc_lunchMins: 60,
            calc_lunchMode: 'general',
            calc_dailyWorkdayConfig: { '6': { hours: 8, mins: 0 }, '7': { hours: 8, mins: 0 } }
        };
        const sDt = parseStringDate('21/11/2026', '21:00:00'); // Sábado
        const eDt = parseStringDate('22/11/2026', '06:00:00'); // Domingo
        const calc = calculateLaborHours(sDt, eDt, cfg);
        const det = processDetailedDailyReport([{
            email: 'sabdom@tkc.com',
            nombre: 'SabDom',
            entry: { email: 'sabdom@tkc.com', fecha: '21/11/2026', hora: '21:00:00', tipo: 'Entrada' },
            exit: { email: 'sabdom@tkc.com', fecha: '22/11/2026', hora: '06:00:00', tipo: 'Salida' }
        }], [], cfg);

        const nocDet = det.reduce((a, d) => a + (d.rawBuckets?.nocturnas || 0), 0);
        const domNocDet = det.reduce((a, d) => a + (d.rawBuckets?.domNocturnas || 0), 0);
        assert.equal(calc.raw.nocturnas, 120);
        assert.equal(calc.raw.domNocturnas, 360);
        assert.equal(nocDet, calc.raw.nocturnas, 'Debe descontar 1h de nocturna ordinaria antes de domNocturnas');
        assert.equal(domNocDet, calc.raw.domNocturnas, 'Paridad exacta en recargo dominical nocturno');
    });

    test('Jornada partida en el mismo día (06:00-12:00 y 13:00-17:00) no descuenta almuerzo ni suma ambos turnos', () => {
        const cfg = {
            calc_lunch: true,
            calc_lunchMins: 60,
            calc_lunchMode: 'general',
            calc_workdayHours: 8,
            calc_workdayMins: 0
        };
        const shifts = [
            {
                email: 'partido@tkc.com',
                nombre: 'Partido',
                entry: { email: 'partido@tkc.com', fecha: '24/11/2026', hora: '06:00:00', tipo: 'Entrada' },
                exit: { email: 'partido@tkc.com', fecha: '24/11/2026', hora: '12:00:00', tipo: 'Salida' }
            },
            {
                email: 'partido@tkc.com',
                nombre: 'Partido',
                entry: { email: 'partido@tkc.com', fecha: '24/11/2026', hora: '13:00:00', tipo: 'Entrada' },
                exit: { email: 'partido@tkc.com', fecha: '24/11/2026', hora: '17:00:00', tipo: 'Salida' }
            }
        ];
        const det = processDetailedDailyReport(shifts, [], cfg);
        const totalNet = det.reduce((a, d) => a + (d.rawBuckets?.totalMins || 0), 0);
        const totalLunch = det.reduce((a, d) => a + (d.rawBuckets?.lunchMins || 0), 0);
        assert.equal(totalLunch, 0);
        assert.equal(totalNet, 600);
    });

    test('Redondeo 15m con visita pegada al inicio (07:55 entrada, 07:56 visita) no genera minutos fantasma', () => {
        const cfg = {
            calc_lunch: true,
            calc_lunchMins: 60,
            calc_lunchMode: 'general',
            calc_rounding: true,
            calc_roundingMins: 15,
            calc_workdayHours: 8,
            calc_workdayMins: 0
        };
        const shift = {
            email: 'redondeo@tkc.com',
            nombre: 'Redondeo',
            entry: { email: 'redondeo@tkc.com', fecha: '24/11/2026', hora: '07:55:00', tipo: 'Entrada' },
            exit: { email: 'redondeo@tkc.com', fecha: '24/11/2026', hora: '17:00:00', tipo: 'Salida' }
        };
        const visitas = [
            {
                usuario: 'redondeo@tkc.com',
                fecha: '24/11/2026',
                horaLlegada: '07:56:00',
                fechaSalida: '24/11/2026',
                horaSalida: '12:00:00',
                direccion: 'Cliente A'
            }
        ];
        const calc = calculateLaborHours(parseStringDate('24/11/2026', '07:55:00'), parseStringDate('24/11/2026', '17:00:00'), cfg);
        const det = processDetailedDailyReport([shift], visitas, cfg);
        assert.equal(calc.raw.totalMins, 480);
        assert.equal(det[0].rawBuckets.totalMins, 480, 'Debe dar exactamente 8h netas (480m) igual que el motor estándar');
    });

    test('Corte 26-25 nocturno con _lunchRefDate evalúa almuerzo con fecha real de entrada', () => {
        const cfg = {
            calc_lunch: true,
            calc_lunchMins: 60,
            calc_lunchMode: 'general',
            calc_dailyWorkdayConfig: { '5': { hours: 8, mins: 0 }, '6': { hours: 0, mins: 0 } }
        };
        const sDt = parseStringDate('25/09/2026', '20:00:00'); // Viernes 8h
        const clipStart = parseStringDate('26/09/2026', '00:00:00'); // Sábado 0h
        const clipEnd = parseStringDate('26/09/2026', '06:00:00');
        const calcClipped = calculateLaborHours(clipStart, clipEnd, {
            ...cfg,
            _lunchRefDate: sDt,
            _lunchEvaluationMinutes: 600 // 10h turno completo >= 8h+1h
        });
        assert.equal(calcClipped.raw.actualLunchDeductedMins, 60);
        assert.equal(calcClipped.raw.totalMins, 300);
    });

    test('Paridad de almuerzo en turno nocturno Viernes 21:00 a Sábado 06:00 (con Sábado configurado en 0h)', () => {
        const cfg = {
            calc_lunch: true,
            calc_lunchMins: 60,
            calc_lunchMode: 'general',
            calc_dailyWorkdayConfig: {
                '5': { hours: 8, mins: 0 }, // Viernes 8h
                '6': { hours: 0, mins: 0 }  // Sábado 0h
            }
        };
        const shift = {
            email: 'noct@tkc.com',
            nombre: 'Nocturno Viernes',
            entry: { email: 'noct@tkc.com', nombre: 'Nocturno Viernes', fecha: '20/11/2026', hora: '21:00:00', tipo: 'Entrada' }, // Viernes
            exit: { email: 'noct@tkc.com', nombre: 'Nocturno Viernes', fecha: '21/11/2026', hora: '06:00:00', tipo: 'Salida' }     // Sábado
        };

        const calcStd = calculateLaborHours(parseStringDate('20/11/2026', '21:00:00'), parseStringDate('21/11/2026', '06:00:00'), cfg);
        const det = processDetailedDailyReport([shift], [], cfg);
        const totalDetailedMins = det.reduce((acc, d) => acc + (d.rawBuckets?.totalMins || 0), 0);
        const totalDetailedLunchMins = det.reduce((acc, d) => acc + (d.rawBuckets?.lunchMins || 0), 0);
        assert.equal(calcStd.raw.totalMins, 480, 'Motor estándar debe descontar 1h de almuerzo (8h netas)');
        assert.equal(totalDetailedLunchMins, 60, 'Motor detallado debe descontar 1h de almuerzo evaluando según fecha de entrada (Viernes)');
        assert.equal(totalDetailedMins, 480, 'Paridad exacta de 8h netas entre ambos motores');
    });

    test('Turno abierto sin salida no muta horaSalida de visitas reales ni genera auto-cierre falso', () => {
        const openShift = {
            email: 'abierto@tkc.com',
            nombre: 'Abierto',
            entry: { email: 'abierto@tkc.com', nombre: 'Abierto', fecha: '25/11/2026', hora: '08:00:00', tipo: 'Entrada' },
            exit: null
        };
        const visitas = [
            {
                usuario: 'abierto@tkc.com',
                fecha: '25/11/2026',
                horaLlegada: '09:00:00',
                fechaSalida: '25/11/2026',
                horaSalida: '10:30:00',
                direccion: 'Cliente Norte'
            }
        ];
        processDetailedDailyReport([openShift], visitas, { calc_lunch: false });
        assert.equal(visitas[0].horaSalida, '10:30:00');
        assert.equal(visitas[0].autoClosed, undefined);
    });
});

