import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    VAULT_SCHEMA_VERSION,
    DELTA_OVERLAP_MS,
    EXPORT_SAFETY_LOOKBACK_MS,
    FULL_SYNC_TTL_MS,
    extractSentinelState,
    computeSafeDeltaFromMs,
    mergeRecentEdits,
    resolvePendingEditIds,
    shouldTriggerFullVaultResync
} from '../../src/utils/vaultSyncHelpers.js';
import { evaluateManualAttendanceConflict } from '../../src/utils/manualEntryValidation.js';

describe('Bot Katherin 05 - Paridad Multi-PC de Bóveda, Lápiz y Relojes Desfasados', () => {
    test('computeSafeDeltaFromMs protege el traslape incluso justo tras Full Sync o con reloj local adelantado 2h', () => {
        const serverRealNow = Date.UTC(2026, 10, 26, 15, 0, 0);
        const skewedLocalNow = serverRealNow + 2 * 60 * 60 * 1000; // PC de nómina adelantado 2h

        // 1) Justo después de un Full Sync (lastDeltaSyncMs == lastFullSyncMs), NO debe anular los 15m de overlap
        const fromJustAfterFull = computeSafeDeltaFromMs({
            lastFullSyncMs: serverRealNow,
            lastDeltaSyncMs: serverRealNow,
            nowMs: serverRealNow,
            serverNowMs: serverRealNow
        });
        assert.equal(fromJustAfterFull, serverRealNow - DELTA_OVERLAP_MS);

        // 2) Reloj del PC adelantado 2 horas: debe recortarse contra serverNowMs para no consultar al futuro
        const fromSkewedPc = computeSafeDeltaFromMs({
            lastFullSyncMs: skewedLocalNow,
            lastDeltaSyncMs: skewedLocalNow,
            nowMs: skewedLocalNow,
            serverNowMs: serverRealNow
        });
        assert.equal(fromSkewedPc, serverRealNow - DELTA_OVERLAP_MS);

        // 3) En exportación forzada (minLookbackMs = 60m), garantiza red de seguridad sobre updatedAt incluso si el cursor está recién avanzado
        const fromExportSafety = computeSafeDeltaFromMs({
            lastFullSyncMs: serverRealNow - 10 * 60 * 1000,
            lastDeltaSyncMs: serverRealNow,
            nowMs: skewedLocalNow,
            serverNowMs: serverRealNow,
            minLookbackMs: EXPORT_SAFETY_LOOKBACK_MS
        });
        assert.equal(fromExportSafety, serverRealNow - EXPORT_SAFETY_LOOKBACK_MS);
    });

    test('resolvePendingEditIds detecta exactamente los IDs editados en otro PC sin re-descargar todo', () => {
        const recentEdits = [
            { col: 'attendance', id: 'att_1', tk: 't1' },
            { col: 'visitas', id: 'vis_1', tk: 't2' },
            { col: 'attendance', id: 'att_2', tk: 't3' },
            { col: 'attendance', id: 'att_3', tk: 't4' }
        ];

        // PC de Kate (origen): ya tiene t4 -> cero lecturas pendientes
        assert.deepEqual(
            resolvePendingEditIds({
                collectionName: 'attendance',
                localEditToken: 't4',
                remoteEditToken: 't4',
                recentEdits
            }),
            { ids: [], deletedIds: [], needsFullResync: false }
        );

        // Segundo PC quedó en t1: descarga únicamente att_2 y att_3 para attendance, vis_1 para visitas
        assert.deepEqual(
            resolvePendingEditIds({
                collectionName: 'attendance',
                localEditToken: 't1',
                remoteEditToken: 't4',
                recentEdits
            }),
            { ids: ['att_2', 'att_3'], deletedIds: [], needsFullResync: false }
        );
        assert.deepEqual(
            resolvePendingEditIds({
                collectionName: 'visitas',
                localEditToken: 't1',
                remoteEditToken: 't4',
                recentEdits
            }),
            { ids: ['vis_1'], deletedIds: [], needsFullResync: false }
        );

        // Si el segundo PC estuvo apagado durante >= 80 mutaciones (cola rotada), dispara full resync seguro
        const rotated = Array.from({ length: 80 }, (_, idx) => ({
            col: 'attendance',
            id: `doc_${idx}`,
            tk: `tk_${idx}`
        }));
        assert.deepEqual(
            resolvePendingEditIds({
                collectionName: 'attendance',
                localEditToken: 'tk_muy_viejo',
                remoteEditToken: 'tk_79',
                recentEdits: rotated,
                maxItems: 80
            }),
            { ids: [], deletedIds: [], needsFullResync: true }
        );
    });

    test('resolvePendingEditIds propaga borrado individual con caneca O(1) sin redescargar 60 días y respeta última operación', () => {
        // Caso 1: comentario en reg1 seguido de borrado puntual con caneca en reg2
        let edits = mergeRecentEdits([], [
            { col: 'attendance', id: 'reg_comment', tk: 'tk1' },
            { col: 'attendance', id: 'reg_trash', tk: 'tk2', op: 'del' }
        ]);
        assert.deepEqual(
            resolvePendingEditIds({
                collectionName: 'attendance',
                localEditToken: 'tk0',
                remoteEditToken: 'tk2',
                recentEdits: edits
            }),
            { ids: ['reg_comment'], deletedIds: ['reg_trash'], needsFullResync: false }
        );

        // Caso 2: primero se edita comentario en mismo ID y luego se borra con la caneca -> debe terminar solo en deletedIds
        edits = mergeRecentEdits(edits, [
            { col: 'attendance', id: 'reg_comment', tk: 'tk3', op: 'del' }
        ]);
        assert.deepEqual(
            resolvePendingEditIds({
                collectionName: 'attendance',
                localEditToken: 'tk0',
                remoteEditToken: 'tk3',
                recentEdits: edits
            }),
            { ids: [], deletedIds: ['reg_trash', 'reg_comment'], needsFullResync: false }
        );

        // Caso 3: se borró un ID y luego se volvió a adicionar manualmente -> debe terminar solo en ids
        edits = mergeRecentEdits(edits, [
            { col: 'attendance', id: 'reg_trash', tk: 'tk4' }
        ]);
        assert.deepEqual(
            resolvePendingEditIds({
                collectionName: 'attendance',
                localEditToken: 'tk0',
                remoteEditToken: 'tk4',
                recentEdits: edits
            }),
            { ids: ['reg_trash'], deletedIds: ['reg_comment'], needsFullResync: false }
        );
    });

    test('mergeRecentEdits deduplica por colección+ID, conserva orden cronológico y acota a maxItems', () => {
        const merged = mergeRecentEdits(
            [
                { col: 'attendance', id: 'a1', tk: 't1' },
                { col: 'visitas', id: 'a1', tk: 't2' }
            ],
            [
                { col: 'attendance', id: 'a2', tk: 't3' },
                { col: 'attendance', id: 'a1', tk: 't4' }
            ],
            3
        );
        assert.deepEqual(merged, [
            { col: 'visitas', id: 'a1', tk: 't2' },
            { col: 'attendance', id: 'a2', tk: 't3' },
            { col: 'attendance', id: 'a1', tk: 't4' }
        ]);
    });

    test('shouldTriggerFullVaultResync migra automáticamente bóvedas previas a VAULT_SCHEMA_VERSION', () => {
        const now = Date.UTC(2026, 10, 26, 15, 30, 0);
        // Bóveda heredada sin schemaVersion (versión del domingo): fuerza una única reconstrucción limpia
        assert.equal(
            shouldTriggerFullVaultResync({
                meta: { lastFullSyncMs: now - 1000, lastSentinelToken: 'del1' },
                mapSize: 500,
                nowMs: now,
                remoteDeleteToken: 'del1'
            }),
            true
        );

        // Bóveda ya en VAULT_SCHEMA_VERSION dentro de TTL y sin borrados: no re-descarga los 60 días
        assert.equal(
            shouldTriggerFullVaultResync({
                meta: { schemaVersion: VAULT_SCHEMA_VERSION, lastFullSyncMs: now - 1000, lastSentinelToken: 'del1' },
                mapSize: 500,
                nowMs: now,
                remoteDeleteToken: 'del1'
            }),
            false
        );

        // Pasados 15 días: sí re-descarga
        assert.equal(
            shouldTriggerFullVaultResync({
                meta: { schemaVersion: VAULT_SCHEMA_VERSION, lastFullSyncMs: now - FULL_SYNC_TTL_MS, lastSentinelToken: 'del1' },
                mapSize: 500,
                nowMs: now,
                remoteDeleteToken: 'del1'
            }),
            true
        );
    });

    test('extractSentinelState es compatible con settings/employeeFields legado y completo', () => {
        const legacy = { _vSyncToken: 'del_old', _vSyncMs: 1700000000000 };
        assert.deepEqual(extractSentinelState(legacy), {
            deleteToken: 'del_old',
            editToken: '',
            empToken: '',
            recentEdits: [],
            serverAtMs: 0
        });

        const full = {
            _vSyncToken: 'del_1',
            _vEditToken: 'edit_2',
            _vEmpToken: 'emp_3',
            _vEditAt: { seconds: 1795700000, nanoseconds: 0 },
            _vRecentEdits: [
                { col: 'attendance', id: 'doc1', tk: 'edit_2' },
                { col: '', id: 'invalido', tk: 'x' }
            ]
        };
        assert.deepEqual(extractSentinelState(full), {
            deleteToken: 'del_1',
            editToken: 'edit_2',
            empToken: 'emp_3',
            recentEdits: [{ col: 'attendance', id: 'doc1', tk: 'edit_2' }],
            serverAtMs: 1795700000 * 1000
        });
    });

    test('evaluateManualAttendanceConflict no alerta turno adicional si Salida cierra una Entrada abierta tras Salida nocturna previa', () => {
        // Escenario real: Salida 08:00:00 (fin de turno nocturno) + Entrada 16:00:00 -> registrar Salida 16:05:00
        const logs = [
            { id: '1', tipo: 'Salida', hora: '08:00:00', localidad: 'Cll 73' },
            { id: '2', tipo: 'Entrada', hora: '16:00:00', localidad: 'Cll 73' }
        ];
        const res = evaluateManualAttendanceConflict({ existingLogs: logs, newType: 'Salida', newTimeStr: '16:05:00' });
        assert.equal(res.action, 'allow');

        // Incluso si la Salida de las 08:00 fue manual, NO debe pedir reemplazarla ni emitir alerta falsa
        const manualLogs = [
            { id: '1', tipo: 'Salida', hora: '08:00:00', localidad: 'ENTRADA MANUAL DE DATOS' },
            { id: '2', tipo: 'Entrada', hora: '16:00:00', localidad: 'Cll 73' }
        ];
        assert.equal(
            evaluateManualAttendanceConflict({ existingLogs: manualLogs, newType: 'Salida', newTimeStr: '16:05:00' }).action,
            'allow'
        );

        // Si NO existe ninguna Entrada abierta antes de las 16:05, sí debe advertir Salida duplicada
        const onlyExit = [{ id: '1', tipo: 'Salida', hora: '08:00:00', localidad: 'Cll 73' }];
        assert.equal(
            evaluateManualAttendanceConflict({ existingLogs: onlyExit, newType: 'Salida', newTimeStr: '16:05:00' }).action,
            'additional_shift'
        );

        // Turno ya cerrado 08:00->12:00 + nueva Entrada 14:00 -> sí crea turno adicional
        const closedMorning = [
            { id: '1', tipo: 'Entrada', hora: '08:00:00', localidad: 'Oficina' },
            { id: '2', tipo: 'Salida', hora: '12:00:00', localidad: 'Oficina' }
        ];
        assert.equal(
            evaluateManualAttendanceConflict({ existingLogs: closedMorning, newType: 'Entrada', newTimeStr: '14:00:00' }).action,
            'additional_shift'
        );

        // Turno ya cerrado 08:00->17:00 + Salida intermedia 12:00 -> sí detecta solapamiento
        const closedFull = [
            { id: '1', tipo: 'Entrada', hora: '08:00:00', localidad: 'Oficina' },
            { id: '2', tipo: 'Salida', hora: '17:00:00', localidad: 'Oficina' }
        ];
        assert.equal(
            evaluateManualAttendanceConflict({ existingLogs: closedFull, newType: 'Salida', newTimeStr: '12:00:00' }).action,
            'overlap'
        );
    });
});

