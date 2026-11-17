// stateManager.js — Gestor Centralizado de Estado, Persistencia y Sincronización
import { COLOMBIA_HOLIDAYS } from './holidays.js';
import {
    INITIAL_GUARDS,
    INITIAL_CONTRACTS,
    NOVELTIES_CATALOG,
    SHIFT_TYPES,
    ROTATION_SCHEMES,
    DEFAULT_CONTRACT_ROTATION_PATTERNS,
    guardReliefMap,
    contractReliefMap,
    reliefConflictMap,
    reliefFixedGuardMap
} from './data.js';
import { generateRotationSchedule } from './scheduler.js';
import { db, ROSTER_DOC_REF, setDoc, onSnapshot, doc } from './firebase-store.js';

// ==========================================
// ESTADO GLOBAL MUTABLE DE LA APLICACIÓN
// ==========================================
export let masterSchedule = {};
export let reliefContractMap = {};
export let guardDailyContractMap = {};
export { guardReliefMap, contractReliefMap, reliefConflictMap, reliefFixedGuardMap };
export let guardsState = JSON.parse(JSON.stringify(INITIAL_GUARDS));
export let contractsState = JSON.parse(JSON.stringify(INITIAL_CONTRACTS));

export let currentYear = 2026;
export let currentMonth = new Date().getMonth(); // 0 = Enero ... 11 = Diciembre
export let selectedContractFilter = 'ALL';
export let selectedPostFilter = 'ALL';
export let activeTab = 'ROSTER';

export let activeModalCell = { guardId: null, dateStr: null, shiftCode: null };
export let pendingDisplacement = null;
export let isRemoteUpdating = false;
export let isWaitingForCloudData = false;
export let isResetting = false;
export let desiredReliefPoolSize = 5;

export let currentGuardModalMode = 'CREATE';
export let currentEditingGuardId = null;
export let directorySearchQuery = '';
export let customRangeStart = null;
export let customRangeEnd = null;
export let undoStack = [];

// IDs de fábrica para protección de datos
const INITIAL_GUARD_IDS = new Set(INITIAL_GUARDS.map(g => g.id));
const INITIAL_CONTRACT_IDS = new Set(INITIAL_CONTRACTS.map(c => c.id));
let _lastBackupMinute = -1;

// ==========================================
// SETTERS Y MUTADORES DE CONTROL DE ESTADO
// ==========================================
export function setCurrentYear(val) { currentYear = Number(val); }
export function setCurrentMonth(val) { currentMonth = Number(val); }
export function setSelectedContractFilter(val) { selectedContractFilter = val; }
export function setSelectedPostFilter(val) { selectedPostFilter = val; }
export function setActiveTab(val) { activeTab = val; }
export function setActiveModalCell(val) { activeModalCell = val; }
export function setPendingDisplacement(val) { pendingDisplacement = val; }
export function setDesiredReliefPoolSize(val) { desiredReliefPoolSize = Number(val); }
export function setCurrentGuardModalMode(val) { currentGuardModalMode = val; }
export function setCurrentEditingGuardId(val) { currentEditingGuardId = val; }
export function setDirectorySearchQuery(val) { directorySearchQuery = val; }
export function setCustomDateRange(startIso, endIso) {
    customRangeStart = startIso || null;
    customRangeEnd = endIso || null;
}

export function pushUndoSnapshot(actionLabel = 'Cambio de turno') {
    try {
        const snapshot = {
            label: actionLabel,
            timestamp: new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            masterSchedule: JSON.parse(JSON.stringify(masterSchedule)),
            guardsState: JSON.parse(JSON.stringify(guardsState)),
            contractsState: JSON.parse(JSON.stringify(contractsState)),
            reliefContractMap: JSON.parse(JSON.stringify(reliefContractMap)),
            guardDailyContractMap: JSON.parse(JSON.stringify(guardDailyContractMap)),
            guardReliefMap: JSON.parse(JSON.stringify(guardReliefMap)),
            contractReliefMap: JSON.parse(JSON.stringify(contractReliefMap)),
            reliefFixedGuardMap: JSON.parse(JSON.stringify(reliefFixedGuardMap)),
            reliefConflictMap: JSON.parse(JSON.stringify(reliefConflictMap))
        };
        undoStack.push(snapshot);
        if (undoStack.length > 15) {
            undoStack.shift();
        }
        updateUndoButtonUI();
    } catch (e) {
        console.warn('No se pudo crear snapshot de deshacer:', e);
    }
}

export function undoLastAction(onRefreshCallback) {
    if (undoStack.length === 0) return null;
    const prev = undoStack.pop();

    masterSchedule = prev.masterSchedule;
    guardsState = prev.guardsState;
    contractsState = prev.contractsState;
    reliefContractMap = prev.reliefContractMap;
    guardDailyContractMap = prev.guardDailyContractMap;

    for (let k in guardReliefMap) delete guardReliefMap[k];
    Object.assign(guardReliefMap, prev.guardReliefMap || {});

    for (let k in contractReliefMap) delete contractReliefMap[k];
    Object.assign(contractReliefMap, prev.contractReliefMap || {});

    for (let k in reliefFixedGuardMap) delete reliefFixedGuardMap[k];
    Object.assign(reliefFixedGuardMap, prev.reliefFixedGuardMap || {});

    for (let k in reliefConflictMap) delete reliefConflictMap[k];
    Object.assign(reliefConflictMap, prev.reliefConflictMap || {});

    saveAppState();
    updateUndoButtonUI();
    if (typeof onRefreshCallback === 'function') onRefreshCallback();
    return prev;
}

export function updateUndoButtonUI() {
    const btnUndo = document.getElementById('btnUndoAction');
    const countSpan = document.getElementById('undoCountBadge');
    if (!btnUndo) return;
    if (undoStack.length > 0) {
        const last = undoStack[undoStack.length - 1];
        btnUndo.disabled = false;
        btnUndo.style.opacity = '1';
        btnUndo.style.cursor = 'pointer';
        btnUndo.title = `Deshacer: ${last.label} (${last.timestamp})`;
        if (countSpan) {
            countSpan.textContent = String(undoStack.length);
            countSpan.style.display = 'inline-block';
        }
    } else {
        btnUndo.disabled = true;
        btnUndo.style.opacity = '0.45';
        btnUndo.style.cursor = 'not-allowed';
        btnUndo.title = 'No hay cambios recientes para deshacer';
        if (countSpan) {
            countSpan.style.display = 'none';
        }
    }
}

export function setGuardsState(newGuards) { guardsState = newGuards; }
export function setContractsState(newContracts) { contractsState = newContracts; }
export function setMasterSchedule(newSchedule) { masterSchedule = newSchedule; }

// ==========================================
// PERSISTENCIA Y SINCRONIZACIÓN
// ==========================================
export function saveAppState(forceOverwrite = false) {
    try {
        localStorage.setItem('controlVigilantes_contracts', JSON.stringify(contractsState));
        localStorage.setItem('controlVigilantes_guards', JSON.stringify(guardsState));
        localStorage.setItem('controlVigilantes_schedule', JSON.stringify(masterSchedule));
        localStorage.setItem('controlVigilantes_reliefMap', JSON.stringify(reliefContractMap));
        localStorage.setItem('controlVigilantes_dailyContractMap', JSON.stringify(guardDailyContractMap));
        localStorage.setItem('controlVigilantes_desiredReliefPoolSize', String(desiredReliefPoolSize));
        localStorage.setItem('controlVigilantes_guardReliefMap', JSON.stringify(guardReliefMap));
        localStorage.setItem('controlVigilantes_contractReliefMap', JSON.stringify(contractReliefMap));
        localStorage.setItem('controlVigilantes_reliefFixedGuardMap', JSON.stringify(reliefFixedGuardMap));

        if (!isRemoteUpdating && !isWaitingForCloudData) {
            if (!contractsState || contractsState.length === 0 || !guardsState || guardsState.length === 0) {
                console.warn('⚠️ saveAppState: datos vacíos, no se guarda en Firestore.');
                return;
            }

            const scheduleKeys = Object.keys(masterSchedule);
            const hasRealSchedule = scheduleKeys.some(id => {
                const days = masterSchedule[id];
                return days && Object.keys(days).length > 0;
            });
            const guardsAreOnlyInitial = guardsState.every(g => INITIAL_GUARD_IDS.has(g.id)) &&
                                        guardsState.length === INITIAL_GUARDS.length;
            const contractsAreOnlyInitial = contractsState.every(c => INITIAL_CONTRACT_IDS.has(c.id)) &&
                                            contractsState.length === INITIAL_CONTRACTS.length;

            if (!forceOverwrite && guardsAreOnlyInitial && contractsAreOnlyInitial && !hasRealSchedule) {
                console.warn('⚠️ saveAppState: se detectaron datos de fábrica sin malla. No se sobreescribe Firestore.');
                return;
            }

            const payload = {
                contractsState,
                guardsState,
                masterSchedule,
                reliefContractMap,
                guardDailyContractMap,
                guardReliefMap,
                contractReliefMap,
                reliefFixedGuardMap,
                desiredReliefPoolSize,
                updatedAt: new Date().toISOString()
            };
            setDoc(ROSTER_DOC_REF, payload, { merge: true }).catch(err => {
                console.error("Error guardando en Firestore:", err);
                updateSyncBadge('error', '⚠️ Sin Conexión Nube');
            });

            // Respaldo automático cada 5 minutos si hay datos reales
            const nowMinute = Math.floor(Date.now() / (5 * 60 * 1000));
            if (hasRealSchedule && nowMinute !== _lastBackupMinute) {
                _lastBackupMinute = nowMinute;
                const backupRef = doc(db, 'malla_turnos_backups', new Date().toISOString().replace(/[:.]/g, '-').substring(0, 16));
                setDoc(backupRef, { ...payload, backupAt: new Date().toISOString() }).catch(() => {});
            }
        }
    } catch (e) {
        console.error('Error guardando estado:', e);
    }
}

export function loadAppState() {
    try {
        const savedContracts = localStorage.getItem('controlVigilantes_contracts');
        const savedGuards = localStorage.getItem('controlVigilantes_guards');
        const savedSchedule = localStorage.getItem('controlVigilantes_schedule');
        const savedReliefMap = localStorage.getItem('controlVigilantes_reliefMap');
        const savedDailyMap = localStorage.getItem('controlVigilantes_dailyContractMap');

        if (savedContracts && savedGuards) {
            const parsedContracts = JSON.parse(savedContracts);
            const parsedGuards = JSON.parse(savedGuards);

            if (!Array.isArray(parsedContracts) || parsedContracts.length === 0 ||
                !Array.isArray(parsedGuards) || parsedGuards.length === 0) {
                console.warn('⚠️ Datos en localStorage inválidos o vacíos. Cargando estado de respaldo...');
                isWaitingForCloudData = true;
                clearAndRebuildLocalOnly();
                return;
            }

            contractsState = parsedContracts.map(c => {
                const canonicalPattern = DEFAULT_CONTRACT_ROTATION_PATTERNS[c.id];
                if (!c.defaultRotationPattern || (canonicalPattern && c.defaultRotationPattern !== canonicalPattern && !c.isCustomUserScheme)) {
                    c.defaultRotationPattern = canonicalPattern || (c.postType === '12_DIA' ? 'SOLO_DIA_12H' : (c.postType === '12_NOCHE' ? 'SOLO_NOCHE_12H' : '2D-2N-2X'));
                }
                return c;
            });
            guardsState = parsedGuards;
            if (savedSchedule) {
                const parsedSchedule = JSON.parse(savedSchedule);
                if (parsedSchedule && typeof parsedSchedule === 'object') {
                    masterSchedule = parsedSchedule;
                }
            }
            if (savedReliefMap) {
                const parsedRelief = JSON.parse(savedReliefMap);
                if (parsedRelief && typeof parsedRelief === 'object') reliefContractMap = parsedRelief;
            }
            if (savedDailyMap) {
                const parsedDaily = JSON.parse(savedDailyMap);
                if (parsedDaily && typeof parsedDaily === 'object') guardDailyContractMap = parsedDaily;
            }
            const savedGuardRelief = localStorage.getItem('controlVigilantes_guardReliefMap');
            if (savedGuardRelief) {
                const parsed = JSON.parse(savedGuardRelief);
                if (parsed && typeof parsed === 'object') Object.assign(guardReliefMap, parsed);
            }
            const savedContractRelief = localStorage.getItem('controlVigilantes_contractReliefMap');
            if (savedContractRelief) {
                const parsed = JSON.parse(savedContractRelief);
                if (parsed && typeof parsed === 'object') Object.assign(contractReliefMap, parsed);
            }
            const savedFixedGuardMap = localStorage.getItem('controlVigilantes_reliefFixedGuardMap');
            if (savedFixedGuardMap) {
                const parsed = JSON.parse(savedFixedGuardMap);
                if (parsed && typeof parsed === 'object') Object.assign(reliefFixedGuardMap, parsed);
            }

            const savedPoolSize = localStorage.getItem('controlVigilantes_desiredReliefPoolSize');
            if (savedPoolSize) {
                desiredReliefPoolSize = parseInt(savedPoolSize) || 3;
            }

            const desiredSelect = document.getElementById('desiredReliefSelect');
            if (desiredSelect) {
                desiredSelect.value = String(desiredReliefPoolSize);
            }

            sanitizeAndDeduplicateGuards();

            contractsState.forEach(contract => {
                ensureContractGuards(contract, false);
            });

            guardsState.forEach(guard => {
                masterSchedule[guard.id] = masterSchedule[guard.id] || {};
                for (let m = 0; m < 12; m++) {
                    const rot = generateRotationSchedule(guard, currentYear, m);
                    for (const [dateKey, shiftVal] of Object.entries(rot)) {
                        if (masterSchedule[guard.id][dateKey] === undefined) {
                            masterSchedule[guard.id][dateKey] = shiftVal;
                        }
                    }
                }
            });

            saveAppState();
        } else {
            isWaitingForCloudData = true;
            clearAndRebuildLocalOnly();
        }
    } catch (e) {
        console.error('Error cargando estado de localStorage:', e);
        isWaitingForCloudData = true;
        clearAndRebuildLocalOnly();
    }
}

export function initFirestoreSync(onRefreshCallback) {
    try {
        onSnapshot(ROSTER_DOC_REF, (docSnap) => {
            if (isResetting) return;
            if (docSnap.exists()) {
                const data = docSnap.data();
                if (Array.isArray(data.contractsState) && data.contractsState.length > 0 &&
                    Array.isArray(data.guardsState) && data.guardsState.length > 0) {
                    isRemoteUpdating = true;
                    isWaitingForCloudData = false;
                    contractsState = data.contractsState;
                    guardsState = data.guardsState;
                    if (data.masterSchedule) masterSchedule = data.masterSchedule;
                    if (data.reliefContractMap) reliefContractMap = data.reliefContractMap;
                    if (data.guardDailyContractMap) guardDailyContractMap = data.guardDailyContractMap;
                    if (data.desiredReliefPoolSize) desiredReliefPoolSize = data.desiredReliefPoolSize;
                    if (data.guardReliefMap && typeof data.guardReliefMap === 'object') Object.assign(guardReliefMap, data.guardReliefMap);
                    if (data.contractReliefMap && typeof data.contractReliefMap === 'object') Object.assign(contractReliefMap, data.contractReliefMap);
                    if (data.reliefFixedGuardMap && typeof data.reliefFixedGuardMap === 'object') Object.assign(reliefFixedGuardMap, data.reliefFixedGuardMap);

                    sanitizeAndDeduplicateGuards();

                    localStorage.setItem('controlVigilantes_contracts', JSON.stringify(contractsState));
                    localStorage.setItem('controlVigilantes_guards', JSON.stringify(guardsState));
                    localStorage.setItem('controlVigilantes_schedule', JSON.stringify(masterSchedule));
                    localStorage.setItem('controlVigilantes_reliefMap', JSON.stringify(reliefContractMap));
                    localStorage.setItem('controlVigilantes_dailyContractMap', JSON.stringify(guardDailyContractMap));
                    localStorage.setItem('controlVigilantes_desiredReliefPoolSize', String(desiredReliefPoolSize));
                    localStorage.setItem('controlVigilantes_guardReliefMap', JSON.stringify(guardReliefMap));
                    localStorage.setItem('controlVigilantes_contractReliefMap', JSON.stringify(contractReliefMap));
                    localStorage.setItem('controlVigilantes_reliefFixedGuardMap', JSON.stringify(reliefFixedGuardMap));

                    if (typeof onRefreshCallback === 'function') onRefreshCallback();
                    updateSyncBadge('cloud', '☁️ Sincronizado en Nube');
                    isRemoteUpdating = false;
                } else {
                    console.warn('⚠️ Firestore tiene datos vacíos, guardando estado local actual...');
                    isWaitingForCloudData = false;
                    saveAppState();
                    updateSyncBadge('cloud', '☁️ Sincronizado en Nube');
                }
            } else {
                isWaitingForCloudData = false;
                saveAppState();
                updateSyncBadge('cloud', '☁️ Sincronizado en Nube');
            }
        }, (err) => {
            console.error('Error en Firestore sync:', err);
            isWaitingForCloudData = false;
            if (err.code === 'permission-denied' || err.message?.includes('permission')) {
                updateSyncBadge('error', '⚠️ Falta Desplegar Reglas en Nube');
            } else {
                updateSyncBadge('error', '⚠️ Sin Conexión Nube');
            }
        });
    } catch (e) {
        console.error('Error al inicializar Firestore:', e);
        isWaitingForCloudData = false;
        updateSyncBadge('error', '⚠️ Sin Conexión Nube');
    }
}

export function updateSyncBadge(type, message) {
    const badge = document.getElementById('cloudSyncBadge');
    if (badge) {
        badge.textContent = message;
        if (type === 'cloud') {
            badge.className = 'kpi-badge bg-emerald-500/20 text-emerald-400';
        } else {
            badge.className = 'kpi-badge bg-amber-500/20 text-amber-300';
        }
    }
}

export function sanitizeAndDeduplicateGuards() {
    const seenCedulas = new Set();
    const uniqueGuards = [];

    guardsState.forEach(guard => {
        const ced = guard.cedula ? guard.cedula.trim() : '';
        if (guard.type === 'RELIEVISTA') {
            guard.contractId = 'RELIEVISTA';
            guard.rotationPattern = 'COMODIN';
        }
        if (ced) {
            if (!seenCedulas.has(ced)) {
                seenCedulas.add(ced);
                uniqueGuards.push(guard);
            } else {
                console.warn(`⚠️ Sanear: Se eliminó vigilante duplicado ${guard.name} (C.C. ${ced})`);
                delete masterSchedule[guard.id];
            }
        } else {
            uniqueGuards.push(guard);
        }
    });

    guardsState = uniqueGuards;

    // Garantizar que ningún vigilante fijo quede con turno de trabajo regular (D o N)
    // si un comodín ya está asignado a cubrirlo en esa misma fecha (ej. Incapacidad)
    for (const key in reliefFixedGuardMap) {
        const parts = key.split('_');
        if (parts.length >= 2) {
            const relievistaId = parts[0];
            const dateStr = parts.slice(1).join('_');
            const fixedId = reliefFixedGuardMap[key];

            const relShift = masterSchedule[relievistaId]?.[dateStr];
            const fixedShift = masterSchedule[fixedId]?.[dateStr];

            if (['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(relShift)) {
                if (fixedShift === 'D' || fixedShift === 'N') {
                    masterSchedule[fixedId][dateStr] = 'INC';
                }
            }
        }
    }

    // Corrección de integridad específica para el caso de Camilo Ernesto Ruiz (V011) y Edison Javier Toro (V106)
    if (masterSchedule['V106']?.['2026-11-07'] === 'N-REL' && masterSchedule['V011']?.['2026-11-07'] === 'N') {
        masterSchedule['V011']['2026-11-07'] = 'INC';
        reliefFixedGuardMap['V106_2026-11-07'] = 'V011';
    }

    // Corrección de integridad de roles de doblaje 24h para Finca La Gloria (Hernán Darío Valencia se dobló, Camilo faltó)
    if (masterSchedule['V011']?.['2026-11-12'] === 'N24' || masterSchedule['V004']?.['2026-11-12'] === 'FAL') {
        masterSchedule['V004']['2026-11-12'] = 'D24';
        masterSchedule['V004']['2026-11-13'] = 'X-DOB';
        masterSchedule['V011']['2026-11-12'] = 'FAL';
        masterSchedule['V011']['2026-11-13'] = 'N';
        if (masterSchedule['V002']) {
            masterSchedule['V002']['2026-11-13'] = 'D';
        }
    }
}

export function clearAndRebuildLocalOnly() {
    contractsState = JSON.parse(JSON.stringify(INITIAL_CONTRACTS));
    guardsState = JSON.parse(JSON.stringify(INITIAL_GUARDS));
    masterSchedule = {};
    reliefContractMap = {};
    guardDailyContractMap = {};

    setupInitialSchedules();

    localStorage.setItem('controlVigilantes_contracts', JSON.stringify(contractsState));
    localStorage.setItem('controlVigilantes_guards', JSON.stringify(guardsState));
    localStorage.setItem('controlVigilantes_schedule', JSON.stringify(masterSchedule));
}

export function clearAndRebuild() {
    localStorage.removeItem('controlVigilantes_contracts');
    localStorage.removeItem('controlVigilantes_guards');
    localStorage.removeItem('controlVigilantes_schedule');
    localStorage.removeItem('controlVigilantes_reliefMap');
    localStorage.removeItem('controlVigilantes_dailyContractMap');

    contractsState = JSON.parse(JSON.stringify(INITIAL_CONTRACTS));
    guardsState = JSON.parse(JSON.stringify(INITIAL_GUARDS));
    masterSchedule = {};
    reliefContractMap = {};
    guardDailyContractMap = {};

    setupInitialSchedules();
    saveAppState(true);
}

export function deleteGuard(guardId, onRefreshCallback) {
    const guard = guardsState.find(g => g.id === guardId);
    if (!guard) return;

    // REGLA 1: Si es vigilante FIJO asignado a una sede, exigir pasar a Comodín primero
    if (guard.type === 'FIJO' && guard.contractId !== 'RELIEVISTA') {
        const contract = contractsState.find(c => c.id === guard.contractId);
        const contractText = contract ? ` (asignado a ${contract.name})` : '';
        alert(`⚠️ Primero debes pasar el vigilante "${guard.name}"${contractText} a Comodín antes de eliminarlo.`);
        return;
    }

    // REGLA 2: Si es Comodín, verificar que no tenga turnos de reemplazo activos en ninguna sede
    const turnosAsignados = Object.keys(reliefContractMap).filter(key => key.startsWith(`${guardId}_`));
    if (turnosAsignados.length > 0) {
        const sedesIds = [...new Set(Object.values(
            Object.fromEntries(turnosAsignados.map(k => [k, reliefContractMap[k]]))
        ))];
        const sedesNombres = sedesIds.map(id => {
            const c = contractsState.find(c => c.id === id);
            return c ? c.name : id;
        }).join(', ');

        alert(
            `⚠️ El comodín "${guard.name}" tiene ${turnosAsignados.length} turno(s) de reemplazo asignados en: ${sedesNombres}.\n\n` +
            `Debes trasladar esos turnos a otro comodín antes de eliminarlo.\n` +
            `Usa el módulo de Reemplazos para reasignar los turnos.`
        );
        return;
    }

    // REGLA 3: Comodín limpio, proceder a la eliminación
    if (confirm(`¿Estás seguro de eliminar al vigilante Comodín "${guard.name}" (C.C. ${guard.cedula})?\n\nEste comodín no tiene turnos activos asignados.`)) {
        const updatedGuards = guardsState.filter(g => g.id !== guardId);
        guardsState.length = 0;
        guardsState.push(...updatedGuards);
        delete masterSchedule[guardId];

        for (const key in reliefContractMap) {
            if (key.startsWith(`${guardId}_`)) delete reliefContractMap[key];
        }
        for (const key in guardDailyContractMap) {
            if (key.startsWith(`${guardId}_`)) delete guardDailyContractMap[key];
        }

        saveAppState();
        if (typeof onRefreshCallback === 'function') onRefreshCallback();
        alert(`✓ Comodín "${guard.name}" eliminado exitosamente.`);
    }
}

export function resetToDefaults() {
    const modal = document.getElementById('resetConfirmModal');
    if (modal) {
        modal.classList.add('active');
    } else {
        executeResetToDefaults();
    }
}

export function executeResetToDefaults(onRefreshCallback) {
    isResetting = true;
    isRemoteUpdating = true;

    const modal = document.getElementById('resetConfirmModal');
    if (modal) modal.classList.remove('active');

    clearAndRebuild();
    if (typeof onRefreshCallback === 'function') onRefreshCallback();
    updateSyncBadge('cloud', '☁️ Guardando en Nube...');

    const payload = {
        contractsState,
        guardsState,
        masterSchedule,
        reliefContractMap,
        guardDailyContractMap,
        desiredReliefPoolSize,
        updatedAt: new Date().toISOString()
    };
    setDoc(ROSTER_DOC_REF, payload).then(() => {
        updateSyncBadge('cloud', '☁️ Sincronizado en Nube');
    }).catch(err => {
        console.error('Error guardando reset en Firestore:', err);
        updateSyncBadge('error', '⚠️ Error al guardar reset');
    }).finally(() => {
        isResetting = false;
        isRemoteUpdating = false;
    });
}

export function setupInitialSchedules() {
    for (let member in reliefContractMap) delete reliefContractMap[member];
    for (let member in guardDailyContractMap) delete guardDailyContractMap[member];
    for (let member in reliefFixedGuardMap) delete reliefFixedGuardMap[member];
    for (let member in guardReliefMap) delete guardReliefMap[member];
    for (let member in contractReliefMap) delete contractReliefMap[member];
    for (let member in reliefConflictMap) delete reliefConflictMap[member];

    contractsState.forEach(contract => {
        ensureContractGuards(contract, true);
    });

    ensureScheduleForYear(currentYear);
}

export function getGuardsNeededForContract(contract) {
    if (!contract) return 0;
    if (contract.id === 'RELIEVISTA') return 3;
    if (!contract.posts || contract.posts.length === 0) {
        return (contract.totalPosts || 1) * 3;
    }

    return contract.posts.reduce((sum, p) => {
        if (typeof p === 'string') return sum + 3;
        let factor = 3;
        if (p.rotationPattern === '4D-4N-2X') factor = 2;
        else if (p.rotationPattern && p.rotationPattern.startsWith('SOLO_')) factor = 1;
        return sum + factor;
    }, 0);
}

export function ensureContractGuards(contract, overwriteSchedule = false) {
    if (!contract || contract.id === 'RELIEVISTA') return;

    const neededCount = getGuardsNeededForContract(contract);
    contract.guardsNeeded = neededCount;

    const postsList = (contract.posts && Array.isArray(contract.posts) && contract.posts.length > 0)
        ? contract.posts
        : [{ id: `${contract.id}_P1`, name: 'Portería 1', rotationPattern: contract.defaultRotationPattern || '2D-2N-2X' }];

    const allContractFixedGuards = guardsState.filter(g => g.contractId === contract.id && g.type === 'FIJO');
    const unassignedGuards = allContractFixedGuards.filter(g => !g.postId);
    let unassignedIndex = 0;

    postsList.forEach(postObj => {
        const pId = typeof postObj === 'object' ? postObj.id : postObj;
        const pPattern = typeof postObj === 'object' ? postObj.rotationPattern : (contract.defaultRotationPattern || '2D-2N-2X');
        const pNeeded = typeof postObj === 'object' && postObj.guardsNeeded ? postObj.guardsNeeded : (pPattern === '4D-4N-2X' ? 2 : pPattern.startsWith('SOLO_') ? 1 : 3);

        let postGuards = allContractFixedGuards.filter(g => g.postId === pId);

        // Si no tiene vigilantes asignados y hay vigilantes sin puesto en la sede, asignarlos secuencialmente
        if (postGuards.length === 0 && unassignedIndex < unassignedGuards.length) {
            postGuards = unassignedGuards.slice(unassignedIndex, unassignedIndex + pNeeded);
            unassignedIndex += postGuards.length;
            postGuards.forEach(g => { g.postId = pId; });
        }

        postGuards.forEach((guard, postGuardIndex) => {
            const patternChanged = (guard.rotationPattern !== pPattern);
            guard.rotationPattern = pPattern;
            if (!guard.postId) guard.postId = pId;

            if (pPattern === '2D-2N-2X') {
                guard.rotationOffset = (postGuardIndex % 3) * 2;
            } else if (pPattern === '4D-4N-2X') {
                guard.rotationOffset = (postGuardIndex % 2) * 4;
            } else if (pPattern.startsWith('SOLO_')) {
                guard.rotationOffset = (postGuardIndex % 2) * 5;
            }

            if (overwriteSchedule || patternChanged || !masterSchedule[guard.id] || Object.keys(masterSchedule[guard.id]).length === 0) {
                masterSchedule[guard.id] = masterSchedule[guard.id] || {};
                for (let m = 0; m < 12; m++) {
                    const rot = generateRotationSchedule(guard, currentYear, m);
                    Object.assign(masterSchedule[guard.id], rot);
                }
            }
        });
    });

    // Comodines: Inicializar malla rotativa limpia
    guardsState.filter(g => g.type === 'RELIEVISTA').forEach(guard => {
        guard.contractId = 'RELIEVISTA';
        guard.rotationPattern = 'COMODIN';
        if (overwriteSchedule || !masterSchedule[guard.id] || Object.keys(masterSchedule[guard.id]).length === 0) {
            masterSchedule[guard.id] = masterSchedule[guard.id] || {};
            for (let m = 0; m < 12; m++) {
                const rot = generateRotationSchedule(guard, currentYear, m);
                Object.assign(masterSchedule[guard.id], rot);
            }
        }
    });
}

export function ensureScheduleForYear(year) {
    guardsState.forEach(guard => {
        masterSchedule[guard.id] = masterSchedule[guard.id] || {};
        for (let m = 0; m < 12; m++) {
            const firstDay = `${year}-${String(m + 1).padStart(2, '0')}-01`;
            if (!masterSchedule[guard.id][firstDay]) {
                const rot = generateRotationSchedule(guard, year, m);
                Object.assign(masterSchedule[guard.id], rot);
            }
        }
    });
}

export function isContractSelected(contractId) {
    if (!selectedContractFilter || selectedContractFilter === 'ALL') return true;
    if (selectedContractFilter === 'NONE') return false;
    if (Array.isArray(selectedContractFilter)) {
        return selectedContractFilter.includes(contractId);
    }
    return selectedContractFilter === contractId;
}

export function getGuardPostId(guard) {
    if (!guard) return '';
    if (typeof guard.postId === 'object' && guard.postId !== null) {
        return guard.postId.id || guard.postId.name || '';
    }
    if (typeof guard.postId === 'string' && guard.postId.trim()) {
        return guard.postId.trim();
    }
    if (guard.type === 'FIJO' && guard.contractId && guard.contractId !== 'RELIEVISTA') {
        const contract = contractsState.find(c => c.id === guard.contractId);
        if (contract && contract.posts && contract.posts.length > 0) {
            const fixedInContract = guardsState.filter(g => g.contractId === contract.id && g.type === 'FIJO');
            const guardIndexInContract = fixedInContract.findIndex(g => g.id === guard.id);
            const pIdx = guardIndexInContract >= 0 ? Math.floor(guardIndexInContract / 3) % contract.posts.length : 0;
            const rawP = contract.posts[pIdx];
            return (typeof rawP === 'object' && rawP !== null) ? (rawP.id || rawP.name) : (rawP || `Puesto ${pIdx + 1}`);
        }
    }
    return '';
}

export function isPostSelected(postId) {
    if (!selectedPostFilter || selectedPostFilter === 'ALL') return true;
    return selectedPostFilter === postId;
}

export function isGuardInSelectedPost(guard, dateRange = null) {
    if (!selectedPostFilter || selectedPostFilter === 'ALL') return true;
    if (selectedPostFilter === 'COMODINES') {
        return guard.type === 'RELIEVISTA';
    }
    if (guard.type === 'FIJO') {
        const pId = getGuardPostId(guard);
        return pId === selectedPostFilter;
    }
    if (guard.type === 'RELIEVISTA') {
        if (!dateRange || !Array.isArray(dateRange)) return false;
        for (const item of dateRange) {
            const dateStr = item.dateStr || item;
            const targetFixedId = reliefFixedGuardMap[`${guard.id}_${dateStr}`];
            if (targetFixedId) {
                const fixedGuard = guardsState.find(x => x.id === targetFixedId);
                if (fixedGuard && getGuardPostId(fixedGuard) === selectedPostFilter) {
                    return true;
                }
            }
        }
        return false;
    }
    return false;
}

export function getDateRangeArray() {
    if (customRangeStart && customRangeEnd && customRangeStart <= customRangeEnd) {
        const startParts = customRangeStart.split('-').map(Number);
        const endParts = customRangeEnd.split('-').map(Number);
        const startDate = new Date(startParts[0], startParts[1] - 1, startParts[2]);
        const endDate = new Date(endParts[0], endParts[1] - 1, endParts[2]);
        const result = [];
        let curr = new Date(startDate);
        let safetyCounter = 0;
        while (curr <= endDate && safetyCounter < 62) {
            const y = curr.getFullYear();
            const m = curr.getMonth();
            const d = curr.getDate();
            const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            result.push({
                dateObj: new Date(y, m, d),
                dateStr,
                day: d,
                month: m,
                year: y
            });
            curr.setDate(curr.getDate() + 1);
            safetyCounter++;
        }
        if (result.length > 0) return result;
    }

    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    const result = [];
    for (let d = 1; d <= daysInMonth; d++) {
        const dateObj = new Date(currentYear, currentMonth, d);
        const dateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        result.push({
            dateObj,
            dateStr,
            day: d,
            month: currentMonth,
            year: currentYear
        });
    }
    return result;
}

export function parseUserDateInput(str) {
    if (!str) return null;
    const s = str.trim();
    if (s.includes('/')) {
        const parts = s.split('/');
        if (parts.length === 3) {
            const d = parseInt(parts[0], 10);
            const m = parseInt(parts[1], 10) - 1;
            const y = parseInt(parts[2], 10);
            if (!isNaN(d) && !isNaN(m) && !isNaN(y) && d >= 1 && d <= 31 && m >= 0 && m <= 11 && y >= 2000) {
                return { year: y, month: m, day: d, iso: `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`, display: `${String(d).padStart(2,'0')}/${String(m+1).padStart(2,'0')}/${y}` };
            }
        }
    } else if (s.includes('-')) {
        const parts = s.split('-');
        if (parts.length === 3) {
            if (parts[0].length === 4) {
                const y = parseInt(parts[0], 10);
                const m = parseInt(parts[1], 10) - 1;
                const d = parseInt(parts[2], 10);
                if (!isNaN(d) && !isNaN(m) && !isNaN(y)) {
                    return { year: y, month: m, day: d, iso: `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`, display: `${String(d).padStart(2,'0')}/${String(m+1).padStart(2,'0')}/${y}` };
                }
            } else {
                const d = parseInt(parts[0], 10);
                const m = parseInt(parts[1], 10) - 1;
                const y = parseInt(parts[2], 10);
                if (!isNaN(d) && !isNaN(m) && !isNaN(y)) {
                    return { year: y, month: m, day: d, iso: `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`, display: `${String(d).padStart(2,'0')}/${String(m+1).padStart(2,'0')}/${y}` };
                }
            }
        }
    }
    return null;
}

export function syncDateRangeUI(year, month) {
    currentYear = year;
    currentMonth = month;
    customRangeStart = null;
    customRangeEnd = null;

    const daysInM = new Date(year, month + 1, 0).getDate();
    const mm = String(month + 1).padStart(2, '0');
    const yyyy = String(year);

    const fromIso = `${yyyy}-${mm}-01`;
    const toIso = `${yyyy}-${mm}-${String(daysInM).padStart(2, '0')}`;

    const fromDisplay = `01/${mm}/${yyyy}`;
    const toDisplay = `${String(daysInM).padStart(2, '0')}/${mm}/${yyyy}`;

    const pFrom = document.getElementById('datePickerFrom') || document.getElementById('payrollDateFrom');
    const pTo = document.getElementById('datePickerTo') || document.getElementById('payrollDateTo');
    const dFrom = document.getElementById('dateDisplayFrom') || document.getElementById('dirDateFrom');
    const dTo = document.getElementById('dateDisplayTo') || document.getElementById('dirDateTo');

    if (pFrom) pFrom.value = fromIso;
    if (pTo) pTo.value = toIso;
    if (dFrom) dFrom.value = fromDisplay;
    if (dTo) dTo.value = toDisplay;

    const monthSel = document.getElementById('monthSelect');
    const yearSel = document.getElementById('yearSelect');
    if (monthSel) monthSel.value = String(month);
    if (yearSel) yearSel.value = String(year);
}
