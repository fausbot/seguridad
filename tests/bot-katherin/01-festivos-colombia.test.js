import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { HOLIDAYS_COLOMBIA, isSundayOrHoliday } from '../../src/utils/colombiaHolidays.js';

describe('Bot Katherin 01 - Festivos oficiales de Colombia (2025-2035)', () => {
    test('Contiene exactamente 17 festivos en 2025 y 19 fechas/año en 2026-2035 (18 en 2030 por coincidencia en 2030-07-01)', () => {
        const countByYear = (year) =>
            [...HOLIDAYS_COLOMBIA].filter((d) => d.startsWith(`${year}-`)).length;

        assert.equal(countByYear(2025), 17, '2025 debe tener 17 festivos oficiales');
        for (let y = 2026; y <= 2035; y++) {
            const expected = y === 2030 ? 18 : 19;
            assert.equal(countByYear(y), expected, `Año ${y} debe tener ${expected} fechas únicas de festivo`);
        }
        // Confirmar que en 2030 el 29/06 cae sábado y coincide con Sagrado Corazón en lunes 2030-07-01
        assert.equal(new Date(2030, 5, 29).getDay(), 6);
        assert.equal(HOLIDAYS_COLOMBIA.has('2030-07-01'), true);
    });

    test('Incluye el nuevo festivo oficial Ley 2578 del 1 de junio de 2026 (Rosario de Chiquinquirá)', () => {
        assert.equal(HOLIDAYS_COLOMBIA.has('2026-07-13'), true);
        assert.equal(HOLIDAYS_COLOMBIA.has('2027-07-12'), true);
        assert.equal(HOLIDAYS_COLOMBIA.has('2030-07-15'), true);
    });

    test('isSundayOrHoliday detecta domingos, festivos 2025-2026 y días hábiles correctamente', () => {
        // Domingo 22/11/2026
        assert.equal(isSundayOrHoliday(new Date(2026, 10, 22, 10, 0, 0)), true);
        // Lunes festivo 16/11/2026
        assert.equal(isSundayOrHoliday(new Date(2026, 10, 16, 14, 0, 0)), true);
        // Festivo 2025 (Jueves Santo 17/04/2025)
        assert.equal(isSundayOrHoliday(new Date(2025, 3, 17, 9, 0, 0)), true);
        // Lunes festivo julio 2026 (Ley 2578: 13/07/2026)
        assert.equal(isSundayOrHoliday(new Date(2026, 6, 13, 8, 0, 0)), true);
        // Miércoles hábil 25/11/2026
        assert.equal(isSundayOrHoliday(new Date(2026, 10, 25, 10, 0, 0)), false);
        // Martes hábil 24/11/2026
        assert.equal(isSundayOrHoliday(new Date(2026, 10, 24, 21, 0, 0)), false);
    });
});
