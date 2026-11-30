import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    isBiometricModelsReady,
    purgeCorruptedBiometricCaches,
    ensureBiometricModelsLoaded,
    _resetBiometricLoaderForTests
} from '../../src/utils/biometricModelLoader.js';

function createMockFaceApi({ failCount = 0 } = {}) {
    let calls = 0;
    const makeNet = () => ({
        isLoaded: false,
        async loadFromUri() {
            calls += 1;
            if (calls <= failCount) {
                throw new Error(`Corrupt shard on call ${calls}`);
            }
            this.isLoaded = true;
        }
    });
    const fake = {
        nets: {
            tinyFaceDetector: makeNet(),
            faceLandmark68Net: makeNet(),
            faceRecognitionNet: makeNet()
        },
        getCalls: () => calls
    };
    return fake;
}

function createMockCacheStorage() {
    const stores = new Map([
        ['faceapi-models-v1', new Map([['https://app.test/models/face_recognition_model.bin', 'corrupt']])],
        ['workbox-precache-v2-https://app.test/', new Map([
            ['https://app.test/models/tiny_face_detector_model.bin', 'corrupt'],
            ['https://app.test/assets/index.js', 'keep-me']
        ])],
        ['other-cache', new Map([['https://app.test/logo.jpg', 'keep-me']])]
    ]);

    return {
        stores,
        async keys() {
            return Array.from(stores.keys());
        },
        async delete(name) {
            return stores.delete(name);
        },
        async open(name) {
            const m = stores.get(name);
            return {
                async keys() {
                    return Array.from(m.keys());
                },
                async delete(req) {
                    return m.delete(req);
                }
            };
        }
    };
}

describe('Bot Empleado 05 - Carga y Auto-Reparación de Modelos Biométricos', () => {
    test('carga exitosa al 1er intento y deduplicación de llamadas concurrentes', async () => {
        _resetBiometricLoaderForTests();
        const faceapi = createMockFaceApi({ failCount: 0 });
        assert.equal(isBiometricModelsReady(faceapi), false);

        const [res1, res2] = await Promise.all([
            ensureBiometricModelsLoaded(faceapi, { delayMs: 0, warmupGpu: false }),
            ensureBiometricModelsLoaded(faceapi, { delayMs: 0, warmupGpu: false })
        ]);

        assert.deepEqual(res1, { loaded: true, repaired: false });
        assert.deepEqual(res2, { loaded: true, repaired: false });
        assert.equal(isBiometricModelsReady(faceapi), true);
        assert.equal(faceapi.getCalls(), 3); // 1 llamada por cada red, sin duplicar descargas
    });

    test('auto-repara caché biométrica corrupta estando online y conserva otros activos/cachés', async () => {
        _resetBiometricLoaderForTests();
        const faceapi = createMockFaceApi({ failCount: 1 });
        const cacheStorage = createMockCacheStorage();

        const res = await ensureBiometricModelsLoaded(faceapi, {
            isOnlineFn: () => true,
            cacheStorage,
            delayMs: 0,
            warmupGpu: false
        });

        assert.deepEqual(res, { loaded: true, repaired: true });
        assert.equal(isBiometricModelsReady(faceapi), true);
        assert.equal(cacheStorage.stores.has('faceapi-models-v1'), false);
        assert.equal(cacheStorage.stores.has('other-cache'), true);
        const workboxStore = cacheStorage.stores.get('workbox-precache-v2-https://app.test/');
        assert.equal(workboxStore.has('https://app.test/models/tiny_face_detector_model.bin'), false);
        assert.equal(workboxStore.has('https://app.test/assets/index.js'), true);
    });

    test('en modo offline real falla limpiamente SIN purgar faceapi-models-v1 ni workbox-precache', async () => {
        _resetBiometricLoaderForTests();
        const faceapi = createMockFaceApi({ failCount: 1 });
        const cacheStorage = createMockCacheStorage();

        await assert.rejects(
            ensureBiometricModelsLoaded(faceapi, {
                isOnlineFn: () => false,
                cacheStorage,
                delayMs: 0,
                warmupGpu: false
            })
        );

        assert.equal(cacheStorage.stores.has('faceapi-models-v1'), true);
        const workboxStore = cacheStorage.stores.get('workbox-precache-v2-https://app.test/');
        assert.equal(workboxStore.has('https://app.test/models/tiny_face_detector_model.bin'), true);
    });

    test('purgeCorruptedBiometricCaches limpia selectivamente solo cachés de /models/', async () => {
        const cacheStorage = createMockCacheStorage();
        const didPurge = await purgeCorruptedBiometricCaches(cacheStorage);
        assert.equal(didPurge, true);
        assert.equal(cacheStorage.stores.has('faceapi-models-v1'), false);
        assert.equal(cacheStorage.stores.get('other-cache')?.get('https://app.test/logo.jpg'), 'keep-me');
    });

    test('Dashboard.jsx y Register.jsx integran ensureBiometricModelsLoaded', () => {
        const dashSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Dashboard.jsx'), 'utf8');
        const regSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Register.jsx'), 'utf8');
        assert.ok(dashSrc.includes('ensureBiometricModelsLoaded'), 'Dashboard.jsx debe usar ensureBiometricModelsLoaded');
        assert.ok(!dashSrc.includes('Los modelos biométricos aún están cargando. Espera 1 segundo'), 'Dashboard.jsx no debe bloquear al usuario sin intentar cargar bajo demanda');
        assert.ok(regSrc.includes('ensureBiometricModelsLoaded'), 'Register.jsx debe usar ensureBiometricModelsLoaded');
    });
});

