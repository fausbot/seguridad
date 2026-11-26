import 'fake-indexeddb/auto';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    initDB,
    saveOfflineRecord,
    getPendingRecords,
    deleteOfflineRecord,
    getPendingCount,
    updateOfflineRecordGPS,
    updateOfflineRecord,
    markPhase2InFlight,
    unmarkPhase2InFlight,
    isPhase2InFlight
} from '../../src/services/offlineStorage.js';

const FAKE_PHOTO_DATA_URL = 'data:image/jpeg;base64,' + 'A'.repeat(256);

async function resetOfflineStore() {
    const db = await initDB();
    const tx = db.transaction('pendingAttendance', 'readwrite');
    await tx.objectStore('pendingAttendance').clear();
    await tx.done;
}

describe('Bot Empleado 02 - Cola Offline IndexedDB, orden FIFO, cuarentena y GPS diferido', () => {
    test('Persiste Entrada, Visita y Salida con fotos offline en orden FIFO estricto', async () => {
        await resetOfflineStore();

        const id1 = await saveOfflineRecord({
            mode: 'entry',
            savePhoto: true,
            image: FAKE_PHOTO_DATA_URL,
            metadata: { usuario: 'operario@tkc.com', tipo: 'Entrada', fecha: '25/11/2026', hora: '07:00:00', latitud: 4.65, longitud: -74.08 }
        });
        const id2 = await saveOfflineRecord({
            mode: 'visita',
            savePhoto: true,
            image: FAKE_PHOTO_DATA_URL,
            metadata: { usuario: 'operario@tkc.com', tipo: 'Llegada Cliente', fecha: '25/11/2026', hora: '09:15:00', latitud: 4.66, longitud: -74.09 }
        });
        const id3 = await saveOfflineRecord({
            mode: 'exit',
            savePhoto: true,
            image: FAKE_PHOTO_DATA_URL,
            metadata: { usuario: 'operario@tkc.com', tipo: 'Salida', fecha: '25/11/2026', hora: '17:30:00', applyLunch: true, latitud: 4.65, longitud: -74.08 }
        });

        assert.equal(await getPendingCount(), 3);
        const queue = await getPendingRecords();
        assert.deepEqual(queue.map((r) => r.id), [id1, id2, id3]);
        assert.equal(queue[2].metadata.applyLunch, true);
        assert.equal(queue[0].image, FAKE_PHOTO_DATA_URL);
    });

    test('Cierre abrupto durante Fase 2 conserva la foto intacta en IndexedDB para SyncManager', async () => {
        await resetOfflineStore();

        const walId = await saveOfflineRecord({
            mode: 'entry',
            savePhoto: true,
            photoOnly: true,
            image: FAKE_PHOTO_DATA_URL,
            metadata: { usuario: 'operario@tkc.com', tipo: 'Entrada', fecha: '25/11/2026', hora: '08:00:00' }
        });

        markPhase2InFlight(walId);
        assert.equal(isPhase2InFlight(walId), true);

        // Simula caída de red o reapertura tras cerrar navegador (se limpia RAM)
        unmarkPhase2InFlight(walId);
        assert.equal(isPhase2InFlight(walId), false);

        const queueAfterReopen = await getPendingRecords();
        assert.equal(queueAfterReopen.length, 1);
        assert.equal(queueAfterReopen[0].id, walId);
        assert.equal(queueAfterReopen[0].photoOnly, true);

        await deleteOfflineRecord(walId);
        assert.equal(await getPendingCount(), 0);
    });

    test('Cuarentena tras 20 fallos desplaza el registro atascado al final sin borrarlo ni bloquear nuevos', async () => {
        await resetOfflineStore();

        const stuckId = await saveOfflineRecord({
            mode: 'entry',
            savePhoto: true,
            image: FAKE_PHOTO_DATA_URL,
            metadata: { usuario: 'operario@tkc.com', tipo: 'Entrada', fecha: '24/11/2026', hora: '07:00:00' }
        });
        await updateOfflineRecord(stuckId, { quarantined: true, syncAttempts: 20 });

        const freshId = await saveOfflineRecord({
            mode: 'exit',
            savePhoto: true,
            image: FAKE_PHOTO_DATA_URL,
            metadata: { usuario: 'operario@tkc.com', tipo: 'Salida', fecha: '25/11/2026', hora: '18:00:00' }
        });

        const queue = await getPendingRecords();
        assert.equal(queue.length, 2, 'Nunca debe eliminar registros en cuarentena');
        assert.deepEqual(queue.map((r) => r.id), [freshId, stuckId], 'Los registros nuevos deben sincronizar antes que cuarentena');
    });

    test('Recuperación diferida de GPS actualiza registro pendiente desde sótano (0,0)', async () => {
        await resetOfflineStore();

        const basementId = await saveOfflineRecord({
            mode: 'entry',
            savePhoto: true,
            image: FAKE_PHOTO_DATA_URL,
            latitude: 0,
            longitude: 0,
            metadata: { usuario: 'operario@tkc.com', tipo: 'Entrada', fecha: '25/11/2026', hora: '06:30:00', latitud: 0, longitud: 0, gpsStatus: 'sin_gps' }
        });

        await updateOfflineRecordGPS(basementId, 4.65123, -74.05432, 'recuperado_90s');
        const [updated] = await getPendingRecords();
        assert.equal(updated.latitude, 4.65123);
        assert.equal(updated.longitude, -74.05432);
        assert.equal(updated.metadata.latitud, 4.65123);
        assert.equal(updated.metadata.longitud, -74.05432);
        assert.equal(updated.metadata.gpsStatus, 'recuperado_90s');
    });

    test('initDB reutiliza conexión singleton evitando fuga de handles IndexedDB', async () => {
        const db1 = await initDB();
        const db2 = await initDB();
        assert.equal(db1, db2, 'initDB debe devolver la misma instancia singleton en memoria');
    });

    test('withDB reabre automáticamente el handle si iOS Safari lo cerró en suspensión profunda', async () => {
        await resetOfflineStore();
        const db = await initDB();
        const origCount = db.count.bind(db);
        let calls = 0;

        db.count = async (...args) => {
            calls++;
            if (calls === 1) {
                const closedErr = new Error('The database connection is closing.');
                closedErr.name = 'InvalidStateError';
                throw closedErr;
            }
            return origCount(...args);
        };

        try {
            const count = await getPendingCount();
            assert.equal(count, 0);
            assert.equal(calls, 1, 'Al detectar InvalidStateError debe abrir una conexión nueva en lugar de fallar');
        } finally {
            db.count = origCount;
        }
    });
});

