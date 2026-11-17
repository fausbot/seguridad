// exportManager.js — Exportación a Excel y Reportes de la Malla
/* global XLSX */
import { calculateGuardPayroll } from './payroll.js';
import {
    guardsState,
    contractsState,
    masterSchedule,
    currentYear,
    currentMonth,
    selectedContractFilter,
    selectedPostFilter,
    isContractSelected,
    isGuardInSelectedPost,
    reliefContractMap,
    guardDailyContractMap,
    getDateRangeArray
} from './stateManager.js';

export function exportToExcel() {
    if (typeof XLSX !== 'undefined') {
        const data = [];
        const dateRange = getDateRangeArray();

        const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
        const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
        const monthName = MONTH_NAMES[currentMonth] || 'Mes';

        const header = ['Cédula', 'Vigilante (Empleado)', 'Tipo', 'Sede / Negocio', 'Puesto de Trabajo', 'Esquema'];
        dateRange.forEach(item => {
            const dayOfWeek = dayNames[item.dateObj.getDay()];
            header.push(`${String(item.day).padStart(2, '0')}/${String(item.month + 1).padStart(2, '0')} (${dayOfWeek})`);
        });
        header.push('Total Horas', 'Total Descansos');
        data.push(header);

        let guardsToExport = guardsState;
        if (selectedContractFilter === 'NONE') {
            guardsToExport = [];
        } else if (selectedContractFilter !== 'ALL') {
            guardsToExport = guardsState.filter(g => {
                if (isContractSelected(g.contractId)) return true;
                if (g.type === 'RELIEVISTA' && isContractSelected('RELIEVISTA')) return true;

                for (const item of dateRange) {
                    const dateStr = item.dateStr;
                    const dailyContract = guardDailyContractMap[`${g.id}_${dateStr}`];
                    if (dailyContract && isContractSelected(dailyContract)) return true;

                    if (g.type === 'RELIEVISTA') {
                        const sch = masterSchedule[g.id] || {};
                        const shift = sch[dateStr];
                        if (['D-REL', 'N-REL', 'IN-D-REL', 'IN-N-REL'].includes(shift)) {
                            const relContract = reliefContractMap[`${g.id}_${dateStr}`];
                            if (relContract && isContractSelected(relContract)) return true;
                        }
                    }
                }
                return false;
            });
        }

        if (selectedPostFilter !== 'ALL') {
            guardsToExport = guardsToExport.filter(g => isGuardInSelectedPost(g, dateRange));
        }

        guardsToExport.forEach(guard => {
            const contract = contractsState.find(c => c.id === guard.contractId) || { name: 'Sin Asignar' };
            const sch = masterSchedule[guard.id] || {};
            const p = calculateGuardPayroll(guard, sch, currentYear, currentMonth, dateRange);

            let postName = 'Pool Comodines';
            if (guard.type === 'FIJO' && contract.id !== 'RELIEVISTA') {
                if (guard.postId && contract.posts && Array.isArray(contract.posts)) {
                    const foundPost = contract.posts.find(post => (typeof post === 'object' ? post.id === guard.postId : post === guard.postId));
                    if (foundPost) postName = typeof foundPost === 'object' ? foundPost.name : foundPost;
                } else {
                    postName = 'Portería 1';
                }
            }

            const row = [
                guard.cedula,
                guard.name,
                guard.type,
                contract.name,
                postName,
                guard.rotationPattern || '2D-2N-2X'
            ];

            dateRange.forEach(item => {
                let shiftCode = sch[item.dateStr] || 'X';

                let activeContract = guard.contractId;
                if (guard.type === 'RELIEVISTA') {
                    activeContract = reliefContractMap[`${guard.id}_${item.dateStr}`] || 'RELIEVISTA';
                } else {
                    activeContract = guardDailyContractMap[`${guard.id}_${item.dateStr}`] || guard.contractId;
                }

                if (selectedContractFilter !== 'ALL' && selectedContractFilter !== 'NONE') {
                    const isBelonging = (guard.type === 'RELIEVISTA' && activeContract === 'RELIEVISTA')
                        ? true
                        : isContractSelected(activeContract);

                    if (!isBelonging) {
                        const otherC = contractsState.find(c => c.id === activeContract);
                        shiftCode = `OCUP (${otherC ? otherC.name : 'Otra Sede'})`;
                    }
                }

                row.push(shiftCode);
            });

            row.push(p.totalWorkedHours, p.totalRestDays);
            data.push(row);
        });

        const ws = XLSX.utils.aoa_to_sheet(data);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, `Malla_${monthName}`);
        XLSX.writeFile(wb, `Malla_Turnos_${monthName}_${currentYear}.xlsx`);
    } else {
        alert('Generando exportación de datos...');
    }
}
