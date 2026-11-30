import { test, expect } from '@playwright/test';
import {
    installFirebaseNetworkMock,
    seedOfflineEmployeeSession,
    setSimulatedOffline
} from './firebaseMock.js';

async function readPendingOfflineRecords(page) {
    return page.evaluate(async () => {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open('ControlAsistencia_OfflineDB', 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains('pendingAttendance')) {
                    req.result.createObjectStore('pendingAttendance', { keyPath: 'id', autoIncrement: true });
                }
            };
            req.onsuccess = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains('pendingAttendance')) {
                    db.close();
                    resolve([]);
                    return;
                }
                const tx = db.transaction('pendingAttendance', 'readonly');
                const store = tx.objectStore('pendingAttendance');
                const getAllReq = store.getAll();
                getAllReq.onsuccess = () => {
                    const list = getAllReq.result || [];
                    db.close();
                    resolve(list.sort((a, b) => (a.id || 0) - (b.id || 0)));
                };
                getAllReq.onerror = () => {
                    db.close();
                    reject(getAllReq.error);
                };
            };
            req.onerror = () => reject(req.error);
        });
    });
}

async function loginThroughForm(page, email, password) {
    await page.locator('input[type="text"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: 'Ingresar' }).click();
    await page.waitForURL('**/dashboard', { timeout: 20000 });
}

async function waitForVideoFramesReady(page) {
    await page.waitForFunction(() => {
        const video = document.querySelector('video');
        return Boolean(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0);
    }, { timeout: 15000 });
}

test.describe('Bot Empleado E2E - Celular Simulado (Android 390x844)', () => {
    test('1. Jornada completa en Modo Avión + cierre de navegador + reconexión FIFO con red lenta y reintento 401', async ({ browser }) => {
        test.setTimeout(120000);
        const context = await browser.newContext();
        const mockState = await installFirebaseNetworkMock(context, {
            email: 'bot.campo@tkc.com',
            displayName: 'Bot Campo'
        });

        let page = await context.newPage();
        await seedOfflineEmployeeSession(page, {
            email: 'bot.campo@tkc.com',
            password: 'BotPassword123!',
            displayName: 'Bot Campo'
        });

        // Cortar internet real en el navegador (Modo Avión)
        await setSimulatedOffline(context, mockState, true);
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        await expect(page.getByText('Sin conexión — si ya ingresaste antes')).toBeVisible();

        // Login offline PBKDF2
        await loginThroughForm(page, 'bot.campo@tkc.com', 'BotPassword123!');
        await expect(page.getByText('Sesión offline — registros en cola local')).toBeVisible();

        // 1) Registrar Entrada offline con selfie
        await page.getByRole('button', { name: /Registrar Entrada/i }).click();
        await expect(page.getByRole('button', { name: /Verificar Identidad Ahora/i })).toBeVisible({ timeout: 15000 });
        await waitForVideoFramesReady(page);
        await page.getByRole('button', { name: /Verificar Identidad Ahora/i }).click();
        await expect(page.getByRole('button', { name: /Guardar y Compartir/i })).toBeVisible({ timeout: 15000 });
        await page.getByRole('button', { name: /Guardar y Compartir/i }).click();
        await expect(page.getByText('Señal débil — en cola de envío')).toBeVisible({ timeout: 15000 });
        await page.getByRole('button', { name: /Finalizar/i }).click();

        let pending = await readPendingOfflineRecords(page);
        expect(pending.length).toBe(1);
        expect(pending[0].metadata.tipo).toBe('Entrada');
        expect(pending[0].image.length).toBeGreaterThan(2000);

        // 2) Ir a Modo Visitas a Clientes (/ruta) y registrar Llegada Cliente offline
        await page.getByRole('button', { name: /Modo Visitas a Clientes/i }).click();
        await page.waitForURL('**/ruta');
        await page.getByRole('button', { name: /Llegada\s*Cliente/i }).click();
        await expect(page.getByRole('button', { name: /Capturar/i })).toBeVisible({ timeout: 15000 });
        await waitForVideoFramesReady(page);
        await page.getByRole('button', { name: /Capturar/i }).click();
        await expect(page.getByRole('button', { name: /Guardar Evidencia/i })).toBeVisible({ timeout: 15000 });
        await page.getByPlaceholder('Ej: Todo en orden, Esperando confirmación...').fill('Cliente visita offline verificada');
        await page.getByRole('button', { name: /Guardar Evidencia/i }).click();
        await expect(page.getByText('¡Guardado en el Teléfono!')).toBeVisible({ timeout: 15000 });
        await page.getByRole('button', { name: /Finalizar/i }).click();

        pending = await readPendingOfflineRecords(page);
        expect(pending.length).toBe(2);
        expect(pending[1].metadata.tipo).toBe('Llegada Cliente');

        // 3) Volver al Dashboard y registrar Salida con almuerzo (auto-cierra visita offline)
        await page.getByRole('button', { name: /Volver/i }).click();
        await page.waitForURL('**/dashboard');
        await page.getByRole('button', { name: /Registrar Salida/i }).click();
        await expect(page.getByRole('button', { name: /Verificar Identidad Ahora/i })).toBeVisible({ timeout: 15000 });
        await waitForVideoFramesReady(page);
        await page.getByRole('button', { name: /Verificar Identidad Ahora/i }).click();
        await expect(page.getByText('¿Descontar almuerzo hoy?')).toBeVisible({ timeout: 15000 });
        await page.getByText('¿Descontar almuerzo hoy?').click();
        await page.getByRole('button', { name: /Guardar y Compartir/i }).click();
        await expect(page.getByText('Señal débil — en cola de envío')).toBeVisible({ timeout: 15000 });
        await page.getByRole('button', { name: /Finalizar/i }).click();

        pending = await readPendingOfflineRecords(page);
        expect(pending.length).toBe(4);
        // Orden cronológico estricto en FIFO: el auto-cierre de visita ocurre antes de la Salida del turno
        expect(pending[2].metadata.tipo).toBe('Salida Cliente');
        expect(pending[2].metadata.isAutoExit).toBe(true);
        expect(pending[3].metadata.tipo).toBe('Salida');
        expect(pending[3].metadata.applyLunch).toBe(true);

        // 4) Cerrar la app por completo y reabrir en una pestaña nueva aún sin internet
        await page.close();
        page = await context.newPage();
        await page.goto('/dashboard');
        await expect(page.getByText('Sesión offline — registros en cola local')).toBeVisible({ timeout: 15000 });

        pending = await readPendingOfflineRecords(page);
        expect(pending.length).toBe(4);

        // 5) Simular recuperación de internet lenta (800ms Storage) + WebChannel congelado + 401 único
        mockState.storageDelayMs = 800;
        mockState.freezeWebChannel = true;
        mockState.failFirstRestWith401 = true;

        await setSimulatedOffline(context, mockState, false);
        await page.waitForFunction(() => navigator.onLine === true, null, { timeout: 5000 }).catch(() => {});
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.waitForTimeout(300);

        // Al cerrarse la pestaña se perdió _offline_pending_auth; verificar banner de reconexión in-situ (sin logout a /login)
        await expect(page.getByRole('button', { name: /Reconectar ahora/i })).toBeVisible({ timeout: 10000 });
        await page.getByRole('button', { name: /Reconectar ahora/i }).click();
        await expect(page.getByPlaceholder('Ingresa tu contraseña')).toBeVisible({ timeout: 5000 });
        await page.getByPlaceholder('Ingresa tu contraseña').fill('BotPassword123!');
        await page.getByRole('button', { name: /^Sincronizar$/i }).click();

        // Si por latencia del contexto de Playwright ocurrió un fallo transitorio de señal débil, reintentar 1 vez
        const weakSignal = page.getByText('La señal aún es débil. Intenta en un momento.');
        if (await weakSignal.isVisible().catch(() => false)) {
            await page.waitForTimeout(400);
            await page.getByRole('button', { name: /^Sincronizar$/i }).click();
        }

        await expect(page.getByRole('heading', { name: /Bienvenido/i })).toBeVisible({ timeout: 15000 });
        await expect(page.getByText('Sesión offline — registros en cola local')).toBeHidden({ timeout: 15000 });

        // Esperar a que SyncManager drene todos los registros en FIFO
        await expect.poll(async () => (await readPendingOfflineRecords(page)).length, {
            timeout: 75000,
            intervals: [500, 1000, 1500]
        }).toBe(0);

        expect(mockState.rest401Count).toBe(1);
        expect(mockState.uploadedPhotos.length).toBeGreaterThanOrEqual(3);

        const typesCommitted = mockState.committedWrites.map((w) => `${w.collectionName}:${w.fields.tipo}`);
        expect(typesCommitted).toContain('attendance:Entrada');
        expect(typesCommitted).toContain('visitas:Llegada Cliente');
        expect(typesCommitted).toContain('attendance:Salida');
        expect(typesCommitted).toContain('visitas:Salida Cliente');

        const salidaWrite = mockState.committedWrites.find((w) => w.collectionName === 'attendance' && w.fields.tipo === 'Salida' && w.fields.fotoURL);
        expect(salidaWrite).toBeTruthy();
        expect(salidaWrite.fields.applyLunch).toBe(true);
        expect(mockState.committedWrites.some((w) => w.updateTransforms.some((t) => t.setToServerValue === 'REQUEST_TIME'))).toBe(true);

        await context.close();
    });

    test('2. Registro Online con WebChannel congelado y Storage lento (2s) no bloquea al empleado', async ({ browser }) => {
        const context = await browser.newContext();
        const mockState = await installFirebaseNetworkMock(context, {
            email: 'bot.online@tkc.com',
            displayName: 'Bot Online',
            freezeWebChannel: true,
            storageDelayMs: 2000
        });

        const page = await context.newPage();
        await seedOfflineEmployeeSession(page, {
            email: 'bot.online@tkc.com',
            password: 'BotPassword123!',
            displayName: 'Bot Online'
        });

        // Entrar por fallback offline y activar red para obtener auth.currentUser online real
        await setSimulatedOffline(context, mockState, true);
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        await loginThroughForm(page, 'bot.online@tkc.com', 'BotPassword123!');

        await setSimulatedOffline(context, mockState, false);
        await page.waitForFunction(() => navigator.onLine === true, { timeout: 5000 });
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(page.getByRole('heading', { name: /Bienvenido/i })).toBeVisible({ timeout: 15000 });
        await expect(page.getByText('Sesión offline — registros en cola local')).toBeHidden({ timeout: 15000 });

        await page.getByRole('button', { name: /Registrar Entrada/i }).click();
        await expect(page.getByRole('button', { name: /Verificar Identidad Ahora/i })).toBeVisible({ timeout: 15000 });
        await waitForVideoFramesReady(page);
        await page.getByRole('button', { name: /Verificar Identidad Ahora/i }).click();
        await expect(page.getByRole('button', { name: /Guardar y Compartir/i })).toBeVisible({ timeout: 15000 });

        await page.getByRole('button', { name: /Guardar y Compartir/i }).click();
        await expect(page.getByText('Registro guardado exitosamente.')).toBeVisible({ timeout: 15000 });
        await expect(page.getByText('Señal débil — en cola de envío')).toHaveCount(0);

        // Esperar a que Fase 2 termine de subir la foto lenta (2s) y vacíe el WAL de IndexedDB
        await expect.poll(async () => (await readPendingOfflineRecords(page)).length, {
            timeout: 20000,
            intervals: [400, 600, 800]
        }).toBe(0);

        expect(mockState.uploadedPhotos.length).toBeGreaterThanOrEqual(1);
        const withPhoto = mockState.committedWrites.find((w) => w.collectionName === 'attendance' && w.fields.fotoURL);
        expect(withPhoto).toBeTruthy();

        await context.close();
    });

    test('3. Sótano sin GPS (permiso denegado) registra Novedad con ERR-09 sin colgar captura', async ({ browser }) => {
        const context = await browser.newContext();
        const mockState = await installFirebaseNetworkMock(context, {
            email: 'bot.sotano@tkc.com',
            displayName: 'Bot Sotano',
            freezeWebChannel: true
        });

        // Simular permiso GPS denegado por el usuario/SO en el celular
        await context.addInitScript(() => {
            const deny = (_success, error) => {
                if (typeof error === 'function') {
                    error({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1 });
                }
            };
            Object.defineProperty(navigator, 'geolocation', {
                configurable: true,
                value: {
                    getCurrentPosition: deny,
                    watchPosition: (success, error) => {
                        deny(success, error);
                        return 1;
                    },
                    clearWatch: () => {}
                }
            });
        });

        const page = await context.newPage();
        await seedOfflineEmployeeSession(page, {
            email: 'bot.sotano@tkc.com',
            password: 'BotPassword123!',
            displayName: 'Bot Sotano'
        });

        await setSimulatedOffline(context, mockState, true);
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        await loginThroughForm(page, 'bot.sotano@tkc.com', 'BotPassword123!');

        await setSimulatedOffline(context, mockState, false);
        await page.waitForFunction(() => navigator.onLine === true, { timeout: 5000 });
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(page.getByRole('heading', { name: /Bienvenido/i })).toBeVisible({ timeout: 15000 });
        await expect(page.getByText('Sesión offline — registros en cola local')).toBeHidden({ timeout: 15000 });

        await page.getByRole('button', { name: /Reportar Novedad/i }).click();
        await expect(page.getByRole('button', { name: /Tomar Foto/i })).toBeVisible({ timeout: 15000 });
        await waitForVideoFramesReady(page);
        await page.getByRole('button', { name: /Tomar Foto/i }).click();

        await expect(page.getByText('⚠️ Sin señal GPS')).toBeVisible({ timeout: 15000 });
        await page.getByPlaceholder('Describe detalladamente lo que ocurrió, el área afectada y el tipo de daño...').fill('Puerta trasera con sensor averiado en sótano');
        await page.getByRole('button', { name: /Guardar Novedad y Compartir/i }).click();

        await expect(page.getByText('Registro guardado exitosamente.')).toBeVisible({ timeout: 15000 });

        await expect.poll(() => mockState.committedWrites.some((w) => w.collectionName === 'incidents'), {
            timeout: 15000
        }).toBe(true);

        const incidentWrite = mockState.committedWrites.find((w) => w.collectionName === 'incidents' && Array.isArray(w.fields.gpsAnomalies));
        expect(incidentWrite).toBeTruthy();
        expect(incidentWrite.fields.gpsStatus).toBe('permiso_denegado');
        expect(incidentWrite.fields.gpsAnomalies).toContain('ERR-09');

        await context.close();
    });
});
