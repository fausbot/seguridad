import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { getMillisFromDateTime, getTodayColombiaISO } from '../../src/utils/timezone.js';
import {
    normalizeEmailKey,
    normalizeDateKey,
    formatDateNoPad,
    parseStoragePhotoFileName
} from '../../src/utils/storagePathHelpers.js';
import {
    toFirestoreRestValue,
    buildFirestoreCommitWrite
} from '../../src/utils/firestoreRestHelpers.js';

describe('Bot Katherin 04 - Fechas UTC-5, Storage normalizado y Firestore REST', () => {
    test('getMillisFromDateTime fija Colombia UTC-5 sin depender de la zona horaria del navegador', () => {
        // 25/11/2026 23:59:59 UTC-5 == 26/11/2026 04:59:59 UTC
        const msEnd = getMillisFromDateTime('25/11/2026', '23:59:59');
        assert.equal(msEnd, Date.UTC(2026, 10, 26, 4, 59, 59));

        // 12:30:15 p. m. vs 12:30:15 a. m. en formato 12h español
        assert.equal(
            getMillisFromDateTime('25/11/2026', '12:30:15 p. m.'),
            Date.UTC(2026, 10, 25, 17, 30, 15)
        );
        assert.equal(
            getMillisFromDateTime('25/11/2026', '12:30:15 a. m.'),
            Date.UTC(2026, 10, 25, 5, 30, 15)
        );

        // getTodayColombiaISO respeta America/Bogota aunque en UTC ya sea el día siguiente
        const lateNightBogota = new Date(Date.UTC(2026, 10, 26, 4, 30, 0)); // 23:30 del 25/11 en Bogotá
        assert.equal(getTodayColombiaISO(lateNightBogota), '2026-11-25');
    });

    test('Normalización de correos con guion bajo y fechas días 1-9 evita duplicados en reconciliación', () => {
        assert.equal(normalizeEmailKey('Ana_Maria@tkc.com'), 'ana-maria-tkc-com');
        assert.equal(normalizeEmailKey('ana.maria@tkc.com'), 'ana-maria-tkc-com');

        assert.equal(normalizeDateKey('5/11/2026'), '2026-11-05');
        assert.equal(normalizeDateKey('05/11/2026'), '2026-11-05');
        assert.equal(normalizeDateKey('2026-11-5'), '2026-11-05');
        assert.equal(formatDateNoPad('05-11-2026'), '5/11/2026');

        const parsed = parseStoragePhotoFileName('Visita_ana_maria_tkc-com_5-11-2026_07-49-10.jpg');
        assert.ok(parsed);
        assert.equal(parsed.prefix, 'Visita');
        assert.equal(parsed.emailKey, 'ana-maria-tkc-com');
        assert.equal(parsed.fecha, '5/11/2026');
        assert.equal(parsed.dateKey, '2026-11-05');
        assert.equal(parsed.hora, '07:49:10');
        assert.equal(parsed.deterministicDocId, 'ana_maria-tkc-com_5-11-2026_07-49-10');
        assert.equal(parsed.docIdNormalized, 'ana-maria-tkc-com_5-11-2026_07-49-10');
    });

    test('buildFirestoreCommitWrite serializa serverTimestamp a REQUEST_TIME y deleteField en updateMask', () => {
        const fakeServerTs = { _methodName: 'serverTimestamp' };
        const fakeDelete = { _methodName: 'deleteField' };

        const write = buildFirestoreCommitWrite({
            collectionName: 'registros',
            docId: 'doc_test_1',
            merge: true,
            data: {
                email: 'stiwar@tkc.com',
                lat: 4.65,
                intentos: 2,
                manual: false,
                timestamp: fakeServerTs,
                campoViejo: fakeDelete
            }
        }, 'mi-proyecto-test');

        assert.equal(write.update.name, 'projects/mi-proyecto-test/databases/(default)/documents/registros/doc_test_1');
        assert.deepEqual(write.update.fields.email, { stringValue: 'stiwar@tkc.com' });
        assert.deepEqual(write.update.fields.lat, { doubleValue: 4.65 });
        assert.deepEqual(write.update.fields.intentos, { integerValue: '2' });
        assert.deepEqual(write.update.fields.manual, { booleanValue: false });
        assert.equal(write.update.fields.timestamp, undefined, 'serverTimestamp raíz debe ir en updateTransforms');
        assert.equal(write.update.fields.campoViejo, undefined, 'deleteField no debe ir en fields');
        assert.deepEqual(write.updateMask.fieldPaths, ['email', 'lat', 'intentos', 'manual', 'campoViejo']);
        assert.deepEqual(write.updateTransforms, [
            { fieldPath: 'timestamp', setToServerValue: 'REQUEST_TIME' }
        ]);
        assert.deepEqual(toFirestoreRestValue(null), { nullValue: null });
    });
});

