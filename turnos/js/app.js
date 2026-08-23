// Controlador Principal de la Aplicación (UI, Eventos y Renderizado)
import { COLOMBIA_HOLIDAYS, isHoliday, isSunday } from './holidays.js';
import { INITIAL_GUARDS, INITIAL_CONTRACTS, NOVELTIES_CATALOG, SHIFT_TYPES, ROTATION_SCHEMES, DEFAULT_CONTRACT_ROTATION_PATTERNS, guardReliefMap, contractReliefMap, reliefConflictMap, reliefFixedGuardMap } from './data.js';
import { generateRotationSchedule, findBestReliefCandidates } from './scheduler.js';
import { calculateGuardPayroll } from './payroll.js';
import { db, ROSTER_DOC_REF, setDoc, onSnapshot, doc } from './firebase-store.js';

export let masterSchedule = {};
export let reliefContractMap = {};
export let guardDailyContractMap = {};
export { guardReliefMap, contractReliefMap, reliefConflictMap, reliefFixedGuardMap };
export let guardsState = [...INITIAL_GUARDS];
export let contractsState = [...INITIAL_CONTRACTS];

let currentYear = 2026;
let currentMonth = new Date().getMonth(); // mes actual (0=Enero ... 11=Diciembre)
let selectedContractFilter = 'ALL';
let activeTab = 'ROSTER';

let activeModalCell = { guardId: null, dateStr: null, shiftCode: null };
let isRemoteUpdating = false;
let isWaitingForCloudData = false;
let isResetting = false;
let desiredReliefPoolSize = 5;

let currentGuardModalMode = 'CREATE';
let currentEditingGuardId = null;


// IDs de los vigilantes y contratos de fábrica para detectar datos sin modificar
const INITIAL_GUARD_IDS = new Set(INITIAL_GUARDS.map(g => g.id));
const INITIAL_CONTRACT_IDS = new Set(INITIAL_CONTRACTS.map(c => c.id));
let _lastBackupMinute = -1;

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
            // No guardar si los datos están vacíos
            if (!contractsState || contractsState.length === 0 || !guardsState || guardsState.length === 0) {
                console.warn('⚠️ saveAppState: datos vacíos, no se guarda en Firestore.');
                return;
            }

            // PROTECCIÓN ANTI-PÉRDIDA: verificar que los datos en memoria NO son solo los de fábrica
            // si masterSchedule está vacío y los IDs coinciden exactamente con INITIAL_GUARDS, es sospechoso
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

            // Respaldo automático cada 5 minutos (si hay malla real)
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

            // Validar integridad: debe haber al menos 1 contrato válido y 1 vigilante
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

            // Rellenar únicamente días sin turno asignado para no borrar turnos manuales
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
            // Si localStorage está totalmente vacío, esperar datos de la nube sin sobreescribirla
            isWaitingForCloudData = true;
            clearAndRebuildLocalOnly();
        }
    } catch (e) {
        console.error('Error cargando estado de localStorage:', e);
        isWaitingForCloudData = true;
        clearAndRebuildLocalOnly();
    }
}

export function deleteGuard(guardId) {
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
        // Obtener sedes únicas donde tiene turnos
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

    // REGLA 3: Comodín limpio (sin turnos asignados), proceder a la eliminación
    if (confirm(`¿Estás seguro de eliminar al vigilante Comodín "${guard.name}" (C.C. ${guard.cedula})?\n\nEste comodín no tiene turnos activos asignados.`)) {
        guardsState = guardsState.filter(g => g.id !== guardId);
        delete masterSchedule[guardId];

        for (const key in reliefContractMap) {
            if (key.startsWith(`${guardId}_`)) delete reliefContractMap[key];
        }
        for (const key in guardDailyContractMap) {
            if (key.startsWith(`${guardId}_`)) delete guardDailyContractMap[key];
        }

        saveAppState();
        refreshAllViews();
        alert(`✓ Comodín "${guard.name}" eliminado exitosamente.`);
    }
}

function sanitizeAndDeduplicateGuards() {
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
}

function clearAndRebuildLocalOnly() {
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

function clearAndRebuild() {
    // Limpiar localStorage corrupto / reset
    localStorage.removeItem('controlVigilantes_contracts');
    localStorage.removeItem('controlVigilantes_guards');
    localStorage.removeItem('controlVigilantes_schedule');
    localStorage.removeItem('controlVigilantes_reliefMap');
    localStorage.removeItem('controlVigilantes_dailyContractMap');

    // Restaurar desde datos iniciales de fábrica (copia limpia)
    contractsState = JSON.parse(JSON.stringify(INITIAL_CONTRACTS));
    guardsState = JSON.parse(JSON.stringify(INITIAL_GUARDS));
    masterSchedule = {};
    reliefContractMap = {};
    guardDailyContractMap = {};

    setupInitialSchedules();
    saveAppState(true);
}

export function resetToDefaults() {
    const modal = document.getElementById('resetConfirmModal');
    if (modal) {
        modal.classList.add('active');
    } else {
        executeResetToDefaults();
    }
}

export function executeResetToDefaults() {
    // Bloquear el listener de Firestore para que no sobrescriba el reset
    isResetting = true;
    isRemoteUpdating = true;

    clearAndRebuild();
    populateContractDropdowns();
    refreshAllViews();
    updateSyncBadge('cloud', '☁️ Guardando en Nube...');
    closeModal();

    // Escribir a Firestore directamente y liberar la bandera al terminar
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
        console.log('✅ Reset a fábrica guardado en Firestore.');
    }).catch(err => {
        console.error('Error guardando reset en Firestore:', err);
        updateSyncBadge('error', '⚠️ Error al guardar reset');
    }).finally(() => {
        isResetting = false;
        isRemoteUpdating = false;
    });
}
window.resetToDefaults = resetToDefaults;

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}

export function getDateRangeArray() {
    const pFrom = document.getElementById('datePickerFrom');
    const pTo = document.getElementById('datePickerTo');

    let startIso = pFrom ? pFrom.value : '';
    let endIso = pTo ? pTo.value : '';

    if (!startIso || !endIso) {
        const daysInM = new Date(currentYear, currentMonth + 1, 0).getDate();
        const mm = String(currentMonth + 1).padStart(2, '0');
        startIso = `${currentYear}-${mm}-01`;
        endIso = `${currentYear}-${mm}-${String(daysInM).padStart(2, '0')}`;
    }

    const startDate = new Date(startIso + 'T00:00:00');
    const endDate = new Date(endIso + 'T00:00:00');

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime()) || startDate > endDate) {
        const daysInM = new Date(currentYear, currentMonth + 1, 0).getDate();
        const mm = String(currentMonth + 1).padStart(2, '0');
        const list = [];
        for (let d = 1; d <= daysInM; d++) {
            const dateStr = `${currentYear}-${mm}-${String(d).padStart(2, '0')}`;
            const dateObj = new Date(currentYear, currentMonth, d);
            list.push({ dateStr, dateObj, day: d, month: currentMonth, year: currentYear });
        }
        return list;
    }

    const list = [];
    const cur = new Date(startDate);
    let count = 0;
    while (cur <= endDate && count < 90) {
        const y = cur.getFullYear();
        const m = cur.getMonth();
        const d = cur.getDate();
        const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        list.push({ dateStr, dateObj: new Date(cur), day: d, month: m, year: y });
        cur.setDate(cur.getDate() + 1);
        count++;
    }
    return list;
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

    const daysInM = new Date(year, month + 1, 0).getDate();
    const mm = String(month + 1).padStart(2, '0');
    const yyyy = String(year);

    const fromIso = `${yyyy}-${mm}-01`;
    const toIso = `${yyyy}-${mm}-${String(daysInM).padStart(2, '0')}`;

    const fromDisplay = `01/${mm}/${yyyy}`;
    const toDisplay = `${String(daysInM).padStart(2, '0')}/${mm}/${yyyy}`;

    const pFrom = document.getElementById('datePickerFrom');
    const pTo = document.getElementById('datePickerTo');
    const dFrom = document.getElementById('dateDisplayFrom');
    const dTo = document.getElementById('dateDisplayTo');

    if (pFrom) pFrom.value = fromIso;
    if (pTo) pTo.value = toIso;
    if (dFrom) dFrom.value = fromDisplay;
    if (dTo) dTo.value = toDisplay;

    const monthSel = document.getElementById('monthSelect');
    const yearSel = document.getElementById('yearSelect');
    if (monthSel) monthSel.value = String(month);
    if (yearSel) yearSel.value = String(year);
}

function initApp() {
    // Inicializar siempre en el mes y año actual al ingresar
    const now = new Date();
    currentYear = now.getFullYear();
    currentMonth = now.getMonth();

    syncDateRangeUI(currentYear, currentMonth);

    loadAppState();
    populateContractDropdowns();
    setupEventListeners();
    refreshAllViews();

    setTimeout(() => {
        initFirestoreSync();
    }, 500);
}

export function initFirestoreSync() {
    try {
        onSnapshot(ROSTER_DOC_REF, (docSnap) => {
            if (isResetting) return; // ignorar snapshots durante el reset
            if (docSnap.exists()) {
                const data = docSnap.data();
                // Validar que los datos de Firestore sean arrays con elementos (no vacíos)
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

                    refreshAllViews();
                    updateSyncBadge('cloud', '☁️ Sincronizado en Nube');
                    isRemoteUpdating = false;
                } else {
                    console.warn('⚠️ Firestore tiene datos vacíos, guardando estado local actual...');
                    isWaitingForCloudData = false;
                    saveAppState();
                    updateSyncBadge('cloud', '☁️ Sincronizado en Nube');
                }
            } else {
                // Si la nube está virgen por primera vez, subir el estado inicial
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

function updateSyncBadge(type, message) {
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


function getGuardsNeededForContract(contract) {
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

function ensureContractGuards(contract, overwriteSchedule = false) {
    if (!contract || contract.id === 'RELIEVISTA') return;

    const neededCount = getGuardsNeededForContract(contract);
    contract.guardsNeeded = neededCount;

    const postsList = (contract.posts && Array.isArray(contract.posts) && contract.posts.length > 0)
        ? contract.posts
        : [{ id: `${contract.id}_P1`, name: 'Portería 1', rotationPattern: contract.defaultRotationPattern || '2D-2N-2X' }];

    postsList.forEach(postObj => {
        const pId = typeof postObj === 'object' ? postObj.id : postObj;
        const pPattern = typeof postObj === 'object' ? postObj.rotationPattern : (contract.defaultRotationPattern || '2D-2N-2X');

        const postGuards = guardsState.filter(g => g.contractId === contract.id && g.type === 'FIJO' && (g.postId === pId || (!g.postId && postsList.length === 1)));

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

    // Para los comodines: NUNCA sobreescribir sus turnos asignados existentes. Solo inicializar si no tienen horario en memoria.
    guardsState.filter(g => g.type === 'RELIEVISTA').forEach(guard => {
        guard.contractId = 'RELIEVISTA';
        guard.rotationPattern = 'COMODIN';
        if (!masterSchedule[guard.id] || Object.keys(masterSchedule[guard.id]).length === 0) {
            masterSchedule[guard.id] = masterSchedule[guard.id] || {};
            for (let m = 0; m < 12; m++) {
                const rot = generateRotationSchedule(guard, currentYear, m);
                Object.assign(masterSchedule[guard.id], rot);
            }
        }
    });
}

/**
 * Garantiza que todos los guardias tengan sus rotaciones calculadas
 * para el año indicado. Solo genera los meses que aún no existan
 * en masterSchedule (no sobreescribe ajustes manuales).
 */
function ensureScheduleForYear(year) {
    guardsState.forEach(guard => {
        masterSchedule[guard.id] = masterSchedule[guard.id] || {};
        for (let m = 0; m < 12; m++) {
            const firstDay = `${year}-${String(m + 1).padStart(2, '0')}-01`;
            // Solo genera si ese mes del año aún no tiene datos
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

function populateContractDropdowns() {
    const filterSelect = document.getElementById('contractFilter');
    const newGuardContractSelect = document.getElementById('newContract');
    const editContractSelect = document.getElementById('editContractSelect');
    const multiSelectOptions = document.getElementById('multiSelectSedesOptions');

    let filterHTML = `<option value="ALL">Todos los Contratos y Sedes</option>`;
    let newGuardHTML = '';
    let editHTML = '';
    let regularMultiHTML = '';

    // 1. Filtrar sedes regulares (empresas/contratos) y ordenar
    const regularContracts = contractsState.filter(c => c.id !== 'RELIEVISTA');
    const relievistaContract = contractsState.find(c => c.id === 'RELIEVISTA') || { id: 'RELIEVISTA', name: 'Pool Comodines / Relievistas' };

    regularContracts.forEach(c => {
        const scheme = ROTATION_SCHEMES[c.defaultRotationPattern] || { name: c.defaultRotationPattern };
        const postsCount = c.posts ? c.posts.length : (c.totalPosts || 1);
        const guardsNeeded = getGuardsNeededForContract(c);

        filterHTML += `<option value="${c.id}">${c.name} (${postsCount} puesto${postsCount > 1 ? 's' : ''} | ${guardsNeeded} vig.)</option>`;
        newGuardHTML += `<option value="${c.id}">${c.name} — [Regla: ${scheme.name}]</option>`;
        editHTML += `<option value="${c.id}">${c.name} (${postsCount} puesto${postsCount > 1 ? 's' : ''} | ${scheme.name})</option>`;

        const isChecked = isContractSelected(c.id);
        regularMultiHTML += `<label style="display:flex; align-items:center; gap:0.5rem; padding:0.35rem 0.4rem; border-radius:6px; cursor:pointer; font-size:0.82rem; color:#e2e8f0; transition:background 0.15s;" onmouseover="this.style.background='rgba(99,102,241,0.12)'" onmouseout="this.style.background=''">
            <input type="checkbox" data-contract-id="${c.id}" ${isChecked ? 'checked' : ''} style="accent-color:#6366f1; width:15px; height:15px; cursor:pointer;">
            <span>🏢 ${c.name}</span>
        </label>`;
    });

    // 2. Pool de Comodines: SIEMPRE AL FINAL, DESPUÉS DE LA LÍNEA SEPARADORA
    filterHTML += `<option value="RELIEVISTA">🛡️ ${relievistaContract.name || 'Pool Comodines / Relievistas'}</option>`;
    newGuardHTML += `<option value="RELIEVISTA">🛡️ Pool Comodines (Sin sede fija — Rotativo)</option>`;

    const isPoolChecked = isContractSelected('RELIEVISTA');
    const poolMultiHTML = `
        <div style="border-top:1px solid rgba(255,255,255,0.12); margin:0.4rem 0; padding-top:0.35rem;"></div>
        <label style="display:flex; align-items:center; gap:0.5rem; padding:0.35rem 0.4rem; border-radius:6px; cursor:pointer; font-size:0.82rem; color:#e2e8f0; transition:background 0.15s; background:rgba(16,185,129,0.06); border:1px solid rgba(16,185,129,0.2);" onmouseover="this.style.background='rgba(16,185,129,0.15)'" onmouseout="this.style.background='rgba(16,185,129,0.06)'">
            <input type="checkbox" data-contract-id="RELIEVISTA" ${isPoolChecked ? 'checked' : ''} style="accent-color:#10b981; width:15px; height:15px; cursor:pointer;">
            <span>🛡️ ${relievistaContract.name || 'Pool Comodines / Relievistas'} <span style="font-size:0.65rem; background:rgba(16,185,129,0.25); color:#34d399; padding:0.1rem 0.35rem; border-radius:4px; font-weight:700; margin-left:0.25rem;">POOL</span></span>
        </label>
    `;

    const multiHTML = regularMultiHTML + poolMultiHTML;

    // Solo actualizar el select legacy si existe en el DOM
    if (filterSelect) filterSelect.innerHTML = filterHTML;
    if (newGuardContractSelect) newGuardContractSelect.innerHTML = newGuardHTML;
    if (editContractSelect) editContractSelect.innerHTML = editHTML;
    if (multiSelectOptions) multiSelectOptions.innerHTML = multiHTML;

    // Actualizar etiqueta del botón multiselect
    updateMultiSelectLabel();

    // Reasignar eventos de checkbox en el multiselect
    if (multiSelectOptions) {
        multiSelectOptions.querySelectorAll('input[type="checkbox"]').forEach(cb => {
            cb.addEventListener('change', () => {
                const checkedIds = Array.from(multiSelectOptions.querySelectorAll('input[type="checkbox"]:checked')).map(el => el.dataset.contractId);
                const allContractsCount = contractsState.length;
                if (checkedIds.length === 0) {
                    selectedContractFilter = 'NONE';
                } else if (checkedIds.length === allContractsCount) {
                    selectedContractFilter = 'ALL';
                } else {
                    selectedContractFilter = checkedIds;
                }
                updateMultiSelectLabel();
                refreshAllViews();
            });
        });
    }
}

function updateMultiSelectLabel() {
    const label = document.getElementById('multiSelectSedesLabel');
    if (!label) return;
    if (selectedContractFilter === 'ALL') {
        label.textContent = '🏢 Todos los Contratos y Sedes';
    } else if (selectedContractFilter === 'NONE') {
        label.textContent = '🏢 Ninguna Sede (0 Seleccionadas)';
    } else if (Array.isArray(selectedContractFilter)) {
        if (selectedContractFilter.length === 1) {
            const c = contractsState.find(x => x.id === selectedContractFilter[0]);
            const icon = selectedContractFilter[0] === 'RELIEVISTA' ? '🛡️' : '🏢';
            label.textContent = c ? `${icon} ${c.name}` : `${icon} 1 Seleccionada`;
        } else {
            const names = selectedContractFilter.map(id => {
                const c = contractsState.find(x => x.id === id);
                return c ? c.name : id;
            }).join(', ');
            label.textContent = `🏢 ${selectedContractFilter.length} Seleccionadas (${names})`;
        }
    } else {
        const c = contractsState.find(x => x.id === selectedContractFilter);
        const icon = selectedContractFilter === 'RELIEVISTA' ? '🛡️' : '🏢';
        label.textContent = c ? `${icon} ${c.name}` : `${icon} Seleccionada`;
    }
}

function setupInitialSchedules() {
    for (let member in reliefContractMap) delete reliefContractMap[member];

    contractsState.forEach(contract => {
        ensureContractGuards(contract);
    });

    autoAssignRestReliefs();
}

// Helpers para la creación y edición dinámica de puestos
function createPostInputRow(postData = {}) {
    const postName = typeof postData === 'string' ? postData : (postData.name || '');
    const rotationPattern = typeof postData === 'object' && postData.rotationPattern ? postData.rotationPattern : '2D-2N-2X';
    const postId = typeof postData === 'object' && postData.id ? postData.id : '';

    const row = document.createElement('div');
    row.className = 'post-input-row';
    row.style.cssText = 'display:flex; gap:0.5rem; align-items:center; background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.1); border-radius:8px; padding:0.4rem 0.5rem; margin-bottom:0.4rem;';
    row.innerHTML = `
        <input type="hidden" class="post-id-input" value="${postId}">
        <input type="text" class="form-input post-name-input" style="flex:1; min-width:130px; font-size:0.85rem;" value="${postName}" placeholder="Nombre del puesto (ej. Portería 1)" required>
        <select class="form-select post-scheme-select" style="flex:1.2; font-size:0.8rem; background:rgba(15,23,42,0.9); color:#38bdf8; border:1px solid rgba(56,189,248,0.4);">
            <option value="2D-2N-2X" ${rotationPattern === '2D-2N-2X' ? 'selected' : ''}>2D-2N-2X (24/7 | 3 Vig.)</option>
            <option value="4D-4N-2X" ${rotationPattern === '4D-4N-2X' ? 'selected' : ''}>4x4x2 (24/7 | 2 Vig. + Comodín)</option>
            <option value="SOLO_DIA_12H" ${rotationPattern === 'SOLO_DIA_12H' ? 'selected' : ''}>Solo Día 12h (1 Vig. Día)</option>
            <option value="SOLO_NOCHE_12H" ${rotationPattern === 'SOLO_NOCHE_12H' ? 'selected' : ''}>Solo Noche 12h (1 Vig. Noche)</option>
        </select>
        <button type="button" class="btn btn-danger btn-remove-post" style="padding:0.25rem 0.5rem; font-size:0.8rem;" title="Eliminar puesto">🗑️</button>
    `;
    return row;
}

function getPostsFromContainer(containerElem, contractId = '') {
    const rows = containerElem.querySelectorAll('.post-input-row');
    const posts = [];
    rows.forEach((row, idx) => {
        const nameInp = row.querySelector('.post-name-input');
        const schemeSel = row.querySelector('.post-scheme-select');
        const idInp = row.querySelector('.post-id-input');
        const name = nameInp ? nameInp.value.trim() : `Puesto ${idx + 1}`;
        const rotationPattern = schemeSel ? schemeSel.value : '2D-2N-2X';
        const id = (idInp && idInp.value) ? idInp.value : `${contractId || 'POST'}_P${idx + 1}_${Date.now()}`;
        
        let guardsNeeded = 3;
        if (rotationPattern === '4D-4N-2X') guardsNeeded = 2;
        else if (rotationPattern.startsWith('SOLO_')) guardsNeeded = 1;

        if (name) {
            posts.push({ id, name, rotationPattern, guardsNeeded });
        }
    });

    return posts.length > 0 ? posts : [{ id: `${contractId || 'POST'}_P1`, name: 'Puesto 1', rotationPattern: '2D-2N-2X', guardsNeeded: 3 }];
}

function updateCalcSummary(containerElem, summaryElem) {
    const posts = getPostsFromContainer(containerElem);
    let totalGuardsNeeded = 0;
    let postDetails = [];

    posts.forEach(p => {
        totalGuardsNeeded += p.guardsNeeded;
        postDetails.push(`• <strong>${p.name}</strong>: ${p.rotationPattern} (${p.guardsNeeded} vigilante${p.guardsNeeded > 1 ? 's' : ''})`);
    });

    summaryElem.innerHTML = `
        <strong>Cálculo Automático por Puesto de Trabajo:</strong><br>
        ${postDetails.join('<br>')}<br>
        Total Requerido en Sede: <span style="font-size:1.05rem; font-weight:800; color:#10b981;">${totalGuardsNeeded} Vigilantes Fijos</span>
    `;
}

function loadContractIntoEditForm(contractId) {
    const contract = contractsState.find(c => c.id === contractId);
    if (!contract) return;

    document.getElementById('editContractName').value = contract.name;
    document.getElementById('editContractStartDate').value = contract.startDate || '2026-01-01';

    const container = document.getElementById('editContractPostsContainer');
    container.innerHTML = '';

    const posts = contract.posts && contract.posts.length > 0 
        ? contract.posts 
        : Array.from({ length: contract.totalPosts || 1 }, (_, i) => ({ id: `${contractId}_P${i+1}`, name: `Puesto ${i + 1}`, rotationPattern: contract.defaultRotationPattern || '2D-2N-2X', guardsNeeded: 3 }));

    posts.forEach(postData => {
        const row = createPostInputRow(postData);
        container.appendChild(row);
    });

    const summaryElem = document.getElementById('editContractCalcSummary');
    updateCalcSummary(container, summaryElem);
}

function setGuardModalMode(mode, targetGuard = null) {
    currentGuardModalMode = mode;
    const btnCreate = document.getElementById('btnGuardModeCreate');
    const btnEdit = document.getElementById('btnGuardModeEdit');
    const searchContainer = document.getElementById('guardSearchContainer');
    const titleElem = document.getElementById('addGuardModalTitle');
    const submitBtn = document.getElementById('btnGuardSubmit');
    const searchInput = document.getElementById('guardSearchInput');
    const searchSelect = document.getElementById('guardSearchSelect');

    if (mode === 'CREATE') {
        currentEditingGuardId = null;
        if (btnCreate) {
            btnCreate.style.background = 'linear-gradient(135deg,#3b82f6,#2563eb)';
            btnCreate.style.color = '#fff';
        }
        if (btnEdit) {
            btnEdit.style.background = 'transparent';
            btnEdit.style.color = '#9ca3af';
        }
        if (searchContainer) searchContainer.style.display = 'none';
        if (titleElem) titleElem.innerText = '➕ Crear Nuevo Vigilante';
        if (submitBtn) {
            submitBtn.innerText = '➕ Crear Vigilante';
            submitBtn.className = 'btn btn-success';
        }
        document.getElementById('newCedula').value = '';
        document.getElementById('newCedula').readOnly = false;
        document.getElementById('newName').value = '';
        document.getElementById('newType').value = 'FIJO';
        const contractSelect = document.getElementById('newContract');
        if (contractSelect) contractSelect.disabled = false;
        updatePostSelectForNewGuard();
    } else {
        if (btnCreate) {
            btnCreate.style.background = 'transparent';
            btnCreate.style.color = '#9ca3af';
        }
        if (btnEdit) {
            btnEdit.style.background = 'linear-gradient(135deg,#3b82f6,#2563eb)';
            btnEdit.style.color = '#fff';
        }
        if (searchContainer) searchContainer.style.display = 'block';
        if (titleElem) titleElem.innerText = '✏️ Editar / Mover Vigilante';
        if (submitBtn) {
            submitBtn.innerText = '💾 Guardar Cambios';
            submitBtn.className = 'btn btn-primary';
        }
        if (searchInput) {
            searchInput.value = '';
            searchInput.focus();
        }
        if (searchSelect) searchSelect.style.display = 'none';

        if (targetGuard) {
            loadGuardIntoModalForm(targetGuard);
        }
    }
}

function filterGuardsForModalSearch(query) {
    const searchSelect = document.getElementById('guardSearchSelect');
    if (!searchSelect) return;

    const q = query.trim().toLowerCase();
    if (!q) {
        searchSelect.style.display = 'none';
        return;
    }

    const matches = guardsState.filter(g => g.name.toLowerCase().includes(q) || g.cedula.includes(q));

    if (matches.length === 0) {
        searchSelect.innerHTML = `<option disabled style="color:#ef4444;">⚠️ No se encontraron vigilantes con "${query}"</option>`;
        searchSelect.style.display = 'block';
        return;
    }

    let optionsHTML = '';
    matches.forEach(g => {
        const typeLabel = g.type === 'RELIEVISTA' ? 'Comodín' : 'Fijo';
        const c = contractsState.find(cnt => cnt.id === g.contractId);
        const contractLabel = c ? c.name : (g.contractId === 'RELIEVISTA' ? 'Pool Comodines' : 'Sin Sede');
        optionsHTML += `<option value="${g.id}">${g.name} (C.C. ${g.cedula}) — [${typeLabel} | ${contractLabel}]</option>`;
    });

    searchSelect.innerHTML = optionsHTML;
    searchSelect.style.display = 'block';
}

function loadGuardIntoModalForm(guard) {
    currentEditingGuardId = guard.id;
    document.getElementById('newCedula').value = guard.cedula || '';
    document.getElementById('newCedula').readOnly = true;
    document.getElementById('newName').value = guard.name.replace(/\s*\(Comodín\)/gi, '').trim();
    document.getElementById('newType').value = guard.type || 'FIJO';

    const contractSelect = document.getElementById('newContract');
    if (contractSelect) {
        if (guard.type === 'RELIEVISTA') {
            contractSelect.value = 'RELIEVISTA';
            contractSelect.disabled = true;
        } else {
            contractSelect.disabled = false;
            contractSelect.value = guard.contractId || (contractSelect.options[0] ? contractSelect.options[0].value : '');
        }
    }

    updatePostSelectForNewGuard();

    const postSelect = document.getElementById('newGuardPostSelect');
    if (postSelect && guard.postId) {
        const pId = typeof guard.postId === 'object' ? guard.postId.id : guard.postId;
        postSelect.value = pId;
    }

    if (guard.startDate) {
        document.getElementById('newGuardStartDate').value = guard.startDate;
    }
}

function updatePostSelectForNewGuard() {
    const contractSelect = document.getElementById('newContract');
    const postSelect = document.getElementById('newGuardPostSelect');
    const postGroup = document.getElementById('newGuardPostGroup');
    if (!contractSelect || !postSelect || !postGroup) return;

    const contractId = contractSelect.value;
    if (contractId === 'RELIEVISTA') {
        postGroup.style.display = 'none';
        return;
    }

    const contract = contractsState.find(c => c.id === contractId);
    if (!contract || !contract.posts || contract.posts.length === 0) {
        postGroup.style.display = 'none';
        return;
    }

    postGroup.style.display = 'block';
    let optionsHTML = '';
    contract.posts.forEach((p, idx) => {
        const pId = typeof p === 'object' ? p.id : `${contractId}_P${idx+1}`;
        const pName = typeof p === 'object' ? p.name : p;
        const pScheme = typeof p === 'object' ? p.rotationPattern : (contract.defaultRotationPattern || '2D-2N-2X');
        optionsHTML += `<option value="${pId}">${pName} — [Regla: ${pScheme}]</option>`;
    });
    postSelect.innerHTML = optionsHTML;
}

export function closeModal() {
    document.querySelectorAll('.modal-overlay').forEach(modal => {
        modal.classList.remove('active');
    });
}

function setupEventListeners() {
    // Flecha Mes Anterior (◀)
    const btnPrev = document.getElementById('btnPrevMonth');
    if (btnPrev) {
        btnPrev.addEventListener('click', () => {
            let m = currentMonth - 1;
            let y = currentYear;
            if (m < 0) {
                m = 11;
                y--;
            }
            ensureScheduleForYear(y);
            syncDateRangeUI(y, m);
            refreshAllViews();
        });
    }

    // Flecha Mes Siguiente (▶)
    const btnNext = document.getElementById('btnNextMonth');
    if (btnNext) {
        btnNext.addEventListener('click', () => {
            let m = currentMonth + 1;
            let y = currentYear;
            if (m > 11) {
                m = 0;
                y++;
            }
            ensureScheduleForYear(y);
            syncDateRangeUI(y, m);
            refreshAllViews();
        });
    }

    // Listener para DatePicker Desde
    const datePickFrom = document.getElementById('datePickerFrom');
    if (datePickFrom) {
        datePickFrom.addEventListener('change', (e) => {
            const val = e.target.value; // YYYY-MM-DD
            if (val) {
                const parts = val.split('-');
                const y = parseInt(parts[0]);
                const m = parseInt(parts[1]) - 1;
                const d = parts[2];
                const dFrom = document.getElementById('dateDisplayFrom');
                if (dFrom) dFrom.value = `${d}/${parts[1]}/${y}`;

                if (y !== currentYear || m !== currentMonth) {
                    currentYear = y;
                    currentMonth = m;
                    ensureScheduleForYear(y);
                }
                const monthSel = document.getElementById('monthSelect');
                const yearSel = document.getElementById('yearSelect');
                if (monthSel) monthSel.value = String(m);
                if (yearSel) yearSel.value = String(y);
                refreshAllViews();
            }
        });
    }

    // Listener para DatePicker Hasta
    const datePickTo = document.getElementById('datePickerTo');
    if (datePickTo) {
        datePickTo.addEventListener('change', (e) => {
            const val = e.target.value; // YYYY-MM-DD
            if (val) {
                const parts = val.split('-');
                const y = parseInt(parts[0]);
                const m = parts[1];
                const d = parts[2];
                const dTo = document.getElementById('dateDisplayTo');
                if (dTo) dTo.value = `${d}/${m}/${y}`;
                refreshAllViews();
            }
        });
    }

    // Edición manual de fecha Desde
    const dFromInput = document.getElementById('dateDisplayFrom');
    if (dFromInput) {
        const handleFromInput = () => {
            const parsed = parseUserDateInput(dFromInput.value);
            if (parsed) {
                dFromInput.value = parsed.display;
                const pFrom = document.getElementById('datePickerFrom');
                if (pFrom) pFrom.value = parsed.iso;
                if (parsed.year !== currentYear || parsed.month !== currentMonth) {
                    currentYear = parsed.year;
                    currentMonth = parsed.month;
                    ensureScheduleForYear(parsed.year);
                }
                refreshAllViews();
            }
        };
        dFromInput.addEventListener('blur', handleFromInput);
        dFromInput.addEventListener('keyup', (e) => {
            if (e.key === 'Enter') {
                handleFromInput();
                dFromInput.blur();
            }
        });
    }

    // Edición manual de fecha Hasta
    const dToInput = document.getElementById('dateDisplayTo');
    if (dToInput) {
        const handleToInput = () => {
            const parsed = parseUserDateInput(dToInput.value);
            if (parsed) {
                dToInput.value = parsed.display;
                const pTo = document.getElementById('datePickerTo');
                if (pTo) pTo.value = parsed.iso;
                refreshAllViews();
            }
        };
        dToInput.addEventListener('blur', handleToInput);
        dToInput.addEventListener('keyup', (e) => {
            if (e.key === 'Enter') {
                handleToInput();
                dToInput.blur();
            }
        });
    }

    const monthSelElem = document.getElementById('monthSelect');
    if (monthSelElem) {
        monthSelElem.addEventListener('change', (e) => {
            currentMonth = parseInt(e.target.value);
            syncDateRangeUI(currentYear, currentMonth);
            refreshAllViews();
        });
    }

    const yearSelElem = document.getElementById('yearSelect');
    if (yearSelElem) {
        yearSelElem.addEventListener('change', (e) => {
            currentYear = parseInt(e.target.value);
            ensureScheduleForYear(currentYear);
            autoAssignRestReliefs();
            saveAppState();
            syncDateRangeUI(currentYear, currentMonth);
            refreshAllViews();
        });
    }

    // Listener del botón multiselect (toggle menú)
    const btnMultiSelect = document.getElementById('btnMultiSelectSedes');
    const multiMenu = document.getElementById('multiSelectSedesMenu');
    if (btnMultiSelect && multiMenu) {
        btnMultiSelect.addEventListener('click', (e) => {
            e.stopPropagation();
            const isVisible = multiMenu.style.display !== 'none';
            multiMenu.style.display = isVisible ? 'none' : 'block';
        });
        document.addEventListener('click', (e) => {
            if (!btnMultiSelect.contains(e.target) && !multiMenu.contains(e.target)) {
                multiMenu.style.display = 'none';
            }
        });
    }
    // Botón "Marcar Todas"
    const btnSelectAll = document.getElementById('btnSelectAllSedesToggle');
    if (btnSelectAll) {
        btnSelectAll.addEventListener('click', () => {
            selectedContractFilter = 'ALL';
            populateContractDropdowns();
            refreshAllViews();
        });
    }

    // Botón "Desmarcar Todas" / "Borrar Todas"
    const btnClearAll = document.getElementById('btnClearAllSedesToggle');
    if (btnClearAll) {
        btnClearAll.addEventListener('click', () => {
            selectedContractFilter = 'NONE';
            populateContractDropdowns();
            refreshAllViews();
        });
    }

    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const targetBtn = e.currentTarget;
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            targetBtn.classList.add('active');
            activeTab = targetBtn.dataset.tab;
            refreshAllViews();
        });
    });

    document.getElementById('btnExportExcel').addEventListener('click', exportToExcel);

    const btnReset = document.getElementById('btnResetDefaults');
    if (btnReset) {
        btnReset.addEventListener('click', resetToDefaults);
    }

    const btnConfirmReset = document.getElementById('btnConfirmResetAction');
    if (btnConfirmReset) {
        btnConfirmReset.addEventListener('click', executeResetToDefaults);
    }

    const desiredSelect = document.getElementById('desiredReliefSelect');
    if (desiredSelect) {
        desiredSelect.value = String(desiredReliefPoolSize);
        desiredSelect.addEventListener('change', (e) => {
            desiredReliefPoolSize = parseInt(e.target.value) || 1;
            saveAppState();
            renderKPIs();
        });
    }

    const btnAddGuardElem = document.getElementById('btnAddGuard');
    if (btnAddGuardElem) {
        btnAddGuardElem.addEventListener('click', () => {
            populateContractDropdowns();
            setGuardModalMode('CREATE');
            const modal = document.getElementById('addGuardModal');
            if (modal) modal.classList.add('active');
        });
    }

    const btnGuardModeCreate = document.getElementById('btnGuardModeCreate');
    if (btnGuardModeCreate) {
        btnGuardModeCreate.addEventListener('click', () => {
            setGuardModalMode('CREATE');
        });
    }

    const btnGuardModeEdit = document.getElementById('btnGuardModeEdit');
    if (btnGuardModeEdit) {
        btnGuardModeEdit.addEventListener('click', () => {
            setGuardModalMode('EDIT');
        });
    }

    const guardSearchInput = document.getElementById('guardSearchInput');
    if (guardSearchInput) {
        guardSearchInput.addEventListener('input', (e) => {
            filterGuardsForModalSearch(e.target.value);
        });
    }

    const guardSearchSelect = document.getElementById('guardSearchSelect');
    if (guardSearchSelect) {
        guardSearchSelect.addEventListener('change', (e) => {
            const guardId = e.target.value;
            const guard = guardsState.find(g => g.id === guardId);
            if (guard) {
                loadGuardIntoModalForm(guard);
            }
        });
    }

    const newContractSelect = document.getElementById('newContract');
    if (newContractSelect) {
        newContractSelect.addEventListener('change', () => {
            updatePostSelectForNewGuard();
        });
    }

    const newTypeSelect = document.getElementById('newType');
    if (newTypeSelect) {
        newTypeSelect.addEventListener('change', (e) => {
            const contractSelect = document.getElementById('newContract');
            if (e.target.value === 'RELIEVISTA') {
                contractSelect.value = 'RELIEVISTA';
                contractSelect.disabled = true;
            } else {
                contractSelect.disabled = false;
                if (contractSelect.value === 'RELIEVISTA') {
                    const firstValidOption = Array.from(contractSelect.options).find(opt => opt.value !== 'RELIEVISTA');
                    if (firstValidOption) contractSelect.value = firstValidOption.value;
                }
            }
            updatePostSelectForNewGuard();
        });
    }

    const btnAddContractElem = document.getElementById('btnAddContract');
    if (btnAddContractElem) {
        btnAddContractElem.addEventListener('click', () => {
            const container = document.getElementById('newContractPostsContainer');
            if (container) {
                container.innerHTML = '';
                container.appendChild(createPostInputRow({ name: 'Portería 1', rotationPattern: '2D-2N-2X' }));
                updateCalcSummary(container, document.getElementById('newContractCalcSummary'));
            }
            const modal = document.getElementById('addContractModal');
            if (modal) modal.classList.add('active');
        });
    }

    document.getElementById('btnManageContracts').addEventListener('click', () => {
        populateContractDropdowns();
        const editSelect = document.getElementById('editContractSelect');
        if (editSelect.options.length > 0) {
            loadContractIntoEditForm(editSelect.value);
        }
        document.getElementById('manageContractsModal').classList.add('active');
    });

    document.getElementById('editContractSelect').addEventListener('change', (e) => {
        loadContractIntoEditForm(e.target.value);
    });

    // Delegación de eventos para eliminar filas de puestos en modales y cambios de rotación por puesto
    document.addEventListener('click', (e) => {
        if (e.target && e.target.classList.contains('btn-remove-post')) {
            const row = e.target.closest('.post-input-row');
            const container = row.parentElement;
            if (container.children.length > 1) {
                row.remove();
                if (container.id === 'newContractPostsContainer') {
                    updateCalcSummary(container, document.getElementById('newContractCalcSummary'));
                } else if (container.id === 'editContractPostsContainer') {
                    updateCalcSummary(container, document.getElementById('editContractCalcSummary'));
                }
            } else {
                alert('Debe conservar al menos 1 puesto de trabajo por sede.');
            }
        }
    });

    document.addEventListener('change', (e) => {
        if (e.target && e.target.classList.contains('post-scheme-select')) {
            const row = e.target.closest('.post-input-row');
            if (row && row.parentElement) {
                const container = row.parentElement;
                if (container.id === 'newContractPostsContainer') {
                    updateCalcSummary(container, document.getElementById('newContractCalcSummary'));
                } else if (container.id === 'editContractPostsContainer') {
                    updateCalcSummary(container, document.getElementById('editContractCalcSummary'));
                }
            }
        }
    });

    // Agregar nuevo campo de puesto en modal de creación
    document.getElementById('btnAddPostFieldNew').addEventListener('click', () => {
        const container = document.getElementById('newContractPostsContainer');
        const count = container.children.length + 1;
        container.appendChild(createPostInputRow({ name: `Portería ${count}`, rotationPattern: '2D-2N-2X' }));
        updateCalcSummary(container, document.getElementById('newContractCalcSummary'));
    });

    // Agregar nuevo campo de puesto en modal de edición
    document.getElementById('btnAddPostFieldEdit').addEventListener('click', () => {
        const container = document.getElementById('editContractPostsContainer');
        const count = container.children.length + 1;
        container.appendChild(createPostInputRow({ name: `Puesto ${count}`, rotationPattern: '2D-2N-2X' }));
        updateCalcSummary(container, document.getElementById('editContractCalcSummary'));
    });

    document.querySelectorAll('.close-modal-btn').forEach(btn => {
        btn.addEventListener('click', closeModal);
    });

    // Form Add / Edit Guard (Creación y Edición Unificada)
    document.getElementById('addGuardForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const cedula = document.getElementById('newCedula').value.trim();
        const rawName = document.getElementById('newName').value.trim();
        const type = document.getElementById('newType').value;
        let contractId = document.getElementById('newContract').value;
        const startDate = document.getElementById('newGuardStartDate').value || '2026-01-01';

        // 🛑 REGLA 2: No se permiten dos vigilantes con la misma cédula en modo creación
        if (currentGuardModalMode === 'CREATE') {
            const existingGuard = guardsState.find(g => g.cedula.trim() === cedula);
            if (existingGuard) {
                alert(`⚠️ Error: Ya existe un vigilante registrado con la Cédula ${cedula} (${existingGuard.name}). No se permiten cédulas duplicadas.`);
                return;
            }
        }

        // 🛑 REGLA 1: Si es Comodín (RELIEVISTA), no asociar a ninguna sede fija
        if (type === 'RELIEVISTA') {
            contractId = 'RELIEVISTA';
        }

        const contract = contractsState.find(c => c.id === contractId);
        let rotationPattern = (type === 'RELIEVISTA') ? 'COMODIN' : '2D-2N-2X';
        let postId = document.getElementById('newGuardPostSelect') ? document.getElementById('newGuardPostSelect').value : '';

        if (type !== 'RELIEVISTA' && contract) {
            const foundPost = (contract.posts && Array.isArray(contract.posts)) ? contract.posts.find(p => typeof p === 'object' && p.id === postId) : null;
            if (foundPost) {
                rotationPattern = foundPost.rotationPattern || '2D-2N-2X';
            } else {
                rotationPattern = contract.defaultRotationPattern || '2D-2N-2X';
            }
        }

        let rotationOffset = 0;
        if (type !== 'RELIEVISTA' && contract) {
            const existingPostGuards = guardsState.filter(g => g.contractId === contractId && (g.postId === postId || (!g.postId && postId === '')) && g.type === 'FIJO' && g.id !== currentEditingGuardId);
            const postGuardIndex = existingPostGuards.length;

            if (rotationPattern === '2D-2N-2X') {
                rotationOffset = (postGuardIndex % 3) * 2;
            } else if (rotationPattern === '4D-4N-2X') {
                rotationOffset = (postGuardIndex % 2) * 4;
            } else if (rotationPattern.startsWith('SOLO_')) {
                rotationOffset = (postGuardIndex % 2) * 5;
            }
        }

        const cleanName = rawName.replace(/\s*\(Comodín\)/gi, '').trim();
        const finalName = (type === 'RELIEVISTA') ? `${cleanName} (Comodín)` : cleanName;

        if (currentGuardModalMode === 'EDIT' && currentEditingGuardId) {
            const guard = guardsState.find(g => g.id === currentEditingGuardId);
            if (guard) {
                guard.name = finalName;
                guard.type = type;
                guard.contractId = contractId;
                guard.postId = postId;
                guard.rotationPattern = rotationPattern;
                guard.rotationOffset = rotationOffset;
                guard.startDate = startDate;

                masterSchedule[guard.id] = masterSchedule[guard.id] || {};
                for (let m = 0; m < 12; m++) {
                    const rot = generateRotationSchedule(guard, currentYear, m);
                    Object.assign(masterSchedule[guard.id], rot);
                }

                if (contract) ensureContractGuards(contract);

                saveAppState();
                closeModal();
                refreshAllViews();
                alert(`✓ Vigilante ${finalName} actualizado exitosamente (${type === 'RELIEVISTA' ? 'Pool Comodines' : contract.name}).`);
                return;
            }
        }

        const newId = `V${String(guardsState.length + 1).padStart(3, '0')}`;
        const newGuard = {
            id: newId,
            cedula,
            name: finalName,
            type,
            contractId,
            postId,
            rotationPattern,
            rotationOffset,
            startDate
        };

        guardsState.push(newGuard);
        masterSchedule[newId] = {};
        for (let m = 0; m < 12; m++) {
            const rot = generateRotationSchedule(newGuard, currentYear, m);
            Object.assign(masterSchedule[newId], rot);
        }

        if (contract) ensureContractGuards(contract);

        saveAppState();
        closeModal();
        refreshAllViews();
        alert(`✓ Vigilante ${finalName} creado exitosamente como ${type === 'RELIEVISTA' ? 'Comodín (Pool sin sede fija)' : contract ? contract.name : 'Sede'}.`);
    });

    // Form Add Contract (Crear Negocio/Sede con Puestos y Rotación por Puesto)
    document.getElementById('addContractForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const name = document.getElementById('newContractName').value.trim();
        const startDate = document.getElementById('newContractStartDate').value || '2026-01-01';
        const id = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
        const postsContainer = document.getElementById('newContractPostsContainer');
        const posts = getPostsFromContainer(postsContainer, id);
        const totalPosts = posts.length;

        const defaultRotationPattern = posts[0] ? posts[0].rotationPattern : '2D-2N-2X';
        const postType = defaultRotationPattern.startsWith('SOLO_DIA') ? '12_DIA' : (defaultRotationPattern.startsWith('SOLO_NOCHE') ? '12_NOCHE' : '24_7');

        const tempContract = { id, name, posts, totalPosts };
        const guardsNeeded = getGuardsNeededForContract(tempContract);

        const newContract = {
            id,
            name,
            startDate,
            postType,
            defaultRotationPattern,
            isCustomUserScheme: true,
            totalPosts,
            posts,
            guardsNeeded,
            description: `Servicio con ${totalPosts} puesto(s) configurados por rotación individual desde ${startDate}`
        };

        contractsState.push(newContract);
        ensureContractGuards(newContract, false);
        saveAppState();
        populateContractDropdowns();
        closeModal();
        refreshAllViews();
        alert(`✓ Sede "${name}" creada exitosamente desde ${startDate} con ${totalPosts} puesto(s) de trabajo.`);
    });

    // Form Edit Contract (Guardar cambios de Sede, Puestos y Rotación por Puesto)
    document.getElementById('editContractForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const contractId = document.getElementById('editContractSelect').value;
        const contract = contractsState.find(c => c.id === contractId);
        if (!contract) return;

        const newName = document.getElementById('editContractName').value.trim();
        const newStartDate = document.getElementById('editContractStartDate').value || '2026-01-01';
        const postsContainer = document.getElementById('editContractPostsContainer');
        const newPosts = getPostsFromContainer(postsContainer, contractId);
        const newTotalPosts = newPosts.length;

        const defaultRotationPattern = newPosts[0] ? newPosts[0].rotationPattern : '2D-2N-2X';
        const postType = defaultRotationPattern.startsWith('SOLO_DIA') ? '12_DIA' : (defaultRotationPattern.startsWith('SOLO_NOCHE') ? '12_NOCHE' : '24_7');

        contract.name = newName;
        contract.startDate = newStartDate;
        contract.defaultRotationPattern = defaultRotationPattern;
        contract.isCustomUserScheme = true;
        contract.postType = postType;
        contract.posts = newPosts;
        contract.totalPosts = newTotalPosts;
        contract.guardsNeeded = getGuardsNeededForContract(contract);

        ensureContractGuards(contract, false);
        saveAppState();

        populateContractDropdowns();
        closeModal();
        refreshAllViews();
        alert(`Sede "${newName}" actualizada (Vigencia desde ${newStartDate}).`);
    });

    // Eliminar Sede
    document.getElementById('btnDeleteContract').addEventListener('click', () => {
        const contractId = document.getElementById('editContractSelect').value;
        const contract = contractsState.find(c => c.id === contractId);
        if (!contract) return;

        if (confirm(`¿Estás seguro de eliminar la sede "${contract.name}"? Los vigilantes asignados quedarán sin sede.`)) {
            contractsState = contractsState.filter(c => c.id !== contractId);
            guardsState.forEach(g => {
                if (g.contractId === contractId) {
                    g.contractId = 'RELIEVISTA';
                    g.type = 'RELIEVISTA';
                    g.rotationPattern = 'COMODIN';
                }
            });

            saveAppState();
            populateContractDropdowns();
            closeModal();
            refreshAllViews();
            alert(`Sede "${contract.name}" eliminada.`);
        }
    });

    // Botón y Formulario de Intercambio / Traslado de Vigilantes
    const btnSwap = document.getElementById('btnSwapGuards');
    if (btnSwap) {
        btnSwap.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openSwapGuardsModal();
        });
    }

    const swapForm = document.getElementById('swapGuardsForm');
    if (swapForm) {
        swapForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const g1Id = document.getElementById('swapGuard1Select').value;
            const g2Id = document.getElementById('swapGuard2Select').value;
            const startDay = parseInt(document.getElementById('swapStartDaySelect').value) || 16;

            executeGuardSwap(g1Id, g2Id, startDay);
            closeModal();
            alert(`✓ Intercambio de sede ejecutado exitosamente a partir del Día ${startDay}. Las mallas y horas efectivamente trabajadas han sido actualizadas.`);
        });
    }
}

export function openSwapGuardsModal(preselectGuardId = null) {
    const modal = document.getElementById('swapGuardsModal');
    const select1 = document.getElementById('swapGuard1Select');
    const select2 = document.getElementById('swapGuard2Select');
    const daySelect = document.getElementById('swapStartDaySelect');
    const summary = document.getElementById('swapPreviewSummary');

    let guardsHTML = '';
    guardsState.forEach(g => {
        const contract = contractsState.find(c => c.id === g.contractId) || { name: 'Sin Asignar' };
        guardsHTML += `<option value="${g.id}">${g.name} (${g.type} - ${contract.name})</option>`;
    });

    select1.innerHTML = guardsHTML;
    select2.innerHTML = guardsHTML;

    if (preselectGuardId && guardsState.some(g => g.id === preselectGuardId)) {
        select1.value = preselectGuardId;
        const other = guardsState.find(g => g.id !== preselectGuardId);
        if (other) select2.value = other.id;
    } else if (guardsState.length >= 2) {
        select2.selectedIndex = 1;
    }

    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    let daysHTML = '';
    for (let d = 1; d <= daysInMonth; d++) {
        const dateObj = new Date(currentYear, currentMonth, d);
        const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
        daysHTML += `<option value="${d}" ${d === 16 ? 'selected' : ''}>Día ${d} (${dayNames[dateObj.getDay()]} ${d} de Julio)</option>`;
    }
    daySelect.innerHTML = daysHTML;

    const updatePreview = () => {
        const g1 = guardsState.find(g => g.id === select1.value);
        const g2 = guardsState.find(g => g.id === select2.value);
        const startDay = parseInt(daySelect.value) || 16;

        if (!g1 || !g2 || g1.id === g2.id) {
            summary.innerHTML = `<span style="color:#f87171;">⚠️ Debes seleccionar dos vigilantes distintos para realizar el traslado / intercambio.</span>`;
            return;
        }

        const c1 = contractsState.find(c => c.id === g1.contractId) || { name: 'Sede A' };
        const c2 = contractsState.find(c => c.id === g2.contractId) || { name: 'Sede B' };

        const sch1 = masterSchedule[g1.id] || {};
        const sch2 = masterSchedule[g2.id] || {};

        const p1 = calculateGuardPayroll(g1, sch1, currentYear, currentMonth);
        const p2 = calculateGuardPayroll(g2, sch2, currentYear, currentMonth);

        summary.innerHTML = `
            <strong>🔄 Resumen Operativo del Traslado (A partir del Día ${startDay}):</strong><br>
            • <strong>${g1.name}</strong>: Pasa de <em>${c1.name}</em> a <em>${c2.name}</em> a partir del día ${startDay}. Horas efectivas proyectadas en el mes: <strong>${p1.totalWorkedHours}h</strong>.<br>
            • <strong>${g2.name}</strong>: Pasa de <em>${c2.name}</em> a <em>${c1.name}</em> a partir del día ${startDay}. Horas efectivas proyectadas en el mes: <strong>${p2.totalWorkedHours}h</strong>.<br>
            <span style="font-size:0.75rem; color:#a5b4fc; margin-top:0.3rem; display:block;">
                ✓ Los turnos laborados antes del día ${startDay} se conservan en la sede origen. Todas las horas trabajadas se acumulan sin causar traumatismo en el servicio.
            </span>
        `;
    };

    select1.onchange = updatePreview;
    select2.onchange = updatePreview;
    daySelect.onchange = updatePreview;
    updatePreview();

    modal.classList.add('active');
}

export function executeGuardSwap(guard1Id, guard2Id, startDay) {
    const g1 = guardsState.find(g => g.id === guard1Id);
    const g2 = guardsState.find(g => g.id === guard2Id);
    if (!g1 || !g2 || g1.id === g2.id) return;

    const contract1Id = g1.contractId;
    const contract2Id = g2.contractId;
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();

    for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

        if (day < startDay) {
            guardDailyContractMap[`${g1.id}_${dateStr}`] = contract1Id;
            guardDailyContractMap[`${g2.id}_${dateStr}`] = contract2Id;
        } else {
            guardDailyContractMap[`${g1.id}_${dateStr}`] = contract2Id;
            guardDailyContractMap[`${g2.id}_${dateStr}`] = contract1Id;

            // Intercambiar turnos programados en masterSchedule a partir del día de inicio
            const shift1 = masterSchedule[g1.id]?.[dateStr] || 'X';
            const shift2 = masterSchedule[g2.id]?.[dateStr] || 'X';

            masterSchedule[g1.id] = masterSchedule[g1.id] || {};
            masterSchedule[g2.id] = masterSchedule[g2.id] || {};

            masterSchedule[g1.id][dateStr] = shift2;
            masterSchedule[g2.id][dateStr] = shift1;
        }
    }

    saveAppState();
    refreshAllViews();
}

function refreshAllViews() {
    renderKPIs();
    const rosterSec = document.getElementById('rosterSection');
    const guardsSec = document.getElementById('guardsSection');
    const payrollSec = document.getElementById('payrollSection');
    const coverageSec = document.getElementById('coverageSection');

    rosterSec.style.display = 'none';
    guardsSec.style.display = 'none';
    payrollSec.style.display = 'none';
    coverageSec.style.display = 'none';

    if (activeTab === 'ROSTER') {
        rosterSec.style.display = 'block';
        renderRosterGrid();
    } else if (activeTab === 'GUARDS') {
        guardsSec.style.display = 'block';
        renderGuardsDirectory();
    } else if (activeTab === 'PAYROLL') {
        payrollSec.style.display = 'block';
        renderPayrollReport();
    } else if (activeTab === 'COVERAGE') {
        coverageSec.style.display = 'block';
        renderCoverageAudit();
    }
}

function autoAssignRelievistasToMissingFixedPosts() {
    // Autocompletado automático deshabilitado: todas las asignaciones son 100% manuales por el usuario
    return;
}

function renderKPIs() {
    autoAssignRelievistasToMissingFixedPosts();

    const totalGuards = guardsState.length;

    let fijosNeeded = 0;
    let fijosDeficit = 0;
    const missingSedes = [];

    contractsState.forEach(c => {
        if (c.id === 'RELIEVISTA') return;
        const neededForC = getGuardsNeededForContract(c);
        fijosNeeded += neededForC;
        const assignedForC = guardsState.filter(g => g.contractId === c.id && g.type === 'FIJO').length;

        if (assignedForC < neededForC) {
            const def = neededForC - assignedForC;
            fijosDeficit += def;
            missingSedes.push(`${c.name} (-${def})`);
        }
    });

    const fijosAssigned = guardsState.filter(g => g.type === 'FIJO').length;
    const relievistasAssigned = guardsState.filter(g => g.type === 'RELIEVISTA').length;

    const desiredSelect = document.getElementById('desiredReliefSelect');
    if (desiredSelect && desiredSelect.value !== String(desiredReliefPoolSize)) {
        desiredSelect.value = String(desiredReliefPoolSize);
    }

    const relievistasDeficit = Math.max(0, desiredReliefPoolSize - relievistasAssigned);
    const totalNeeded = fijosNeeded + desiredReliefPoolSize; // 28 fijos + 5 comodines = 33
    const totalDeficit = fijosDeficit + relievistasDeficit;

    const elTotal = document.getElementById('kpiTotalGuards');
    if (elTotal) elTotal.innerText = `${totalGuards} / ${totalNeeded}`;
    
    const elTotalBadge = document.getElementById('kpiTotalBadge');
    if (elTotalBadge) elTotalBadge.innerText = `${totalGuards} Contratados de ${totalNeeded} Requeridos`;

    const elFijos = document.getElementById('kpiFijos');
    if (elFijos) elFijos.innerText = `${fijosAssigned} / ${fijosNeeded}`;

    const elRelievistas = document.getElementById('kpiRelievistas');
    if (elRelievistas) elRelievistas.innerText = `${relievistasAssigned} / ${desiredReliefPoolSize}`;

    const diagVal = document.getElementById('kpiDiagnosisValue');
    const diagBadge = document.getElementById('kpiDiagnosisBadge');

    if (diagVal && diagBadge) {
        if (totalDeficit > 0) {
            diagVal.innerText = `Faltan ${totalDeficit}`;
            diagVal.style.color = '#ef4444';
            diagBadge.className = 'kpi-badge bg-red-500/20 text-red-300';
            
            let msg = '🔴 ';
            if (fijosDeficit > 0 && relievistasDeficit > 0) {
                msg += `Faltan ${fijosDeficit} Fijo(s) [${missingSedes.join(', ')}] + ${relievistasDeficit} Comodín(es) libre(s)`;
            } else if (fijosDeficit > 0) {
                msg += `Faltan ${fijosDeficit} Fijo(s) en sedes [${missingSedes.join(', ')}]`;
            } else {
                msg += `Faltan ${relievistasDeficit} Comodín(es) libre(s) · Fijos OK`;
            }
            diagBadge.innerText = msg;
        } else if (totalGuards > totalNeeded) {
            const excess = totalGuards - totalNeeded;
            diagVal.innerText = `Sobran ${excess}`;
            diagVal.style.color = '#f59e0b';
            diagBadge.className = 'kpi-badge bg-amber-500/20 text-amber-300';
            diagBadge.innerText = `⚠️ Excedente +${excess} sobre lo requerido`;
        } else {
            diagVal.innerText = `100% Óptimo`;
            diagVal.style.color = '#10b981';
            diagBadge.className = 'kpi-badge bg-emerald-500/20 text-emerald-300';
            diagBadge.innerText = `✓ Plantilla Óptima (${fijosNeeded} Fijos + ${desiredReliefPoolSize} Comodín OK)`;
        }
    }

    let monthlyNovelties = 0;
    const dateRange = getDateRangeArray();

    guardsState.forEach(guard => {
        const sch = masterSchedule[guard.id] || {};
        dateRange.forEach(item => {
            if (NOVELTIES_CATALOG[sch[item.dateStr]]) {
                monthlyNovelties++;
            }
        });
    });

    document.getElementById('kpiNovelties').innerText = monthlyNovelties;
}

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

function renderRosterGrid() {
    const tableHeader = document.getElementById('tableHeader');
    const tableBody = document.getElementById('tableBody');

    const dateRange = getDateRangeArray();

    let headerHTML = `
        <th class="sticky-col">Vigilante / Sede</th>
        <th style="min-width:130px">Puesto de Trabajo</th>
    `;

    const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const monthNamesShort = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];

    dateRange.forEach((item, idx) => {
        const { dateStr, dateObj, day, month } = item;
        const dayOfWeekStr = dayNames[dateObj.getDay()];
        const isSun = isSunday(dateObj);
        const isHol = isHoliday(dateStr);

        const isFirstCol = (idx === 0);
        const isNewMonth = (idx > 0 && month !== dateRange[idx - 1].month);
        const showMonthLabel = isFirstCol || isNewMonth;

        let cellClass = '';
        if (isHol) cellClass = 'th-holiday';
        else if (isSun) cellClass = 'th-sun';

        let borderStyle = isNewMonth ? 'border-left: 2px solid #ffffff !important;' : '';

        const monthLabelHTML = showMonthLabel
            ? `<div style="font-size:0.62rem; font-weight:800; color:#38bdf8; text-transform:uppercase; letter-spacing:0.04em; line-height:1; margin-bottom:2px;">${monthNamesShort[month]}</div>`
            : '';

        headerHTML += `
            <th class="day-col ${cellClass}" style="${borderStyle}" title="${isHol ? 'Festivo Oficial Colombia' : ''}">
                ${monthLabelHTML}
                <div style="font-size:0.7rem; opacity:0.9;">${dayOfWeekStr}</div>
                <div style="font-size:0.95rem; font-weight:700; line-height:1.1;">${day}</div>
                ${isHol ? '<span class="th-holiday-title">★</span>' : ''}
            </th>
        `;
    });

    headerHTML += `<th style="min-width:90px">Tot. Horas</th>`;
    tableHeader.innerHTML = `<tr>${headerHTML}</tr>`;

    let filteredGuards = guardsState;
    if (selectedContractFilter === 'NONE') {
        filteredGuards = [];
    } else if (selectedContractFilter !== 'ALL') {
        filteredGuards = guardsState.filter(g => {
            if (isContractSelected(g.contractId)) return true;
            if (g.type === 'RELIEVISTA' && isContractSelected('RELIEVISTA')) return true;

            for (const item of dateRange) {
                const dateStr = item.dateStr;
                const dailyContract = guardDailyContractMap[`${g.id}_${dateStr}`];
                if (dailyContract && isContractSelected(dailyContract)) return true;

                if (g.type === 'RELIEVISTA') {
                    const sch = masterSchedule[g.id] || {};
                    const shift = sch[dateStr];
                    if (shift === 'D-REL' || shift === 'N-REL' || shift === 'IN-D-REL' || shift === 'IN-N-REL') {
                        const relContract = reliefContractMap[`${g.id}_${dateStr}`];
                        if (relContract && isContractSelected(relContract)) {
                            return true;
                        }
                    }
                }
            }
            return false;
        });
    }

    let allDisplayGuards = [...filteredGuards];

    // Para cada contrato (respetando el filtro), agregar filas vacantes por cada fijo faltante
    contractsState.forEach(contract => {
        if (contract.id === 'RELIEVISTA') return;
        if (!isContractSelected(contract.id)) return;

        const needed = getGuardsNeededForContract(contract);
        const assignedFixed = guardsState.filter(g => g.contractId === contract.id && g.type === 'FIJO');

        if (assignedFixed.length < needed) {
            const deficit = needed - assignedFixed.length;
            const postsList = (contract.posts && contract.posts.length > 0) ? contract.posts : ['Portería Principal'];

            for (let k = 0; k < deficit; k++) {
                const slotIndex = assignedFixed.length + k;
                const postIdx = Math.floor(slotIndex / 3) % postsList.length;
                const postObj = postsList[postIdx];
                const postName = (typeof postObj === 'object' && postObj !== null) ? (postObj.name || postObj.id) : (postObj || `Puesto ${postIdx + 1}`);

                allDisplayGuards.push({
                    id: `VACANTE_${contract.id}_${k}`,
                    name: `⚠️ VACANTE (Fijo Faltante)`,
                    cedula: '—',
                    contractId: contract.id,
                    type: 'VACANTE',
                    isVacant: true,
                    postNameDisplay: postName
                });
            }
        }
    });

    allDisplayGuards.sort((a, b) => (a.contractId > b.contractId ? 1 : -1));

    let bodyHTML = '';

    allDisplayGuards.forEach(guard => {
        const contract = contractsState.find(c => c.id === guard.contractId) || { name: 'Sin Asignar' };

        if (guard.isVacant) {
            const typeBadgeInline = `<span class="shift-badge bg-red-500/20 text-red-400 border-red-500/40" style="font-size:0.65rem; padding:0.1rem 0.35rem; margin-left:0.4rem; display:inline-block; vertical-align:middle;">FALTA FIJO</span>`;
            const postBadge = `<span class="shift-badge bg-red-500/20 text-red-300 border-red-500/40" style="font-size:0.72rem; padding:0.25rem 0.5rem; white-space:nowrap; font-weight:600;">📍 ${guard.postNameDisplay}</span>`;

            let rowHTML = `
                <tr style="background:rgba(239,68,68,0.04);">
                    <td class="sticky-col" style="border-left:3px solid #ef4444;">
                        <div style="display:flex; align-items:center;">
                            <span class="guard-name" style="color:#fca5a5;">${guard.name}</span>
                            ${typeBadgeInline}
                        </div>
                        <span class="guard-meta" style="color:#ef4444;">Sin Asignar | ${contract.name}</span>
                    </td>
                    <td>${postBadge}</td>
            `;

            dateRange.forEach((item, idx) => {
                const { dateObj, dateStr, month } = item;
                const isSun = isSunday(dateObj);
                const isHol = isHoliday(dateStr);
                const isNewMonth = (idx > 0 && month !== dateRange[idx - 1].month);

                let dayBgClass = '';
                if (isHol) dayBgClass = 'td-holiday';
                else if (isSun) dayBgClass = 'td-sun';

                let borderStyle = isNewMonth ? 'border-left: 2px solid #ffffff !important;' : '';

                rowHTML += `
                    <td class="day-col ${dayBgClass}" style="${borderStyle}">
                        <div class="cell-shift" 
                             style="background:rgba(239,68,68,0.18); border:1px dashed rgba(239,68,68,0.55); color:#fca5a5; font-weight:700; cursor:not-allowed;"
                             title="Puesto Vacante — Falta Vigilante Fijo en ${guard.postNameDisplay} (${contract.name})">
                            X
                        </div>
                    </td>
                `;
            });

            rowHTML += `
                <td style="font-weight:700; color:#ef4444; font-size:0.75rem;">Sin Asignar</td>
                </tr>
            `;

            bodyHTML += rowHTML;
            return;
        }

        const sch = masterSchedule[guard.id] || {};
        const payroll = calculateGuardPayroll(guard, sch, currentYear, currentMonth, dateRange);

        const typeBadgeInline = guard.type === 'FIJO' 
            ? `<span class="shift-badge bg-blue-500/20 text-blue-300 border-blue-500/40" style="font-size:0.65rem; padding:0.1rem 0.35rem; margin-left:0.4rem; display:inline-block; vertical-align:middle;">FIJO</span>`
            : `<span class="shift-badge bg-emerald-500/20 text-emerald-300 border-emerald-500/40" style="font-size:0.65rem; padding:0.1rem 0.35rem; margin-left:0.4rem; display:inline-block; vertical-align:middle;">COMODÍN</span>`;

        let postNameDisplay = 'Pool Comodines';
        if (guard.type === 'FIJO' && contract.id !== 'RELIEVISTA') {
            if (guard.postId) {
                const foundPost = (contract.posts && Array.isArray(contract.posts)) ? contract.posts.find(p => typeof p === 'object' ? p.id === guard.postId : p === guard.postId) : null;
                if (foundPost) {
                    postNameDisplay = typeof foundPost === 'object' ? foundPost.name : foundPost;
                } else {
                    postNameDisplay = guard.postId;
                }
            } else {
                const fixedInContract = guardsState.filter(g => g.contractId === contract.id && g.type === 'FIJO');
                const guardIndexInContract = fixedInContract.findIndex(g => g.id === guard.id);
                const postsList = contract.posts && contract.posts.length > 0 ? contract.posts : ['Portería Principal'];
                const pIdx = guardIndexInContract >= 0 ? Math.floor(guardIndexInContract / 3) % postsList.length : 0;
                const rawP = postsList[pIdx];
                postNameDisplay = typeof rawP === 'object' ? rawP.name : (rawP || `Puesto ${pIdx + 1}`);
            }
        }
        if (typeof postNameDisplay === 'object' && postNameDisplay !== null) {
            postNameDisplay = postNameDisplay.name || 'Portería 1';
        }

        const postBadge = `
            <span class="shift-badge bg-indigo-500/20 text-indigo-200 border-indigo-500/40" style="font-size:0.72rem; padding:0.25rem 0.5rem; white-space:nowrap; font-weight:600;">
                📍 ${postNameDisplay}
            </span>
        `;

        let rowHTML = `
            <tr>
                <td class="sticky-col">
                    <div style="display:flex; align-items:center;">
                        <span class="guard-name">${guard.name}</span>
                        ${typeBadgeInline}
                    </div>
                    <span class="guard-meta">C.C. ${guard.cedula} | ${contract.name}</span>
                </td>
                <td>${postBadge}</td>
        `;

        dateRange.forEach((item, idx) => {
            const { dateObj, dateStr, month } = item;
            let shiftCode = sch[dateStr] || 'X';

            let activeContractOnDate = guard.contractId;
            if (guard.type === 'RELIEVISTA') {
                activeContractOnDate = reliefContractMap[`${guard.id}_${dateStr}`] || 'RELIEVISTA';
            } else {
                activeContractOnDate = guardDailyContractMap[`${guard.id}_${dateStr}`] || guard.contractId;
            }

            let isBelongingToSelectedFilter = true;

            if (selectedContractFilter !== 'ALL' && selectedContractFilter !== 'NONE') {
                if (guard.type === 'RELIEVISTA') {
                    if (activeContractOnDate !== 'RELIEVISTA') {
                        isBelongingToSelectedFilter = isContractSelected(activeContractOnDate);
                    }
                } else {
                    isBelongingToSelectedFilter = isContractSelected(activeContractOnDate);
                }
            }

            const isSun = isSunday(dateObj);
            const isHol = isHoliday(dateStr);

            let dayBgClass = '';
            if (isHol) dayBgClass = 'td-holiday';
            else if (isSun) dayBgClass = 'td-sun';

            const isNewMonth = (idx > 0 && month !== dateRange[idx - 1].month);
            let borderStyle = isNewMonth ? 'border-left: 2px solid #ffffff !important;' : '';

            const guardStart = guard.startDate || '2026-01-01';
            const contractStart = contract.startDate || '2026-01-01';
            const effectiveStart = (guardStart > contractStart) ? guardStart : contractStart;

            if (dateStr < effectiveStart) {
                rowHTML += `
                    <td class="${dayBgClass}" style="${borderStyle}">
                        <div class="cell-shift" 
                             style="background:rgba(255,255,255,0.02); border:1px solid rgba(255,255,255,0.06); cursor:not-allowed; opacity:0.3; color:#6b7280; font-size:0.75rem;"
                             title="${guard.name} — Fecha de ingreso (${effectiveStart}): Inactivo antes de esta fecha">
                            —
                        </div>
                    </td>
                `;
                return;
            }

            if (!isBelongingToSelectedFilter) {
                const otherContract = contractsState.find(c => c.id === activeContractOnDate);
                const otherName = otherContract ? otherContract.name : 'Otra Sede';
                rowHTML += `
                    <td class="${dayBgClass}" style="${borderStyle}">
                        <div class="cell-shift" 
                             style="background:rgba(255,255,255,0.02); border:1px dashed rgba(255,255,255,0.08); cursor:not-allowed; opacity:0.35;"
                             title="${guard.name} — Prestando servicio o trasladado a ${otherName} en esta fecha">
                            <span style="font-size:0.75rem; color:#6b7280;">—</span>
                        </div>
                    </td>
                `;
                return;
            }

            let shiftClass = 'shift-X';
            let labelHTML = shiftCode;
            let cellTitle = NOVELTIES_CATALOG[shiftCode]?.name || SHIFT_TYPES[shiftCode]?.name || shiftCode;

            if (NOVELTIES_CATALOG[shiftCode]) {
                shiftClass = 'shift-NOVELTY';
            } else if (SHIFT_TYPES[shiftCode]) {
                shiftClass = `shift-${shiftCode}`;
            }

            const hasConflict = reliefConflictMap[`${guard.id}_${dateStr}`];
            const isUncoveredRest = (guard.type === 'FIJO' && shiftCode === 'X' && !isFixedGuardRestCovered(guard, dateStr));

            if (guard.type === 'RELIEVISTA' && shiftCode === 'X') {
                cellTitle = `${guard.name} — DISPONIBLE (Libre para asignación de reemplazo, vacaciones o incapacidad)`;
                labelHTML = `<span style="font-weight:700; color:#10b981;" title="${cellTitle}">X</span>`;
            } else if (hasConflict) {
                cellTitle = `${hasConflict.message} — Haz clic para asignar un comodín libre puntual.`;
                labelHTML = `
                    <div style="line-height:1; padding:0.1rem 0;" title="${cellTitle}">
                        <div style="font-size:0.58rem; color:#ef4444; font-weight:800;">⚠️ CONFLICTO</div>
                        <div style="font-size:0.52rem; color:#fca5a5; text-transform:uppercase;">Click Asignar</div>
                    </div>
                `;
            } else if (isUncoveredRest) {
                cellTitle = `${guard.name} — Descanso sin reemplazo asignado el ${dateStr}`;
                labelHTML = `
                    <div style="line-height:1; padding:0.1rem 0;" title="${cellTitle}">
                        <div style="font-size:0.58rem; color:#f97316; font-weight:800;">⚠️ SIN REEMPLAZO</div>
                        <div style="font-size:0.52rem; color:#fdba74; text-transform:uppercase;">Click Asignar</div>
                    </div>
                `;
            } else if (['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(shiftCode)) {
                const targetContractId = reliefContractMap[`${guard.id}_${dateStr}`];
                const targetContract = contractsState.find(c => c.id === targetContractId);
                const sedeName = targetContract ? targetContract.name : (guard.contractId && guard.contractId !== 'RELIEVISTA' ? contractsState.find(c => c.id === guard.contractId)?.name : '');
                const shortSede = targetContract ? targetContract.name.split(' ')[0] : (sedeName ? sedeName.split(' ')[0] : 'Sede');

                const isShiftInsert = shiftCode.startsWith('IN-');
                const displayCode = isShiftInsert ? (shiftCode === 'IN-D-REL' ? 'IN-D ➡️' : 'IN-N ➡️') : shiftCode;
                cellTitle = `${isShiftInsert ? 'Reemplazo + Desplazamiento (+1 Día)' : 'Reemplazo'} (${shiftCode}) en ${sedeName || 'Sede'}`;

                labelHTML = `
                    <div style="line-height:1; padding:0.1rem 0;">
                        <div style="font-size:0.6rem; font-weight:700;">${displayCode}</div>
                        <div style="font-size:0.52rem; font-weight:700; opacity:0.9; text-transform:uppercase; margin-top:1px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:38px;">${shortSede}</div>
                    </div>
                `;
            }

            rowHTML += `
                <td class="day-col ${dayBgClass}" style="${borderStyle}">
                    <div class="cell-shift ${shiftClass}" 
                         title="${cellTitle}"
                         data-guard-id="${guard.id}" 
                         data-date="${dateStr}" 
                         data-shift="${shiftCode}">
                        ${labelHTML}
                    </div>
                </td>
            `;
        });

        rowHTML += `
            <td style="font-weight:700; color:#3b82f6;">${payroll.totalWorkedHours}h</td>
            </tr>
        `;

        bodyHTML += rowHTML;
    });

    tableBody.innerHTML = bodyHTML;

    document.querySelectorAll('.cell-shift').forEach(cell => {
        cell.addEventListener('click', handleCellClick);
    });
}

let directorySearchQuery = '';

function getSortSurnameKey(name) {
    if (!name) return '';
    let clean = name.replace(/\s*\(Comodín\)/gi, '').trim();
    const parts = clean.split(/\s+/);
    if (parts.length <= 1) return clean;
    if (parts.length === 2) return parts[1];
    if (parts.length === 3) return parts[2];
    if (parts.length >= 4) {
        if (clean.includes(' de Jesús ')) {
            return parts[parts.length - 1];
        }
        return parts[parts.length - 2];
    }
    return parts[parts.length - 1];
}

function renderGuardsDirectory() {
    const container = document.getElementById('guardsDirectoryContainer');

    let sedesSummaryHTML = `
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap:1rem; margin-bottom:1.5rem;">
    `;

    contractsState.forEach(c => {
        if (c.id === 'RELIEVISTA') return;
        const postsList = c.posts && c.posts.length > 0 ? c.posts.join(', ') : 'Portería Principal';
        const postsCount = c.posts ? c.posts.length : (c.totalPosts || 1);
        const needed = getGuardsNeededForContract(c);
        const assigned = guardsState.filter(g => g.contractId === c.id && g.type === 'FIJO').length;

        const isOk = assigned >= needed;
        const statusClass = isOk ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' : 'bg-red-500/20 text-red-300 border-red-500/40';
        const statusText = isOk ? '✓ Plantilla Completa' : `⚠️ Faltan ${needed - assigned} Vigilante(s)`;

        sedesSummaryHTML += `
            <div style="background:rgba(17,24,39,0.75); border:1px solid var(--border-color); border-radius:12px; padding:1rem;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                    <strong style="font-size:1rem; color:#fff;">🏢 ${c.name}</strong>
                    <div style="display:flex; gap:0.5rem; align-items:center;">
                        <span class="shift-badge ${statusClass}">${statusText}</span>
                        <button class="btn btn-primary btn-edit-single-contract" data-contract-id="${c.id}" style="padding:0.25rem 0.6rem; font-size:0.75rem; background:linear-gradient(135deg,#3b82f6,#6366f1);">
                            ✏️ Editar Sede y Puestos
                        </button>
                    </div>
                </div>
                <div style="font-size:0.8rem; color:#9ca3af; margin-bottom:0.4rem;">
                    <strong>Puestos de Trabajo (${postsCount}):</strong> ${postsList}
                </div>
                <div style="font-size:0.8rem; color:#e5e7eb;">
                    Vigilantes Asignados: <strong>${assigned}</strong> / <strong>${needed} Requeridos</strong>
                    <span style="font-size:0.75rem; color:#9ca3af;"> (${c.defaultRotationPattern})</span>
                </div>
            </div>
        `;
    });
    sedesSummaryHTML += `</div>`;

    // Filtrar vigilantes según el Contrato / Sede seleccionado en el dropdown superior
    let baseGuards = guardsState;
    if (selectedContractFilter !== 'ALL' && selectedContractFilter !== 'NONE') {
        const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
        baseGuards = guardsState.filter(g => {
            if (isContractSelected(g.contractId)) return true;
            if (g.type === 'RELIEVISTA' && isContractSelected('RELIEVISTA')) return true;
            if (g.type === 'RELIEVISTA') {
                for (let d = 1; d <= daysInMonth; d++) {
                    const dateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
                    if (isContractSelected(guardDailyContractMap[`${g.id}_${dateStr}`])) return true;
                    if (isContractSelected(reliefContractMap[`${g.id}_${dateStr}`])) return true;
                }
            }
            return false;
        });
    }

    // Filtrar vigilantes según la búsqueda por texto en el directorio
    let displayGuards = [...baseGuards];
    if (directorySearchQuery.trim()) {
        const q = directorySearchQuery.toLowerCase().trim();
        displayGuards = displayGuards.filter(g => {
            const contract = contractsState.find(c => c.id === g.contractId) || { name: '' };
            const surname = getSortSurnameKey(g.name).toLowerCase();
            return g.name.toLowerCase().includes(q) ||
                   surname.includes(q) ||
                   g.cedula.includes(q) ||
                   contract.name.toLowerCase().includes(q);
        });
    }

    // Ordenar alfabéticamente por PRIMER APELLIDO
    displayGuards.sort((a, b) => {
        const surnameA = getSortSurnameKey(a.name);
        const surnameB = getSortSurnameKey(b.name);
        return surnameA.localeCompare(surnameB, 'es', { sensitivity: 'base' });
    });

    let searchToolbarHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(17,24,39,0.8); border:1px solid var(--border-color); border-radius:12px; padding:0.85rem 1.25rem; margin-bottom:1.25rem; flex-wrap:wrap; gap:1rem;">
            <div style="display:flex; align-items:center; gap:0.75rem; flex:1; min-width:280px;">
                <span style="font-size:1.1rem; color:#60a5fa;">🔍</span>
                <input type="text" id="guardDirectorySearch" class="form-input" value="${directorySearchQuery}" placeholder="Buscar por nombre o primer apellido (ej. Ospina, Arango, Restrepo)..." style="flex:1; font-size:0.9rem; padding:0.45rem 0.85rem;">
            </div>
            <div style="font-size:0.85rem; color:#9ca3af; white-space:nowrap;">
                Mostrando <strong style="color:#60a5fa; font-size:1rem;">${displayGuards.length}</strong> de <strong style="color:#fff; font-size:1rem;">${guardsState.length}</strong> Vigilantes
            </div>
        </div>
    `;

    let html = sedesSummaryHTML + searchToolbarHTML + `
        <table class="roster-table" style="font-size:0.85rem;">
            <thead>
                <tr>
                    <th style="width:45px; text-align:center; color:#9ca3af;">#</th>
                    <th class="sticky-col">Vigilante (Empleado)</th>
                    <th>Tipo</th>
                    <th>Sede / Negocio Asignado</th>
                    <th>Esquema Heredado de la Sede</th>
                    <th>Requerimiento del Puesto</th>
                    <th style="min-width:170px;">Acciones</th>
                </tr>
            </thead>
            <tbody>
    `;

    displayGuards.forEach((guard, index) => {
        const contract = contractsState.find(c => c.id === guard.contractId) || { name: 'Sin Asignar', defaultRotationPattern: '2D-2N-2X' };
        const scheme = ROTATION_SCHEMES[guard.rotationPattern] || { name: guard.rotationPattern, type: '24_7' };

        let postTypeLabel = '24/7 (Continuo Día y Noche)';
        if (scheme.type === '12_DIA') postTypeLabel = '☀️ Solo Diurno (12h - Cierra Noche)';
        if (scheme.type === '12_NOCHE') postTypeLabel = '🌙 Solo Nocturno (12h - Cierra Día)';
        if (guard.type === 'RELIEVISTA') postTypeLabel = '🔄 Rotativo Comodín';

        html += `
            <tr>
                <td style="text-align:center;">
                    <span style="background:rgba(59,130,246,0.18); color:#93c5fd; border:1px solid rgba(59,130,246,0.35); padding:0.15rem 0.5rem; border-radius:6px; font-weight:700; font-size:0.78rem; display:inline-block;">
                        ${index + 1}
                    </span>
                </td>
                <td class="sticky-col">
                    <strong>${guard.name}</strong><br>
                    <span style="font-size:0.75rem; color:#9ca3af;">C.C. ${guard.cedula}</span>
                </td>
                <td>
                    <span class="shift-badge ${guard.type === 'FIJO' ? 'bg-blue-500/20 text-blue-300' : 'bg-emerald-500/20 text-emerald-300'}">
                        ${guard.type}
                    </span>
                </td>
                <td>
                    <span class="shift-badge bg-blue-500/15 text-blue-200 border-blue-500/30 font-medium" style="display:inline-flex; align-items:center; gap:0.3rem;">
                        🏛️ ${contract.name}
                    </span>
                </td>
                <td>
                    <span class="shift-badge bg-indigo-500/20 text-indigo-200 border-indigo-500/40">
                        ${scheme.name}
                    </span>
                </td>
                <td style="font-weight:600; color:#e5e7eb;">${postTypeLabel}</td>
                <td>
                    <div style="display:flex; gap:0.4rem; align-items:center;">
                        <button class="btn btn-secondary btn-open-swap-guard" data-guard-id="${guard.id}" style="padding:0.3rem 0.6rem; font-size:0.75rem;">
                            🔄 Trasladar
                        </button>
                        <button class="btn btn-danger btn-delete-guard" data-guard-id="${guard.id}" data-guard-name="${guard.name}" style="padding:0.3rem 0.6rem; font-size:0.75rem; background:linear-gradient(135deg,#ef4444,#dc2626);">
                            🗑️ Eliminar
                        </button>
                    </div>
                </td>
            </tr>
        `;
    });

    if (displayGuards.length === 0) {
        html += `
            <tr>
                <td colspan="7" style="text-align:center; padding:2rem; color:#9ca3af;">
                    🔍 No se encontraron vigilantes para esta sede / búsqueda.
                </td>
            </tr>
        `;
    }

    html += `</tbody></table>`;
    container.innerHTML = html;

    // Conectar eventos del buscador en vivo
    const searchInput = document.getElementById('guardDirectorySearch');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            directorySearchQuery = e.target.value;
            renderGuardsDirectory();
            const newSearch = document.getElementById('guardDirectorySearch');
            if (newSearch) {
                newSearch.focus();
                newSearch.setSelectionRange(newSearch.value.length, newSearch.value.length);
            }
        });
    }

    // Manejador para botón Editar Sede directa desde la tarjeta de la sede
    document.querySelectorAll('.btn-edit-single-contract').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const contractId = e.currentTarget.dataset.contractId;
            populateContractDropdowns();
            const editSelect = document.getElementById('editContractSelect');
            if (editSelect) {
                editSelect.value = contractId;
                loadContractIntoEditForm(contractId);
            }
            document.getElementById('manageContractsModal').classList.add('active');
        });
    });

    // Abrir modal seguro de intercambio/traslado preseleccionando al vigilante
    document.querySelectorAll('.btn-open-swap-guard').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const guardId = e.currentTarget.dataset.guardId;
            openSwapGuardsModal(guardId);
        });
    });

    // Eliminar vigilante individualmente
    document.querySelectorAll('.btn-delete-guard').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const guardId = e.currentTarget.dataset.guardId;
            deleteGuard(guardId);
        });
    });
}

let pendingDisplacement = null;

function handleCellClick(e) {
    const guardId = e.currentTarget.dataset.guardId;
    const dateStr = e.currentTarget.dataset.date;
    const shiftCode = e.currentTarget.dataset.shift;

    const guard = guardsState.find(g => g.id === guardId);
    activeModalCell = { guardId, dateStr, shiftCode };

    document.getElementById('modalGuardName').innerText = `${guard.name} (${guard.type})`;
    document.getElementById('modalDate').innerText = dateStr;

    const shiftSelect = document.getElementById('modalShiftSelect');
    if (shiftSelect) {
        shiftSelect.value = shiftCode || 'D';
    }

    const modal = document.getElementById('shiftEditModal');
    modal.classList.add('active');
}


export function recalculateGuardRotationFromDate(guard, resetStartDateStr) {
    if (!masterSchedule[guard.id]) return;

    const schedule = masterSchedule[guard.id];
    const allDates = Object.keys(schedule).sort();
    const startIndex = allDates.indexOf(resetStartDateStr);
    if (startIndex === -1) return;

    const pattern = guard.rotationPattern || 'SOLO_DIA_12H';

    let sequence = ['D', 'D', 'D', 'D', 'D', 'X', 'X']; // Default 5D-2X
    if (pattern === 'SOLO_NOCHE_12H' || pattern === 'FIJO_NOCHE_6X1') {
        sequence = ['N', 'N', 'N', 'N', 'N', 'X', 'X'];
    } else if (pattern === '2D-2N-2X') {
        sequence = ['D', 'D', 'N', 'N', 'X', 'X'];
    } else if (pattern === '4D-4N-2X') {
        sequence = ['D', 'D', 'D', 'D', 'N', 'N', 'N', 'N', 'X', 'X'];
    }

    const seqLen = sequence.length;
    const futureDates = allDates.slice(startIndex);

    futureDates.forEach((dateStr, idx) => {
        schedule[dateStr] = sequence[idx % seqLen];
    });

    // Sincronizar automáticamente los turnos del relievista asignado
    syncReliefShiftsForGuard(guard.id);
}

function getGuardPostId(guard) {
    if (!guard) return '';
    if (typeof guard.postId === 'object' && guard.postId !== null) return guard.postId.id || guard.postId.name || '';
    if (typeof guard.postId === 'string') return guard.postId;
    return '';
}

function getMissingReliefShiftForGuardRest(fixedGuard, dateStr) {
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

export function syncReliefShiftsForGuard(fixedGuardId) {
    const fixedGuard = guardsState.find(g => g.id === fixedGuardId);
    if (!fixedGuard) return;

    // 1. Deducir o recuperar el comodín anclado a este vigilante fijo
    let subGuardId = guardReliefMap[fixedGuardId] || contractReliefMap[fixedGuard.contractId];

    // Si aún no está en el mapa, buscar si algún comodín tiene turnos previos asignados a este titular
    if (!subGuardId) {
        for (const g of guardsState) {
            if (g.type === 'RELIEVISTA' && masterSchedule[g.id]) {
                const hasAssigned = Object.keys(reliefFixedGuardMap).some(k => 
                    k.startsWith(`${g.id}_`) && reliefFixedGuardMap[k] === fixedGuardId
                );
                if (hasAssigned) {
                    subGuardId = g.id;
                    guardReliefMap[fixedGuardId] = subGuardId;
                    break;
                }
            }
        }
    }

    if (!subGuardId) return;

    const subGuard = guardsState.find(g => g.id === subGuardId);
    if (!subGuard) return;

    const fixedSchedule = masterSchedule[fixedGuardId] || {};
    masterSchedule[subGuardId] = masterSchedule[subGuardId] || {};
    const subSchedule = masterSchedule[subGuardId];

    // 2. Limpiar turnos anteriores de CUALQUIER comodín vinculados a este vigilante donde el vigilante fijo YA NO descansa
    guardsState.forEach(g => {
        if (g.type === 'RELIEVISTA' && masterSchedule[g.id]) {
            const sch = masterSchedule[g.id];
            Object.keys(sch).forEach(dateStr => {
                if (reliefFixedGuardMap[`${g.id}_${dateStr}`] === fixedGuardId) {
                    // Si el vigilante fijo ahora trabaja (o sea, NO es 'X' ni una novedad de ausencia)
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

    // 3. Asignar los turnos de relevo en todas las fechas donde el vigilante fijo AHORA tiene descanso 'X'
    Object.keys(fixedSchedule).forEach(dateStr => {
        if (fixedSchedule[dateStr] === 'X') {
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

function applyShiftChange(guardId, dateStr, newShift, applyDisplacement = false) {
    const guard = guardsState.find(g => g.id === guardId);
    const isReliefOption = ['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(newShift);

    if (isReliefOption && guard && guard.type === 'FIJO') {
        // 1. El vigilante fijo SIEMPRE recibe 'X' (Descanso) en su propia fila para esta fecha
        masterSchedule[guardId][dateStr] = 'X';

        // 2. Si es una opción de inserción con corrimiento (IN-D-REL / IN-N-REL), recalcular rotación desde dateStr + 1 día
        if (newShift.startsWith('IN-')) {
            const dateObj = new Date(dateStr + 'T00:00:00');
            const restartDateObj = new Date(dateObj);
            restartDateObj.setDate(restartDateObj.getDate() + 1);
            const restartDateStr = `${restartDateObj.getFullYear()}-${String(restartDateObj.getMonth() + 1).padStart(2, '0')}-${String(restartDateObj.getDate()).padStart(2, '0')}`;

            recalculateGuardRotationFromDate(guard, restartDateStr);
        } else {
            // Sincronizar descansos del vigilante fijo con su comodín anclado
            syncReliefShiftsForGuard(guardId);
        }

        saveAppState();
        closeModal();

        const confirmModal = document.getElementById('shiftConfirmModal');
        if (confirmModal) confirmModal.classList.remove('active');

        // 3. Abrir de inmediato el buscador de comodines recomendados para asignar en la fila del relievista
        const reliefCode = (newShift.includes('N')) ? 'N-REL' : 'D-REL';
        openSubstituteFinderModal(guardId, dateStr, reliefCode);
        return;
    }

    masterSchedule[guardId][dateStr] = newShift;

    // Si un vigilante fijo cambia de turno, sincronizar su comodín anclado para mover los descansos
    if (guard && guard.type === 'FIJO') {
        syncReliefShiftsForGuard(guardId);
    }

    saveAppState();
    closeModal();

    const confirmModal = document.getElementById('shiftConfirmModal');
    if (confirmModal) confirmModal.classList.remove('active');

    if (NOVELTIES_CATALOG[newShift]) {
        openSubstituteFinderModal(guardId, dateStr, newShift);
    } else {
        refreshAllViews();
    }
}

document.getElementById('btnSaveShiftChange').addEventListener('click', () => {
    const newShift = document.getElementById('modalShiftSelect').value;
    const { guardId, dateStr } = activeModalCell;
    const guard = guardsState.find(g => g.id === guardId);

    if (newShift === 'IN-D-REL' || newShift === 'IN-N-REL') {
        const confirmModal = document.getElementById('shiftConfirmModal');
        const confirmText = document.getElementById('shiftConfirmText');
        const shiftTypeName = SHIFT_TYPES[newShift]?.name || newShift;

        pendingDisplacement = { guardId, dateStr, newShift };

        if (confirmModal && confirmText) {
            confirmText.innerText = `¿Deseas aplicar "${shiftTypeName}" para ${guard ? guard.name : 'el vigilante'} en la fecha ${dateStr}? El vigilante tomará descansos en esa fecha y su ciclo 5x2 se reiniciará desde el día siguiente, asignando un Comodín de reemplazo.`;
            confirmModal.classList.add('active');
            return;
        } else {
            const confirmMsg = `⚠️ CONFIRMACIÓN DE REEMPLAZO Y REINICIO DE CICLO (5x2)\n\nHas seleccionado "${shiftTypeName}" para ${guard ? guard.name : 'el vigilante'} en la fecha ${dateStr}.\n\nAl aplicar este reemplazo, el vigilante descansará en esa fecha, su ciclo 5x2 se reiniciará desde el día siguiente y se asignará un Comodín de reemplazo.\n\n¿Deseas realizar el reemplazo?`;
            if (!confirm(confirmMsg)) return;
            applyShiftChange(guardId, dateStr, newShift, true);
            return;
        }
    }

    applyShiftChange(guardId, dateStr, newShift, false);
});

const btnConfirmDisp = document.getElementById('btnConfirmShiftDisplacement');
if (btnConfirmDisp) {
    btnConfirmDisp.addEventListener('click', () => {
        if (pendingDisplacement) {
            const { guardId, dateStr, newShift } = pendingDisplacement;
            applyShiftChange(guardId, dateStr, newShift, true);
            pendingDisplacement = null;
        }
    });
}

const btnCancelDisp = document.getElementById('btnCancelShiftDisplacement');
if (btnCancelDisp) {
    btnCancelDisp.addEventListener('click', () => {
        pendingDisplacement = null;
        const confirmModal = document.getElementById('shiftConfirmModal');
        if (confirmModal) confirmModal.classList.remove('active');
    });
}

const btnDeleteFromShiftModal = document.getElementById('btnDeleteGuardFromShiftModal');
if (btnDeleteFromShiftModal) {
    btnDeleteFromShiftModal.addEventListener('click', () => {
        const { guardId } = activeModalCell;
        closeModal();
        deleteGuard(guardId);
    });
}

function openSubstituteFinderModal(guardId, dateStr, noveltyCode) {
    const guard = guardsState.find(g => g.id === guardId);
    const contract = contractsState.find(c => c.id === guard.contractId);

    const baseRot = generateRotationSchedule(guard, currentYear, currentMonth);
    const originalShift = baseRot[dateStr] || 'D';
    let targetReliefCode = 'D-REL';

    if (originalShift === 'N') {
        targetReliefCode = 'N-REL';
    } else if (originalShift === 'D') {
        targetReliefCode = 'D-REL';
    } else {
        let postPattern = contract ? (contract.defaultRotationPattern || '2D-2N-2X') : '2D-2N-2X';
        if (guard.postId && contract && contract.posts) {
            const foundP = contract.posts.find(p => typeof p === 'object' ? p.id === guard.postId : p === guard.postId);
            if (foundP && typeof foundP === 'object') postPattern = foundP.rotationPattern || postPattern;
        }

        if (postPattern.startsWith('SOLO_NOCHE')) {
            targetReliefCode = 'N-REL';
        } else if (postPattern.startsWith('SOLO_DIA')) {
            targetReliefCode = 'D-REL';
        } else {
            const otherGuards = guardsState.filter(g => g.contractId === guard.contractId && g.type === 'FIJO' && g.id !== guard.id && (g.postId === guard.postId || !guard.postId));
            const partnerShifts = otherGuards.map(g => masterSchedule[g.id] ? masterSchedule[g.id][dateStr] : 'X');
            if (partnerShifts.includes('D')) {
                targetReliefCode = 'N-REL';
            } else {
                targetReliefCode = 'D-REL';
            }
        }
    }

    const turnoTexto = (targetReliefCode === 'N-REL') ? 'Turno NOCHE (18:00–06:00)' : 'Turno DÍA (06:00–18:00)';

    document.getElementById('subsituteModalTitle').innerText = `Seleccionar Comodín — Reemplazo para: ${guard.name}`;
    const catalogName = NOVELTIES_CATALOG[noveltyCode]?.name || SHIFT_TYPES[noveltyCode]?.name || noveltyCode;
    document.getElementById('substituteModalDate').innerText =
        `📅 ${dateStr}  |  📋 ${catalogName}  |  🕐 ${turnoTexto}  |  🏢 ${contract ? contract.name : 'Sede'}`;

    const singleDateTxtEl = document.getElementById('reliefScopeSingleDateTxt');
    if (singleDateTxtEl) singleDateTxtEl.innerText = dateStr;

    const restCount = Object.values(baseRot).filter(s => s === 'X').length;
    const allRestsTxtEl = document.getElementById('reliefScopeAllRestsCountTxt');
    if (allRestsTxtEl) {
        allRestsTxtEl.innerText = restCount > 0 ? `todos los ${restCount} descansos ('X')` : "todos los descansos ('X')";
    }

    const defaultRadio = document.getElementById('scopeModeSingle');
    if (defaultRadio) defaultRadio.checked = true;

    const candidates = findBestReliefCandidates(dateStr, targetReliefCode, guardsState, masterSchedule, guardId, reliefFixedGuardMap);
    const container = document.getElementById('substitutesListContainer');

    if (candidates.length === 0) {
        container.innerHTML = `
            <div style="background:rgba(239,68,68,0.12); border:1px solid rgba(239,68,68,0.3); border-radius:8px; padding:1rem; color:#fca5a5; text-align:center;">
                ⚠️ No hay comodines disponibles para este turno.<br>
                <small style="color:#9ca3af;">Todos están en servicio o en período de descanso obligatorio (48h post-noche).</small>
            </div>`;
    } else {
        let html = `<div style="font-size:0.78rem; color:#9ca3af; margin-bottom:0.75rem;">
            El sistema recomienda el primero (⭐) según disponibilidad y menor carga de horas, pero <strong style="color:#fff;">tú decides quién va</strong>:
        </div>`;

        candidates.forEach((cand, idx) => {
            const isRecommended = idx === 0;
            const rowBg = isRecommended ? 'rgba(245,158,11,0.08)' : 'rgba(255,255,255,0.03)';
            const rowBorder = isRecommended ? 'rgba(245,158,11,0.5)' : 'rgba(255,255,255,0.07)';

            const recommendedBadge = isRecommended
                ? `<span style="background:rgba(245,158,11,0.2); color:#fbbf24; padding:0.15rem 0.5rem; border-radius:4px; font-size:0.68rem; font-weight:700; margin-left:0.4rem;">⭐ RECOMENDADO</span>`
                : `<span style="background:rgba(99,102,241,0.12); color:#a5b4fc; padding:0.15rem 0.5rem; border-radius:4px; font-size:0.68rem; font-weight:600; margin-left:0.4rem;">DISPONIBLE</span>`;

            const hoursColor = cand.weeklyHours < 48 ? '#10b981' : cand.weeklyHours < 60 ? '#f59e0b' : '#ef4444';

            html += `
                <div style="display:flex; align-items:center; justify-content:space-between;
                            background:${rowBg}; border:1px solid ${rowBorder};
                            border-radius:8px; padding:0.75rem 1rem; margin-bottom:0.5rem;
                            ${isRecommended ? 'box-shadow: 0 0 0 1px rgba(245,158,11,0.2);' : ''}">
                    <div style="flex:1; min-width:0;">
                        <div style="display:flex; align-items:center; flex-wrap:wrap; gap:0.25rem; margin-bottom:0.25rem;">
                            <span style="font-weight:700; color:#fff; font-size:0.92rem;">${cand.guard.name}</span>
                            ${recommendedBadge}
                        </div>
                        <div style="font-size:0.73rem; color:#9ca3af;">
                            C.C. ${cand.guard.cedula}
                            &nbsp;|&nbsp; Horas semana: <strong style="color:${hoursColor};">${cand.weeklyHours}h</strong>
                            &nbsp;|&nbsp; ${cand.reason}
                        </div>
                    </div>
                    <button class="btn btn-success btn-assign-sub"
                            data-sub-id="${cand.guard.id}"
                            data-date="${dateStr}"
                            data-shift="${targetReliefCode}"
                            data-contract="${guard.contractId}"
                            style="min-width:120px; font-size:0.8rem; margin-left:1rem; flex-shrink:0;
                                   ${isRecommended ? 'background: linear-gradient(135deg,#d97706,#f59e0b); border-color:#d97706;' : ''}">
                        ⚡ Asignar
                    </button>
                </div>`;
        });

        container.innerHTML = html;

        document.querySelectorAll('.btn-assign-sub').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const subId = e.currentTarget.dataset.subId;
                const date = e.currentTarget.dataset.date;
                const shift = e.currentTarget.dataset.shift;
                const contractId = e.currentTarget.dataset.contract;
                const targetGuardId = activeModalCell ? activeModalCell.guardId : null;

                const scopeMode = document.querySelector('input[name="reliefScopeMode"]:checked')?.value || 'SINGLE';

                masterSchedule[subId] = masterSchedule[subId] || {};

                if (targetGuardId) {
                    guardReliefMap[targetGuardId] = subId;
                }

                if (scopeMode === 'ALL_RESTS' && targetGuardId) {
                    contractReliefMap[contractId] = subId;
                    syncReliefShiftsForGuard(targetGuardId);
                } else {
                    if (targetGuardId) {
                        guardsState.forEach(g => {
                            if (g.type === 'RELIEVISTA' && g.id !== subId && masterSchedule[g.id]) {
                                if (reliefFixedGuardMap[`${g.id}_${date}`] === targetGuardId) {
                                    delete reliefFixedGuardMap[`${g.id}_${date}`];
                                    delete reliefContractMap[`${g.id}_${date}`];
                                    delete reliefConflictMap[`${targetGuardId}_${date}`];
                                    masterSchedule[g.id][date] = 'X';
                                }
                            }
                        });
                    }
                    masterSchedule[subId][date] = shift;
                    if (targetGuardId) reliefFixedGuardMap[`${subId}_${date}`] = targetGuardId;
                    reliefContractMap[`${subId}_${date}`] = contractId;

                    if (targetGuardId) {
                        syncReliefShiftsForGuard(targetGuardId);
                    }
                }

                saveAppState();
                closeModal();
                const subModal = document.getElementById('substituteFinderModal');
                if (subModal) subModal.classList.remove('active');
                refreshAllViews();
            });
        });
    }

    refreshAllViews();
    document.getElementById('substituteFinderModal').classList.add('active');
}



function renderPayrollReport() {
    const container = document.getElementById('payrollTableContainer');

    let html = `
        <div style="background:rgba(59,130,246,0.1); border:1px solid rgba(59,130,246,0.3); border-radius:10px; padding:0.9rem 1.25rem; margin-bottom:1rem; font-size:0.82rem; color:#93c5fd;">
            <strong>ℹ️ Regla de Liquidación Legal (Colombia - Ley 2101 / Ley 1846):</strong><br>
            • <strong>Jornada Diurna:</strong> 06:00 - 19:00 (7:00 PM)<br>
            • <strong>Jornada Nocturna (Recargo 35%):</strong> 19:00 (7:00 PM) - 06:00 (6:00 AM)<br>
            • <strong>Turno Noche (12h de 18:00 a 06:00):</strong> 1 hora diurna (18:00 - 19:00) + 11 horas de Recargo Nocturno (19:00 - 06:00) evaluando el cambio de día a medianoche.<br>
            • <strong>Domingos y Festivos:</strong> Diurno 06:00 - 19:00 (175%) y Nocturno 19:00 - 06:00 (210%).
        </div>
        <table class="roster-table" style="font-size:0.85rem;">
            <thead>
                <tr>
                    <th class="sticky-col">Vigilante</th>
                    <th>Tipo</th>
                    <th>Contrato / Sede</th>
                    <th>Tot. Horas</th>
                    <th>Descansos</th>
                    <th>Ordinarias</th>
                    <th>H.E. Diurnas (125%)</th>
                    <th>H.E. Nocturnas (175%)</th>
                    <th>Recargo Nocturno (35%)</th>
                    <th>Dominical Diurno (175%)</th>
                    <th>Dominical Nocturno (210%)</th>
                </tr>
            </thead>
            <tbody>
    `;

    guardsState.forEach(guard => {
        const contract = contractsState.find(c => c.id === guard.contractId) || { name: 'Sin Asignar' };
        const sch = masterSchedule[guard.id] || {};
        const p = calculateGuardPayroll(guard, sch, currentYear, currentMonth, dateRange);

        html += `
            <tr>
                <td class="sticky-col">
                    <strong>${guard.name}</strong><br>
                    <span style="font-size:0.7rem; color:#9ca3af;">C.C. ${guard.cedula}</span>
                </td>
                <td>${guard.type}</td>
                <td>${contract.name}</td>
                <td style="font-weight:700; color:#3b82f6;">${p.totalWorkedHours}h</td>
                <td style="color:${p.totalRestDays >= 7 ? '#10b981' : '#f59e0b'}; font-weight:700;">${p.totalRestDays} días</td>
                <td>${p.ordinarias}h</td>
                <td style="color:#f59e0b; font-weight:600;">${p.hed}h</td>
                <td style="color:#ef4444; font-weight:600;">${p.hen}h</td>
                <td style="color:#8b5cf6;">${p.rn}h</td>
                <td>${p.rdfd}h</td>
                <td>${p.rdfn}h</td>
            </tr>
        `;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
}

function renderCoverageAudit() {
    const container = document.getElementById('coverageAuditContainer');
    const dateRange = getDateRangeArray();

    let html = '';

    contractsState.forEach(contract => {
        if (contract.id === 'RELIEVISTA') return;

        const isDayOnly = (contract.postType === '12_DIA');
        const postLabel = isDayOnly ? 'Solo Diurno 12h (Cierra de Noche)' : '24/7 (Día y Noche)';
        const postsList = contract.posts && contract.posts.length > 0 ? contract.posts.join(', ') : 'Portería Principal';
        const postsCount = contract.posts ? contract.posts.length : (contract.totalPosts || 1);
        const needed = getGuardsNeededForContract(contract);
        const assigned = guardsState.filter(g => g.contractId === contract.id && g.type === 'FIJO').length;

        html += `
            <div style="background:rgba(17,24,39,0.7); border:1px solid var(--border-color); border-radius:12px; padding:1.25rem; margin-bottom:1.5rem;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.25rem;">
                    <h3 style="font-size:1.1rem; font-weight:700; color:#fff;">🏢 ${contract.name}</h3>
                    <span class="shift-badge ${assigned >= needed ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' : 'bg-red-500/20 text-red-300 border-red-500/40'}">
                        ${assigned}/${needed} Vigilantes Asignados
                    </span>
                </div>
                <p style="font-size:0.8rem; color:#9ca3af; margin-bottom:1rem;">
                    Modalidad: <strong>${postLabel}</strong> | Puestos de Trabajo (${postsCount}): <strong>${postsList}</strong>
                </p>

                <div style="display:flex; gap:0.25rem; overflow-x:auto; padding-bottom:0.5rem;">
        `;

        dateRange.forEach(item => {
            const dateStr = item.dateStr;
            const day = item.day;

            let dayShiftCount = 0;
            let nightShiftCount = 0;

            guardsState.forEach(g => {
                const s = masterSchedule[g.id]?.[dateStr];
                if (g.contractId === contract.id && g.type === 'FIJO') {
                    if (s === 'D') dayShiftCount++;
                    if (s === 'N') nightShiftCount++;
                } else if (g.type === 'RELIEVISTA' && ['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(s)) {
                    if (reliefContractMap[`${g.id}_${dateStr}`] === contract.id) {
                        if (s === 'D-REL' || s === 'IN-D-REL') dayShiftCount++;
                        if (s === 'N-REL' || s === 'IN-N-REL') nightShiftCount++;
                    }
                }
            });

            const neededDay = postsCount;
            const neededNight = isDayOnly ? 0 : postsCount;

            const isExcess = (dayShiftCount > neededDay) || (!isDayOnly && nightShiftCount > neededNight);
            const isDeficit = (dayShiftCount < neededDay) || (!isDayOnly && nightShiftCount < neededNight);

            let mainBadgeText = '✓ 24/7 OK';
            let statusBg = 'rgba(16,185,129,0.18)';
            let borderBg = 'rgba(16,185,129,0.45)';
            let textColor = '#6ee7b7';

            if (isDeficit) {
                mainBadgeText = '🔴 FALTA';
                statusBg = 'rgba(239,68,68,0.25)';
                borderBg = 'rgba(239,68,68,0.65)';
                textColor = '#fca5a5';
            } else if (isExcess) {
                mainBadgeText = '⚠️ EXCESO';
                statusBg = 'rgba(245,158,11,0.22)';
                borderBg = 'rgba(245,158,11,0.55)';
                textColor = '#fcd34d';
            } else if (isDayOnly) {
                mainBadgeText = '✓ DÍA 100%';
            }

            const detailLine = isDayOnly 
                ? `${dayShiftCount}/${neededDay}D` 
                : `${dayShiftCount}/${neededDay}D · ${nightShiftCount}/${neededNight}N`;

            html += `
                <div style="min-width:72px; flex-shrink:0; background:${statusBg}; border:1px solid ${borderBg}; border-radius:8px; padding:0.4rem 0.25rem; text-align:center;" title="Día ${day}/${item.month+1}: ${dayShiftCount}/${neededDay} Día, ${nightShiftCount}/${neededNight} Noche">
                    <div style="font-size:0.68rem; font-weight:700; color:#d1d5db; margin-bottom:0.15rem;">${day}/${item.month+1}</div>
                    <div style="font-size:0.72rem; font-weight:800; color:${textColor}; margin-bottom:0.15rem;">
                        ${mainBadgeText}
                    </div>
                    <div style="font-size:0.62rem; font-weight:600; color:${isDeficit ? '#fca5a5' : '#9ca3af'}; white-space:nowrap;">
                        ${detailLine}
                    </div>
                </div>
            `;
        });

        html += `</div></div>`;
    });

    container.innerHTML = html;
}

function autoAssignRestReliefs() {
    // Autocompletado automático de relevos en descansos deshabilitado:
    // Los espacios en blanco (X) se mantienen 100% libres para asignación manual.
    return;
}


function exportToExcel() {
    if (typeof XLSX !== 'undefined') {
        const data = [];
        const dateRange = getDateRangeArray();

        const header = ['Cedula', 'Nombre', 'Tipo', 'Contrato', 'Esquema Rotación'];
        dateRange.forEach(item => header.push(`${item.day}/${item.month + 1}/${item.year}`));
        header.push('Total Horas', 'Descansos');
        data.push(header);

        guardsState.forEach(guard => {
            const contract = contractsState.find(c => c.id === guard.contractId) || { name: '' };
            const sch = masterSchedule[guard.id] || {};
            const p = calculateGuardPayroll(guard, sch, currentYear, currentMonth, dateRange);

            const row = [guard.cedula, guard.name, guard.type, contract.name, guard.rotationPattern];
            dateRange.forEach(item => {
                row.push(sch[item.dateStr] || 'X');
            });
            row.push(p.totalWorkedHours, p.totalRestDays);
            data.push(row);
        });

        const ws = XLSX.utils.aoa_to_sheet(data);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, `Malla_Exportada`);
        XLSX.writeFile(wb, `Malla_Vigilancia_Export.xlsx`);
    } else {
        alert('Generando exportación de datos...');
    }
}
