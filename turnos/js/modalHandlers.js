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
    guardReliefMap,
    contractReliefMap,
    reliefFixedGuardMap,
    reliefConflictMap,
    currentYear,
    currentMonth,
    selectedContractFilter,
    selectedPostFilter,
    activeModalCell,
    currentEditingGuardId,
    setSelectedContractFilter,
    setSelectedPostFilter,
    setActiveModalCell,
    setCurrentGuardModalMode,
    setCurrentEditingGuardId,
    pushUndoSnapshot,
    saveAppState,
    isContractSelected,
    getGuardsNeededForContract
} from './stateManager.js';
import {
    syncReliefShiftsForGuard,
    executeDoubleShiftChain,
    getSamePostGuards,
    getNextDateStr
} from './reliefEngine.js';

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
    populatePostFilterDropdown(onRefresh);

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
                populatePostFilterDropdown(onRefresh);
                if (typeof onRefresh === 'function') onRefresh();
            });
        });
    }

    const postSelect = document.getElementById('filterPostSelect');
    if (postSelect && !postSelect.dataset.listenerAttached) {
        postSelect.dataset.listenerAttached = 'true';
        postSelect.addEventListener('change', (e) => {
            setSelectedPostFilter(e.target.value);
            if (typeof onRefresh === 'function') onRefresh();
        });
    }
}

export function populatePostFilterDropdown() {
    const postSelect = document.getElementById('filterPostSelect');
    if (!postSelect) return;

    const activeContracts = contractsState.filter(c => c.id !== 'RELIEVISTA' && isContractSelected(c.id));
    let optionsHTML = '';
    const availablePostIds = new Set();

    if (selectedContractFilter === 'NONE' || activeContracts.length === 0) {
        if (isContractSelected('RELIEVISTA')) {
            optionsHTML = `<option value="ALL">📍 Todos los Puestos</option>
                           <option value="COMODINES" selected>🛡️ Solo Pool Comodines</option>`;
            availablePostIds.add('COMODINES');
        } else {
            optionsHTML = `<option value="ALL">📍 Sin sedes seleccionadas</option>`;
        }
        postSelect.innerHTML = optionsHTML;
        postSelect.disabled = !isContractSelected('RELIEVISTA');
        if (!availablePostIds.has(selectedPostFilter)) {
            setSelectedPostFilter('ALL');
        }
        return;
    }

    postSelect.disabled = false;

    // Caso A: Una sola sede seleccionada (ej. Finca La Gloria)
    if (activeContracts.length === 1) {
        const c = activeContracts[0];
        const posts = (c.posts && Array.isArray(c.posts) && c.posts.length > 0)
            ? c.posts
            : [{ id: `${c.id}_P1`, name: 'Portería Principal', rotationPattern: c.defaultRotationPattern || '2D-2N-2X' }];

        optionsHTML += `<option value="ALL">📍 Todos los Puestos (${posts.length})</option>`;

        posts.forEach((p, idx) => {
            const pId = typeof p === 'object' && p !== null ? (p.id || p.name) : (p || `Puesto ${idx + 1}`);
            const pName = typeof p === 'object' && p !== null ? (p.name || p.id) : (p || `Puesto ${idx + 1}`);
            const pattern = typeof p === 'object' && p.rotationPattern ? p.rotationPattern : (c.defaultRotationPattern || '2D-2N-2X');
            const schemeName = ROTATION_SCHEMES[pattern]?.name || pattern;

            availablePostIds.add(pId);
            const isSelected = selectedPostFilter === pId ? 'selected' : '';
            optionsHTML += `<option value="${pId}" ${isSelected}>📍 ${pName} [${schemeName}]</option>`;
        });
    } else {
        // Caso B: Múltiples sedes seleccionadas o "Todas las Sedes"
        let totalPostsCount = 0;
        let optgroupsHTML = '';

        activeContracts.forEach(c => {
            const posts = (c.posts && Array.isArray(c.posts) && c.posts.length > 0)
                ? c.posts
                : [{ id: `${c.id}_P1`, name: 'Portería Principal', rotationPattern: c.defaultRotationPattern || '2D-2N-2X' }];
            totalPostsCount += posts.length;

            optgroupsHTML += `<optgroup label="🏢 ${c.name}">`;
            posts.forEach((p, idx) => {
                const pId = typeof p === 'object' && p !== null ? (p.id || p.name) : (p || `Puesto ${idx + 1}`);
                const pName = typeof p === 'object' && p !== null ? (p.name || p.id) : (p || `Puesto ${idx + 1}`);
                availablePostIds.add(pId);
                const isSelected = selectedPostFilter === pId ? 'selected' : '';
                optgroupsHTML += `<option value="${pId}" ${isSelected}>📍 ${pName} (${c.name.split(' ')[0]})</option>`;
            });
            optgroupsHTML += `</optgroup>`;
        });

        optionsHTML += `<option value="ALL">📍 Todos los Puestos (${totalPostsCount})</option>`;
        optionsHTML += optgroupsHTML;
    }

    if (isContractSelected('RELIEVISTA')) {
        availablePostIds.add('COMODINES');
        const isSelected = selectedPostFilter === 'COMODINES' ? 'selected' : '';
        optionsHTML += `<option value="COMODINES" ${isSelected}>🛡️ Solo Pool Comodines</option>`;
    }

    postSelect.innerHTML = optionsHTML;

    if (selectedPostFilter !== 'ALL' && !availablePostIds.has(selectedPostFilter)) {
        setSelectedPostFilter('ALL');
        postSelect.value = 'ALL';
    } else {
        postSelect.value = selectedPostFilter;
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
    const type = document.getElementById('newType') ? document.getElementById('newType').value : 'FIJO';
    const contractId = document.getElementById('newContract') ? document.getElementById('newContract').value : '';
    const postContainer = document.getElementById('newGuardPostGroup') || document.getElementById('newGuardPostContainer');
    const postSelect = document.getElementById('newGuardPostSelect');

    if (!postSelect) return;

    if (type === 'RELIEVISTA' || contractId === 'RELIEVISTA') {
        if (postContainer) postContainer.style.display = 'none';
        postSelect.innerHTML = '';
        return;
    }

    if (postContainer) postContainer.style.display = 'block';

    const contract = contractsState.find(c => c.id === contractId);
    let html = '';

    if (contract && contract.posts && contract.posts.length > 0) {
        contract.posts.forEach((p, idx) => {
            const pId = typeof p === 'object' ? p.id : p;
            const pName = typeof p === 'object' ? p.name : (p || `Puesto ${idx + 1}`);
            const pScheme = typeof p === 'object' ? (p.rotationPattern || contract.defaultRotationPattern) : (contract.defaultRotationPattern || '2D-2N-2X');
            html += `<option value="${pId}">${pName} (${pScheme})</option>`;
        });
    } else {
        const fallbackId = `${contract ? contract.id : 'SEDE'}_P1`;
        const fallbackScheme = contract ? (contract.defaultRotationPattern || '2D-2N-2X') : '2D-2N-2X';
        html = `<option value="${fallbackId}">Puesto 1 (${fallbackScheme})</option>`;
    }

    postSelect.innerHTML = html;
}

export function normalizeSearchText(str) {
    if (!str) return '';
    return str.toString()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

export function isGuardMatchSearch(guard, rawQuery) {
    if (!rawQuery || !rawQuery.trim()) return true;
    if (!guard) return false;

    const q = normalizeSearchText(rawQuery);
    const tokens = q.split(/\s+/).filter(Boolean);

    const guardName = normalizeSearchText(guard.name || '');
    const guardCedula = normalizeSearchText(guard.cedula || '');
    const guardType = normalizeSearchText(guard.type || '');
    const guardPattern = normalizeSearchText(guard.rotationPattern || '');
    const guardContractId = normalizeSearchText(guard.contractId || '');

    const contract = contractsState.find(c => c.id === guard.contractId) || { name: '' };
    const contractName = normalizeSearchText(contract.name || '');

    let postName = '';
    if (guard.postId && contract.posts && Array.isArray(contract.posts)) {
        const foundP = contract.posts.find(p => (typeof p === 'object' ? p.id === guard.postId : p === guard.postId));
        if (foundP) postName = normalizeSearchText(typeof foundP === 'object' ? foundP.name : foundP);
    }

    const isRelievista = guard.type === 'RELIEVISTA' ||
                         guard.rotationPattern === 'COMODIN' ||
                         guard.contractId === 'RELIEVISTA' ||
                         guardName.includes('comodin') ||
                         guardName.includes('relievista');

    const isFijo = guard.type === 'FIJO';

    return tokens.every(token => {
        // Coincidencia con palabras clave de Comodín / Relievista / Pool
        if (['comodin', 'comodines', 'relievista', 'relievistas', 'pool', 'rotativo'].some(k => k.includes(token) || token.includes(k))) {
            if (isRelievista) return true;
        }

        // Coincidencia con "fijo"
        if (['fijo', 'fijos'].some(k => k.includes(token) || token.includes(k))) {
            if (isFijo) return true;
        }

        // Coincidencia en cédula
        if (guardCedula.includes(token)) return true;

        // Coincidencia en nombre o apellidos
        if (guardName.includes(token)) return true;

        // Coincidencia en sede o contrato
        if (contractName.includes(token)) return true;

        // Coincidencia en puesto
        if (postName.includes(token)) return true;

        // Coincidencia en tipo técnico o ID de contrato
        if (guardType.includes(token) || guardPattern.includes(token) || guardContractId.includes(token)) return true;

        return false;
    });
}

export function setGuardModalMode(mode, targetGuard = null) {
    setCurrentGuardModalMode(mode);
    const btnCreate = document.getElementById('btnGuardModeCreate');
    const btnEdit = document.getElementById('btnGuardModeEdit');
    const btnSwap = document.getElementById('btnGuardModeSwap');
    const searchContainer = document.getElementById('guardSearchContainer');
    const addGuardForm = document.getElementById('addGuardForm');
    const guardSwapContainer = document.getElementById('guardSwapContainer');
    const titleElem = document.getElementById('addGuardModalTitle');
    const submitBtn = document.getElementById('btnGuardSubmit');
    const searchInput = document.getElementById('guardSearchInput');

    // Resetear estilos base de los 3 botones de selección
    [btnCreate, btnEdit, btnSwap].forEach(btn => {
        if (btn) {
            btn.style.background = 'transparent';
            btn.style.color = '#9ca3af';
        }
    });

    // Ajuste dinámico del ancho del modal según el modo
    const modalCard = document.querySelector('#addGuardModal .modal-card');
    if (modalCard) {
        if (mode === 'SWAP') {
            modalCard.style.maxWidth = '780px';
        } else {
            modalCard.style.maxWidth = '620px';
        }
    }

    if (mode === 'CREATE') {
        setCurrentEditingGuardId(null);
        if (btnCreate) {
            btnCreate.style.background = 'linear-gradient(135deg,#3b82f6,#2563eb)';
            btnCreate.style.color = '#fff';
        }
        if (searchContainer) searchContainer.style.display = 'none';
        if (addGuardForm) addGuardForm.style.display = 'flex';
        if (guardSwapContainer) guardSwapContainer.style.display = 'none';
        if (titleElem) titleElem.innerText = '➕ Crear Nuevo Vigilante';
        if (submitBtn) {
            submitBtn.innerText = '➕ Crear Vigilante';
            submitBtn.className = 'btn btn-success';
        }
        const cedInp = document.getElementById('newCedula');
        if (cedInp) {
            cedInp.value = '';
            cedInp.readOnly = false;
        }
        const nameInp = document.getElementById('newName');
        if (nameInp) nameInp.value = '';
        const typeSelect = document.getElementById('newType');
        if (typeSelect) typeSelect.value = 'FIJO';
        const contractSelect = document.getElementById('newContract');
        if (contractSelect) contractSelect.disabled = false;
        updatePostSelectForNewGuard();
    } else if (mode === 'EDIT') {
        if (btnEdit) {
            btnEdit.style.background = 'linear-gradient(135deg,#3b82f6,#2563eb)';
            btnEdit.style.color = '#fff';
        }
        if (searchContainer) searchContainer.style.display = 'block';
        if (addGuardForm) addGuardForm.style.display = 'flex';
        if (guardSwapContainer) guardSwapContainer.style.display = 'none';
        if (titleElem) titleElem.innerText = '✏️ Editar Datos del Vigilante';
        if (submitBtn) {
            submitBtn.innerText = '💾 Guardar Cambios';
            submitBtn.className = 'btn btn-primary';
        }
        if (searchInput) searchInput.value = '';
        
        let initialGuard = null;
        if (targetGuard) {
            initialGuard = typeof targetGuard === 'object' ? targetGuard : guardsState.find(g => g.id === targetGuard);
        } else if (currentEditingGuardId) {
            initialGuard = guardsState.find(g => g.id === currentEditingGuardId);
        }
        if (!initialGuard && guardsState.length > 0) {
            initialGuard = guardsState[0];
        }

        if (initialGuard) {
            loadGuardIntoForm(initialGuard);
        }
        populateGuardSearchDropdown('');

        setTimeout(() => {
            if (searchInput) searchInput.focus();
        }, 60);
    } else if (mode === 'SWAP') {
        if (btnSwap) {
            btnSwap.style.background = 'linear-gradient(135deg,#6366f1,#4f46e5)';
            btnSwap.style.color = '#fff';
        }
        if (searchContainer) searchContainer.style.display = 'none';
        if (addGuardForm) addGuardForm.style.display = 'none';
        if (guardSwapContainer) guardSwapContainer.style.display = 'block';
        if (titleElem) titleElem.innerText = '🔄 Intercambiar / Trasladar Vigilantes';

        const targetId = targetGuard ? (typeof targetGuard === 'object' ? targetGuard.id : targetGuard) : null;
        populateSwapGuardsDropdowns(targetId);

        setTimeout(() => {
            const v1Inp = document.getElementById('swapGuard1SearchInput');
            if (v1Inp) v1Inp.focus();
        }, 60);
    }
}

export function populateGuardSearchDropdown(filterText = '') {
    const searchSelect = document.getElementById('guardSearchSelect');
    const resultsContainer = document.getElementById('guardSearchResultsList');
    const counterElem = document.getElementById('guardSearchCounter');
    const clearBtn = document.getElementById('btnClearGuardSearch');
    const searchInput = document.getElementById('guardSearchInput');

    if (clearBtn && searchInput) {
        clearBtn.style.display = searchInput.value.trim() ? 'block' : 'none';
    }

    const filtered = guardsState.filter(g => isGuardMatchSearch(g, filterText));

    if (counterElem) {
        counterElem.innerText = `${filtered.length} de ${guardsState.length}`;
        counterElem.style.color = filtered.length > 0 ? '#93c5fd' : '#f87171';
    }

    // Actualizar select oculto por retrocompatibilidad
    if (searchSelect) {
        let selectHtml = '';
        filtered.forEach(g => {
            const contract = contractsState.find(c => c.id === g.contractId) || { name: 'Sin Sede' };
            const isRel = (g.type === 'RELIEVISTA' || g.rotationPattern === 'COMODIN');
            selectHtml += `<option value="${g.id}">C.C. ${g.cedula} — ${g.name} (${isRel ? 'Pool Comodines' : contract.name})</option>`;
        });
        if (filtered.length === 0) {
            selectHtml = `<option value="">No se encontraron vigilantes</option>`;
        }
        searchSelect.innerHTML = selectHtml;
        if (currentEditingGuardId) searchSelect.value = currentEditingGuardId;
    }

    // Actualizar contenedor visual de tarjetas interactivas
    if (resultsContainer) {
        if (filtered.length === 0) {
            resultsContainer.innerHTML = `
                <div style="padding: 0.85rem; text-align: center; background: rgba(239, 68, 68, 0.08); border: 1px dashed rgba(239, 68, 68, 0.35); border-radius: 8px; color: #fca5a5; font-size: 0.83rem; line-height: 1.4;">
                    🔍 No se encontraron vigilantes con "<strong>${escapeHtml(filterText)}</strong>"<br>
                    <span style="font-size: 0.74rem; color: #9ca3af; margin-top: 4px; display: inline-block;">
                        💡 Prueba por nombre (ej. <em>Carlos</em>, <em>Edison</em>), cédula (ej. <em>1098</em>) o escribe <em>"comodin"</em>.
                    </span>
                </div>
            `;
            return;
        }

        let listHtml = '';
        filtered.forEach((g, index) => {
            const isSelected = (currentEditingGuardId === g.id);
            const isRelievista = (g.type === 'RELIEVISTA' || g.rotationPattern === 'COMODIN' || g.contractId === 'RELIEVISTA' || (g.name && g.name.toLowerCase().includes('comodín')));
            const contract = contractsState.find(c => c.id === g.contractId) || { name: isRelievista ? 'Pool Comodines / Rotativo' : 'Sin Sede' };
            
            let postLabel = '';
            if (!isRelievista && g.postId && contract.posts && Array.isArray(contract.posts)) {
                const foundP = contract.posts.find(p => (typeof p === 'object' ? p.id === g.postId : p === g.postId));
                if (foundP) {
                    const pName = typeof foundP === 'object' ? foundP.name : foundP;
                    postLabel = ` • <span style="color:#94a3b8;">${escapeHtml(pName)}</span>`;
                }
            }

            const cleanName = (g.name || '').replace(/\s*\(Comodín\)/gi, '').trim();
            const badgeType = isRelievista 
                ? `<span style="font-size:0.68rem; font-weight:700; background:rgba(16,185,129,0.22); color:#34d399; border:1px solid rgba(16,185,129,0.45); padding:0.1rem 0.45rem; border-radius:4px; letter-spacing:0.02em;">🛡️ COMODÍN</span>`
                : `<span style="font-size:0.68rem; font-weight:700; background:rgba(59,130,246,0.18); color:#60a5fa; border:1px solid rgba(59,130,246,0.35); padding:0.1rem 0.45rem; border-radius:4px; letter-spacing:0.02em;">🏢 FIJO</span>`;

            const iconAvatar = isRelievista ? '🛡️' : '👤';
            const activeClass = isSelected ? 'active' : '';

            listHtml += `
                <div class="guard-search-card ${activeClass}" data-guard-id="${g.id}" data-index="${index}" style="border-radius:8px; padding:0.55rem 0.75rem; cursor:pointer; display:flex; justify-content:space-between; align-items:center; gap:0.5rem; background: ${isSelected ? 'linear-gradient(135deg, rgba(59,130,246,0.28), rgba(37,99,235,0.18))' : 'rgba(255,255,255,0.03)'}; border: ${isSelected ? '1.5px solid #3b82f6' : '1px solid rgba(255,255,255,0.08)'};">
                    <div style="display:flex; align-items:center; gap:0.65rem; min-width:0; flex:1;">
                        <div style="font-size:1.1rem; width:28px; height:28px; display:flex; align-items:center; justify-content:center; background:rgba(255,255,255,0.05); border-radius:6px; flex-shrink:0;">
                            ${iconAvatar}
                        </div>
                        <div style="min-width:0; flex:1;">
                            <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
                                <strong style="font-size:0.87rem; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(cleanName)}</strong>
                                ${badgeType}
                            </div>
                            <div style="font-size:0.75rem; color:#9ca3af; display:flex; align-items:center; gap:0.35rem; margin-top:2px; flex-wrap:wrap;">
                                <span style="font-family:monospace; color:#cbd5e1;">C.C. ${escapeHtml(g.cedula)}</span>
                                <span>•</span>
                                <span style="color:#93c5fd;">${escapeHtml(contract.name)}</span>
                                ${postLabel}
                            </div>
                        </div>
                    </div>
                    <div style="flex-shrink:0; text-align:right;">
                        ${isSelected ? '<span style="font-size:0.75rem; font-weight:700; color:#38bdf8; display:flex; align-items:center; gap:3px;"><span style="font-size:0.85rem;">✓</span> Editando</span>' : '<span style="font-size:0.75rem; color:#64748b;">Seleccionar &rarr;</span>'}
                    </div>
                </div>
            `;
        });

        resultsContainer.innerHTML = listHtml;

        resultsContainer.querySelectorAll('.guard-search-card').forEach(card => {
            card.addEventListener('click', () => {
                const gId = card.getAttribute('data-guard-id');
                const guard = guardsState.find(g => g.id === gId);
                if (guard) {
                    loadGuardIntoForm(guard);
                    populateGuardSearchDropdown(document.getElementById('guardSearchInput') ? document.getElementById('guardSearchInput').value : '');
                }
            });
        });
    }
}

export function loadGuardIntoForm(guard) {
    if (!guard) return;
    setCurrentEditingGuardId(guard.id);
    const cedInp = document.getElementById('newCedula');
    if (cedInp) {
        cedInp.value = guard.cedula || '';
        cedInp.readOnly = true;
    }
    const nameInp = document.getElementById('newName');
    if (nameInp) nameInp.value = guard.name.replace(/\s*\(Comodín\)/gi, '') || '';
    const typeInp = document.getElementById('newType');
    if (typeInp) typeInp.value = guard.type || 'FIJO';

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

    // Sincronizar tarjetas en el contenedor de resultados visuales
    const resultsContainer = document.getElementById('guardSearchResultsList');
    if (resultsContainer) {
        resultsContainer.querySelectorAll('.guard-search-card').forEach(card => {
            const isThis = card.getAttribute('data-guard-id') === guard.id;
            if (isThis) {
                card.classList.add('active');
                card.style.background = 'linear-gradient(135deg, rgba(59,130,246,0.28), rgba(37,99,235,0.18))';
                card.style.borderColor = '#3b82f6';
                const rightCol = card.querySelector('div:last-child');
                if (rightCol) rightCol.innerHTML = '<span style="font-size:0.75rem; font-weight:700; color:#38bdf8; display:flex; align-items:center; gap:3px;"><span style="font-size:0.85rem;">✓</span> Editando</span>';
            } else {
                card.classList.remove('active');
                card.style.background = 'rgba(255,255,255,0.03)';
                card.style.borderColor = 'rgba(255,255,255,0.08)';
                const rightCol = card.querySelector('div:last-child');
                if (rightCol) rightCol.innerHTML = '<span style="font-size:0.75rem; color:#64748b;">Seleccionar &rarr;</span>';
            }
        });
    }
}

export function populateSwapGuardSearchList(guardIndex, filterText = '') {
    const inputElem = document.getElementById(guardIndex === 1 ? 'swapGuard1SearchInput' : 'swapGuard2SearchInput');
    const resultsContainer = document.getElementById(guardIndex === 1 ? 'swapGuard1SearchResultsList' : 'swapGuard2SearchResultsList');
    const counterElem = document.getElementById(guardIndex === 1 ? 'swapGuard1Counter' : 'swapGuard2Counter');
    const clearBtn = document.getElementById(guardIndex === 1 ? 'btnClearSwapGuard1Search' : 'btnClearSwapGuard2Search');
    const selectElem = document.getElementById(guardIndex === 1 ? 'swapGuard1Select' : 'swapGuard2Select');
    const otherSelectElem = document.getElementById(guardIndex === 1 ? 'swapGuard2Select' : 'swapGuard1Select');

    if (clearBtn && inputElem) {
        clearBtn.style.display = inputElem.value.trim() ? 'block' : 'none';
    }

    const filtered = guardsState.filter(g => isGuardMatchSearch(g, filterText));

    if (counterElem) {
        counterElem.innerText = `${filtered.length} de ${guardsState.length}`;
        counterElem.style.color = filtered.length > 0 ? (guardIndex === 1 ? '#93c5fd' : '#6ee7b7') : '#f87171';
    }

    if (!resultsContainer) return;

    if (filtered.length === 0) {
        resultsContainer.innerHTML = `
            <div style="padding: 0.75rem; text-align: center; background: rgba(239, 68, 68, 0.08); border: 1px dashed rgba(239, 68, 68, 0.35); border-radius: 8px; color: #fca5a5; font-size: 0.8rem; line-height: 1.4;">
                🔍 No se encontraron vigilantes con "<strong>${escapeHtml(filterText)}</strong>"
            </div>
        `;
        return;
    }

    const currentSelectedId = selectElem ? selectElem.value : null;
    const otherSelectedId = otherSelectElem ? otherSelectElem.value : null;

    let listHtml = '';
    filtered.forEach((g, index) => {
        const isSelected = (currentSelectedId === g.id);
        const isOtherSelected = (otherSelectedId === g.id);
        const isRelievista = (g.type === 'RELIEVISTA' || g.rotationPattern === 'COMODIN' || g.contractId === 'RELIEVISTA' || (g.name && g.name.toLowerCase().includes('comodín')));
        const contract = contractsState.find(c => c.id === g.contractId) || { name: isRelievista ? 'Pool Comodines' : 'Sin Sede' };

        let postLabel = '';
        if (!isRelievista && g.postId && contract.posts && Array.isArray(contract.posts)) {
            const foundP = contract.posts.find(p => (typeof p === 'object' ? p.id === g.postId : p === g.postId));
            if (foundP) {
                const pName = typeof foundP === 'object' ? foundP.name : foundP;
                postLabel = ` • <span style="color:#94a3b8;">${escapeHtml(pName)}</span>`;
            }
        }

        const cleanName = (g.name || '').replace(/\s*\(Comodín\)/gi, '').trim();
        const badgeType = isRelievista 
            ? `<span style="font-size:0.65rem; font-weight:700; background:rgba(16,185,129,0.22); color:#34d399; border:1px solid rgba(16,185,129,0.45); padding:0.1rem 0.35rem; border-radius:4px;">🛡️ COMODÍN</span>`
            : `<span style="font-size:0.65rem; font-weight:700; background:rgba(59,130,246,0.18); color:#60a5fa; border:1px solid rgba(59,130,246,0.35); padding:0.1rem 0.35rem; border-radius:4px;">🏢 FIJO</span>`;

        const iconAvatar = isRelievista ? '🛡️' : '👤';
        const activeClass = isSelected ? (guardIndex === 1 ? 'active' : 'active-v2') : '';

        let rightStatus = '';
        if (isSelected) {
            const color = guardIndex === 1 ? '#38bdf8' : '#34d399';
            rightStatus = `<span style="font-size:0.75rem; font-weight:700; color:${color}; display:flex; align-items:center; gap:3px;"><span style="font-size:0.85rem;">✓</span> Seleccionado</span>`;
        } else if (isOtherSelected) {
            rightStatus = `<span style="font-size:0.7rem; color:#f59e0b; font-weight:600;">(En V${guardIndex === 1 ? '2' : '1'})</span>`;
        } else {
            rightStatus = `<span style="font-size:0.72rem; color:#64748b;">Seleccionar &rarr;</span>`;
        }

        listHtml += `
            <div class="guard-search-card ${activeClass}" data-swap-index="${guardIndex}" data-guard-id="${g.id}" data-index="${index}" style="border-radius:8px; padding:0.45rem 0.65rem; cursor:pointer; display:flex; justify-content:space-between; align-items:center; gap:0.4rem; background: ${isSelected ? (guardIndex === 1 ? 'linear-gradient(135deg, rgba(59,130,246,0.28), rgba(37,99,235,0.18))' : 'linear-gradient(135deg, rgba(16,185,129,0.28), rgba(5,150,105,0.18))') : 'rgba(255,255,255,0.03)'}; border: ${isSelected ? (guardIndex === 1 ? '1.5px solid #3b82f6' : '1.5px solid #10b981') : '1px solid rgba(255,255,255,0.08)'};">
                <div style="display:flex; align-items:center; gap:0.5rem; min-width:0; flex:1;">
                    <div style="font-size:1rem; width:26px; height:26px; display:flex; align-items:center; justify-content:center; background:rgba(255,255,255,0.05); border-radius:6px; flex-shrink:0;">
                        ${iconAvatar}
                    </div>
                    <div style="min-width:0; flex:1;">
                        <div style="display:flex; align-items:center; gap:0.35rem; flex-wrap:wrap;">
                            <strong style="font-size:0.83rem; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(cleanName)}</strong>
                            ${badgeType}
                        </div>
                        <div style="font-size:0.72rem; color:#9ca3af; display:flex; align-items:center; gap:0.3rem; margin-top:2px; flex-wrap:wrap;">
                            <span style="font-family:monospace; color:#cbd5e1;">C.C. ${escapeHtml(g.cedula)}</span>
                            <span>•</span>
                            <span style="color:${guardIndex === 1 ? '#93c5fd' : '#a7f3d0'};">${escapeHtml(contract.name)}</span>
                            ${postLabel}
                        </div>
                    </div>
                </div>
                <div style="flex-shrink:0; text-align:right;">
                    ${rightStatus}
                </div>
            </div>
        `;
    });

    resultsContainer.innerHTML = listHtml;

    resultsContainer.querySelectorAll('.guard-search-card').forEach(card => {
        card.addEventListener('click', () => {
            const gId = card.getAttribute('data-guard-id');
            if (selectElem) {
                selectElem.value = gId;
            }
            const inp1 = document.getElementById('swapGuard1SearchInput');
            const inp2 = document.getElementById('swapGuard2SearchInput');
            populateSwapGuardSearchList(1, inp1 ? inp1.value : '');
            populateSwapGuardSearchList(2, inp2 ? inp2.value : '');
            updateSwapPreviewSummary();
        });
    });
}

export function populateSwapGuardsDropdowns(preselectedGuardId = null) {
    const select1 = document.getElementById('swapGuard1Select');
    const select2 = document.getElementById('swapGuard2Select');
    const selectDay = document.getElementById('swapStartDaySelect');

    if (!select1 || !select2 || !selectDay) return;

    let html = '';
    guardsState.forEach(g => {
        const contract = contractsState.find(c => c.id === g.contractId) || { name: g.type === 'RELIEVISTA' ? 'Pool Comodines' : 'Sin Sede' };
        html += `<option value="${g.id}">C.C. ${g.cedula} — ${g.name} (${contract.name})</option>`;
    });

    select1.innerHTML = html;
    select2.innerHTML = html;

    if (preselectedGuardId) {
        select1.value = preselectedGuardId;
        const remaining = guardsState.filter(g => g.id !== preselectedGuardId);
        if (remaining.length > 0) select2.value = remaining[0].id;
    } else if (guardsState.length >= 2) {
        select1.value = guardsState[0].id;
        select2.value = guardsState[1].id;
    }

    const inp1 = document.getElementById('swapGuard1SearchInput');
    const inp2 = document.getElementById('swapGuard2SearchInput');
    if (inp1) inp1.value = '';
    if (inp2) inp2.value = '';

    populateSwapGuardSearchList(1, '');
    populateSwapGuardSearchList(2, '');

    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const currentMonthName = MONTH_NAMES[currentMonth] || 'Mes';

    let dayHtml = '';
    for (let d = 1; d <= daysInMonth; d++) {
        const isDefault = d === 16 || (daysInMonth < 16 && d === 1);
        dayHtml += `<option value="${d}" ${isDefault ? 'selected' : ''}>Día ${d} de ${currentMonthName} ${currentYear}</option>`;
    }
    selectDay.innerHTML = dayHtml;

    updateSwapPreviewSummary();
}

export function updateSwapPreviewSummary() {
    const summaryElem = document.getElementById('swapPreviewSummary');
    const select1 = document.getElementById('swapGuard1Select');
    const select2 = document.getElementById('swapGuard2Select');
    const selectDay = document.getElementById('swapStartDaySelect');

    if (!summaryElem || !select1 || !select2 || !selectDay) return;

    const g1Id = select1.value;
    const g2Id = select2.value;
    const day = parseInt(selectDay.value) || 1;

    if (!g1Id || !g2Id) {
        summaryElem.innerHTML = '⚠️ Selecciona dos vigilantes para previsualizar el impacto del traslado.';
        return;
    }

    if (g1Id === g2Id) {
        summaryElem.innerHTML = '<span style="color:#fca5a5; font-weight:700;">⚠️ Debes seleccionar dos vigilantes distintos para realizar el intercambio.</span>';
        return;
    }

    const g1 = guardsState.find(g => g.id === g1Id);
    const g2 = guardsState.find(g => g.id === g2Id);
    if (!g1 || !g2) return;

    const c1 = contractsState.find(c => c.id === g1.contractId) || { name: 'Sin Sede' };
    const c2 = contractsState.find(c => c.id === g2.contractId) || { name: 'Sin Sede' };

    const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const monthName = MONTH_NAMES[currentMonth] || 'Mes';
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();

    summaryElem.innerHTML = `
        <div style="font-weight:700; color:#fff; margin-bottom:0.35rem;">
            📋 Impacto del Traslado a partir del Día ${day} de ${monthName}:
        </div>
        <div style="display:flex; flex-direction:column; gap:0.25rem;">
            <div>• <strong>${g1.name}</strong>: Sede actual <em>${c1.name}</em> &rarr; Pasa a cubrir en <strong>${c2.name}</strong> (días ${day} al ${daysInMonth}).</div>
            <div>• <strong>${g2.name}</strong>: Sede actual <em>${c2.name}</em> &rarr; Pasa a cubrir en <strong>${c1.name}</strong> (días ${day} al ${daysInMonth}).</div>
            <div style="font-size:0.75rem; color:#93c5fd; margin-top:0.2rem;">
                ✓ Los turnos del día 1 al ${day - 1} se mantienen en las sedes originales para el cálculo histórico de nómina.
            </div>
        </div>
    `;
}

export function openSwapGuardsModal(preselectedGuardId) {
    const modal = document.getElementById('addGuardModal');
    if (!modal) return;
    modal.classList.add('active');
    setGuardModalMode('SWAP', preselectedGuardId);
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
        let postPattern = guard.rotationPattern || (contract ? (contract.defaultRotationPattern || '2D-2N-2X') : '2D-2N-2X');
        if (guard.postId && contract && contract.posts) {
            const foundP = contract.posts.find(p => typeof p === 'object' ? p.id === guard.postId : p === guard.postId);
            if (foundP && typeof foundP === 'object') postPattern = foundP.rotationPattern || postPattern;
        }

        if (postPattern.startsWith('SOLO_NOCHE') || postPattern.includes('NOCHE')) {
            targetReliefCode = 'N-REL';
        } else if (postPattern.startsWith('SOLO_DIA') || postPattern.includes('DIA')) {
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

    const isExplicitNovelty = Boolean(NOVELTIES_CATALOG[noveltyCode] || (noveltyCode && !['X', 'D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL', 'D', 'N', 'D24', 'N24'].includes(noveltyCode)));
    const currentTitularShift = masterSchedule[guard.id]?.[dateStr] || originalShift;
    const isTitularWorking = (currentTitularShift === 'D' || currentTitularShift === 'N' || currentTitularShift === 'D24' || currentTitularShift === 'N24');
    const isNovelty = isExplicitNovelty || (isTitularWorking && guard.type === 'FIJO');

    const titleEl = document.getElementById('subsituteModalTitle') || document.getElementById('substituteModalTitle');
    const catalogName = NOVELTIES_CATALOG[noveltyCode]?.name || (isTitularWorking ? 'Incapacidad / Reemplazo Puntual' : (SHIFT_TYPES[noveltyCode]?.name || noveltyCode));

    if (titleEl) {
        if (isNovelty) {
            titleEl.innerText = `Asignar Comodín — Novedad / Reemplazo de: ${guard.name}`;
        } else {
            titleEl.innerText = `Seleccionar Comodín — Reemplazo para: ${guard.name}`;
        }
    }

    const dateEl = document.getElementById('substituteModalDate');
    if (dateEl) {
        dateEl.innerText = `📅 ${dateStr}  |  📋 ${catalogName}  |  🕐 ${turnoTexto}  |  🏢 ${contract ? contract.name : 'Sede'}`;
    }

    // Selector obligatorio de novedad si el titular estaba programado en turno de trabajo
    const noveltyContainer = document.getElementById('substituteNoveltyReasonContainer');
    const noveltySelect = document.getElementById('substituteNoveltySelect');
    const noveltyLabel = document.getElementById('substituteNoveltyLabel');

    if (noveltyContainer) {
        if (isNovelty && guard.type === 'FIJO') {
            noveltyContainer.style.display = 'block';
            if (noveltyLabel) {
                noveltyLabel.innerHTML = `📋 Novedad / Motivo de Ausencia de <strong>${guard.name}</strong> el <strong>${dateStr}</strong> (se marcará obligatoriamente en su celda):`;
            }
            if (noveltySelect) {
                if (NOVELTIES_CATALOG[noveltyCode]) {
                    noveltySelect.value = noveltyCode;
                } else if (noveltyCode === 'X') {
                    noveltySelect.value = 'X';
                } else {
                    noveltySelect.value = 'INC'; // Default Incapacidad Médica
                }
            }
        } else {
            noveltyContainer.style.display = 'none';
        }
    }

    // Ocultar sección de alcance en Novedades (solo aplica para descansos 'X')
    const scopeContainer = document.getElementById('reliefScopeContainer') || document.querySelector('.relief-scope-container');
    if (scopeContainer) {
        scopeContainer.style.display = isNovelty ? 'none' : 'block';
    }

    const defaultRadio = document.getElementById('scopeModeSingle');
    if (defaultRadio) defaultRadio.checked = true;

    const singleDateTxtEl = document.getElementById('reliefScopeSingleDateTxt');
    if (singleDateTxtEl) singleDateTxtEl.innerText = dateStr;

    const totalRests = Object.keys(baseRot).filter(d => baseRot[d] === 'X');
    const uncoveredRests = totalRests.filter(d => {
        return !guardsState.some(g => {
            if (g.type === 'RELIEVISTA' && masterSchedule[g.id]) {
                const shift = masterSchedule[g.id][d];
                const isRelief = ['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(shift);
                return isRelief && (
                    reliefFixedGuardMap[`${g.id}_${d}`] === guardId ||
                    (!reliefFixedGuardMap[`${g.id}_${d}`] && reliefContractMap[`${g.id}_${d}`] === guard.contractId)
                );
            }
            return false;
        });
    });

    const allRestsTxtEl = document.getElementById('reliefScopeAllRestsCountTxt');
    if (allRestsTxtEl) {
        allRestsTxtEl.innerText = uncoveredRests.length > 0 
            ? `los ${uncoveredRests.length} descansos ('X') libres` 
            : "todos los descansos ('X') libres";
    }

    const introEl = document.getElementById('substituteModalIntro');
    if (introEl) {
        if (isNovelty) {
            introEl.innerHTML = `El motor analiza la disponibilidad de <strong>Comodines/Relievistas</strong> para cubrir esta novedad puntual el <strong>${dateStr}</strong> descartando quienes violen descansos obligatorios:`;
        } else {
            introEl.innerHTML = `El motor analiza la disponibilidad de vigilantes <strong>Comodines/Relievistas</strong> descartando automáticamente quienes violen el descanso obligatorio de 48h post-noche y priorizando al de menor carga de horas semanales:`;
        }
    }

    // Opción rápida de Doblaje 24 Horas para cuando un compañero fijo no llega (Novedad)
    const doubleQuickBox = document.getElementById('doublePartnerQuickBox');
    if (doubleQuickBox) {
        if (isNovelty && guard.type === 'FIJO') {
            const samePost = getSamePostGuards(guard);
            // Buscar al compañero del puesto que está en turno complementario ese día (ej. tenía D si este faltó a N, o tenía N si este faltó a D)
            const expectedComplement = (targetReliefCode === 'N-REL') ? 'D' : 'N';
            let doublingCandidate = samePost.find(g => masterSchedule[g.id]?.[dateStr] === expectedComplement);
            if (!doublingCandidate && samePost.length > 0) {
                doublingCandidate = samePost.find(g => ['D', 'N'].includes(masterSchedule[g.id]?.[dateStr])) || samePost[0];
            }

            if (doublingCandidate) {
                const candShift = masterSchedule[doublingCandidate.id]?.[dateStr] || expectedComplement;
                const doubleCode = (candShift === 'N') ? 'N24' : 'D24';
                const nextDateStr = getNextDateStr(dateStr, 1);
                const reliefPartner = samePost.find(g => g.id !== doublingCandidate.id) || guard;

                doubleQuickBox.style.display = 'block';
                doubleQuickBox.innerHTML = `
                    <div style="background:linear-gradient(135deg, rgba(245,158,11,0.16), rgba(217,119,6,0.1)); border:1.5px solid rgba(251,191,36,0.6); border-radius:10px; padding:0.85rem 1rem; display:flex; align-items:center; justify-content:space-between; gap:0.85rem; flex-wrap:wrap;">
                        <div style="flex:1; min-width:240px;">
                            <div style="font-weight:800; color:#fde047; font-size:0.88rem; display:flex; align-items:center; gap:0.4rem; margin-bottom:0.25rem;">
                                <span>⚡</span> Opción Doblaje de Turno (24 Horas) + Relevo en Cadena
                            </div>
                            <div style="font-size:0.76rem; color:#e2e8f0; line-height:1.4;">
                                <strong>${doublingCandidate.name}</strong> se dobla trabajando 24h (<strong>${doubleCode}</strong>) hoy <strong>${dateStr}</strong>. Mañana (<strong>${nextDateStr}</strong>) pasa a descanso (<strong>🛌 X-DOB</strong>) y lo releva <strong>${reliefPartner.name}</strong> actualizando todos los turnos del puesto.
                            </div>
                        </div>
                        <button type="button" id="btnExecuteQuickDoubleFromSubModal" class="btn btn-primary" style="background:linear-gradient(135deg, #d97706, #f59e0b); border-color:#fbbf24; color:#fff; font-weight:800; font-size:0.8rem; flex-shrink:0;">
                            ⚡ Doblar 24h y Actualizar Turnos
                        </button>
                    </div>
                `;

                const btnQuickDouble = document.getElementById('btnExecuteQuickDoubleFromSubModal');
                if (btnQuickDouble) {
                    btnQuickDouble.addEventListener('click', () => {
                        executeDoubleShiftChain({
                            doublingGuardId: doublingCandidate.id,
                            dateStr,
                            doubleCode,
                            absentGuardId: guard.id,
                            absentNoveltyCode: noveltyCode || 'FAL',
                            reliefGuardId: reliefPartner.id,
                            updateAllFutureShifts: true,
                            callbacks: {
                                closeModal,
                                refreshAllViews: onRefresh
                            }
                        });
                    });
                }
            } else {
                doubleQuickBox.style.display = 'none';
            }
        } else {
            doubleQuickBox.style.display = 'none';
        }
    }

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

                const scopeMode = isNovelty ? 'SINGLE' : (document.querySelector('input[name="reliefScopeMode"]:checked')?.value || 'SINGLE');

                const subGuardObj = guardsState.find(g => g.id === subId);
                pushUndoSnapshot(`Asignar Comodín ${subGuardObj ? subGuardObj.name : subId} el ${date}`);

                masterSchedule[subId] = masterSchedule[subId] || {};

                if (scopeMode === 'ALL_RESTS' && targetGuardId) {
                    // Modo ALL_RESTS: Fijar comodín recurrente para todos los descansos del mes
                    guardReliefMap[targetGuardId] = subId;
                    contractReliefMap[contractId] = subId;
                    syncReliefShiftsForGuard(targetGuardId);
                } else {
                    // Modo SINGLE: Asignar EXCLUSIVAMENTE para la fecha puntual seleccionada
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
                    if (targetGuardId) {
                        reliefFixedGuardMap[`${subId}_${date}`] = targetGuardId;
                        delete reliefConflictMap[`${targetGuardId}_${date}`];
                    }
                    reliefContractMap[`${subId}_${date}`] = contractId;

                    // ¡OBLIGATORIO Y ATÓMICO! Actualizar el turno del titular que se está reemplazando
                    if (targetGuardId) {
                        const targetGuardObj = guardsState.find(g => g.id === targetGuardId);
                        if (targetGuardObj && targetGuardObj.type === 'FIJO') {
                            const novContainer = document.getElementById('substituteNoveltyReasonContainer');
                            const novSelect = document.getElementById('substituteNoveltySelect');
                            const isNovVisible = novContainer && novContainer.style.display !== 'none';
                            const titularShiftBefore = masterSchedule[targetGuardId]?.[date];

                            let assignedNovelty = null;
                            if (isNovVisible && novSelect) {
                                assignedNovelty = novSelect.value;
                            } else if (NOVELTIES_CATALOG[noveltyCode]) {
                                assignedNovelty = noveltyCode;
                            } else if (titularShiftBefore === 'D' || titularShiftBefore === 'N' || titularShiftBefore === 'D24' || titularShiftBefore === 'N24') {
                                assignedNovelty = 'INC'; // Incapacidad Médica por defecto al asignar reemplazo
                            }

                            if (assignedNovelty) {
                                masterSchedule[targetGuardId] = masterSchedule[targetGuardId] || {};
                                masterSchedule[targetGuardId][date] = assignedNovelty;
                            }
                        }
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

export function repopulateReliefSelector(doublingGuardId, dateStr) {
    const reliefSel = document.getElementById('doubleReliefGuardSelect');
    if (!reliefSel) return;

    const doublingGuard = guardsState.find(g => g.id === doublingGuardId);
    if (!doublingGuard) return;

    const samePostGuards = getSamePostGuards(doublingGuard);
    const nextDateStr = getNextDateStr(dateStr, 1);
    const rawNextShift = masterSchedule[doublingGuard.id]?.[nextDateStr] || 'D';
    const originalNextShift = (rawNextShift === 'N' || rawNextShift === 'N-REL') ? 'N' : 'D';

    const absentId = document.getElementById('doubleAbsentGuardSelect')?.value;

    let reliefHtml = '';
    const recommendedPartners = samePostGuards.filter(g => g.id !== absentId);
    if (recommendedPartners.length > 0) {
        reliefHtml += `<optgroup label="👥 Compañeros Fijos del Puesto (Recomendado)">`;
        recommendedPartners.forEach((g, idx) => {
            const nextS = masterSchedule[g.id]?.[nextDateStr] || 'X';
            reliefHtml += `<option value="${g.id}" ${idx === 0 ? 'selected' : ''}>🔄 ${g.name} (Estaba en '${nextS}' mañana ${nextDateStr})</option>`;
        });
        reliefHtml += `</optgroup>`;
    }

    const reliefCandidates = findBestReliefCandidates(
        nextDateStr,
        originalNextShift === 'N' ? 'N-REL' : 'D-REL',
        guardsState,
        masterSchedule,
        doublingGuard.id,
        reliefFixedGuardMap
    );

    if (reliefCandidates.length > 0) {
        reliefHtml += `<optgroup label="🛡️ Comodines / Relievistas Disponibles">`;
        reliefCandidates.forEach(c => {
            const isSelected = recommendedPartners.length === 0 && c.guard.id === reliefCandidates[0].guard.id;
            reliefHtml += `<option value="${c.guard.id}" ${isSelected ? 'selected' : ''}>🛡️ ${c.guard.name} (${c.weeklyHours}h sem.)</option>`;
        });
        reliefHtml += `</optgroup>`;
    }

    reliefSel.innerHTML = reliefHtml;
}

export function populateDoubleShiftPanel(clickedGuardId, dateStr, doubleCode = 'D24') {
    const panel = document.getElementById('doubleShiftChainPanel');
    const doublingSel = document.getElementById('doubleDoublingGuardSelect');
    const absentSel = document.getElementById('doubleAbsentGuardSelect');
    const noveltySel = document.getElementById('doubleAbsentNoveltySelect');
    const updateAllCheck = document.getElementById('doubleUpdateAllShiftsCheck');

    if (!panel || !absentSel) return;

    const isDouble = (doubleCode === 'D24' || doubleCode === 'N24');
    if (!isDouble) {
        panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';

    const clickedGuard = guardsState.find(g => g.id === clickedGuardId);
    if (!clickedGuard) return;

    const samePostGuards = getSamePostGuards(clickedGuard);
    const allPostGuards = [clickedGuard, ...samePostGuards];

    // Lógica inteligente de detección de roles:
    // Si el usuario abrió la celda de un vigilante que tenía 'N' (o novedad) y se va a doblar alguien que venía de 'D' (D24):
    // El compañero que tenía 'D' hoy es el que TRABAJA 24h, y el de la celda abierta (que no llegó a relevar) es el AUSENTE.
    const clickedShift = masterSchedule[clickedGuard.id]?.[dateStr] || 'D';

    let defaultDoublingId = clickedGuard.id;
    let defaultAbsentId = 'NONE';

    // Buscar compañero que estaba en el turno anterior / opuesto hoy
    const oppositeShiftNeeded = (doubleCode === 'D24') ? 'D' : 'N';
    const missingShiftExpected = (doubleCode === 'D24') ? 'N' : 'D';

    if (clickedShift === missingShiftExpected || NOVELTIES_CATALOG[clickedShift]) {
        // La celda abierta corresponde al compañero que NO vino / faltó
        defaultAbsentId = clickedGuard.id;
        const workerInService = samePostGuards.find(g => masterSchedule[g.id]?.[dateStr] === oppositeShiftNeeded);
        if (workerInService) {
            defaultDoublingId = workerInService.id;
        } else if (samePostGuards.length > 0) {
            defaultDoublingId = samePostGuards[0].id;
        }
    } else {
        // La celda abierta corresponde al vigilante que estaba trabajando y se queda (se dobla)
        defaultDoublingId = clickedGuard.id;
        const absentCandidate = samePostGuards.find(g => {
            const s = masterSchedule[g.id]?.[dateStr];
            return s === missingShiftExpected || Boolean(NOVELTIES_CATALOG[s]);
        }) || samePostGuards[0];
        if (absentCandidate) defaultAbsentId = absentCandidate.id;
    }

    // 1. Poblar selector del vigilante que se dobla (Trabaja 24 horas)
    if (doublingSel) {
        let doublingHtml = '';
        allPostGuards.forEach(g => {
            const s = masterSchedule[g.id]?.[dateStr] || 'X';
            const isSelected = g.id === defaultDoublingId;
            doublingHtml += `<option value="${g.id}" ${isSelected ? 'selected' : ''}>⚡ ${g.name} (Turno hoy: '${s}')</option>`;
        });
        doublingSel.innerHTML = doublingHtml;
    }

    // 2. Poblar selector del compañero ausente (que no llegó)
    let absentHtml = '';
    allPostGuards.forEach(g => {
        const s = masterSchedule[g.id]?.[dateStr] || 'X';
        const isSelected = g.id === defaultAbsentId;
        absentHtml += `<option value="${g.id}" ${isSelected ? 'selected' : ''}>👤 ${g.name} (Turno hoy: '${s}')</option>`;
    });
    absentHtml += `<option value="NONE" ${defaultAbsentId === 'NONE' ? 'selected' : ''}>— Sin marcar falta a compañero —</option>`;
    absentSel.innerHTML = absentHtml;

    if (noveltySel) {
        if (defaultAbsentId !== 'NONE') {
            const currentAbsentShift = masterSchedule[defaultAbsentId]?.[dateStr];
            if (NOVELTIES_CATALOG[currentAbsentShift]) {
                noveltySel.value = currentAbsentShift;
            } else {
                noveltySel.value = 'FAL';
            }
        } else {
            noveltySel.value = 'FAL';
        }
    }

    // 3. Poblar selector de relevo para el día siguiente
    repopulateReliefSelector(defaultDoublingId, dateStr, doubleCode);

    if (updateAllCheck) updateAllCheck.checked = true;

    updateDoubleShiftPreview(dateStr, doubleCode);
}

export function updateDoubleShiftPreview(dateStr, doubleCode = 'D24') {
    const previewEl = document.getElementById('doubleChainPreviewSummary');
    const doublingSel = document.getElementById('doubleDoublingGuardSelect');
    const absentSel = document.getElementById('doubleAbsentGuardSelect');
    const noveltySel = document.getElementById('doubleAbsentNoveltySelect');
    const reliefSel = document.getElementById('doubleReliefGuardSelect');
    const updateAllCheck = document.getElementById('doubleUpdateAllShiftsCheck');

    if (!previewEl) return;

    const doublingId = doublingSel ? doublingSel.value : null;
    const doublingGuard = doublingId ? guardsState.find(g => g.id === doublingId) : null;
    if (!doublingGuard) return;

    const nextDateStr = getNextDateStr(dateStr, 1);
    const absentId = absentSel ? absentSel.value : 'NONE';
    const absentGuard = (absentId && absentId !== 'NONE') ? guardsState.find(g => g.id === absentId) : null;
    const noveltyCode = noveltySel ? noveltySel.value : 'FAL';
    const reliefId = reliefSel ? reliefSel.value : null;
    const reliefGuard = reliefId ? guardsState.find(g => g.id === reliefId) : null;
    const updateAll = updateAllCheck ? updateAllCheck.checked : true;

    const desc24 = doubleCode === 'D24' ? '06:00 AM a 06:00 AM (Día + Noche)' : '18:00 PM a 18:00 PM (Noche + Día)';

    previewEl.innerHTML = `
        <div style="font-weight:800; color:#fde047; margin-bottom:0.35rem; font-size:0.82rem;">📋 Resumen de Asignación y Relevo 24 Horas:</div>
        <div style="margin-bottom:0.25rem;">1️⃣ <strong>Hoy (${dateStr}):</strong> <span style="color:#fde047; font-weight:700;">${doublingGuard.name}</span> asume las 24 horas continuas (<strong>${doubleCode}</strong>: ${desc24}).${absentGuard ? ` <span style="color:#fca5a5; font-weight:700;">${absentGuard.name}</span> queda registrado en <strong>${noveltyCode}</strong> por no haber llegado.` : ''}</div>
        <div style="margin-bottom:0.25rem;">2️⃣ <strong>Mañana (${nextDateStr}):</strong> <span style="color:#67e8f9; font-weight:700;">${doublingGuard.name}</span> descansará obligatoriamente en <strong>🛌 X-DOB</strong> (Descanso compensatorio post-24h).</div>
        <div>3️⃣ <strong>Relevo (${nextDateStr}):</strong> ${reliefGuard ? `Lo releva <span style="color:#6ee7b7; font-weight:700;">${reliefGuard.name}</span> a la hora del cambio${updateAll ? ' y <strong>se actualizan en cadena los turnos futuros del puesto</strong> para garantizar cobertura 24/7.' : ' (solo por ese día).'}` : 'Sin relevo seleccionado.'}</div>
    `;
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

    populateDoubleShiftPanel(guardId, dateStr, shiftCode);

    const modal = document.getElementById('shiftEditModal');
    if (modal) modal.classList.add('active');
}
