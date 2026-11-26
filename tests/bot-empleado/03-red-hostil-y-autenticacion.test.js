import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    saveOfflineCredentials,
    verifyOfflineCredentials,
    clearOfflineCredentials
} from '../../src/services/offlineAuth.js';
import { buildFirestoreCommitWrite } from '../../src/utils/firestoreRestHelpers.js';
import { parseStoragePhotoFileName } from '../../src/utils/storagePathHelpers.js';
import { safeLocalSet, cacheEmployeePhoto } from '../../src/utils/safeStorage.js';

function installMemoryLocalStorage() {
    const store = new Map();
    globalThis.localStorage = {
        get length() {
            return store.size;
        },
        key(i) {
            return Array.from(store.keys())[i] ?? null;
        },
        getItem(k) {
            return store.has(k) ? store.get(k) : null;
        },
        setItem(k, v) {
            store.set(String(k), String(v));
        },
        removeItem(k) {
            store.delete(k);
        },
        clear() {
            store.clear();
        }
    };
}

describe('Bot Empleado 03 - Autenticación PBKDF2 offline, fallback REST y fusión manual', () => {
    test('offlineAuth verifica clave válida con PBKDF2, rechaza clave mala y nunca guarda texto plano', async () => {
        installMemoryLocalStorage();

        await saveOfflineCredentials('Operario.Campo@TKC.com ', 'ClaveSecreta2026!', 'Carlos Campo');

        const rawVault = globalThis.localStorage.getItem('_x_cf_s');
        assert.ok(rawVault, 'Debe almacenar hash PBKDF2 bajo _x_cf_s');
        assert.equal(rawVault.includes('ClaveSecreta2026!'), false, 'La contraseña jamás debe guardarse en texto plano');

        const okRes = await verifyOfflineCredentials('operario.campo@tkc.com', 'ClaveSecreta2026!');
        assert.deepEqual(okRes, {
            ok: true,
            email: 'operario.campo@tkc.com',
            displayName: 'Carlos Campo'
        });

        const badRes = await verifyOfflineCredentials('operario.campo@tkc.com', 'OtraClave');
        assert.deepEqual(badRes, { ok: false });

        const unknownRes = await verifyOfflineCredentials('nadie@tkc.com', 'ClaveSecreta2026!');
        assert.equal(unknownRes, null);

        await clearOfflineCredentials('operario.campo@tkc.com');
        assert.equal(await verifyOfflineCredentials('operario.campo@tkc.com', 'ClaveSecreta2026!'), null);
    });

    test('Fallback REST construye batch de Salida + Auto-cierre de visita preservando campos manuales rescatados', () => {
        const fakeServerTs = { _methodName: 'serverTimestamp' };

        const exitWrite = buildFirestoreCommitWrite({
            collectionName: 'attendance',
            docId: 'operario-tkc-com_25-11-2026_18-00-00',
            merge: true,
            data: {
                usuario: 'operario@tkc.com',
                tipo: 'Salida',
                fecha: '25/11/2026',
                hora: '18:00:00',
                applyLunch: true,
                comentarioAdmin: 'Aprobado coordinacion',
                observacionManual: 'Turnos ajustados',
                fotoURL: 'https://firebasestorage.googleapis.com/v0/b/test/o/foto.jpg?alt=media',
                sincronizadoAt: fakeServerTs,
                updatedAt: fakeServerTs
            }
        }, 'controlface-test');

        const visitCloseWrite = buildFirestoreCommitWrite({
            collectionName: 'visitas',
            docId: 'operario-tkc-com_25-11-2026_17-59-00',
            merge: true,
            data: {
                usuario: 'operario@tkc.com',
                tipo: 'Salida Cliente',
                fecha: '25/11/2026',
                hora: '17:59:00',
                isAutoExit: true,
                timestamp: fakeServerTs
            }
        }, 'controlface-test');

        assert.deepEqual(exitWrite.update.fields.comentarioAdmin, { stringValue: 'Aprobado coordinacion' });
        assert.deepEqual(exitWrite.update.fields.applyLunch, { booleanValue: true });
        assert.equal(exitWrite.updateTransforms.length, 2);
        assert.deepEqual(visitCloseWrite.update.fields.isAutoExit, { booleanValue: true });
        assert.deepEqual(visitCloseWrite.updateTransforms, [{ fieldPath: 'timestamp', setToServerValue: 'REQUEST_TIME' }]);
    });

    test('Reconciliación Storage normaliza fotos de celular subidas con día sin cero inicial y guiones bajos', () => {
        const parsed = parseStoragePhotoFileName('Entrada_carlos_perez_tkc-com_3-11-2026_07-05-09.jpg');
        assert.ok(parsed);
        assert.equal(parsed.prefix, 'Entrada');
        assert.equal(parsed.fecha, '3/11/2026');
        assert.equal(parsed.dateKey, '2026-11-03');
        assert.equal(parsed.emailKey, 'carlos-perez-tkc-com');
        assert.equal(parsed.hora, '07:05:09');
    });

    test('safeLocalSet y cacheEmployeePhoto soportan QuotaExceededError sin lanzar excepción ni duplicar registros', () => {
        const store = new Map();
        store.set('employee_photo_otro@tkc.com', 'data:image/jpeg;base64,' + 'X'.repeat(500));
        let failOnce = true;

        globalThis.localStorage = {
            get length() { return store.size; },
            key(i) { return Array.from(store.keys())[i] ?? null; },
            getItem(k) { return store.has(k) ? store.get(k) : null; },
            setItem(k, v) {
                if (failOnce && k.startsWith('lastAttendance')) {
                    failOnce = false;
                    const err = new Error('QuotaExceededError');
                    err.name = 'QuotaExceededError';
                    throw err;
                }
                store.set(String(k), String(v));
            },
            removeItem(k) { store.delete(k); },
            clear() { store.clear(); }
        };

        // Purga caché prescindible y logra persistir sin lanzar excepción
        const savedOk = safeLocalSet('lastAttendanceType_op@tkc.com', 'Entrada');
        assert.equal(savedOk, true);
        assert.equal(store.get('lastAttendanceType_op@tkc.com'), 'Entrada');
        assert.equal(store.has('employee_photo_otro@tkc.com'), false);

        // No guarda Base64 gigantes > 120KB, pero sí URLs HTTPS
        const hugeBase64 = 'data:image/jpeg;base64,' + 'A'.repeat(130000);
        assert.equal(cacheEmployeePhoto('op@tkc.com', hugeBase64), false);
        assert.equal(cacheEmployeePhoto('op@tkc.com', 'https://example.com/foto.jpg'), true);
        assert.equal(store.get('employee_photo_op@tkc.com'), 'https://example.com/foto.jpg');
    });
});

