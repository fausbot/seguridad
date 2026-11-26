import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { COLOMBIA_TZ, getColombiaDateTime, updateClockCalibration, getExactDate } from '../../src/utils/timezone.js';

const ROOT_DIR = process.cwd();

describe('Bot Empleado 01 - Configuración, modelos biométricos y zona horaria', () => {
    test('Todos los modelos biométricos de face-api existen y no están vacíos en public/models/', () => {
        const requiredModels = [
            'tiny_face_detector_model-weights_manifest.json',
            'tiny_face_detector_model.bin',
            'face_landmark_68_model-weights_manifest.json',
            'face_landmark_68_model.bin',
            'face_recognition_model-weights_manifest.json',
            'face_recognition_model.bin'
        ];

        for (const fileName of requiredModels) {
            const fullPath = path.join(ROOT_DIR, 'public', 'models', fileName);
            assert.equal(fs.existsSync(fullPath), true, `Falta modelo biométrico: ${fileName}`);
            const stat = fs.statSync(fullPath);
            assert.ok(stat.size > 100, `El modelo ${fileName} parece corrupto o vacío (${stat.size} bytes)`);
        }
    });

    test('vite.config.js precachea modelos biométricos offline, excluye NTP y usa modo prompt sin auto-recarga', () => {
        const viteConfigText = fs.readFileSync(path.join(ROOT_DIR, 'vite.config.js'), 'utf8');
        const pwaUpdateText = fs.readFileSync(path.join(ROOT_DIR, 'src', 'utils', 'pwaUpdate.js'), 'utf8');
        assert.match(viteConfigText, /models\/\*\*\/\*\.\{json,bin\}/);
        assert.equal(viteConfigText.includes('worldtimeapi'), true, 'vite.config.js debe excluir worldtimeapi de caché');
        assert.match(viteConfigText, /handler:\s*['"]NetworkOnly['"]/);
        assert.match(viteConfigText, /registerType:\s*['"]prompt['"]/);
        assert.equal(/\bskipWaiting\s*:\s*true/.test(viteConfigText), false, 'No debe forzar skipWaiting: true en background');
        assert.match(viteConfigText, /\bclientsClaim\s*:\s*true/, 'Debe reclamar la pestaña inicial para garantizar caché offline desde el 1er ingreso');
        assert.match(pwaUpdateText, /\bonNeedRefresh\s*\(/);
        assert.equal(/\bonNeedUpdate\s*\(/.test(pwaUpdateText), false, 'pwaUpdate.js no debe usar callback inexistente onNeedUpdate');
    });

    test('Plantilla .env o archivo .env define las llaves críticas de Firebase', () => {
        const envPath = path.join(ROOT_DIR, '.env');
        const templatePath = path.join(ROOT_DIR, 'TEMPLATE.env');
        const targetPath = fs.existsSync(envPath) ? envPath : templatePath;
        assert.equal(fs.existsSync(targetPath), true, 'Debe existir .env o TEMPLATE.env');
        const raw = fs.readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, '');
        const definedKeys = new Set(
            raw.split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => line && !line.startsWith('#') && line.includes('='))
                .map((line) => line.split('=')[0].trim())
        );
        for (const key of ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_STORAGE_BUCKET']) {
            assert.equal(definedKeys.has(key), true, `Falta variable requerida: ${key}`);
        }
    });

    test('timezone.js fuerza America/Bogota y sanitiza medianoche 24:xx:xx de Safari/iOS', () => {
        assert.equal(COLOMBIA_TZ, 'America/Bogota');
        const midnightUtcBogota = new Date(Date.UTC(2026, 10, 26, 5, 0, 5)); // 00:00:05 en Bogotá
        const { fecha, hora } = getColombiaDateTime(midnightUtcBogota);
        assert.equal(fecha, '26/11/2026');
        assert.equal(hora.startsWith('00:00:'), true, `Hora inválida en medianoche: ${hora}`);
    });

    test('getExactDate detecta suspensión del celular (Deep Sleep) cuando performance.now queda congelado vs reloj real', () => {
        const origDateNow = Date.now;
        const origPerf = globalThis.performance;
        const t0 = Date.UTC(2026, 11, 31, 12, 0, 0); // 07:00 AM Bogotá del 31/12/2026
        let mockWall = t0;
        let mockPerf = 1000;

        Date.now = () => mockWall;
        Object.defineProperty(globalThis, 'performance', {
            configurable: true,
            value: { now: () => mockPerf }
        });

        try {
            // Calibración inicial sincronizada con red a las 07:00 AM
            updateClockCalibration(new Date(t0));

            // Celular suspendido 6 horas: reloj real avanza 6h (13:00 PM), performance.now solo 10s
            mockWall = t0 + 6 * 3600 * 1000;
            mockPerf = 1000 + 10000;
            const captureAfterSleep = new Date(mockWall);
            const exact = getExactDate(captureAfterSleep, null);

            assert.equal(exact.getTime(), captureAfterSleep.getTime(), 'No debe retroceder a 07:00:10 cuando el teléfono estuvo suspendido 6 horas');
        } finally {
            Date.now = origDateNow;
            Object.defineProperty(globalThis, 'performance', {
                configurable: true,
                value: origPerf
            });
        }
    });

    test('getExactDate preserva fetchedAtDeviceMs para que esperar GPS/Nominatim (15s) no atrase la hora', () => {
        const origDateNow = Date.now;
        const origPerf = globalThis.performance;
        const tServer = Date.UTC(2026, 10, 26, 14, 0, 0); // 09:00:00 AM Bogotá
        let mockWall = tServer;
        let mockPerf = 5000;

        Date.now = () => mockWall;
        Object.defineProperty(globalThis, 'performance', {
            configurable: true,
            value: { now: () => mockPerf }
        });

        try {
            const captureInstant = new Date(tServer);
            const networkDate = new Date(tServer);
            networkDate.isNetworkTime = true;
            networkDate.fetchedAtDeviceMs = tServer; // Medido en el instante real NTP (t=0s)

            // Simular espera de 15s por GPS/Nominatim antes de llamar getExactDate
            mockWall = tServer + 15000;
            mockPerf = 5000 + 15000;

            const exact = getExactDate(captureInstant, networkDate);
            assert.equal(exact.getTime(), captureInstant.getTime(), 'Esperar 15s por GPS no debe restar 15s a la hora oficial');
        } finally {
            Date.now = origDateNow;
            Object.defineProperty(globalThis, 'performance', {
                configurable: true,
                value: origPerf
            });
        }
    });
});
