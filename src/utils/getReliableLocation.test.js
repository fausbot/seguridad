/**
 * getReliableLocation.test.js
 * Suite de pruebas automatizadas para la cascada de 5 niveles.
 * Ejecutable con: node --test src/utils/getReliableLocation.test.js
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    getReliableLocation,
    extractCoords,
    isRealLocation,
    isFreshTimestamp,
    MAX_FEED_ARRIVAL_ACCURACY
} from './getReliableLocation.js';

function pos(lat, lon, accuracy, ageMs = 0) {
    return {
        coords: { latitude: lat, longitude: lon, accuracy },
        timestamp: Date.now() - ageMs,
    };
}

describe("getReliableLocation - cascada de 5 niveles", () => {
    test("isFreshTimestamp valida frescura, rechaza expirados y timestamps del futuro", () => {
        const now = Date.now();
        // 1. Fresco (hace 5s con maxAge 30s) -> true
        assert.equal(isFreshTimestamp(now - 5000, 30000), true);
        // 2. Expirado (hace 35s con maxAge 30s) -> false
        assert.equal(isFreshTimestamp(now - 35000, 30000), false);
        // 3. Futuro lejano (+15s) -> false
        assert.equal(isFreshTimestamp(now + 15000, 30000), false);
        // 4. Deriva aceptable de reloj (+2s dentro de los 5s de skew) -> true
        assert.equal(isFreshTimestamp(now + 2000, 30000), true);
        // 5. Valores no finitos o tipos inválidos -> false
        assert.equal(isFreshTimestamp("2026-09-14", 30000), false);
        assert.equal(isFreshTimestamp(NaN, 30000), false);
        assert.equal(isFreshTimestamp(Infinity, 30000), false);
        assert.equal(isFreshTimestamp(null, 30000), false);
    });

    test("isRealLocation valida estrictamente límites WGS84 y Null Island", () => {
        // Null Island: inválido
        assert.equal(isRealLocation(0, 0), false);
        // Fuera de rango WGS84: inválido
        assert.equal(isRealLocation(91, -74), false);
        assert.equal(isRealLocation(-90.1, -74), false);
        assert.equal(isRealLocation(4.65, 180.5), false);
        assert.equal(isRealLocation(4.65, -181), false);
        assert.equal(isRealLocation(NaN, -74), false);
        assert.equal(isRealLocation(4.65, Infinity), false);

        // Válidos
        assert.equal(isRealLocation(0, -78.45), true); // Ecuador (Quito)
        assert.equal(isRealLocation(51.47, 0), true);   // Greenwich
        assert.equal(isRealLocation(4.65, -74.05), true); // Bogotá
    });
    test("extractCoords maneja tanto forma plana como nativa (.coords) y retorna timestamp null si no viene fecha", () => {
        const flat = { latitude: 4.65, longitude: -74.05, accuracy: 25, timestamp: 1000 };
        const nested = { coords: { latitude: 4.65, longitude: -74.05, accuracy: 25 }, timestamp: 1000 };
        const noDate = { latitude: 4.65, longitude: -74.05, accuracy: 25 };

        const resFlat = extractCoords(flat);
        const resNested = extractCoords(nested);
        const resNoDate = extractCoords(noDate);

        assert.equal(resFlat.latitude, 4.65);
        assert.equal(resFlat.accuracy, 25);
        assert.equal(resFlat.timestamp, 1000);
        assert.equal(resNested.latitude, 4.65);
        assert.equal(resNested.accuracy, 25);
        assert.equal(resNested.timestamp, 1000);
        assert.equal(resNoDate.timestamp, null, "Si no viene timestamp real, no se debe asumir Date.now()");
    });

    test("extractCoords y getReliableLocation preservan altitud 0 (nivel del mar), velocidad 0 y rumbo 0", async () => {
        const coastalLocation = {
            latitude: 10.42,
            longitude: -75.54,
            accuracy: 10,
            altitude: 0, // Nivel del mar en Cartagena
            speed: 0,    // Técnico quieto
            heading: 0,  // Apuntando al Norte
            timestamp: Date.now() - 2000
        };

        // 1. Verificar extracción
        const extracted = extractCoords(coastalLocation);
        assert.equal(extracted.altitude, 0, "Altitud 0 debe preservarse como 0 y no null en extractCoords");
        assert.equal(extracted.speed, 0, "Velocidad 0 debe preservarse como 0 y no null en extractCoords");
        assert.equal(extracted.heading, 0, "Rumbo 0 debe preservarse como 0 y no null en extractCoords");

        // 2. Verificar en Nivel 1 de getReliableLocation
        const resNivel1 = await getReliableLocation({
            latestGpsRef: { current: coastalLocation },
            arrivalRef: { current: null },
            getCurrentPosition: () => Promise.reject(new Error("no debe llamarse")),
        });

        assert.equal(resNivel1.level, 1);
        assert.equal(resNivel1.altitude, 0, "Nivel 1 debe retornar altitud 0");
        assert.equal(resNivel1.speed, 0, "Nivel 1 debe retornar velocidad 0");
        assert.equal(resNivel1.heading, 0, "Nivel 1 debe retornar rumbo 0");

        // 3. Verificar persistencia y recuperación en Nivel 4 (localStorage)
        let storageMap = new Map();
        const mockStorage = {
            getItem: (key) => storageMap.get(key) || null,
            setItem: (key, val) => storageMap.set(key, String(val)),
            removeItem: (key) => storageMap.delete(key),
            clear: () => storageMap.clear()
        };
        const prevStorage = globalThis.localStorage;
        globalThis.localStorage = mockStorage;

        try {
            globalThis.localStorage.setItem('lastKnownGps', JSON.stringify({
                latitude: 10.42,
                longitude: -75.54,
                accuracy: 15,
                altitude: 0,
                speed: 0,
                heading: 0,
                timestamp: Date.now() - 60000 // hace 1 min
            }));

            const resNivel4 = await getReliableLocation({
                latestGpsRef: { current: null },
                arrivalRef: { current: null },
                timeoutSatelite: 20,
                getCurrentPosition: () => Promise.reject(new Error("timeout satélite y wifi")),
            });

            assert.equal(resNivel4.level, 4);
            assert.equal(resNivel4.altitude, 0, "Nivel 4 de localStorage debe preservar altitud 0");
            assert.equal(resNivel4.speed, 0, "Nivel 4 de localStorage debe preservar velocidad 0");
            assert.equal(resNivel4.heading, 0, "Nivel 4 de localStorage debe preservar rumbo 0");
        } finally {
            globalThis.localStorage = prevStorage;
        }
    });

    test("Nivel 1: rechaza lecturas con timestamps en el futuro lejano", async () => {
        // Coordenada con timestamp adelantado por 20 segundos
        const latestGpsRef = { current: { latitude: 4.65, longitude: -74.05, accuracy: 20, timestamp: Date.now() + 20000 } };
        const getCurrentPosition = (opts) =>
            opts.enableHighAccuracy
                ? Promise.resolve(pos(4.65, -74.05, 25, 1000))
                : Promise.resolve(pos(4.65, -74.05, 80));

        const result = await getReliableLocation({
            latestGpsRef,
            arrivalRef: { current: null },
            getCurrentPosition,
        });

        // Debe caer a Nivel 2 porque la lectura del watcher del futuro fue rechazada
        assert.equal(result.level, 2);
        assert.equal(result.source, 'alta-precision');
    });

    test("Nivel 2: rechaza lectura satelital nativa expirada (> 30s) y continúa cascada", async () => {
        // La promesa satelital devuelve una coordenada vieja de 45 segundos atrás (ej. caché residual del OS)
        const getCurrentPosition = (opts) =>
            opts.enableHighAccuracy
                ? Promise.resolve(pos(4.6, -74.1, 20, 45000))
                : Promise.resolve(pos(4.6, -74.1, 90, 2000));

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef: { current: null },
            getCurrentPosition,
        });

        // Debe saltar Nivel 2 (porque era vieja) y caer a Nivel 3 (Wi-Fi fresco)
        assert.equal(result.level, 3);
        assert.equal(result.source, 'ubicacion-red');
    });

    test("Seguridad PERMISSION_DENIED: no permite usar memoria de llegada como bypass de geolocalización", async () => {
        const permissionErr = new Error("User denied Geolocation");
        permissionErr.code = 1; // PERMISSION_DENIED

        // El usuario tiene una memoria de llegada impecable y fresca de hace 1 minuto
        const arrivalRef = { current: pos(4.61, -74.09, 20, 60000) };

        const getCurrentPosition = () => Promise.reject(permissionErr);

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef,
            getCurrentPosition,
        });

        // Debe rechazar el uso de memoria de llegada y fallar en Nivel 5 con 'permiso-denegado'
        assert.equal(result.level, 5);
        assert.equal(result.source, 'permiso-denegado');
        assert.equal(result.latitude, 0);
        assert.equal(result.accuracy, null);
    });

    test("Alimentación de memoria de llegada: solo lecturas <= 65m y frescas alimentan arrivalRef", async () => {
        const arrivalRef = { current: null };

        // 1. Lectura con accuracy 80m (buena para Nivel 2, pero NO suficiente para alimentar memoria de llegada)
        await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef,
            getCurrentPosition: () => Promise.resolve(pos(4.6, -74.1, 80, 1000)),
        });
        assert.equal(arrivalRef.current, null, "Lectura de 80m no debe auto-alimentar la memoria");

        // 2. Lectura con accuracy 35m (alta confianza <= 65m)
        await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef,
            getCurrentPosition: () => Promise.resolve(pos(4.6, -74.1, 35, 1000)),
        });
        assert.ok(arrivalRef.current, "Lectura de 35m sí debe auto-alimentar la memoria");
        assert.equal(arrivalRef.current.coords.accuracy, 35);
    });

    test("Nivel 1: soporta precisión de cero (RTK / ultra precisión) sin ser falsy", async () => {
        const latestGpsRef = { current: { latitude: 4.65, longitude: -74.05, accuracy: 0, timestamp: Date.now() - 1000 } };
        const result = await getReliableLocation({
            latestGpsRef,
            arrivalRef: { current: null },
            getCurrentPosition: () => Promise.reject(new Error("no debe llamarse")),
        });

        assert.equal(result.level, 1);
        assert.equal(result.accuracy, 0);
        assert.equal(result.source, 'watcher-alta-precision');
    });

    test("Nivel 1: soporta latitud 0 (línea del Ecuador) sin descartar", async () => {
        const latestGpsRef = { current: { latitude: 0, longitude: -78.45, accuracy: 15, timestamp: Date.now() - 1000 } };
        const result = await getReliableLocation({
            latestGpsRef,
            arrivalRef: { current: null },
            getCurrentPosition: () => Promise.reject(new Error("no debe llamarse")),
        });

        assert.equal(result.level, 1);
        assert.equal(result.latitude, 0);
        assert.equal(result.longitude, -78.45);
    });

    test("Nivel 1: usa el watcher con formato NATIVO (.coords) si tiene satélite fresco (<=65m, <30s)", async () => {
        let getCurrentPositionCalled = false;
        const latestGpsRef = { current: pos(4.65, -74.05, 20, 5000) };
        const getCurrentPosition = () => {
            getCurrentPositionCalled = true;
            return Promise.resolve(pos(4.65, -74.05, 20));
        };

        const result = await getReliableLocation({
            latestGpsRef,
            arrivalRef: { current: null },
            getCurrentPosition,
        });

        assert.equal(result.level, 1);
        assert.equal(result.source, 'watcher-alta-precision');
        assert.equal(getCurrentPositionCalled, false);
    });

    test("Nivel 1: usa el watcher con formato PLANO si tiene satélite fresco (<=65m, <30s)", async () => {
        let getCurrentPositionCalled = false;
        const latestGpsRef = { current: { latitude: 4.65, longitude: -74.05, accuracy: 20, timestamp: Date.now() - 5000 } };
        const getCurrentPosition = () => {
            getCurrentPositionCalled = true;
            return Promise.resolve(pos(4.65, -74.05, 20));
        };

        const result = await getReliableLocation({
            latestGpsRef,
            arrivalRef: { current: null },
            getCurrentPosition,
        });

        assert.equal(result.level, 1);
        assert.equal(result.source, 'watcher-alta-precision');
        assert.equal(getCurrentPositionCalled, false);
    });

    test("Nivel 2: consigue satélite activo dentro de 3.0s (<=65m)", async () => {
        const getCurrentPosition = () => Promise.resolve(pos(4.6, -74.1, 40));

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef: { current: null },
            getCurrentPosition,
        });

        assert.equal(result.level, 2);
        assert.equal(result.source, 'alta-precision');
        assert.equal(result.accuracy, 40);
    });

    test("Nivel 2 (Optimización Techos Delgados): reutiliza lectura útil (accuracy 85m) sin esperar Nivel 3", async () => {
        const getCurrentPosition = () => Promise.resolve(pos(4.6, -74.1, 85));

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef: { current: null },
            getCurrentPosition,
        });

        assert.equal(result.level, 2);
        assert.equal(result.source, 'alta-precision-parcial');
        assert.equal(result.accuracy, 85);
    });

    test("Detección Temprana PERMISSION_DENIED: omite el intento de Wi-Fi de Nivel 3 si se denegaron permisos", async () => {
        let wifiAttempted = false;
        const permissionErr = new Error("User denied Geolocation");
        permissionErr.code = 1; // PERMISSION_DENIED

        const getCurrentPosition = (opts) => {
            if (opts.enableHighAccuracy) {
                return Promise.reject(permissionErr);
            }
            wifiAttempted = true;
            return Promise.resolve(pos(4.6, -74.1, 90));
        };

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef: { current: null },
            getCurrentPosition,
        });

        // Debe caer directo a Nivel 5 sin gastar tiempo en el Nivel 3
        assert.equal(wifiAttempted, false);
        assert.equal(result.level, 5);
        assert.equal(result.latitude, 0);
    });

    test("Nivel 3: cae a lectura Wi-Fi válida cuando el satélite falla", async () => {
        const getCurrentPosition = (opts) =>
            opts.enableHighAccuracy
                ? Promise.reject(new Error("timeout satélite"))
                : Promise.resolve(pos(4.6, -74.1, 90));

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef: { current: null },
            timeoutSatelite: 20,
            getCurrentPosition,
        });

        assert.equal(result.level, 3);
        assert.equal(result.source, "ubicacion-red");
        assert.equal(result.accuracy, 90);
    });

    test("GATE CRÍTICO: rechaza una lectura de torre celular lejana (2500m) aunque llegue en el paso de Wi-Fi", async () => {
        const getCurrentPosition = (opts) =>
            opts.enableHighAccuracy
                ? Promise.reject(new Error("timeout satélite"))
                : Promise.resolve(pos(4.9, -73.5, 2500)); // torre lejana, NO debe aceptarse

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef: { current: null }, // sin memoria de respaldo
            timeoutSatelite: 20,
            getCurrentPosition,
        });

        // Debe caer hasta Nivel 5 (fallo), nunca aceptar los 2500m como Nivel 3.
        assert.equal(result.level, 5);
        assert.equal(result.latitude, 0);
        assert.equal(result.longitude, 0);
        assert.equal(result.accuracy, null);
    });

    test("Nivel 4: usa memoria de llegada cuando el gate del Nivel 3 rechaza la lectura", async () => {
        const arrivalRef = { current: pos(4.61, -74.09, 60, 3 * 60 * 1000) }; // hace 3 min
        const getCurrentPosition = (opts) =>
            opts.enableHighAccuracy
                ? Promise.reject(new Error("timeout satélite"))
                : Promise.resolve(pos(4.9, -73.5, 2500));

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef,
            timeoutSatelite: 20,
            getCurrentPosition,
        });

        assert.equal(result.level, 4);
        assert.equal(result.source, "memoria-llegada");
        assert.equal(result.fromCache, true);
    });

    test("Nivel 4: ignora memoria de llegada si tiene más de 7 minutos", async () => {
        const arrivalRef = { current: pos(4.61, -74.09, 60, 8 * 60 * 1000) }; // hace 8 min: vencida
        const getCurrentPosition = () => Promise.reject(new Error("sin señal"));

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef,
            timeoutSatelite: 20,
            getCurrentPosition,
        });

        assert.equal(result.level, 5);
        assert.equal(result.latitude, 0);
        assert.equal(result.longitude, 0);
        assert.equal(result.accuracy, null);
    });

    test("Nivel 5: fallo total real (permiso denegado / GPS apagado)", async () => {
        const getCurrentPosition = () => Promise.reject(new Error("permiso denegado"));

        const result = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef: { current: null },
            timeoutSatelite: 20,
            getCurrentPosition,
        });

        assert.equal(result.level, 5);
        assert.equal(result.latitude, 0);
        assert.equal(result.longitude, 0);
        assert.equal(result.accuracy, null);
    });

    test("Simetría: produce el mismo resultado con la misma entrada", async () => {
        const buildOpts = () => ({
            latestGpsRef: { current: null },
            arrivalRef: { current: null },
            timeoutSatelite: 20,
            getCurrentPosition: (opts) =>
                opts.enableHighAccuracy
                    ? Promise.reject(new Error("timeout"))
                    : Promise.resolve(pos(4.6, -74.1, 90)),
        });

        const dashboardResult = await getReliableLocation(buildOpts());
        const rutaResult = await getReliableLocation(buildOpts());

        assert.equal(dashboardResult.level, rutaResult.level);
        assert.equal(dashboardResult.source, rutaResult.source);
    });

    test("onLevelResolved recibe el resultado para observabilidad", async () => {
        let callbackData = null;
        await getReliableLocation({
            latestGpsRef: { current: pos(4.65, -74.05, 20, 1000) },
            arrivalRef: { current: null },
            onLevelResolved: (res) => { callbackData = res; },
            getCurrentPosition: () => Promise.resolve(pos(4.65, -74.05, 20)),
        });

        assert.ok(callbackData);
        assert.equal(callbackData.level, 1);
        assert.equal(callbackData.accuracy, 20);
    });

    test("Nivel 2: no genera UnhandledPromiseRejection si el watcher gana la carrera y la promesa satelital rechaza tardíamente", async () => {
        const latestGpsRef = { current: null };

        // El watcher engancha satélite a los 50ms (será recogido en el tick de 200ms de pollWatcherPromise)
        setTimeout(() => {
            latestGpsRef.current = pos(4.65, -74.05, 30);
        }, 50);

        // La promesa satelital tarda 400ms y falla tardíamente (después de que la carrera ya terminó en Nivel 2)
        const getCurrentPosition = (opts) => {
            if (opts.enableHighAccuracy) {
                return new Promise((_, reject) => {
                    setTimeout(() => reject(new Error("Timeout satelital tardío simulado")), 400);
                });
            }
            return Promise.resolve(pos(4.65, -74.05, 80));
        };

        const result = await getReliableLocation({
            latestGpsRef,
            arrivalRef: { current: null },
            timeoutSatelite: 2000,
            getCurrentPosition,
        });

        assert.equal(result.level, 2);
        assert.equal(result.accuracy, 30);

        // Esperar 450ms para asegurar que el rechazo tardío ocurrió y fue neutralizado por satelitePromise.catch()
        await new Promise((r) => setTimeout(r, 450));
    });

    test('Seguridad PERMISSION_DENIED detectado en NIVEL 3 (Wi-Fi): bloquea Nivel 4 aunque exista memoria de llegada válida', async () => {
        // Simula:
        // - Nivel 1: sin watcher fresco -> no aplica
        // - Nivel 2: el satélite falla con un error TRANSITORIO (code 2, no es permiso)
        //            -> NO debe activar permissionDenied, la cascada continúa
        // - Nivel 3a: el watcher tampoco tiene lectura de red aceptable -> no aplica
        // - Nivel 3b: aquí es donde el usuario REALMENTE deniega el permiso (code 1)
        // - Nivel 4: existe memoria de llegada VÁLIDA y fresca -> el bug antiguo la
        //            habría usado (bypass). El fix debe bloquearla.
        // Esperado: cae a Nivel 5 con source 'permiso-denegado', nunca usa la memoria.

        const latestGpsRef = { current: null };
        const arrivalRef = {
            current: {
                coords: { latitude: 4.6512, longitude: -74.0555, accuracy: 40, altitude: null, speed: null, heading: null },
                timestamp: Date.now() - 60000 // 1 min atrás, dentro del límite de 7 min
            }
        };

        const mockGetCurrentPosition = (opts) => {
            if (opts.enableHighAccuracy) {
                // Llamada de Nivel 2 (satélite): error transitorio, NO es denegación de permiso
                return Promise.reject({ code: 2, message: 'Position unavailable' });
            }
            // Llamada de Nivel 3 (red/Wi-Fi): aquí el usuario deniega el permiso
            return Promise.reject({ code: 1, message: 'User denied Geolocation' });
        };

        const resultado = await getReliableLocation({
            latestGpsRef,
            arrivalRef,
            timeoutSatelite: 80,
            timeoutWifi: 80,
            getCurrentPosition: mockGetCurrentPosition
        });

        assert.strictEqual(resultado.level, 5);
        assert.strictEqual(resultado.source, 'permiso-denegado');
        assert.strictEqual(resultado.latitude, 0);
        assert.strictEqual(resultado.longitude, 0);
        // Verificación explícita del anti-bypass
        assert.notStrictEqual(resultado.coords.latitude, 4.6512);
        assert.notStrictEqual(resultado.level, 4);
    });

    test('Nivel 2: un error transitorio del satélite (POSITION_UNAVAILABLE) no aborta la carrera; el watcher puede ganarla igual', async () => {
        // El satélite rechaza casi de inmediato con un error transitorio (no permiso).
        // Poco después, el watcher recibe una fijación válida y fresca.
        // Bug antiguo: el rechazo tumbaba TODO el Promise.race de inmediato, perdiendo
        // la fijación válida del watcher que llegaba después.
        // Fix: el error transitorio "se retira" de la carrera sin resolverla, dejando
        // que el watcher gane normalmente dentro de la ventana de tiempo.

        const latestGpsRef = { current: null };

        const mockGetCurrentPosition = () =>
            Promise.reject({ code: 2, message: 'Position unavailable' });

        // El watcher recibe una fijación válida 300ms después, dentro de la ventana
        // de timeoutSatelite (600ms) y del intervalo de polling (200ms).
        setTimeout(() => {
            latestGpsRef.current = {
                latitude: 4.7110,
                longitude: -74.0721,
                accuracy: 45,
                altitude: null,
                speed: null,
                heading: null,
                timestamp: Date.now()
            };
        }, 300);

        const resultado = await getReliableLocation({
            latestGpsRef,
            arrivalRef: { current: null },
            timeoutSatelite: 600,
            timeoutWifi: 80,
            getCurrentPosition: mockGetCurrentPosition
        });

        // Debe resolver vía el watcher en Nivel 2, NO caer a Nivel 3/4/5
        assert.strictEqual(resultado.level, 2);
        assert.strictEqual(resultado.source, 'alta-precision');
        assert.strictEqual(resultado.latitude, 4.7110);
        assert.strictEqual(resultado.longitude, -74.0721);
    });

    test('Nivel 2: tolera reloj local atrasado (timestamp GNSS 2 min adelante) en respuesta directa', async () => {
        const now = Date.now();
        const mockGetCurrentPosition = () => Promise.resolve({
            coords: { latitude: 4.6510, longitude: -74.0830, accuracy: 12 },
            timestamp: now + 120000 // Reloj local 2 minutos atrasado vs GNSS
        });

        const resultado = await getReliableLocation({
            latestGpsRef: { current: null },
            arrivalRef: { current: null },
            timeoutSatelite: 200,
            timeoutWifi: 200,
            maxWaitMs: 600,
            getCurrentPosition: mockGetCurrentPosition
        });

        assert.strictEqual(resultado.level, 2);
        assert.strictEqual(resultado.latitude, 4.6510);
        assert.strictEqual(resultado.longitude, -74.0830);
    });
});
