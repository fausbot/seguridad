// app.js — Orquestador Principal de la Aplicación de Turnos y Malla
import {
    guardsState,
    contractsState,
    masterSchedule,
    reliefContractMap,
    guardDailyContractMap,
    guardReliefMap,
    contractReliefMap,
    reliefFixedGuardMap,
    reliefConflictMap,
    currentYear,
    currentMonth,
    activeTab,
    activeModalCell,
    pendingDisplacement,
    desiredReliefPoolSize,
    currentGuardModalMode,
    currentEditingGuardId,
    setCurrentYear,
    setCurrentMonth,
    setSelectedContractFilter,
    setActiveTab,
    setActiveModalCell,
    setPendingDisplacement,
    setDesiredReliefPoolSize,
    saveAppState,
    loadAppState,
    initFirestoreSync,
    resetToDefaults,
    executeResetToDefaults,
    deleteGuard,
    ensureContractGuards,
    ensureScheduleForYear,
    getGuardsNeededForContract,
    parseUserDateInput,
    syncDateRangeUI,
    setCustomDateRange,
    pushUndoSnapshot,
    undoLastAction,
    updateUndoButtonUI
} from './stateManager.js';

import {
    syncReliefShiftsForGuard,
    shiftGuardScheduleForward,
    recalculateGuardRotationFromDate,
    applyShiftChange,
    executeDoubleShiftChain
} from './reliefEngine.js';

import {
    renderRosterGrid,
    renderPayrollReport,
    renderGuardsDirectory,
    renderCoverageAudit,
    renderKPIs
} from './gridRenderer.js';

import {
    populateContractDropdowns,
    populatePostFilterDropdown,
    createPostInputRow,
    getPostsFromContainer,
    updateCalcSummary,
    loadContractIntoEditForm,
    updatePostSelectForNewGuard,
    setGuardModalMode,
    populateGuardSearchDropdown,
    loadGuardIntoForm,
    populateSwapGuardSearchList,
    updateSwapPreviewSummary,
    openSwapGuardsModal,
    openSubstituteFinderModal,
    populateDoubleShiftPanel,
    updateDoubleShiftPreview,
    repopulateReliefSelector,
    closeModal
} from './modalHandlers.js';

import { exportToExcel } from './exportManager.js';
import { generateRotationSchedule } from './scheduler.js';

// Re-exportar variables para compatibilidad global
export {
    masterSchedule,
    reliefContractMap,
    guardDailyContractMap,
    guardsState,
    contractsState,
    guardReliefMap,
    contractReliefMap,
    reliefFixedGuardMap,
    reliefConflictMap,
    saveAppState,
    loadAppState,
    initFirestoreSync,
    resetToDefaults,
    executeResetToDefaults,
    deleteGuard,
    openSwapGuardsModal,
    openSubstituteFinderModal,
    populatePostFilterDropdown,
    syncReliefShiftsForGuard,
    shiftGuardScheduleForward,
    recalculateGuardRotationFromDate,
    closeModal
};

/**
 * Refresca la vista activa y los contadores KPI.
 */
export function refreshAllViews() {
    renderKPIs();
    const rosterSec = document.getElementById('rosterSection');
    const guardsSec = document.getElementById('guardsSection');
    const payrollSec = document.getElementById('payrollSection');
    const coverageSec = document.getElementById('coverageSection');

    if (rosterSec) rosterSec.style.display = 'none';
    if (guardsSec) guardsSec.style.display = 'none';
    if (payrollSec) payrollSec.style.display = 'none';
    if (coverageSec) coverageSec.style.display = 'none';

    if (activeTab === 'ROSTER') {
        if (rosterSec) rosterSec.style.display = 'block';
        renderRosterGrid(handleCellClick);
    } else if (activeTab === 'GUARDS') {
        if (guardsSec) guardsSec.style.display = 'block';
        renderGuardsDirectory({
            onEditContract: (contractId) => {
                populateContractDropdowns(refreshAllViews);
                const editSelect = document.getElementById('editContractSelect');
                if (editSelect) {
                    editSelect.value = contractId;
                    loadContractIntoEditForm(contractId);
                }
                const modal = document.getElementById('manageContractsModal');
                if (modal) modal.classList.add('active');
            },
            onSwapGuard: (guardId) => {
                openSwapGuardsModal(guardId, refreshAllViews);
            },
            onDeleteGuard: (guardId) => {
                deleteGuard(guardId);
                refreshAllViews();
            }
        });
    } else if (activeTab === 'PAYROLL') {
        if (payrollSec) payrollSec.style.display = 'block';
        renderPayrollReport();
    } else if (activeTab === 'COVERAGE') {
        if (coverageSec) coverageSec.style.display = 'block';
        renderCoverageAudit();
    }
}

/**
 * Manejador de clic en una celda de turno de la tabla mensual.
 */
function handleCellClick(e) {
    const guardId = e.currentTarget.dataset.guardId;
    const dateStr = e.currentTarget.dataset.date;
    const shiftCode = e.currentTarget.dataset.shift;
    const isUncovered = e.currentTarget.dataset.isUncovered === 'true';
    const hasConflict = e.currentTarget.dataset.hasConflict === 'true';

    const guard = guardsState.find(g => g.id === guardId);
    if (!guard) return;

    // Si la celda muestra "⚠️ SIN REEMPLAZO" o "⚠️ CONFLICTO" (con la etiqueta "CLICK ASIGNAR"),
    // abrir DIRECTAMENTE el modal de sugerencia y selección de relievistas/comodines.
    if (isUncovered || hasConflict) {
        openSubstituteFinderModal(guardId, dateStr, shiftCode || 'X', refreshAllViews);
        return;
    }

    setActiveModalCell({ guardId, dateStr, shiftCode });

    const modal = document.getElementById('shiftEditModal');
    if (modal) {
        modal.dataset.guardId = guardId;
        modal.dataset.dateStr = dateStr;
        modal.dataset.shiftCode = shiftCode;
        modal.classList.add('active');
    }

    const nameEl = document.getElementById('modalGuardName');
    const dateEl = document.getElementById('modalDate');
    const shiftSelect = document.getElementById('modalShiftSelect');

    if (nameEl) nameEl.innerText = `${guard.name} (${guard.type})`;
    if (dateEl) dateEl.innerText = dateStr;
    if (shiftSelect) shiftSelect.value = shiftCode || 'D';
    populateDoubleShiftPanel(guardId, dateStr, shiftCode || 'D');
}

/**
 * Traslado seguro entre vigilantes por fecha de corte.
 */
export function executeGuardSwap(guard1Id, guard2Id, startDay) {
    const g1 = guardsState.find(g => g.id === guard1Id);
    const g2 = guardsState.find(g => g.id === guard2Id);
    if (!g1 || !g2 || g1.id === g2.id) return;

    pushUndoSnapshot(`Intercambio ${g1.name} <-> ${g2.name} (Día ${startDay})`);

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

            const shift1 = masterSchedule[g1.id]?.[dateStr] || 'X';
            const shift2 = masterSchedule[g2.id]?.[dateStr] || 'X';

            masterSchedule[g1.id] = masterSchedule[g1.id] || {};
            masterSchedule[g2.id] = masterSchedule[g2.id] || {};

            masterSchedule[g1.id][dateStr] = shift2;
            masterSchedule[g2.id][dateStr] = shift1;
        }
    }

    if (startDay === 1) {
        g1.contractId = contract2Id;
        g2.contractId = contract1Id;
        const tempPost = g1.postId;
        g1.postId = g2.postId;
        g2.postId = tempPost;
    }

    saveAppState();
    refreshAllViews();
}

/**
 * Conexión de todos los escuchadores de eventos del DOM.
 */
function setupEventListeners() {
    // 1. Navegación de Meses y Fechas
    const btnPrev = document.getElementById('btnPrevMonth');
    if (btnPrev) {
        btnPrev.addEventListener('click', () => {
            let m = currentMonth - 1;
            let y = currentYear;
            if (m < 0) { m = 11; y--; }
            setCurrentYear(y);
            setCurrentMonth(m);
            ensureScheduleForYear(y);
            syncDateRangeUI(y, m);
            refreshAllViews();
        });
    }

    const btnNext = document.getElementById('btnNextMonth');
    if (btnNext) {
        btnNext.addEventListener('click', () => {
            let m = currentMonth + 1;
            let y = currentYear;
            if (m > 11) { m = 0; y++; }
            setCurrentYear(y);
            setCurrentMonth(m);
            ensureScheduleForYear(y);
            syncDateRangeUI(y, m);
            refreshAllViews();
        });
    }

    const monthSelElem = document.getElementById('monthSelect');
    if (monthSelElem) {
        monthSelElem.addEventListener('change', (e) => {
            setCurrentMonth(parseInt(e.target.value));
            syncDateRangeUI(currentYear, currentMonth);
            refreshAllViews();
        });
    }

    const yearSelElem = document.getElementById('yearSelect');
    if (yearSelElem) {
        yearSelElem.addEventListener('change', (e) => {
            setCurrentYear(parseInt(e.target.value));
            ensureScheduleForYear(currentYear);
            saveAppState();
            syncDateRangeUI(currentYear, currentMonth);
            refreshAllViews();
        });
    }

    const datePickFrom = document.getElementById('datePickerFrom');
    const datePickTo = document.getElementById('datePickerTo');
    const dFromInput = document.getElementById('dateDisplayFrom');
    const dToInput = document.getElementById('dateDisplayTo');

    if (datePickFrom) {
        datePickFrom.addEventListener('change', (e) => {
            const val = e.target.value;
            if (val) {
                const parts = val.split('-');
                const y = parseInt(parts[0]);
                const m = parseInt(parts[1]) - 1;
                const d = parts[2];
                if (dFromInput) dFromInput.value = `${d}/${parts[1]}/${y}`;
                if (y !== currentYear || m !== currentMonth) {
                    setCurrentYear(y);
                    setCurrentMonth(m);
                    ensureScheduleForYear(y);
                }
                const toVal = datePickTo ? datePickTo.value : null;
                if (toVal && val <= toVal) {
                    setCustomDateRange(val, toVal);
                }
                refreshAllViews();
            }
        });
    }

    if (datePickTo) {
        datePickTo.addEventListener('change', (e) => {
            const val = e.target.value;
            if (val) {
                const parts = val.split('-');
                const y = parseInt(parts[0]);
                const m = parts[1];
                const d = parts[2];
                if (dToInput) dToInput.value = `${d}/${m}/${y}`;
                const fromVal = datePickFrom ? datePickFrom.value : null;
                if (fromVal && fromVal <= val) {
                    setCustomDateRange(fromVal, val);
                }
                refreshAllViews();
            }
        });
    }

    const handleManualDateTextChange = () => {
        const parsedFrom = parseUserDateInput(dFromInput ? dFromInput.value : '');
        const parsedTo = parseUserDateInput(dToInput ? dToInput.value : '');
        if (parsedFrom && parsedTo && parsedFrom.iso <= parsedTo.iso) {
            if (datePickFrom) datePickFrom.value = parsedFrom.iso;
            if (datePickTo) datePickTo.value = parsedTo.iso;
            setCurrentYear(parsedFrom.year);
            setCurrentMonth(parsedFrom.month);
            ensureScheduleForYear(parsedFrom.year);
            setCustomDateRange(parsedFrom.iso, parsedTo.iso);
            refreshAllViews();
        }
    };

    if (dFromInput) dFromInput.addEventListener('change', handleManualDateTextChange);
    if (dToInput) dToInput.addEventListener('change', handleManualDateTextChange);

    // 2. Filtro Multi-Sedes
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

    const btnSelectAll = document.getElementById('btnSelectAllSedesToggle');
    if (btnSelectAll) {
        btnSelectAll.addEventListener('click', () => {
            setSelectedContractFilter('ALL');
            populateContractDropdowns(refreshAllViews);
            refreshAllViews();
        });
    }

    const btnClearAll = document.getElementById('btnClearAllSedesToggle');
    if (btnClearAll) {
        btnClearAll.addEventListener('click', () => {
            setSelectedContractFilter('NONE');
            populateContractDropdowns(refreshAllViews);
            refreshAllViews();
        });
    }

    // 3. Pestañas Principales
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const targetBtn = e.currentTarget;
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            targetBtn.classList.add('active');
            setActiveTab(targetBtn.dataset.tab);
            refreshAllViews();
        });
    });

    // 4. Botones Principales y Modales
    const btnExport = document.getElementById('btnExportExcel');
    if (btnExport) btnExport.addEventListener('click', exportToExcel);

    const btnReset = document.getElementById('btnResetDefaults');
    if (btnReset) btnReset.addEventListener('click', resetToDefaults);

    const btnConfirmReset = document.getElementById('btnConfirmResetAction');
    if (btnConfirmReset) {
        btnConfirmReset.addEventListener('click', () => {
            closeModal();
            executeResetToDefaults();
            populateContractDropdowns(refreshAllViews);
            refreshAllViews();
            alert('✓ Todos los datos han sido restablecidos a la configuración inicial de fábrica.');
        });
    }

    const desiredSelect = document.getElementById('desiredReliefSelect');
    if (desiredSelect) {
        desiredSelect.value = String(desiredReliefPoolSize);
        desiredSelect.addEventListener('change', (e) => {
            setDesiredReliefPoolSize(parseInt(e.target.value) || 1);
            saveAppState();
            renderKPIs();
        });
    }

    const btnAddGuardElem = document.getElementById('btnAddGuard');
    if (btnAddGuardElem) {
        btnAddGuardElem.addEventListener('click', () => {
            populateContractDropdowns(refreshAllViews);
            setGuardModalMode('CREATE');
            const modal = document.getElementById('addGuardModal');
            if (modal) modal.classList.add('active');
        });
    }

    const btnGuardModeCreate = document.getElementById('btnGuardModeCreate');
    if (btnGuardModeCreate) btnGuardModeCreate.addEventListener('click', () => setGuardModalMode('CREATE'));

    const btnGuardModeEdit = document.getElementById('btnGuardModeEdit');
    if (btnGuardModeEdit) btnGuardModeEdit.addEventListener('click', () => setGuardModalMode('EDIT'));

    const btnGuardModeSwap = document.getElementById('btnGuardModeSwap');
    if (btnGuardModeSwap) btnGuardModeSwap.addEventListener('click', () => setGuardModalMode('SWAP'));

    const swapGuard1Select = document.getElementById('swapGuard1Select');
    if (swapGuard1Select) {
        swapGuard1Select.addEventListener('change', updateSwapPreviewSummary);
    }

    const swapGuard2Select = document.getElementById('swapGuard2Select');
    if (swapGuard2Select) {
        swapGuard2Select.addEventListener('change', updateSwapPreviewSummary);
    }

    const swapStartDaySelect = document.getElementById('swapStartDaySelect');
    if (swapStartDaySelect) {
        swapStartDaySelect.addEventListener('change', updateSwapPreviewSummary);
    }

    // Buscador interactivo para Vigilante 1 (Sede Origen) en Traslados
    const swapGuard1SearchInput = document.getElementById('swapGuard1SearchInput');
    const btnClearSwapGuard1Search = document.getElementById('btnClearSwapGuard1Search');

    if (swapGuard1SearchInput) {
        swapGuard1SearchInput.addEventListener('input', (e) => {
            populateSwapGuardSearchList(1, e.target.value);
        });

        swapGuard1SearchInput.addEventListener('keydown', (e) => {
            const resultsContainer = document.getElementById('swapGuard1SearchResultsList');
            if (!resultsContainer) return;
            const cards = Array.from(resultsContainer.querySelectorAll('.guard-search-card'));
            if (cards.length === 0) return;

            const currentIndex = cards.findIndex(c => c.classList.contains('active') || c.classList.contains('nav-highlight'));

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                const nextIndex = (currentIndex + 1) < cards.length ? currentIndex + 1 : 0;
                cards.forEach((c, idx) => {
                    if (idx === nextIndex) {
                        c.classList.add('nav-highlight');
                        c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    } else {
                        c.classList.remove('nav-highlight');
                    }
                });
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const prevIndex = (currentIndex - 1) >= 0 ? currentIndex - 1 : cards.length - 1;
                cards.forEach((c, idx) => {
                    if (idx === prevIndex) {
                        c.classList.add('nav-highlight');
                        c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    } else {
                        c.classList.remove('nav-highlight');
                    }
                });
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const highlighted = cards.find(c => c.classList.contains('nav-highlight')) || cards[0];
                if (highlighted) {
                    const gId = highlighted.getAttribute('data-guard-id');
                    if (swapGuard1Select) swapGuard1Select.value = gId;
                    const inp2 = document.getElementById('swapGuard2SearchInput');
                    populateSwapGuardSearchList(1, swapGuard1SearchInput.value);
                    populateSwapGuardSearchList(2, inp2 ? inp2.value : '');
                    updateSwapPreviewSummary();
                }
            } else if (e.key === 'Escape') {
                swapGuard1SearchInput.value = '';
                populateSwapGuardSearchList(1, '');
            }
        });
    }

    if (btnClearSwapGuard1Search) {
        btnClearSwapGuard1Search.addEventListener('click', () => {
            if (swapGuard1SearchInput) {
                swapGuard1SearchInput.value = '';
                swapGuard1SearchInput.focus();
            }
            populateSwapGuardSearchList(1, '');
        });
    }

    // Buscador interactivo para Vigilante 2 (Sede Destino) en Traslados
    const swapGuard2SearchInput = document.getElementById('swapGuard2SearchInput');
    const btnClearSwapGuard2Search = document.getElementById('btnClearSwapGuard2Search');

    if (swapGuard2SearchInput) {
        swapGuard2SearchInput.addEventListener('input', (e) => {
            populateSwapGuardSearchList(2, e.target.value);
        });

        swapGuard2SearchInput.addEventListener('keydown', (e) => {
            const resultsContainer = document.getElementById('swapGuard2SearchResultsList');
            if (!resultsContainer) return;
            const cards = Array.from(resultsContainer.querySelectorAll('.guard-search-card'));
            if (cards.length === 0) return;

            const currentIndex = cards.findIndex(c => c.classList.contains('active-v2') || c.classList.contains('nav-highlight-v2'));

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                const nextIndex = (currentIndex + 1) < cards.length ? currentIndex + 1 : 0;
                cards.forEach((c, idx) => {
                    if (idx === nextIndex) {
                        c.classList.add('nav-highlight-v2');
                        c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    } else {
                        c.classList.remove('nav-highlight-v2');
                    }
                });
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const prevIndex = (currentIndex - 1) >= 0 ? currentIndex - 1 : cards.length - 1;
                cards.forEach((c, idx) => {
                    if (idx === prevIndex) {
                        c.classList.add('nav-highlight-v2');
                        c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    } else {
                        c.classList.remove('nav-highlight-v2');
                    }
                });
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const highlighted = cards.find(c => c.classList.contains('nav-highlight-v2')) || cards[0];
                if (highlighted) {
                    const gId = highlighted.getAttribute('data-guard-id');
                    if (swapGuard2Select) swapGuard2Select.value = gId;
                    const inp1 = document.getElementById('swapGuard1SearchInput');
                    populateSwapGuardSearchList(1, inp1 ? inp1.value : '');
                    populateSwapGuardSearchList(2, swapGuard2SearchInput.value);
                    updateSwapPreviewSummary();
                }
            } else if (e.key === 'Escape') {
                swapGuard2SearchInput.value = '';
                populateSwapGuardSearchList(2, '');
            }
        });
    }

    if (btnClearSwapGuard2Search) {
        btnClearSwapGuard2Search.addEventListener('click', () => {
            if (swapGuard2SearchInput) {
                swapGuard2SearchInput.value = '';
                swapGuard2SearchInput.focus();
            }
            populateSwapGuardSearchList(2, '');
        });
    }

    // Buscador interactivo para Modo Editar Datos
    const guardSearchInput = document.getElementById('guardSearchInput');
    const btnClearGuardSearch = document.getElementById('btnClearGuardSearch');

    if (guardSearchInput) {
        guardSearchInput.addEventListener('input', (e) => {
            populateGuardSearchDropdown(e.target.value);
        });

        guardSearchInput.addEventListener('keydown', (e) => {
            const resultsContainer = document.getElementById('guardSearchResultsList');
            if (!resultsContainer) return;
            const cards = Array.from(resultsContainer.querySelectorAll('.guard-search-card'));
            if (cards.length === 0) return;

            const currentIndex = cards.findIndex(c => c.classList.contains('active') || c.classList.contains('nav-highlight'));

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                const nextIndex = (currentIndex + 1) < cards.length ? currentIndex + 1 : 0;
                cards.forEach((c, idx) => {
                    if (idx === nextIndex) {
                        c.classList.add('nav-highlight');
                        c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    } else {
                        c.classList.remove('nav-highlight');
                    }
                });
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const prevIndex = (currentIndex - 1) >= 0 ? currentIndex - 1 : cards.length - 1;
                cards.forEach((c, idx) => {
                    if (idx === prevIndex) {
                        c.classList.add('nav-highlight');
                        c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    } else {
                        c.classList.remove('nav-highlight');
                    }
                });
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const highlighted = cards.find(c => c.classList.contains('nav-highlight')) || cards[0];
                if (highlighted) {
                    const gId = highlighted.getAttribute('data-guard-id');
                    const guard = guardsState.find(g => g.id === gId);
                    if (guard) {
                        loadGuardIntoForm(guard);
                        populateGuardSearchDropdown(guardSearchInput.value);
                    }
                }
            } else if (e.key === 'Escape') {
                guardSearchInput.value = '';
                populateGuardSearchDropdown('');
            }
        });
    }

    if (btnClearGuardSearch) {
        btnClearGuardSearch.addEventListener('click', () => {
            if (guardSearchInput) {
                guardSearchInput.value = '';
                guardSearchInput.focus();
            }
            populateGuardSearchDropdown('');
        });
    }

    const guardSearchSelect = document.getElementById('guardSearchSelect');
    if (guardSearchSelect) {
        guardSearchSelect.addEventListener('change', (e) => {
            const guard = guardsState.find(g => g.id === e.target.value);
            if (guard) loadGuardIntoForm(guard);
        });
    }

    const newContractSelect = document.getElementById('newContract');
    if (newContractSelect) newContractSelect.addEventListener('change', updatePostSelectForNewGuard);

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
                    const firstValid = Array.from(contractSelect.options).find(opt => opt.value !== 'RELIEVISTA');
                    if (firstValid) contractSelect.value = firstValid.value;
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

    const btnManageContracts = document.getElementById('btnManageContracts');
    if (btnManageContracts) {
        btnManageContracts.addEventListener('click', () => {
            populateContractDropdowns(refreshAllViews);
            const editSelect = document.getElementById('editContractSelect');
            if (editSelect && editSelect.options.length > 0) {
                loadContractIntoEditForm(editSelect.value);
            }
            const modal = document.getElementById('manageContractsModal');
            if (modal) modal.classList.add('active');
        });
    }

    const editContractSelect = document.getElementById('editContractSelect');
    if (editContractSelect) {
        editContractSelect.addEventListener('change', (e) => {
            loadContractIntoEditForm(e.target.value);
        });
    }

    // Agregar puesto dinámico en creación de sede
    const btnAddPostNew = document.getElementById('btnAddPostFieldNew');
    if (btnAddPostNew) {
        btnAddPostNew.addEventListener('click', () => {
            const container = document.getElementById('newContractPostsContainer');
            const count = container.children.length + 1;
            container.appendChild(createPostInputRow({ name: `Portería ${count}`, rotationPattern: '2D-2N-2X' }));
            updateCalcSummary(container, document.getElementById('newContractCalcSummary'));
        });
    }

    // Agregar puesto dinámico en edición de sede
    const btnAddPostEdit = document.getElementById('btnAddPostFieldEdit');
    if (btnAddPostEdit) {
        btnAddPostEdit.addEventListener('click', () => {
            const container = document.getElementById('editContractPostsContainer');
            const count = container.children.length + 1;
            container.appendChild(createPostInputRow({ name: `Puesto ${count}`, rotationPattern: '2D-2N-2X' }));
            updateCalcSummary(container, document.getElementById('editContractCalcSummary'));
        });
    }

    // Cerrar modales con botones de clase .close-modal-btn
    document.querySelectorAll('.close-modal-btn').forEach(btn => {
        btn.addEventListener('click', closeModal);
    });

    // 5. Formularios de Creación / Edición
    const addGuardForm = document.getElementById('addGuardForm');
    if (addGuardForm) {
        addGuardForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const cedula = document.getElementById('newCedula').value.trim();
            const rawName = document.getElementById('newName').value.trim();
            const type = document.getElementById('newType').value;
            let contractId = document.getElementById('newContract').value;
            const startDate = document.getElementById('newGuardStartDate').value || '2026-01-01';

            if (currentGuardModalMode === 'CREATE') {
                const existingGuard = guardsState.find(g => g.cedula.trim() === cedula);
                if (existingGuard) {
                    alert(`⚠️ Error: Ya existe un vigilante registrado con la Cédula ${cedula} (${existingGuard.name}).`);
                    return;
                }
            }

            if (type === 'RELIEVISTA') contractId = 'RELIEVISTA';

            const contract = contractsState.find(c => c.id === contractId);
            let rotationPattern = (type === 'RELIEVISTA') ? 'COMODIN' : '2D-2N-2X';
            let postId = document.getElementById('newGuardPostSelect') ? document.getElementById('newGuardPostSelect').value : '';

            if (type !== 'RELIEVISTA' && contract) {
                const foundPost = (contract.posts && Array.isArray(contract.posts)) ? contract.posts.find(p => typeof p === 'object' && p.id === postId) : null;
                rotationPattern = foundPost ? (foundPost.rotationPattern || '2D-2N-2X') : (contract.defaultRotationPattern || '2D-2N-2X');
            }

            let rotationOffset = 0;
            if (type !== 'RELIEVISTA' && contract) {
                const existingPostGuards = guardsState.filter(g => g.contractId === contractId && (g.postId === postId || (!g.postId && postId === '')) && g.type === 'FIJO' && g.id !== currentEditingGuardId);
                const postGuardIndex = existingPostGuards.length;
                if (rotationPattern === '2D-2N-2X') rotationOffset = (postGuardIndex % 3) * 2;
                else if (rotationPattern === '4D-4N-2X') rotationOffset = (postGuardIndex % 2) * 4;
                else if (rotationPattern.startsWith('SOLO_')) rotationOffset = (postGuardIndex % 2) * 5;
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
                    alert(`✓ Vigilante ${finalName} actualizado exitosamente.`);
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
            alert(`✓ Vigilante ${finalName} creado exitosamente.`);
        });
    }

    const addContractForm = document.getElementById('addContractForm');
    if (addContractForm) {
        addContractForm.addEventListener('submit', (e) => {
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
            populateContractDropdowns(refreshAllViews);
            closeModal();
            refreshAllViews();
            alert(`✓ Sede "${name}" creada exitosamente con ${totalPosts} puesto(s) de trabajo.`);
        });
    }

    const editContractForm = document.getElementById('editContractForm');
    if (editContractForm) {
        editContractForm.addEventListener('submit', (e) => {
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
            populateContractDropdowns(refreshAllViews);
            closeModal();
            refreshAllViews();
            alert(`Sede "${newName}" actualizada exitosamente.`);
        });
    }

    const btnDeleteContract = document.getElementById('btnDeleteContract');
    if (btnDeleteContract) {
        btnDeleteContract.addEventListener('click', () => {
            const contractId = document.getElementById('editContractSelect').value;
            const contract = contractsState.find(c => c.id === contractId);
            if (!contract) return;

            if (confirm(`¿Estás seguro de eliminar la sede "${contract.name}"? Los vigilantes asignados quedarán sin sede.`)) {
                const updatedContracts = contractsState.filter(c => c.id !== contractId);
                contractsState.length = 0;
                contractsState.push(...updatedContracts);

                guardsState.forEach(g => {
                    if (g.contractId === contractId) {
                        g.contractId = 'RELIEVISTA';
                        g.type = 'RELIEVISTA';
                        g.rotationPattern = 'COMODIN';
                    }
                });

                saveAppState();
                populateContractDropdowns(refreshAllViews);
                closeModal();
                refreshAllViews();
                alert(`Sede "${contract.name}" eliminada.`);
            }
        });
    }

    const swapForm = document.getElementById('swapGuardsForm');
    if (swapForm) {
        swapForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const g1Id = document.getElementById('swapGuard1Select')?.value;
            const g2Id = document.getElementById('swapGuard2Select')?.value;
            const startDay = parseInt(document.getElementById('swapStartDaySelect')?.value || '16');

            if (!g1Id || !g2Id || g1Id === g2Id) {
                alert('⚠️ Debes seleccionar dos vigilantes distintos para realizar el intercambio.');
                return;
            }

            executeGuardSwap(g1Id, g2Id, startDay);
            closeModal();
            const g1 = guardsState.find(g => g.id === g1Id);
            const g2 = guardsState.find(g => g.id === g2Id);
            alert(`✓ Traslado entre ${g1 ? g1.name : 'Vigilante 1'} y ${g2 ? g2.name : 'Vigilante 2'} ejecutado exitosamente a partir del Día ${startDay}.`);
        });
    }

    // 6. Cambio puntual de turnos en celda y Doblaje 24 Horas (D24 / N24)
    const btnUndo = document.getElementById('btnUndoAction');
    if (btnUndo) {
        btnUndo.addEventListener('click', () => {
            const restored = undoLastAction(refreshAllViews);
            if (restored) {
                populateContractDropdowns(refreshAllViews);
            }
        });
    }

    const modalShiftSelect = document.getElementById('modalShiftSelect');
    if (modalShiftSelect) {
        modalShiftSelect.addEventListener('change', (e) => {
            const modal = document.getElementById('shiftEditModal');
            const guardId = modal?.dataset?.guardId || activeModalCell?.guardId;
            const dateStr = modal?.dataset?.dateStr || activeModalCell?.dateStr;
            if (guardId && dateStr) {
                populateDoubleShiftPanel(guardId, dateStr, e.target.value);
            }
        });
    }

    const btnQuickTriggerDouble24 = document.getElementById('btnQuickTriggerDouble24');
    if (btnQuickTriggerDouble24) {
        btnQuickTriggerDouble24.addEventListener('click', () => {
            const modal = document.getElementById('shiftEditModal');
            const shiftSelect = document.getElementById('modalShiftSelect');
            const guardId = modal?.dataset?.guardId || activeModalCell?.guardId;
            const dateStr = modal?.dataset?.dateStr || activeModalCell?.dateStr;
            const currentCode = modal?.dataset?.shiftCode || activeModalCell?.shiftCode || 'D';
            const targetDouble = (currentCode === 'N' || currentCode === 'N24' || currentCode === 'N-REL') ? 'N24' : 'D24';
            if (shiftSelect) shiftSelect.value = targetDouble;
            if (guardId && dateStr) {
                populateDoubleShiftPanel(guardId, dateStr, targetDouble);
            }
        });
    }

    const btnOpenSubFromShiftModal = document.getElementById('btnOpenSubFromShiftModal');
    if (btnOpenSubFromShiftModal) {
        btnOpenSubFromShiftModal.addEventListener('click', () => {
            const modal = document.getElementById('shiftEditModal');
            const shiftSelect = document.getElementById('modalShiftSelect');
            const guardId = modal?.dataset?.guardId || activeModalCell?.guardId;
            const dateStr = modal?.dataset?.dateStr || activeModalCell?.dateStr;
            const chosenShift = shiftSelect ? shiftSelect.value : (modal?.dataset?.shiftCode || activeModalCell?.shiftCode || 'X');

            if (guardId && dateStr) {
                closeModal();
                openSubstituteFinderModal(guardId, dateStr, chosenShift, refreshAllViews);
            }
        });
    }

    // Botón para invertir quién se dobla y quién faltó
    const btnSwapDoubleRoles = document.getElementById('btnSwapDoubleRoles');
    if (btnSwapDoubleRoles) {
        btnSwapDoubleRoles.addEventListener('click', () => {
            const doublingSel = document.getElementById('doubleDoublingGuardSelect');
            const absentSel = document.getElementById('doubleAbsentGuardSelect');
            const shiftSelect = document.getElementById('modalShiftSelect');
            const modal = document.getElementById('shiftEditModal');
            const dateStr = modal?.dataset?.dateStr || activeModalCell?.dateStr;
            const doubleCode = shiftSelect ? shiftSelect.value : 'D24';

            if (doublingSel && absentSel) {
                const currentDoubling = doublingSel.value;
                const currentAbsent = absentSel.value;
                if (currentAbsent && currentAbsent !== 'NONE') {
                    doublingSel.value = currentAbsent;
                    absentSel.value = currentDoubling;
                }
                if (dateStr) {
                    repopulateReliefSelector(doublingSel.value, dateStr, doubleCode);
                    updateDoubleShiftPreview(dateStr, doubleCode);
                }
            }
        });
    }

    const doublingSelEl = document.getElementById('doubleDoublingGuardSelect');
    if (doublingSelEl) {
        doublingSelEl.addEventListener('change', () => {
            const modal = document.getElementById('shiftEditModal');
            const shiftSelect = document.getElementById('modalShiftSelect');
            const dateStr = modal?.dataset?.dateStr || activeModalCell?.dateStr;
            const doubleCode = shiftSelect ? shiftSelect.value : 'D24';
            if (dateStr) {
                repopulateReliefSelector(doublingSelEl.value, dateStr, doubleCode);
                updateDoubleShiftPreview(dateStr, doubleCode);
            }
        });
    }

    ['doubleAbsentGuardSelect', 'doubleAbsentNoveltySelect', 'doubleReliefGuardSelect', 'doubleUpdateAllShiftsCheck'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', () => {
                const modal = document.getElementById('shiftEditModal');
                const shiftSelect = document.getElementById('modalShiftSelect');
                const dateStr = modal?.dataset?.dateStr || activeModalCell?.dateStr;
                const doubleCode = shiftSelect ? shiftSelect.value : 'D24';
                if (dateStr) {
                    updateDoubleShiftPreview(dateStr, doubleCode);
                }
            });
        }
    });

    const btnSaveShiftChange = document.getElementById('btnSaveShiftChange');
    if (btnSaveShiftChange) {
        btnSaveShiftChange.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();

            const modal = document.getElementById('shiftEditModal');
            const shiftSelect = document.getElementById('modalShiftSelect');
            const newShift = shiftSelect ? shiftSelect.value : 'D';

            const guardId = modal?.dataset?.guardId || activeModalCell?.guardId;
            const dateStr = modal?.dataset?.dateStr || activeModalCell?.dateStr;

            if (!guardId || !dateStr) {
                console.warn('⚠️ No se detectó vigilante o fecha:', { guardId, dateStr });
                return;
            }

            const guard = guardsState.find(g => g.id === guardId);
            if (!guard) return;

            if (newShift === 'D24' || newShift === 'N24') {
                const doublingId = document.getElementById('doubleDoublingGuardSelect')?.value || guardId;
                const absentId = document.getElementById('doubleAbsentGuardSelect')?.value || 'NONE';
                const absentNovelty = document.getElementById('doubleAbsentNoveltySelect')?.value || 'FAL';
                const reliefId = document.getElementById('doubleReliefGuardSelect')?.value || null;
                const updateAll = document.getElementById('doubleUpdateAllShiftsCheck')?.checked ?? true;

                executeDoubleShiftChain({
                    doublingGuardId: doublingId,
                    dateStr,
                    doubleCode: newShift,
                    absentGuardId: absentId,
                    absentNoveltyCode: absentNovelty,
                    reliefGuardId: reliefId,
                    updateAllFutureShifts: updateAll,
                    callbacks: {
                        closeModal,
                        refreshAllViews
                    }
                });
                return;
            }

            closeModal();

            applyShiftChange(guardId, dateStr, newShift, newShift.startsWith('IN-'), {
                closeModal,
                openSubstituteFinderModal: (gid, dstr, code) => openSubstituteFinderModal(gid, dstr, code, refreshAllViews),
                refreshAllViews
            });
        });
    }

    const btnConfirmDisp = document.getElementById('btnConfirmShiftDisplacement');
    if (btnConfirmDisp) {
        btnConfirmDisp.addEventListener('click', () => {
            if (pendingDisplacement) {
                const { guardId, dateStr, newShift } = pendingDisplacement;
                setPendingDisplacement(null);
                closeModal();
                applyShiftChange(guardId, dateStr, newShift, true, {
                    closeModal,
                    openSubstituteFinderModal: (gid, dstr, code) => openSubstituteFinderModal(gid, dstr, code, refreshAllViews),
                    refreshAllViews
                });
            }
        });
    }

    const btnCancelDisp = document.getElementById('btnCancelShiftDisplacement');
    if (btnCancelDisp) {
        btnCancelDisp.addEventListener('click', () => {
            setPendingDisplacement(null);
            closeModal();
        });
    }

    const btnDeleteFromShift = document.getElementById('btnDeleteGuardFromShiftModal');
    if (btnDeleteFromShift) {
        btnDeleteFromShift.addEventListener('click', () => {
            const { guardId } = activeModalCell;
            closeModal();
            deleteGuard(guardId);
            refreshAllViews();
        });
    }
}

/**
 * Inicializador maestro de la aplicación.
 */
function initApp() {
    const now = new Date();
    setCurrentYear(now.getFullYear());
    setCurrentMonth(now.getMonth());

    syncDateRangeUI(currentYear, currentMonth);
    loadAppState(refreshAllViews);
    populateContractDropdowns(refreshAllViews);
    setupEventListeners();
    updateUndoButtonUI();
    refreshAllViews();

    setTimeout(() => {
        initFirestoreSync(refreshAllViews);
    }, 500);
}

// Arrancar al cargar el DOM
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}
