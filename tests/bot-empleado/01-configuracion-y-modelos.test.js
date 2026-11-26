import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { COLOMBIA_TZ, getColombiaDateTime } from '../../src/utils/timezone.js';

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

    test('vite.config.js precachea modelos biométricos offline y excluye NTP de caché PWA', () => {
        const viteConfigText = fs.readFileSync(path.join(ROOT_DIR, 'vite.config.js'), 'utf8');
        assert.match(viteConfigText, /models\/\*\*\/\*\.\{json,bin\}/);
        assert.equal(viteConfigText.includes('worldtimeapi'), true, 'vite.config.js debe excluir worldtimeapi de caché');
        assert.match(viteConfigText, /handler:\s*['"]NetworkOnly['"]/);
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
});
