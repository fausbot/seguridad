// src/services/employeeService.js
// Toda la lógica de Firestore relacionada con empleados.

import { db } from '../firebaseConfig';
import {
    collection,
    getDocs
} from 'firebase/firestore';

const COLLECTION = 'employees';

// ─────────────────────────────────────────────
// Trae todos los empleados y los devuelve
// como un Map email → { firstName, lastName }
// (útil para cruzar con logs de asistencia)
// ─────────────────────────────────────────────
export const getEmployeesMap = async () => {
    const snapshot = await getDocs(collection(db, COLLECTION));
    const map = {};
    snapshot.forEach(d => {
        const data = d.data();
        if (data.email) {
            map[data.email.toLowerCase().trim()] = {
                firstName: data.firstName || '',
                lastName: data.lastName || ''
            };
        }
    });
    return map;
};
