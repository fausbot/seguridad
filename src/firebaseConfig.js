// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getFunctions } from "firebase/functions";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";

// Your web app's Firebase configuration
const firebaseConfig = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);
export const functions = getFunctions(app);

// ── Firebase App Check (Protección invisible en segundo plano) ─────────────
const recaptchaSiteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY;
export let appCheckInstance = null;

const initAppCheckWhenOnline = () => {
    if (appCheckInstance || typeof window === 'undefined' || !recaptchaSiteKey) return;
    if (import.meta.env.DEV) {
        // En entorno local (localhost / dev), permite depurar sin generar falsos bloqueos
        self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    }
    try {
        appCheckInstance = initializeAppCheck(app, {
            provider: new ReCaptchaEnterpriseProvider(recaptchaSiteKey),
            isTokenAutoRefreshEnabled: true // Renueva automáticamente el token de seguridad
        });
        console.log("🛡️ [AppCheck] Firebase App Check Enterprise activado en segundo plano.");
    } catch (err) {
        console.warn("🛡️ [AppCheck] Error al inicializar App Check:", err);
    }
};

if (typeof window !== 'undefined' && recaptchaSiteKey) {
    // Diferir inicialización si la PWA abre completamente offline para evitar que
    // ReCaptchaEnterpriseProvider deje colgada indefinidamente su promesa de carga.
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        initAppCheckWhenOnline();
    } else {
        window.addEventListener('online', initAppCheckWhenOnline, { once: true });
    }
}

// Nota arquitectónica: la cola offline móvil se gestiona en IndexedDB propio (offlineStorage.js)
// y el acelerador de escritorio en reportVault.js, evitando sockets WebChannel zombi multi-pestaña.
