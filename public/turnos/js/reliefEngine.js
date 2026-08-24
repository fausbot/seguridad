// reliefEngine.js — Motor Especializado de Comodines, Anclajes y Desplazamientos
import { NOVELTIES_CATALOG, SHIFT_TYPES } from './data.js';
import {
    guardsState,
    contractsState,
    masterSchedule,
    reliefContractMap,
    reliefFixedGuardMap,
    guardReliefMap,
    contractReliefMap,
    reliefConflictMap,
    saveAppState
} from './stateManager.js';

/**
 * Determina si el descanso 'X' de un vigilante fijo está cubierto.
 */
export function isFixedGuardRestCovered(guard, dateStr) {
    if (!guard || guard.type !== 'FIJO') return true;

    const contract = contractsState.find(c => c.id === guard.contractId);
    let postPattern = contract ? (contract.defaultRotationPattern || '2D-2N-2X') : '2D-2N-2X';
    if (guard.postId && contract && contract.posts) {
        const foundP = contract.posts.find(p => typeof p === 'object' ? p.id === guard.postId : p === guard.postId);
        if (foundP && typeof foundP === 'object') postPattern = foundP.rotationPattern || postPattern;
    }

    // 1. Verificar si algún relievista/comodín tiene turno de reemplazo asignado este dateStr para este vigilante
    for (const relGuard of guardsState) {
        const sch = masterSchedule[relGuard.id] || {};
        const shift = sch[dateStr];
        if (['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(shift)) {
            const fixedTargetId = reliefFixedGuardMap[`${relGuard.id}_${dateStr}`];
            const contractTargetId = reliefContractMap[`${relGuard.id}_${dateStr}`];

            if (fixedTargetId === guard.id) return true;
            if (!fixedTargetId && contractTargetId === guard.contractId) return true;
        }
    }

    // 2. Esquemas SOLO_DIA o SOLO_NOCHE (1 solo fijo por puesto): su descanso requiere comodín obligatoriamente
    if (postPattern.startsWith('SOLO_')) {
        return false;
    }

    // 3. En 4D-4N-2X (4x4x2 con 2 fijos por puesto 24h): cada descanso requiere comodín obligatoriamente para cubrir el turno faltante
    if (postPattern === '4D-4N-2X') {
        return false;
    }

    // 4. En 2D-2N-2X (3 fijos por puesto 24h): el puesto está cubierto si los otros fijos del puesto cubren D y N
    if (postPattern === '2D-2N-2X') {
        const samePostFixed = guardsState.filter(g => g.contractId === guard.contractId && g.type === 'FIJO' && g.id !== guard.id && (g.postId === guard.postId || !guard.postId));
        const activeShifts = samePostFixed.map(g => masterSchedule[g.id] ? masterSchedule[g.id][dateStr] : 'X');
        const hasDay = activeShifts.includes('D');
        const hasNight = activeShifts.includes('N');
        if (hasDay && hasNight) return true;
        return false;
    }

    return false;
}

export function getGuardPostId(guard) {
    if (!guard) return '';
    if (typeof guard.postId === 'object' && guard.postId !== null) return guard.postId.id || guard.postId.name || '';
    if (typeof guard.postId === 'string') return guard.postId;
    return '';
}

export function getMissingReliefShiftForGuardRest(fixedGuard, dateStr) {
    if (!fixedGuard || !fixedGuard.contractId || fixedGuard.contractId === 'RELIEVISTA') return 'D-REL';

    const fixedGuardPostId = getGuardPostId(fixedGuard);
    const sameContractFixedGuards = guardsState.filter(g => g.id !== fixedGuard.id && g.type === 'FIJO' && g.contractId === fixedGuard.contractId);

    let samePostGuards = sameContractFixedGuards.filter(g => {
        const gPostId = getGuardPostId(g);
        return (!gPostId || !fixedGuardPostId || gPostId === fixedGuardPostId);
    });

    if (samePostGuards.length === 0) {
        samePostGuards = sameContractFixedGuards;
    }

    if (samePostGuards.length > 0) {
        let hasDayWorking = false;
        let hasNightWorking = false;

        samePostGuards.forEach(otherGuard => {
            const shift = masterSchedule[otherGuard.id] ? masterSchedule[otherGuard.id][dateStr] : null;
            if (shift === 'D') hasDayWorking = true;
            if (shift === 'N') hasNightWorking = true;
        });

        if (hasDayWorking && !hasNightWorking) return 'N-REL';
        if (hasNightWorking && !hasDayWorking) return 'D-REL';
    }

    if (fixedGuard.rotationPattern === 'SOLO_NOCHE_12H') return 'N-REL';
    return 'D-REL';
}

/**
 * Ancla el comodín a los descansos del vigilante titular y traslada los turnos automáticamente ante desplazamientos.
 */
export function syncReliefShiftsForGuard(fixedGuardId) {
    const fixedGuard = guardsState.find(g => g.id === fixedGuardId);
    if (!fixedGuard) return;

    const fixedSchedule = masterSchedule[fixedGuardId] || {};

    // 1. Limpiar turnos anteriores de CUALQUIER comodín vinculados a este titular donde el titular ahora trabaja
    guardsState.forEach(g => {
        if (g.type === 'RELIEVISTA' && masterSchedule[g.id]) {
            const sch = masterSchedule[g.id];
            Object.keys(sch).forEach(dateStr => {
                if (reliefFixedGuardMap[`${g.id}_${dateStr}`] === fixedGuardId) {
                    if (fixedSchedule[dateStr] !== 'X' && !NOVELTIES_CATALOG[fixedSchedule[dateStr]]) {
                        delete reliefFixedGuardMap[`${g.id}_${dateStr}`];
                        delete reliefContractMap[`${g.id}_${dateStr}`];
                        delete reliefConflictMap[`${fixedGuardId}_${dateStr}`];
                        sch[dateStr] = 'X';
                    }
                }
            });
        }
    });

    // 2. Solo sincronizar descansos recurrentes SI existe un relievista recurrente explícito en guardReliefMap o contractReliefMap
    const subGuardId = guardReliefMap[fixedGuardId] || contractReliefMap[fixedGuard.contractId];
    if (!subGuardId) {
        saveAppState();
        return;
    }

    const subGuard = guardsState.find(g => g.id === subGuardId);
    if (!subGuard) {
        saveAppState();
        return;
    }

    masterSchedule[subGuardId] = masterSchedule[subGuardId] || {};
    const subSchedule = masterSchedule[subGuardId];

    // 3. Asignar los turnos de relevo en todas las fechas donde el titular tiene descanso 'X'
    Object.keys(fixedSchedule).forEach(dateStr => {
        if (fixedSchedule[dateStr] === 'X') {
            // Si este descanso ya está cubierto por OTRO comodín asignado específicamente, NO volver a cubrirlo ni duplicar turno
            const coveredByOtherSub = guardsState.some(g => {
                if (g.type === 'RELIEVISTA' && g.id !== subGuardId && masterSchedule[g.id]) {
                    const shift = masterSchedule[g.id][dateStr];
                    const isRelief = ['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(shift);
                    return isRelief && (
                        reliefFixedGuardMap[`${g.id}_${dateStr}`] === fixedGuardId ||
                        (!reliefFixedGuardMap[`${g.id}_${dateStr}`] && reliefContractMap[`${g.id}_${dateStr}`] === fixedGuard.contractId)
                    );
                }
                return false;
            });

            if (coveredByOtherSub) {
                return; // Respetar la asignación puntual existente
            }

            const currentSubShift = subSchedule[dateStr] || 'X';
            const reliefShiftCode = getMissingReliefShiftForGuardRest(fixedGuard, dateStr);
            const isAlreadyForThisGuard = (reliefFixedGuardMap[`${subGuardId}_${dateStr}`] === fixedGuardId);

            if (currentSubShift === 'X' || isAlreadyForThisGuard) {
                subSchedule[dateStr] = reliefShiftCode;
                reliefFixedGuardMap[`${subGuardId}_${dateStr}`] = fixedGuardId;
                reliefContractMap[`${subGuardId}_${dateStr}`] = fixedGuard.contractId;
                delete reliefConflictMap[`${fixedGuardId}_${dateStr}`];
            } else if (!isAlreadyForThisGuard) {
                reliefConflictMap[`${fixedGuardId}_${dateStr}`] = {
                    dateStr,
                    fixedGuardId,
                    subGuardId,
                    contractId: fixedGuard.contractId,
                    message: `⚠️ Conflicto el ${dateStr}: ${subGuard.name} ya está asignado a otro puesto.`
                };
            }
        }
    });

    saveAppState();
}

export function shiftGuardScheduleForward(guardId, startDateStr) {
    if (!masterSchedule[guardId]) return;

    const schedule = masterSchedule[guardId];
    const allDates = Object.keys(schedule).sort();
    const startIndex = allDates.indexOf(startDateStr);
    if (startIndex === -1) return;

    const futureDates = allDates.slice(startIndex);
    const snapshot = {};
    futureDates.forEach(d => {
        snapshot[d] = schedule[d];
    });

    for (let i = 0; i < futureDates.length - 1; i++) {
        const currentDate = futureDates[i];
        const nextDate = futureDates[i + 1];
        schedule[nextDate] = snapshot[currentDate];
    }

    syncReliefShiftsForGuard(guardId);
}

export function recalculateGuardRotationFromDate(guard, fromDateStr) {
    if (!guard) return;
    masterSchedule[guard.id] = masterSchedule[guard.id] || {};
    const schedule = masterSchedule[guard.id];

    let pattern = guard.rotationPattern || 'SOLO_DIA_12H';
    let sequence = ['D', 'D', 'D', 'D', 'D', 'X', 'X'];

    if (pattern === 'SOLO_NOCHE_12H' || pattern === 'FIJO_NOCHE_6X1') {
        sequence = ['N', 'N', 'N', 'N', 'N', 'X', 'X'];
    } else if (pattern === '2D-2N-2X') {
        sequence = ['D', 'D', 'N', 'N', 'X', 'X'];
    } else if (pattern === '4D-4N-2X') {
        sequence = ['D', 'D', 'D', 'D', 'N', 'N', 'N', 'N', 'X', 'X'];
    }

    const seqLen = sequence.length;
    const fromDateObj = new Date(fromDateStr + 'T00:00:00');
    const y = fromDateObj.getFullYear();
    let curr = new Date(fromDateObj);
    let idx = 0;

    while (curr.getFullYear() === y) {
        const yStr = curr.getFullYear();
        const mStr = String(curr.getMonth() + 1).padStart(2, '0');
        const dStr = String(curr.getDate()).padStart(2, '0');
        const dKey = `${yStr}-${mStr}-${dStr}`;

        schedule[dKey] = sequence[idx % seqLen];
        idx++;
        curr.setDate(curr.getDate() + 1);
    }

    syncReliefShiftsForGuard(guard.id);
}

export function applyShiftChange(guardId, dateStr, newShift, applyDisplacement = false, callbacks = {}) {
    const guard = guardsState.find(g => g.id === guardId);
    const isReliefOption = ['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(newShift);

    if (isReliefOption && guard && guard.type === 'FIJO') {
        masterSchedule[guardId] = masterSchedule[guardId] || {};
        masterSchedule[guardId][dateStr] = 'X';

        if (newShift.startsWith('IN-') || applyDisplacement) {
            const dateObj = new Date(dateStr + 'T00:00:00');
            const restartDateObj = new Date(dateObj);
            restartDateObj.setDate(restartDateObj.getDate() + 1);
            const restartDateStr = `${restartDateObj.getFullYear()}-${String(restartDateObj.getMonth() + 1).padStart(2, '0')}-${String(restartDateObj.getDate()).padStart(2, '0')}`;

            recalculateGuardRotationFromDate(guard, restartDateStr);
        } else {
            syncReliefShiftsForGuard(guardId);
        }

        saveAppState();
        if (typeof callbacks.closeModal === 'function') callbacks.closeModal();

        const reliefCode = (newShift.includes('N')) ? 'N-REL' : 'D-REL';
        if (typeof callbacks.openSubstituteFinderModal === 'function') {
            callbacks.openSubstituteFinderModal(guardId, dateStr, reliefCode);
        }
        return;
    }

    masterSchedule[guardId] = masterSchedule[guardId] || {};
    masterSchedule[guardId][dateStr] = newShift;

    if (guard && guard.type === 'FIJO') {
        syncReliefShiftsForGuard(guardId);
    }

    saveAppState();
    if (typeof callbacks.closeModal === 'function') callbacks.closeModal();

    if (NOVELTIES_CATALOG[newShift]) {
        if (typeof callbacks.openSubstituteFinderModal === 'function') {
            callbacks.openSubstituteFinderModal(guardId, dateStr, newShift);
        }
    } else {
        if (typeof callbacks.refreshAllViews === 'function') {
            callbacks.refreshAllViews();
        }
    }
}
