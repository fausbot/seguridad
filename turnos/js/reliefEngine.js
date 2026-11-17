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
    pushUndoSnapshot,
    saveAppState
} from './stateManager.js';

export function getNextDateStr(dateStr, daysToAdd = 1) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + daysToAdd);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function getSamePostGuards(guard) {
    if (!guard || !guard.contractId || guard.contractId === 'RELIEVISTA') return [];
    const targetPostId = getGuardPostId(guard);
    const sameContract = guardsState.filter(g => g.id !== guard.id && g.type === 'FIJO' && g.contractId === guard.contractId);
    const samePost = sameContract.filter(g => {
        const pId = getGuardPostId(g);
        return (!pId || !targetPostId || pId === targetPostId);
    });
    return samePost.length > 0 ? samePost : sameContract;
}

/**
 * Determina si el descanso 'X' o 'X-DOB' de un vigilante fijo está cubierto.
 */
export function isFixedGuardRestCovered(guard, dateStr) {
    if (!guard || guard.type !== 'FIJO') return true;

    const contract = contractsState.find(c => c.id === guard.contractId);
    let postPattern = guard.rotationPattern || (contract ? (contract.defaultRotationPattern || '2D-2N-2X') : '2D-2N-2X');
    if (guard.postId && contract && contract.posts) {
        const foundP = contract.posts.find(p => typeof p === 'object' ? p.id === guard.postId : p === guard.postId);
        if (foundP && typeof foundP === 'object') postPattern = foundP.rotationPattern || postPattern;
    }

    // 1. Si algún relievista/comodín tiene turno de reemplazo asignado directamente para este vigilante
    for (const relGuard of guardsState) {
        if (relGuard.type === 'RELIEVISTA') {
            const sch = masterSchedule[relGuard.id] || {};
            const shift = sch[dateStr];
            if (['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(shift)) {
                const fixedTargetId = reliefFixedGuardMap[`${relGuard.id}_${dateStr}`];
                if (fixedTargetId === guard.id) return true;
            }
        }
    }

    // 2. Esquemas SOLO_DIA o SOLO_NOCHE (1 solo fijo por puesto): su descanso requiere comodín obligatoriamente
    if (postPattern.startsWith('SOLO_')) {
        return false;
    }

    // 3. Evaluar cobertura total del puesto 24/7 (Fijos trabajando + Comodines cubriendo novedades de compañeros)
    const samePostFixed = getSamePostGuards(guard);
    const samePostFixedIds = new Set(samePostFixed.map(g => g.id));
    samePostFixedIds.add(guard.id);

    let hasDay = false;
    let hasNight = false;

    // A) Revisar turnos de fijos del puesto
    samePostFixed.forEach(g => {
        const s = masterSchedule[g.id]?.[dateStr] || 'X';
        if (s === 'D') hasDay = true;
        if (s === 'N') hasNight = true;
        if (s === 'D24' || s === 'N24') {
            hasDay = true;
            hasNight = true;
        }
    });

    // B) Revisar comodines asignados a relevar a CUALQUIER compañero de este puesto en esta fecha
    guardsState.forEach(relGuard => {
        if (relGuard.type === 'RELIEVISTA') {
            const sch = masterSchedule[relGuard.id] || {};
            const shift = sch[dateStr];
            if (['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(shift)) {
                const fixedTargetId = reliefFixedGuardMap[`${relGuard.id}_${dateStr}`];
                const contractTargetId = reliefContractMap[`${relGuard.id}_${dateStr}`];

                if (fixedTargetId && samePostFixedIds.has(fixedTargetId)) {
                    if (shift === 'D-REL' || shift === 'IN-D-REL') hasDay = true;
                    if (shift === 'N-REL' || shift === 'IN-N-REL') hasNight = true;
                } else if (!fixedTargetId && contractTargetId === guard.contractId) {
                    if (shift === 'D-REL' || shift === 'IN-D-REL') hasDay = true;
                    if (shift === 'N-REL' || shift === 'IN-N-REL') hasNight = true;
                }
            }
        }
    });

    if (hasDay && hasNight) {
        return true;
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

export function analyzeDoubleShiftContext(guardId, dateStr, doubleCode = 'D24') {
    const doublingGuard = guardsState.find(g => g.id === guardId);
    if (!doublingGuard) return null;

    const samePostGuards = getSamePostGuards(doublingGuard);
    const nextDateStr = getNextDateStr(dateStr, 1);

    // Determinar qué turno tenía el vigilante que se dobla el día siguiente (donde ahora deberá descansar X-DOB)
    const rawNextShift = masterSchedule[doublingGuard.id]?.[nextDateStr] || 'D';
    const originalNextShift = (rawNextShift === 'N' || rawNextShift === 'N-REL') ? 'N' : 'D';

    // Identificar al compañero que NO llegó en dateStr:
    // Si es D24 (estaba en Día y dobla la Noche), el que no llegó es el compañero que tenía Noche ('N' o novedad) hoy.
    // Si es N24 (estaba en Noche y dobla el Día), el que no llegó es el compañero que tenía Día ('D' o novedad).
    const missingShiftExpected = (doubleCode === 'D24') ? 'N' : 'D';

    let absentGuard = samePostGuards.find(g => {
        const s = masterSchedule[g.id]?.[dateStr];
        return s === missingShiftExpected || Boolean(NOVELTIES_CATALOG[s]);
    });
    if (!absentGuard && samePostGuards.length > 0) {
        absentGuard = samePostGuards[0];
    }

    // Identificar al compañero de relevo que entrará a reemplazar al vigilante doblado el día siguiente (nextDateStr)
    // Priorizar al compañero del puesto que estaba descansando ('X') hoy o que no es el ausente
    let reliefPartner = samePostGuards.find(g => g.id !== (absentGuard ? absentGuard.id : '') && (masterSchedule[g.id]?.[dateStr] === 'X' || masterSchedule[g.id]?.[nextDateStr] === 'X'));
    if (!reliefPartner) {
        reliefPartner = samePostGuards.find(g => g.id !== (absentGuard ? absentGuard.id : '')) || absentGuard || null;
    }

    return {
        doublingGuard,
        samePostGuards,
        absentGuard,
        reliefPartner,
        nextDateStr,
        originalNextShift,
        missingShiftExpected
    };
}

/**
 * Ejecuta el Doblaje de Turno (24 Horas: D24 o N24), asigna la novedad al compañero que no llegó,
 * otorga descanso post-doblaje (X-DOB) al vigilante que trabajó 24h y lo reemplaza con el compañero
 * seleccionado actualizando toda la rotación futura del puesto para mantener cobertura 24/7.
 */
export function executeDoubleShiftChain({
    doublingGuardId,
    dateStr,
    doubleCode = 'D24',
    absentGuardId = 'NONE',
    absentNoveltyCode = 'FAL',
    reliefGuardId = null,
    updateAllFutureShifts = true,
    callbacks = {}
}) {
    const doublingGuard = guardsState.find(g => g.id === doublingGuardId);
    if (!doublingGuard) return null;

    pushUndoSnapshot(`Doblaje 24h (${doubleCode}) de ${doublingGuard.name} el ${dateStr}`);

    const nextDateStr = getNextDateStr(dateStr, 1);
    const samePostGuards = getSamePostGuards(doublingGuard);
    const rawNextShift = masterSchedule[doublingGuard.id]?.[nextDateStr] || 'D';
    const shiftToReplaceOnNextDay = (rawNextShift === 'N' || rawNextShift === 'N-REL') ? 'N' : 'D';

    // 1. Marcar el turno de 24 horas (D24 o N24) en el vigilante que se dobla
    masterSchedule[doublingGuard.id] = masterSchedule[doublingGuard.id] || {};
    masterSchedule[doublingGuard.id][dateStr] = doubleCode;

    // 2. Si hay un compañero que no llegó, marcar su novedad (FAL, INC, PRM, etc.) en dateStr
    let absentGuard = null;
    if (absentGuardId && absentGuardId !== 'NONE') {
        absentGuard = guardsState.find(g => g.id === absentGuardId);
        if (absentGuard) {
            masterSchedule[absentGuard.id] = masterSchedule[absentGuard.id] || {};
            masterSchedule[absentGuard.id][dateStr] = absentNoveltyCode || 'FAL';
        }
    }

    // 3. Asignar Descanso Post-Doblaje (X-DOB) al vigilante que trabajó 24h en la fecha siguiente
    masterSchedule[doublingGuard.id][nextDateStr] = 'X-DOB';

    // 4. Reemplazo a la hora en que debía entrar (nextDateStr) y actualización de todos los turnos futuros
    const reliefGuard = reliefGuardId ? guardsState.find(g => g.id === reliefGuardId) : null;

    if (reliefGuard && reliefGuard.type === 'RELIEVISTA') {
        // Si el reemplazo es un Comodín:
        masterSchedule[reliefGuard.id] = masterSchedule[reliefGuard.id] || {};
        const relCode = (shiftToReplaceOnNextDay === 'N') ? 'N-REL' : 'D-REL';
        masterSchedule[reliefGuard.id][nextDateStr] = relCode;
        reliefFixedGuardMap[`${reliefGuard.id}_${nextDateStr}`] = doublingGuard.id;
        reliefContractMap[`${reliefGuard.id}_${nextDateStr}`] = doublingGuard.contractId;
        delete reliefConflictMap[`${doublingGuard.id}_${nextDateStr}`];

        if (updateAllFutureShifts && doublingGuard.type === 'FIJO') {
            // El vigilante que se dobló descansa X-DOB en nextDateStr y retoma su ciclo después del descanso
            const afterRestDateStr = getNextDateStr(nextDateStr, 1);
            recalculateGuardRotationFromDate(doublingGuard, afterRestDateStr);
            masterSchedule[doublingGuard.id][nextDateStr] = 'X-DOB';
        }
    } else if (reliefGuard && reliefGuard.type === 'FIJO') {
        // Reemplazo con compañero del puesto y actualización en cadena de todos los turnos
        if (updateAllFutureShifts) {
            const pattern = doublingGuard.rotationPattern || '2D-2N-2X';
            const fromDateObj = new Date(nextDateStr + 'T00:00:00');
            const targetYear = fromDateObj.getFullYear();

            if (pattern === '4D-4N-2X') {
                // Ciclo de 10 días: 4D-4N-2X
                const seqDoubled = ['X-DOB', 'X', 'D', 'D', 'D', 'D', 'N', 'N', 'N', 'N'];
                const seqRelief = shiftToReplaceOnNextDay === 'N'
                    ? ['N', 'N', 'N', 'N', 'X', 'X', 'D', 'D', 'D', 'D']
                    : ['D', 'D', 'D', 'D', 'N', 'N', 'N', 'N', 'X', 'X'];

                let curr = new Date(fromDateObj);
                let idx = 0;
                while (curr.getFullYear() === targetYear) {
                    const dKey = `${curr.getFullYear()}-${String(curr.getMonth() + 1).padStart(2, '0')}-${String(curr.getDate()).padStart(2, '0')}`;
                    masterSchedule[doublingGuard.id][dKey] = idx === 0 ? 'X-DOB' : seqDoubled[idx % 10];
                    masterSchedule[reliefGuard.id] = masterSchedule[reliefGuard.id] || {};
                    masterSchedule[reliefGuard.id][dKey] = seqRelief[idx % 10];
                    idx++;
                    curr.setDate(curr.getDate() + 1);
                }
                syncReliefShiftsForGuard(doublingGuard.id);
                syncReliefShiftsForGuard(reliefGuard.id);
            } else {
                // Ciclo estándar 2D-2N-2X (3 vigilantes fijos en el puesto):
                // - doublingGuard: Descansa 2 días empezando con X-DOB -> ['X', 'X', 'D', 'D', 'N', 'N']
                // - reliefGuard: Entra al turno que debía hacer el doblado -> ['D', 'D', 'N', 'N', 'X', 'X'] (o ['N', 'N', 'X', 'X', 'D', 'D'])
                // - thirdGuard (el tercer compañero del puesto): Toma la fase complementaria para cobertura 24/7 perfecta
                const seqDoubled = ['X', 'X', 'D', 'D', 'N', 'N'];
                const seqRelief = shiftToReplaceOnNextDay === 'N'
                    ? ['N', 'N', 'X', 'X', 'D', 'D']
                    : ['D', 'D', 'N', 'N', 'X', 'X'];
                const seqThird = shiftToReplaceOnNextDay === 'N'
                    ? ['D', 'D', 'N', 'N', 'X', 'X']
                    : ['N', 'N', 'X', 'X', 'D', 'D'];

                const thirdGuards = samePostGuards.filter(g => g.id !== reliefGuard.id);

                let curr = new Date(fromDateObj);
                let idx = 0;
                while (curr.getFullYear() === targetYear) {
                    const dKey = `${curr.getFullYear()}-${String(curr.getMonth() + 1).padStart(2, '0')}-${String(curr.getDate()).padStart(2, '0')}`;
                    masterSchedule[doublingGuard.id][dKey] = idx === 0 ? 'X-DOB' : seqDoubled[idx % 6];

                    masterSchedule[reliefGuard.id] = masterSchedule[reliefGuard.id] || {};
                    masterSchedule[reliefGuard.id][dKey] = seqRelief[idx % 6];

                    thirdGuards.forEach(tg => {
                        masterSchedule[tg.id] = masterSchedule[tg.id] || {};
                        masterSchedule[tg.id][dKey] = seqThird[idx % 6];
                    });

                    idx++;
                    curr.setDate(curr.getDate() + 1);
                }

                syncReliefShiftsForGuard(doublingGuard.id);
                syncReliefShiftsForGuard(reliefGuard.id);
                thirdGuards.forEach(tg => syncReliefShiftsForGuard(tg.id));
            }
        } else {
            // Solo cubrir el día siguiente puntualmente sin rotar el resto del mes
            masterSchedule[reliefGuard.id] = masterSchedule[reliefGuard.id] || {};
            masterSchedule[reliefGuard.id][nextDateStr] = shiftToReplaceOnNextDay;
        }
    }

    saveAppState();
    if (typeof callbacks.closeModal === 'function') callbacks.closeModal();
    if (typeof callbacks.refreshAllViews === 'function') callbacks.refreshAllViews();

    return {
        doublingGuard,
        absentGuard,
        reliefGuard,
        dateStr,
        nextDateStr,
        doubleCode,
        shiftToReplaceOnNextDay
    };
}

export function applyShiftChange(guardId, dateStr, newShift, applyDisplacement = false, callbacks = {}) {
    const guard = guardsState.find(g => g.id === guardId);
    if (guard) {
        pushUndoSnapshot(`Cambio de turno (${newShift}) - ${guard.name} el ${dateStr}`);
    }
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
