// Módulo de integración con Firebase Firestore para Malla de Turnos
import { initializeApp } from 'firebase/app';
import { getFirestore, doc, setDoc, onSnapshot, getDoc } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyD44C4lzPtDO2ruCZFA6GdKYpUWL6sNMT8",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "seguridad-original.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "seguridad-original",
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "seguridad-original.firebasestorage.app",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "365919436054",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:365919436054:web:08e8bbd0568421e096e437"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const ROSTER_DOC_REF = doc(db, 'malla_turnos', 'actual');

export { setDoc, onSnapshot, getDoc, doc };
