// gridRenderer.js — Renderizador Visual de la Malla de Turnos, Reportes y Directorio
import { isHoliday, isSunday } from './holidays.js';
import {
    NOVELTIES_CATALOG,
    SHIFT_TYPES,
    ROTATION_SCHEMES
} from './data.js';
import { calculateGuardPayroll } from './payroll.js';
import {
    guardsState,
    contractsState,
    masterSchedule,
    reliefContractMap,
    guardDailyContractMap,
    reliefConflictMap,
    currentYear,
    currentMonth,
    selectedContractFilter,
    selectedPostFilter,
    desiredReliefPoolSize,
    directorySearchQuery,
    setDirectorySearchQuery,
    isContractSelected,
    isGuardInSelectedPost,
    getDateRangeArray,
    getGuardsNeededForContract
} from './stateManager.js';
import { isFixedGuardRestCovered } from './reliefEngine.js';
import { isGuardMatchSearch } from './modalHandlers.js';

export function getSortSurnameKey(name) {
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

export function renderRosterGrid(onCellClick) {
    const tableHeader = document.getElementById('tableHeader');
    const tableBody = document.getElementById('tableBody');
    if (!tableHeader || !tableBody) return;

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

    headerHTML += `
        <th style="min-width:65px; text-align:center; line-height:1.2; padding:0.4rem 0.25rem;">Total<br>Horas</th>
        <th style="min-width:65px; text-align:center; line-height:1.2; padding:0.4rem 0.25rem;">Total<br>Descansos</th>
    `;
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

    if (selectedPostFilter !== 'ALL') {
        filteredGuards = filteredGuards.filter(g => isGuardInSelectedPost(g, dateRange));
    }

    let allDisplayGuards = [...filteredGuards];

    // Filas vacantes por cada fijo faltante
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
                const postPId = (typeof postObj === 'object' && postObj !== null) ? (postObj.id || postObj.name) : (postObj || `Puesto ${postIdx + 1}`);
                const postName = (typeof postObj === 'object' && postObj !== null) ? (postObj.name || postObj.id) : (postObj || `Puesto ${postIdx + 1}`);

                if (selectedPostFilter !== 'ALL' && selectedPostFilter !== postPId) {
                    continue;
                }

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
                <td style="font-weight:700; color:#ef4444; font-size:0.75rem; text-align:center;">Sin Asignar</td>
                <td style="font-weight:700; color:#6b7280; font-size:0.75rem; text-align:center;">—</td>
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
                const cellTooltip = `🔒 ${guard.name} • Asignado en: ${otherName}`;
                rowHTML += `
                    <td class="${dayBgClass}" style="${borderStyle}">
                        <div class="cell-shift cell-shift-busy" 
                             style="background:rgba(245,158,11,0.06); border:1px dashed rgba(245,158,11,0.35); cursor:not-allowed; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:2px 0; line-height:1; min-height:28px;"
                             title="${cellTooltip}">
                            <span style="font-size:0.68rem; line-height:1; margin-bottom:1px;">🔒</span>
                            <span style="font-size:0.55rem; font-weight:800; color:#fbbf24; letter-spacing:0.04em; line-height:1;">OCUP</span>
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
            const isUncoveredRest = (guard.type === 'FIJO' && (shiftCode === 'X' || shiftCode === 'X-DOB') && !isFixedGuardRestCovered(guard, dateStr));

            if (shiftCode === 'D24' || shiftCode === 'N24') {
                const desc24 = shiftCode === 'D24' ? 'Día + Noche (06:00 a 06:00)' : 'Noche + Día (18:00 a 18:00)';
                cellTitle = `⚡ ${guard.name} — DOBLAJE 24 HORAS (${desc24}) por ausencia de compañero`;
                labelHTML = `
                    <div style="line-height:1; padding:0.1rem 0;" title="${cellTitle}">
                        <div style="font-size:0.62rem; font-weight:800; color:#fde047;">⚡${shiftCode}</div>
                        <div style="font-size:0.5rem; font-weight:800; color:#fef08a; letter-spacing:0.03em; margin-top:1px;">24 HRS</div>
                    </div>
                `;
            } else if (shiftCode === 'X-DOB' && !isUncoveredRest) {
                cellTitle = `🛌 ${guard.name} — Descanso Compensatorio Post-Doblaje (tras trabajar 24 horas seguidas)`;
                labelHTML = `
                    <div style="line-height:1; padding:0.1rem 0;" title="${cellTitle}">
                        <div style="font-size:0.56rem; font-weight:800; color:#38bdf8;">🛌 X-DOB</div>
                        <div style="font-size:0.48rem; font-weight:700; color:#7dd3fc;">POST 24H</div>
                    </div>
                `;
            } else if (guard.type === 'RELIEVISTA' && shiftCode === 'X') {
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
                         data-shift="${shiftCode}"
                         data-is-uncovered="${isUncoveredRest ? 'true' : 'false'}"
                         data-has-conflict="${hasConflict ? 'true' : 'false'}">
                        ${labelHTML}
                    </div>
                </td>
            `;
        });

        rowHTML += `
            <td style="font-weight:700; color:#3b82f6; text-align:center;">${payroll.totalWorkedHours}h</td>
            <td style="font-weight:700; color:#10b981; text-align:center;" title="${payroll.totalRestDays} Días de descanso en el periodo">${payroll.totalRestDays}</td>
            </tr>
        `;

        bodyHTML += rowHTML;
    });

    tableBody.innerHTML = bodyHTML;

    if (typeof onCellClick === 'function') {
        document.querySelectorAll('.cell-shift').forEach(cell => {
            cell.addEventListener('click', onCellClick);
        });
    }
}

export function renderPayrollReport() {
    const container = document.getElementById('payrollTableContainer');
    if (!container) return;

    const dateRange = getDateRangeArray();

    let html = `
        <div style="background:rgba(59,130,246,0.1); border:1px solid rgba(59,130,246,0.3); border-radius:10px; padding:0.9rem 1.25rem; margin-bottom:1rem; font-size:0.82rem; color:#93c5fd;">
            <strong>ℹ️ Regla de Liquidación Legal (Colombia - Ley 2101 / Ley 1846):</strong><br>
            • <strong>Jornada Diurna:</strong> 06:00 - 19:00 (7:00 PM)<br>
            • <strong>Jornada Nocturna (Recargo 35%):</strong> 19:00 (7:00 PM) - 06:00 (6:00 AM)<br>
            • <strong>Turno Noche (12h de 18:00 a 06:00):</strong> 1 hora diurna (18:00 - 19:00) + 11 horas de Recargo Nocturno (19:00 - 06:00) evaluando el cambio de día a medianoche.<br>
            • <strong>Doblaje 24 Horas (D24 / N24):</strong> Contabiliza 24 horas continuas (12h de turno base + 12h liquidadas al 100% como Horas Extras Diurnas/Nocturnas con sus recargos de ley).<br>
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

    const activePayrollGuards = guardsState.filter(g => {
        if (!isContractSelected(g.contractId)) {
            if (g.type !== 'RELIEVISTA' || !isContractSelected('RELIEVISTA')) return false;
        }
        if (selectedPostFilter !== 'ALL' && !isGuardInSelectedPost(g, dateRange)) return false;
        return true;
    });

    activePayrollGuards.forEach(guard => {
        const contract = contractsState.find(c => c.id === guard.contractId) || { name: 'Sin Asignar' };
        const sch = masterSchedule[guard.id] || {};
        const p = calculateGuardPayroll(guard, sch, currentYear, currentMonth, dateRange);
        const doubleBadge = p.doubleShiftsCount > 0
            ? `<div style="font-size:0.65rem; color:#fbbf24; font-weight:700; margin-top:2px;">⚡ ${p.doubleShiftsCount} Doblaje(s) 24h</div>`
            : '';

        html += `
            <tr>
                <td class="sticky-col">
                    <strong>${guard.name}</strong><br>
                    <span style="font-size:0.7rem; color:#9ca3af;">C.C. ${guard.cedula}</span>
                </td>
                <td>${guard.type}</td>
                <td>${contract.name}</td>
                <td style="font-weight:700; color:#3b82f6;">${p.totalWorkedHours}h${doubleBadge}</td>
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

export function renderGuardsDirectory(callbacks = {}) {
    const container = document.getElementById('guardsDirectoryContainer');
    if (!container) return;

    let sedesSummaryHTML = `
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap:1rem; margin-bottom:1.5rem;">
    `;

    contractsState.forEach(c => {
        if (c.id === 'RELIEVISTA') return;
        const postsList = c.posts && c.posts.length > 0 ? c.posts.map(p => typeof p === 'object' ? p.name : p).join(', ') : 'Portería Principal';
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

    if (selectedPostFilter !== 'ALL') {
        baseGuards = baseGuards.filter(g => isGuardInSelectedPost(g));
    }

    let displayGuards = [...baseGuards];
    if (directorySearchQuery.trim()) {
        displayGuards = displayGuards.filter(g => isGuardMatchSearch(g, directorySearchQuery));
    }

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

    const searchInput = document.getElementById('guardDirectorySearch');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            setDirectorySearchQuery(e.target.value);
            renderGuardsDirectory(callbacks);
            const newSearch = document.getElementById('guardDirectorySearch');
            if (newSearch) {
                newSearch.focus();
                newSearch.setSelectionRange(newSearch.value.length, newSearch.value.length);
            }
        });
    }

    if (typeof callbacks.onEditContract === 'function') {
        document.querySelectorAll('.btn-edit-single-contract').forEach(btn => {
            btn.addEventListener('click', (e) => callbacks.onEditContract(e.currentTarget.dataset.contractId));
        });
    }

    if (typeof callbacks.onSwapGuard === 'function') {
        document.querySelectorAll('.btn-open-swap-guard').forEach(btn => {
            btn.addEventListener('click', (e) => callbacks.onSwapGuard(e.currentTarget.dataset.guardId));
        });
    }

    if (typeof callbacks.onDeleteGuard === 'function') {
        document.querySelectorAll('.btn-delete-guard').forEach(btn => {
            btn.addEventListener('click', (e) => callbacks.onDeleteGuard(e.currentTarget.dataset.guardId));
        });
    }
}

export function renderCoverageAudit() {
    const container = document.getElementById('coverageAuditContainer');
    if (!container) return;

    const dateRange = getDateRangeArray();
    let html = '';

    contractsState.forEach(contract => {
        if (contract.id === 'RELIEVISTA') return;

        const isDayOnly = (contract.postType === '12_DIA');
        const postLabel = isDayOnly ? 'Solo Diurno 12h (Cierra de Noche)' : '24/7 (Día y Noche)';
        const postsList = contract.posts && contract.posts.length > 0 ? contract.posts.map(p => typeof p === 'object' ? p.name : p).join(', ') : 'Portería Principal';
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
            let hasDouble24 = false;

            guardsState.forEach(g => {
                const s = masterSchedule[g.id]?.[dateStr];
                if (g.contractId === contract.id && g.type === 'FIJO') {
                    if (s === 'D') dayShiftCount++;
                    if (s === 'N') nightShiftCount++;
                    if (s === 'D24' || s === 'N24') {
                        dayShiftCount++;
                        nightShiftCount++;
                        hasDouble24 = true;
                    }
                } else if (g.type === 'RELIEVISTA' && ['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL', 'D24', 'N24'].includes(s)) {
                    if (reliefContractMap[`${g.id}_${dateStr}`] === contract.id) {
                        if (s === 'D-REL' || s === 'IN-D-REL') dayShiftCount++;
                        if (s === 'N-REL' || s === 'IN-N-REL') nightShiftCount++;
                        if (s === 'D24' || s === 'N24') {
                            dayShiftCount++;
                            nightShiftCount++;
                            hasDouble24 = true;
                        }
                    }
                }
            });

            const neededDay = postsCount;
            const neededNight = isDayOnly ? 0 : postsCount;

            const isExcess = (dayShiftCount > neededDay) || (!isDayOnly && nightShiftCount > neededNight);
            const isDeficit = (dayShiftCount < neededDay) || (!isDayOnly && nightShiftCount < neededNight);

            let statusColor = '#10b981';
            let statusText = hasDouble24 ? '⚡24h OK' : '✓ OK';

            if (isDeficit) {
                statusColor = '#ef4444';
                statusText = '⚠️ Faltan';
            } else if (isExcess) {
                statusColor = '#f59e0b';
                statusText = '⚡ Sobran';
            }

            html += `
                <div style="min-width:38px; text-align:center; padding:0.35rem 0.2rem; background:rgba(255,255,255,0.03); border:1px solid ${statusColor}; border-radius:6px;">
                    <div style="font-size:0.65rem; color:#9ca3af;">${day}</div>
                    <div style="font-size:0.6rem; font-weight:700; color:${statusColor}; margin-top:2px;">${statusText}</div>
                    <div style="font-size:0.55rem; color:#d1d5db; margin-top:1px;">D:${dayShiftCount}/${neededDay} ${isDayOnly ? '' : `N:${nightShiftCount}/${neededNight}`}</div>
                </div>
            `;
        });

        html += `</div></div>`;
    });

    container.innerHTML = html;
}

export function renderKPIs() {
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
    const totalNeeded = fijosNeeded + desiredReliefPoolSize;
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

    const elNovelties = document.getElementById('kpiNovelties');
    if (elNovelties) elNovelties.innerText = monthlyNovelties;
}
