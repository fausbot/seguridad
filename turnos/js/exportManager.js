// exportManager.js — Exportación a Excel y Reportes de la Malla
import { calculateGuardPayroll } from './payroll.js';
import {
    guardsState,
    contractsState,
    masterSchedule,
    currentYear,
    currentMonth,
    getDateRangeArray
} from './stateManager.js';

export function exportToExcel() {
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
