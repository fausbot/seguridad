import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    VAULT_SCHEMA_VERSION,
    DELTA_OVERLAP_MS,
    EXPORT_SAFETY_LOOKBACK_MS,
    ADMIN_EDIT_LOOKBACK_MS,
    MAX_RECENT_EDITS,
    extractSentinelState,
    computeSafeDeltaFromMs,
    mergeRecentEdits,
    resolvePendingEditIds,
    shouldTriggerFullVaultResync
} from '../../src/utils/vaultSyncHelpers.js';
import {
    pairAttendanceShifts,
    processDetailedDailyReport,
    calculateLaborHours,
    parseStringDate
} from '../../src/utils/timeCalculator.js';

/**
 * Simulador fiel de Firestore en la nube + 2 computadores independientes (PC #1 Katherine y PC #2 Gerencia/Nómina)
 * con sus propias bóvedas locales aisladas, relojes de Windows independientes y exportación de reportes Excel.
 */
class SimulatedCloudFirestore {
    constructor(initialNowMs) {
        this.serverNowMs = initialNowMs;
        this.collections = {
            attendance: new Map(),
            visitas: new Map()
        };
        this.settings = {
            _vSyncToken: '',
            _vEditToken: '',
            _vEditAt: initialNowMs,
            _vRecentEdits: []
        };
        this.readCount = 0;
        this.tokenSeq = 0;
    }

    advanceTime(ms) {
        this.serverNowMs += ms;
    }

    nextToken(prefix = 'tk') {
        this.tokenSeq += 1;
        return `${this.serverNowMs}_${prefix}_${this.tokenSeq}`;
    }

    seedDoc(col, docData) {
        this.collections[col].set(docData.id, { ...docData });
    }

    // Mutación atómica simulando transacción de notifyVaultMutationInCloud
    commitMutation(col, id, op = 'upsert', dropFromSentinel = false) {
        if (dropFromSentinel) return '';
        const tk = this.nextToken('edit');
        const entry = op === 'del' ? { col, id, tk, op: 'del' } : { col, id, tk };
        this.settings._vRecentEdits = mergeRecentEdits(this.settings._vRecentEdits, [entry], MAX_RECENT_EDITS);
        this.settings._vEditToken = tk;
        this.settings._vEditAt = this.serverNowMs;
        return tk;
    }

    queryByFieldGte(col, field, minMs) {
        const out = [];
        for (const doc of this.collections[col].values()) {
            const val = Number(doc[field] || 0);
            if (val >= minMs) {
                out.push({ ...doc });
            }
        }
        this.readCount += out.length;
        return out;
    }

    getDocById(col, id) {
        this.readCount += 1;
        const found = this.collections[col].get(id);
        return found ? { ...found } : null;
    }

    getSettings() {
        this.readCount += 1;
        return {
            ...this.settings,
            _vRecentEdits: this.settings._vRecentEdits.map((e) => ({ ...e }))
        };
    }
}

class SimulatedDesktopPC {
    constructor(name, cloud, clockSkewMs = 0) {
        this.name = name;
        this.cloud = cloud;
        this.clockSkewMs = clockSkewMs;
        this.vault = {
            attendance: new Map(),
            visitas: new Map()
        };
        this.meta = {
            attendance: { lastFullSyncMs: 0, lastDeltaSyncMs: 0, schemaVersion: 0, lastSentinelToken: '', lastEditToken: '' },
            visitas: { lastFullSyncMs: 0, lastDeltaSyncMs: 0, schemaVersion: 0, lastSentinelToken: '', lastEditToken: '' }
        };
    }

    localNow() {
        return this.cloud.serverNowMs + this.clockSkewMs;
    }

    // Sincronización fiel al algoritmo de reportVault.js -> syncVaultCollection(col, forceFreshDelta)
    syncCollection(col, forceFreshDelta = true) {
        const localNowMs = this.localNow();
        const rawSettings = this.cloud.getSettings();
        const sentinel = extractSentinelState(rawSettings);
        // Acotar reloj adelantado usando sentinel.serverAtMs (igual que reportVault.js)
        const serverNowMs = (sentinel.serverAtMs > 0 && (localNowMs - sentinel.serverAtMs) > 20000)
            ? sentinel.serverAtMs
            : this.cloud.serverNowMs;

        const meta = this.meta[col];
        const map = this.vault[col];
        const editResolution = resolvePendingEditIds({
            collectionName: col,
            localEditToken: meta.lastEditToken || '',
            remoteEditToken: sentinel.editToken,
            recentEdits: sentinel.recentEdits
        });

        const needsFullResync = shouldTriggerFullVaultResync({
            meta,
            mapSize: map.size,
            nowMs: localNowMs,
            remoteDeleteToken: sentinel.deleteToken,
            needsEditFullResync: editResolution.needsFullResync
        });

        if (needsFullResync) {
            const allDocs = this.cloud.queryByFieldGte(col, 'timestampMs', 0);
            const freshMap = new Map();
            allDocs.forEach((d) => freshMap.set(d.id, { ...d }));
            this.vault[col] = freshMap;
            this.meta[col] = {
                schemaVersion: VAULT_SCHEMA_VERSION,
                lastFullSyncMs: serverNowMs,
                lastDeltaSyncMs: serverNowMs,
                lastSyncedCount: allDocs.length,
                lastSentinelToken: sentinel.deleteToken,
                lastEditToken: sentinel.editToken
            };
            return { mode: 'full', map: this.vault[col] };
        }

        const deltaFromMs = computeSafeDeltaFromMs({
            lastFullSyncMs: meta.lastFullSyncMs,
            lastDeltaSyncMs: meta.lastDeltaSyncMs,
            nowMs: localNowMs,
            serverNowMs,
            overlapMs: DELTA_OVERLAP_MS
        });
        const updatedFromMs = forceFreshDelta
            ? computeSafeDeltaFromMs({
                lastFullSyncMs: meta.lastFullSyncMs,
                lastDeltaSyncMs: meta.lastDeltaSyncMs,
                nowMs: localNowMs,
                serverNowMs,
                overlapMs: DELTA_OVERLAP_MS,
                minLookbackMs: EXPORT_SAFETY_LOOKBACK_MS
            })
            : deltaFromMs;
        const adminEditFromMs = forceFreshDelta
            ? computeSafeDeltaFromMs({
                lastFullSyncMs: meta.lastFullSyncMs,
                lastDeltaSyncMs: meta.lastDeltaSyncMs,
                nowMs: localNowMs,
                serverNowMs,
                overlapMs: DELTA_OVERLAP_MS,
                minLookbackMs: ADMIN_EDIT_LOOKBACK_MS
            })
            : deltaFromMs;

        const merged = new Map();
        const collect = (arr) => arr.forEach((d) => merged.set(d.id, d));
        collect(this.cloud.queryByFieldGte(col, 'timestampMs', deltaFromMs));
        collect(this.cloud.queryByFieldGte(col, 'updatedAtMs', updatedFromMs));
        if (forceFreshDelta) {
            collect(this.cloud.queryByFieldGte(col, 'adminEditedAtMs', adminEditFromMs));
        }

        const deletedIds = [...editResolution.deletedIds];
        for (const id of editResolution.ids) {
            const fetched = this.cloud.getDocById(col, id);
            if (fetched) merged.set(fetched.id, fetched);
            else deletedIds.push(id);
        }

        for (const d of merged.values()) {
            map.set(d.id, { ...d });
        }
        for (const delId of deletedIds) {
            map.delete(delId);
        }

        this.meta[col] = {
            ...meta,
            schemaVersion: VAULT_SCHEMA_VERSION,
            lastDeltaSyncMs: serverNowMs,
            lastEditToken: sentinel.editToken || meta.lastEditToken
        };
        return { mode: 'delta', map };
    }

    // Mutaciones administrativas realizadas en este PC (equivalentes a Datos.jsx / attendanceService.js)
    editTimeWithPencil(id, newHora, { isVisita = false, simulateSentinelDrop = false } = {}) {
        const now = this.cloud.serverNowMs;
        const current = this.cloud.collections.attendance.get(id);
        assert.ok(current, `Registro ${id} debe existir`);
        const updated = {
            ...current,
            hora: newHora,
            horaOriginal: current.horaOriginal || current.hora,
            isHoraEditada: true,
            updatedAtMs: now,
            adminEditedAtMs: now
        };
        this.cloud.collections.attendance.set(id, updated);
        this.vault.attendance.set(id, { ...updated });
        const tkA = this.cloud.commitMutation('attendance', id, 'upsert', simulateSentinelDrop);
        if (tkA) this.meta.attendance.lastEditToken = tkA;

        if (isVisita) {
            const curV = this.cloud.collections.visitas.get(id);
            if (curV) {
                const updV = {
                    ...curV,
                    hora: newHora,
                    horaOriginal: curV.horaOriginal || curV.hora,
                    isHoraEditada: true,
                    updatedAtMs: now,
                    adminEditedAtMs: now
                };
                this.cloud.collections.visitas.set(id, updV);
                this.vault.visitas.set(id, { ...updV });
                const tkV = this.cloud.commitMutation('visitas', id, 'upsert', simulateSentinelDrop);
                if (tkV) this.meta.visitas.lastEditToken = tkV;
            }
        }
    }

    toggleLunch(id, newVal) {
        const now = this.cloud.serverNowMs;
        const current = this.cloud.collections.attendance.get(id);
        const updated = { ...current, applyLunch: newVal, updatedAtMs: now, adminEditedAtMs: now };
        this.cloud.collections.attendance.set(id, updated);
        this.vault.attendance.set(id, { ...updated });
        const tk = this.cloud.commitMutation('attendance', id, 'upsert');
        this.meta.attendance.lastEditToken = tk;
    }

    saveComment(id, text) {
        const now = this.cloud.serverNowMs;
        const current = this.cloud.collections.attendance.get(id);
        const updated = { ...current, updatedAtMs: now, adminEditedAtMs: now };
        if (text && text.trim()) updated.comentarioAdmin = text.trim();
        else delete updated.comentarioAdmin;
        this.cloud.collections.attendance.set(id, updated);
        this.vault.attendance.set(id, { ...updated });
        const tk = this.cloud.commitMutation('attendance', id, 'upsert');
        this.meta.attendance.lastEditToken = tk;
    }

    addManualEntry(docData) {
        const now = this.cloud.serverNowMs;
        const full = { ...docData, updatedAtMs: now, adminEditedAtMs: now };
        this.cloud.collections.attendance.set(full.id, full);
        this.vault.attendance.set(full.id, { ...full });
        const tk = this.cloud.commitMutation('attendance', full.id, 'upsert');
        this.meta.attendance.lastEditToken = tk;
    }

    deleteWithTrash(id) {
        this.cloud.collections.attendance.delete(id);
        this.vault.attendance.delete(id);
        const tk = this.cloud.commitMutation('attendance', id, 'del');
        this.meta.attendance.lastEditToken = tk;
    }

    // Genera un snapshot normalizado de TODOS los reportes (En Vivo + Estándar + Detallado Jornada + Consolidado)
    exportAllReportsSnapshot(timeConfig) {
        this.syncCollection('attendance', true);
        this.syncCollection('visitas', true);

        const attLogs = Array.from(this.vault.attendance.values())
            .sort((a, b) => (parseStringDate(a.fecha, a.hora)?.getTime() || 0) - (parseStringDate(b.fecha, b.hora)?.getTime() || 0));
        const onlyShiftsLogs = attLogs.filter((l) => l.tipo === 'Entrada' || l.tipo === 'Salida');

        const byUser = {};
        onlyShiftsLogs.forEach((l) => {
            if (!byUser[l.usuario]) byUser[l.usuario] = [];
            byUser[l.usuario].push(l);
        });

        const shifts = [];
        Object.keys(byUser).sort().forEach((email) => {
            shifts.push(...pairAttendanceShifts(byUser[email], email, 20));
        });

        // 1) Reporte Estándar / Detallado Horas
        const estandarRows = shifts.map(({ entry, exit, email }) => {
            let neto = 0;
            let bruto = 0;
            if (entry && exit) {
                const sDt = parseStringDate(entry.fecha, entry.hora);
                const eDt = parseStringDate(exit.fecha, exit.hora);
                const calc = calculateLaborHours(sDt, eDt, {
                    ...timeConfig,
                    applyLunchOverride: exit.applyLunch
                });
                if (!calc.error) {
                    bruto = parseFloat((calc.raw.totalSinDescontarMins / 60).toFixed(2));
                    neto = parseFloat((calc.raw.totalMins / 60).toFixed(2));
                }
            }
            return {
                email,
                entrada: entry ? `${entry.fecha} ${entry.hora}` : '-',
                salida: exit ? `${exit.fecha} ${exit.hora}` : '-',
                bruto,
                neto,
                almuerzo: exit?.applyLunch ?? null,
                comentario1: entry?.comentarioAdmin || exit?.comentarioAdmin || '-'
            };
        });

        // 2) Reporte Detallado / Consolidado con Visitas
        const visLogs = Array.from(this.vault.visitas.values())
            .sort((a, b) => (parseStringDate(a.fecha, a.hora)?.getTime() || 0) - (parseStringDate(b.fecha, b.hora)?.getTime() || 0));
        const visitasEmparejadas = [];
        const pendingByUser = {};
        for (const v of visLogs) {
            if (v.tipo === 'Llegada Cliente') {
                pendingByUser[v.usuario] = v;
            } else if (v.tipo === 'Salida Cliente' && pendingByUser[v.usuario]) {
                const l = pendingByUser[v.usuario];
                visitasEmparejadas.push({
                    email: v.usuario,
                    usuario: v.usuario,
                    fecha: l.fecha,
                    horaLlegada: l.hora,
                    fechaSalida: v.fecha,
                    horaSalida: v.hora
                });
                delete pendingByUser[v.usuario];
            }
        }

        const detailedDaily = processDetailedDailyReport(shifts, visitasEmparejadas, timeConfig).map((d) => ({
            email: d.email,
            fecha: d.fecha,
            servicioMins: d.servicioMins,
            trasladoMins: d.trasladoMins,
            lunchMins: d.lunchMins,
            totalMins: d.buckets?.totalMins || 0
        }));

        // 3) Snapshot En Vivo (todos los registros visibles ordenados por ID)
        const enVivo = attLogs.map((l) => ({
            id: l.id,
            tipo: l.tipo,
            fecha: l.fecha,
            hora: l.hora,
            applyLunch: l.applyLunch ?? null,
            comentarioAdmin: l.comentarioAdmin || ''
        }));

        return { enVivo, estandarRows, detailedDaily };
    }
}

describe('Bot Katherin 06 - Robot Simulador de 2 Computadores (Paridad Total En Vivo + Excel)', () => {
    const TIME_CONFIG = {
        calc_lunch: true,
        calc_lunchMode: 'individual',
        calc_lunchMins: 60,
        calc_rounding: false,
        calc_nightStart: '19:00',
        calc_nightEnd: '06:00'
    };

    const seedBaseCloud = () => {
        const baseNow = Date.UTC(2026, 10, 27, 14, 0, 0);
        const cloud = new SimulatedCloudFirestore(baseNow);
        const t = (iso) => new Date(iso).getTime();

        cloud.seedDoc('attendance', {
            id: 'yamel_ent_26', usuario: 'yamel@tkc.com', tipo: 'Entrada',
            fecha: '26/11/2026', hora: '07:56:08',
            timestampMs: t('2026-11-26T12:56:08Z'), updatedAtMs: t('2026-11-26T12:56:15Z')
        });
        cloud.seedDoc('attendance', {
            id: 'yamel_vis_in_26', usuario: 'yamel@tkc.com', tipo: 'En Cliente', mode: 'visita',
            fecha: '26/11/2026', hora: '07:56:24',
            timestampMs: t('2026-11-26T12:56:24Z'), updatedAtMs: t('2026-11-26T12:56:30Z')
        });
        cloud.seedDoc('visitas', {
            id: 'yamel_vis_in_26', usuario: 'yamel@tkc.com', tipo: 'Llegada Cliente', mode: 'visita',
            fecha: '26/11/2026', hora: '07:56:24',
            timestampMs: t('2026-11-26T12:56:24Z'), updatedAtMs: t('2026-11-26T12:56:30Z')
        });
        cloud.seedDoc('attendance', {
            id: 'yamel_vis_out_26', usuario: 'yamel@tkc.com', tipo: 'En Tránsito', mode: 'visita',
            fecha: '26/11/2026', hora: '15:30:00',
            timestampMs: t('2026-11-26T20:30:00Z'), updatedAtMs: t('2026-11-26T20:30:05Z')
        });
        cloud.seedDoc('visitas', {
            id: 'yamel_vis_out_26', usuario: 'yamel@tkc.com', tipo: 'Salida Cliente', mode: 'visita',
            fecha: '26/11/2026', hora: '15:30:00',
            timestampMs: t('2026-11-26T20:30:00Z'), updatedAtMs: t('2026-11-26T20:30:05Z')
        });
        cloud.seedDoc('attendance', {
            id: 'yamel_sal_26', usuario: 'yamel@tkc.com', tipo: 'Salida',
            fecha: '26/11/2026', hora: '16:13:43',
            timestampMs: t('2026-11-26T21:13:43Z'), updatedAtMs: t('2026-11-26T21:13:50Z')
        });
        return cloud;
    };

    test('Escenario 1 y 2: PC #1 (Katherine) edita lápiz, visita, almuerzo y comentario -> PC #2 (reloj +2h adelantado) genera Excel 100% idéntico', () => {
        const cloud = seedBaseCloud();
        const pc1 = new SimulatedDesktopPC('PC1_Katherine', cloud, 0);
        const pc2 = new SimulatedDesktopPC('PC2_Gerencia', cloud, 2 * 60 * 60 * 1000); // +2h adelantado

        // Ambos PCs arrancan con bóveda sincronizada
        assert.deepEqual(pc1.exportAllReportsSnapshot(TIME_CONFIG), pc2.exportAllReportsSnapshot(TIME_CONFIG));

        // Katherine edita Entrada con lápiz (07:56:08 -> 08:00:00), Visita (07:56:24 -> 08:01:00), activa Almuerzo y deja Comentario
        cloud.advanceTime(2 * 60 * 1000);
        pc1.editTimeWithPencil('yamel_ent_26', '08:00:00');
        pc1.editTimeWithPencil('yamel_vis_in_26', '08:01:00', { isVisita: true });
        pc1.toggleLunch('yamel_sal_26', true);
        pc1.saveComment('yamel_sal_26', 'Ajuste aprobado por gerencia');

        const snapPC1 = pc1.exportAllReportsSnapshot(TIME_CONFIG);
        const snapPC2 = pc2.exportAllReportsSnapshot(TIME_CONFIG);

        // Paridad 100% bit a bit en En Vivo, Reporte Estándar y Reporte Detallado con Visitas
        assert.deepEqual(snapPC2, snapPC1);
        assert.equal(snapPC2.estandarRows[0].entrada, '26/11/2026 08:00:00');
        assert.equal(snapPC2.estandarRows[0].almuerzo, true);
        assert.equal(snapPC2.estandarRows[0].comentario1, 'Ajuste aprobado por gerencia');

        // Ahora Katherine BORRA el comentario en PC #1 -> PC #2 también debe borrarlo
        cloud.advanceTime(60 * 1000);
        pc1.saveComment('yamel_sal_26', '');
        const snapAfterClear1 = pc1.exportAllReportsSnapshot(TIME_CONFIG);
        const snapAfterClear2 = pc2.exportAllReportsSnapshot(TIME_CONFIG);
        assert.deepEqual(snapAfterClear2, snapAfterClear1);
        assert.equal(snapAfterClear2.estandarRows[0].comentario1, '-');
    });

    test('Escenario 3: Entrada manual + Caneca individual O(1) en PC #1 -> PC #2 actualiza sin redescargar 60 días', () => {
        const cloud = seedBaseCloud();
        const pc1 = new SimulatedDesktopPC('PC1_Katherine', cloud, 0);
        const pc2 = new SimulatedDesktopPC('PC2_Nomina', cloud, 0);

        pc1.exportAllReportsSnapshot(TIME_CONFIG);
        pc2.exportAllReportsSnapshot(TIME_CONFIG);

        cloud.advanceTime(60 * 1000);
        pc1.addManualEntry({
            id: 'manual_extra_27',
            usuario: 'yamel@tkc.com',
            tipo: 'Entrada',
            fecha: '27/11/2026',
            hora: '08:00:00',
            timestampMs: new Date('2026-11-27T13:00:00Z').getTime()
        });
        pc1.deleteWithTrash('yamel_sal_26');

        const syncRes = pc2.syncCollection('attendance', true);
        assert.equal(syncRes.mode, 'delta', 'Caneca individual debe sincronizar en modo delta O(1), no full resync');

        const snapPC1 = pc1.exportAllReportsSnapshot(TIME_CONFIG);
        const snapPC2 = pc2.exportAllReportsSnapshot(TIME_CONFIG);
        assert.deepEqual(snapPC2, snapPC1);
        assert.equal(snapPC2.enVivo.some((r) => r.id === 'yamel_sal_26'), false);
        assert.equal(snapPC2.enVivo.some((r) => r.id === 'manual_extra_27'), true);
    });

    test('Escenario 4 (Rescate total por adminEditedAt 15d): si _vRecentEdits se pierde y pasan 5 días, PC #2 igual saca el Excel idéntico al de PC #1', () => {
        const cloud = seedBaseCloud();
        const pc1 = new SimulatedDesktopPC('PC1_Katherine', cloud, 0);
        const pc2 = new SimulatedDesktopPC('PC2_Gerencia', cloud, 30 * 60 * 1000);

        pc1.exportAllReportsSnapshot(TIME_CONFIG);
        pc2.exportAllReportsSnapshot(TIME_CONFIG);

        // Katherine edita con el lápiz simulando fallo silencioso de _vRecentEdits (dropFromSentinel: true)
        cloud.advanceTime(5 * 60 * 1000);
        pc1.editTimeWithPencil('yamel_ent_26', '08:15:00', { simulateSentinelDrop: true });

        // Pasan 5 días (mucho más allá de los 15m/24h de updatedAt normal)
        cloud.advanceTime(5 * 24 * 60 * 60 * 1000);

        const snapPC1 = pc1.exportAllReportsSnapshot(TIME_CONFIG);
        const snapPC2 = pc2.exportAllReportsSnapshot(TIME_CONFIG);

        assert.deepEqual(snapPC2, snapPC1);
        assert.equal(snapPC2.estandarRows[0].entrada, '26/11/2026 08:15:00');
    });

    test('Escenario 5 y 6: PC #2 sin bóveda previa (bóveda fría) y ediciones concurrentes PC #1 + PC #2 convergen al 100%', () => {
        const cloud = seedBaseCloud();
        const pc1 = new SimulatedDesktopPC('PC1_Katherine', cloud, 0);
        pc1.exportAllReportsSnapshot(TIME_CONFIG);

        // Katherine edita en PC #1 antes de que PC #2 exista
        cloud.advanceTime(60 * 1000);
        pc1.editTimeWithPencil('yamel_ent_26', '08:05:00');

        // PC #2 arranca en frío (sin bóveda previa) -> descarga actualizada
        const pc2 = new SimulatedDesktopPC('PC2_Nuevo', cloud, -15 * 60 * 1000);
        assert.deepEqual(pc2.exportAllReportsSnapshot(TIME_CONFIG), pc1.exportAllReportsSnapshot(TIME_CONFIG));

        // Ediciones concurrentes: PC #1 edita comentario y PC #2 edita almuerzo casi al mismo tiempo
        cloud.advanceTime(30 * 1000);
        pc1.saveComment('yamel_ent_26', 'Llegó puntual');
        pc2.toggleLunch('yamel_sal_26', true);

        const finalPC1 = pc1.exportAllReportsSnapshot(TIME_CONFIG);
        const finalPC2 = pc2.exportAllReportsSnapshot(TIME_CONFIG);
        assert.deepEqual(finalPC1, finalPC2);
        assert.equal(finalPC1.estandarRows[0].almuerzo, true);
        assert.equal(finalPC1.estandarRows[0].comentario1, 'Llegó puntual');
    });
});

