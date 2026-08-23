// modalHandlers.js — Control y Lógica de Interfaz de Modales, Formularios y Filtros
import {
    NOVELTIES_CATALOG,
    SHIFT_TYPES,
    ROTATION_SCHEMES
} from './data.js';
import { generateRotationSchedule, findBestReliefCandidates } from './scheduler.js';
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
    selectedContractFilter,
    activeModalCell,
    pendingDisplacement,
    currentGuardModalMode,
    currentEditingGuardId,
    setSelectedContractFilter,
    setActiveModalCell,
    setPendingDisplacement,
    setCurrentGuardModalMode,
    setCurrentEditingGuardId,
    saveAppState,
    isContractSelected,
    getGuardsNeededForContract,
    ensureContractGuards,
    deleteGuard
} from './stateManager.js';
import { syncReliefShiftsForGuard, applyShiftChange } from './reliefEngine.js';

export function closeModal() {
    document.querySelectorAll('.modal, .modal-overlay').forEach(m => m.classList.remove('active'));
}

export function populateContractDropdowns(onRefresh) {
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

    if (filterSelect) filterSelect.innerHTML = filterHTML;
    if (newGuardContractSelect) newGuardContractSelect.innerHTML = newGuardHTML;
    if (editContractSelect) editContractSelect.innerHTML = editHTML;
    if (multiSelectOptions) multiSelectOptions.innerHTML = multiHTML;

    updateMultiSelectLabel();

    if (multiSelectOptions) {
        multiSelectOptions.querySelectorAll('input[type="checkbox"]').forEach(cb => {
            cb.addEventListener('change', () => {
                const checkedIds = Array.from(multiSelectOptions.querySelectorAll('input[type="checkbox"]:checked')).map(el => el.dataset.contractId);
                const allContractsCount = contractsState.length;
                if (checkedIds.length === 0) {
                    setSelectedContractFilter('NONE');
                } else if (checkedIds.length === allContractsCount) {
                    setSelectedContractFilter('ALL');
                } else {
                    setSelectedContractFilter(checkedIds);
                }
                updateMultiSelectLabel();
                if (typeof onRefresh === 'function') onRefresh();
            });
        });
    }
}

export function updateMultiSelectLabel() {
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

export function createPostInputRow(postData = {}) {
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

    const removeBtn = row.querySelector('.btn-remove-post');
    if (removeBtn) {
        removeBtn.addEventListener('click', () => {
            const container = row.parentElement;
            row.remove();
            if (container) {
                const summaryElem = container.id === 'newContractPostsContainer'
                    ? document.getElementById('newContractCalcSummary')
                    : document.getElementById('editContractCalcSummary');
                if (summaryElem) updateCalcSummary(container, summaryElem);
            }
        });
    }

    return row;
}

export function getPostsFromContainer(containerElem, contractId = '') {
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

export function updateCalcSummary(containerElem, summaryElem) {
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

export function loadContractIntoEditForm(contractId) {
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
    if (summaryElem) updateCalcSummary(container, summaryElem);
}

export function updatePostSelectForNewGuard() {
    const type = document.getElementById('newType').value;
    const contractId = document.getElementById('newContract').value;
    const postContainer = document.getElementById('newGuardPostContainer');
    const postSelect = document.getElementById('newGuardPostSelect');

    if (!postContainer || !postSelect) return;

    if (type === 'RELIEVISTA' || contractId === 'RELIEVISTA') {
        postContainer.style.display = 'none';
        postSelect.innerHTML = '';
        return;
    }

    const contract = contractsState.find(c => c.id === contractId);
    if (!contract || !contract.posts || contract.posts.length <= 1) {
        postContainer.style.display = 'none';
        postSelect.innerHTML = '';
        return;
    }

    postContainer.style.display = 'block';
    let html = '';
    contract.posts.forEach(p => {
        const pId = typeof p === 'object' ? p.id : p;
        const pName = typeof p === 'object' ? p.name : p;
        const pScheme = typeof p === 'object' ? p.rotationPattern : contract.defaultRotationPattern;
        html += `<option value="${pId}">${pName} (${pScheme})</option>`;
    });
    postSelect.innerHTML = html;
}

export function setGuardModalMode(mode, targetGuard = null) {
    setCurrentGuardModalMode(mode);
    const btnCreate = document.getElementById('btnGuardModeCreate');
    const btnEdit = document.getElementById('btnGuardModeEdit');
    const searchContainer = document.getElementById('guardSearchContainer');
    const titleElem = document.getElementById('addGuardModalTitle');
    const submitBtn = document.getElementById('btnGuardSubmit');
    const searchInput = document.getElementById('guardSearchInput');
    const searchSelect = document.getElementById('guardSearchSelect');

    if (mode === 'CREATE') {
        setCurrentEditingGuardId(null);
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
        if (titleElem) titleElem.innerText = '✏️ Editar Datos del Vigilante';
        if (submitBtn) {
            submitBtn.innerText = '💾 Guardar Cambios';
            submitBtn.className = 'btn btn-primary';
        }
        if (searchInput) searchInput.value = '';
        populateGuardSearchDropdown('');
        if (targetGuard) {
            loadGuardIntoForm(targetGuard);
        } else if (guardsState.length > 0) {
            loadGuardIntoForm(guardsState[0]);
        }
    }
}

export function populateGuardSearchDropdown(filterText = '') {
    const searchSelect = document.getElementById('guardSearchSelect');
    if (!searchSelect) return;

    let filtered = guardsState;
    if (filterText.trim()) {
        const q = filterText.toLowerCase().trim();
        filtered = guardsState.filter(g => g.name.toLowerCase().includes(q) || g.cedula.includes(q));
    }

    let html = '';
    filtered.forEach(g => {
        const contract = contractsState.find(c => c.id === g.contractId) || { name: 'Sin Sede' };
        html += `<option value="${g.id}">C.C. ${g.cedula} — ${g.name} (${g.type === 'RELIEVISTA' ? 'Pool Comodines' : contract.name})</option>`;
    });

    if (filtered.length === 0) {
        html = `<option value="">No se encontraron vigilantes</option>`;
    }
    searchSelect.innerHTML = html;
}

export function loadGuardIntoForm(guard) {
    if (!guard) return;
    setCurrentEditingGuardId(guard.id);
    document.getElementById('newCedula').value = guard.cedula || '';
    document.getElementById('newCedula').readOnly = true;
    document.getElementById('newName').value = guard.name.replace(/\s*\(Comodín\)/gi, '') || '';
    document.getElementById('newType').value = guard.type || 'FIJO';

    const contractSelect = document.getElementById('newContract');
    if (contractSelect) {
        contractSelect.value = guard.contractId || 'c1';
        contractSelect.disabled = (guard.type === 'RELIEVISTA');
    }

    updatePostSelectForNewGuard();
    const postSelect = document.getElementById('newGuardPostSelect');
    if (postSelect && guard.postId) {
        postSelect.value = guard.postId;
    }

    const startDateInp = document.getElementById('newGuardStartDate');
    if (startDateInp) {
        startDateInp.value = guard.startDate || '2026-01-01';
    }

    const searchSelect = document.getElementById('guardSearchSelect');
    if (searchSelect) searchSelect.value = guard.id;
}

export function openSwapGuardsModal(preselectedGuardId, onRefresh) {
    const modal = document.getElementById('swapGuardsModal');
    if (!modal) return;

    const selectA = document.getElementById('swapGuardASelect');
    const selectB = document.getElementById('swapGuardBSelect');
    const dateInput = document.getElementById('swapStartDateInput');

    const fijos = guardsState.filter(g => g.type === 'FIJO');
    let html = '';
    fijos.forEach(g => {
        const contract = contractsState.find(c => c.id === g.contractId) || { name: 'Sin Sede' };
        html += `<option value="${g.id}">C.C. ${g.cedula} — ${g.name} (${contract.name})</option>`;
    });

    selectA.innerHTML = html;
    selectB.innerHTML = html;

    if (preselectedGuardId) {
        selectA.value = preselectedGuardId;
        const remaining = fijos.filter(g => g.id !== preselectedGuardId);
        if (remaining.length > 0) selectB.value = remaining[0].id;
    } else if (fijos.length >= 2) {
        selectA.value = fijos[0].id;
        selectB.value = fijos[1].id;
    }

    const now = new Date();
    dateInput.value = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-01`;

    modal.classList.add('active');
}

export function openSubstituteFinderModal(guardId, dateStr, noveltyCode, onRefresh) {
    closeModal();

    const guard = guardsState.find(g => g.id === guardId);
    if (!guard) return;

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

    const titleEl = document.getElementById('subsituteModalTitle') || document.getElementById('substituteModalTitle');
    if (titleEl) titleEl.innerText = `Seleccionar Comodín — Reemplazo para: ${guard.name}`;

    const catalogName = NOVELTIES_CATALOG[noveltyCode]?.name || SHIFT_TYPES[noveltyCode]?.name || noveltyCode;
    const dateEl = document.getElementById('substituteModalDate');
    if (dateEl) {
        dateEl.innerText = `📅 ${dateStr}  |  📋 ${catalogName}  |  🕐 ${turnoTexto}  |  🏢 ${contract ? contract.name : 'Sede'}`;
    }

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

    if (!container) return;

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
                const targetGuardId = guardId || (activeModalCell ? activeModalCell.guardId : null);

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
                if (typeof onRefresh === 'function') onRefresh();
            });
        });
    }

    const subModal = document.getElementById('substituteFinderModal');
    if (subModal) subModal.classList.add('active');
}

export function openShiftModal(guardId, dateStr) {
    const guard = guardsState.find(g => g.id === guardId);
    if (!guard) return;

    const sch = masterSchedule[guardId] || {};
    const shiftCode = sch[dateStr] || 'X';

    setActiveModalCell({ guardId, dateStr, shiftCode });

    document.getElementById('modalGuardName').innerText = `${guard.name} (${guard.type})`;
    document.getElementById('modalDate').innerText = dateStr;

    const shiftSelect = document.getElementById('modalShiftSelect');
    if (shiftSelect) {
        shiftSelect.value = shiftCode || 'D';
    }

    const modal = document.getElementById('shiftEditModal');
    if (modal) modal.classList.add('active');
}
