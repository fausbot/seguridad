// Módulo de integración con Firebase Firestore para Malla de Turnos
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-app.js';
import { getFirestore, doc, setDoc, onSnapshot, getDoc } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: "AIzaSyD44C4lzPtDO2ruCZFA6GdKYpUWL6sNMT8",
  authDomain: "seguridad-original.firebaseapp.com",
  projectId: "seguridad-original",
  storageBucket: "seguridad-original.firebasestorage.app",
  messagingSenderId: "365919436054",
  appId: "1:365919436054:web:08e8bbd0568421e096e437"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const ROSTER_DOC_REF = doc(db, 'malla_turnos', 'actual');

export { setDoc, onSnapshot, getDoc };
