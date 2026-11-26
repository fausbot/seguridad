/**
 * getReliableLocation.js
 * Módulo centralizado de geolocalización de alta disponibilidad en 5 niveles.
 * 
 * Cascada de resolución:
 * 1. Nivel 1: Satélite instantáneo en watcher continuo (<= 65m, < 30s) -> 0 ms
 * 2. Nivel 2: Búsqueda activa satelital (<= 65m; o hasta 250m en techos delgados)
 * 3. Nivel 3: Modo Interiores / Wi-Fi Asistido con GATE CRÍTICO (<= 250m)
 * 4. Nivel 4: Memoria de Llegada Reciente (<= 180m, < 7 min)
 * 5. Nivel 5: Fallo total real (permiso denegado / sin hardware / búnker total)
 */

export const MAX_ARRIVAL_AGE_MS = 7 * 60 * 1000; // 7 minutos máximo de memoria de llegada
export const MAX_ARRIVAL_ACCURACY = 180;        // Precisión máxima para memoria de llegada
export const MAX_FEED_ARRIVAL_ACCURACY = 65;    // Precisión máxima para ALIMENTAR la memoria (alta confianza)
export const MAX_WIFI_ACCURACY = 250;           // GATE CRÍTICO: Rechaza torres celulares lejanas (> 250m)

/**
 * Valida si un timestamp es un número finito, no está en el futuro más allá de un margen tolerable (clock skew),
 * y no excede la antigüedad máxima permitida.
 */
export function isFreshTimestamp(timestamp, maxAgeMs, maxFutureSkewMs = 5000) {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return false;
    const age = Date.now() - timestamp;
    return age >= -maxFutureSkewMs && age <= maxAgeMs;
}

/**
 * Para respuestas directas de getCurrentPosition({ maximumAge: 0 }), tolera reloj local atrasado hasta 15 min
 * respecto al reloj atómico GNSS/servidor si la llamada respondió dentro de su propio timeout.
 */
function isFreshDirectFix(timestamp, maxAgeMs, callStartMs, callTimeoutMs) {
    if (isFreshTimestamp(timestamp, maxAgeMs)) return true;
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return false;
    const now = Date.now();
    const futureSkew = timestamp - now;
    const elapsedCall = now - callStartMs;
    return futureSkew > 0 && futureSkew <= 15 * 60 * 1000 && elapsedCall >= 0 && elapsedCall <= (callTimeoutMs + 1000);
}

/**
 * Normalizador polimórfico de coordenadas.
 * Acepta tanto objetos planos ({ latitude, accuracy, ... }) como objetos nativos
 * de la API GeolocationPosition del navegador ({ coords: { latitude, accuracy, ... }, timestamp }).
 */
export function extractCoords(raw) {
    if (!raw) return null;
    const c = raw.coords || raw;
    if (typeof c.latitude !== 'number' || isNaN(c.latitude) || typeof c.longitude !== 'number' || isNaN(c.longitude)) {
        return null;
    }

    const rawTs = typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) ? raw.timestamp : null;
    const cTs = typeof c.timestamp === 'number' && Number.isFinite(c.timestamp) ? c.timestamp : null;
    const resolvedTimestamp = rawTs !== null ? rawTs : cTs;

    return {
        latitude: c.latitude,
        longitude: c.longitude,
        accuracy: typeof c.accuracy === 'number' && !isNaN(c.accuracy) && c.accuracy >= 0 ? c.accuracy : null,
        altitude: typeof c.altitude === 'number' && !isNaN(c.altitude) ? c.altitude : null,
        speed: typeof c.speed === 'number' && !isNaN(c.speed) ? c.speed : null,
        heading: typeof c.heading === 'number' && !isNaN(c.heading) ? c.heading : null,
        timestamp: resolvedTimestamp
    };
}

/**
 * Valida si las coordenadas corresponden a un punto geográfico válido dentro de los rangos WGS84
 * y distinto de Null Island (0,0 simultáneo).
 * Permite latitudes o longitudes de cero individuales (ej: línea del Ecuador en Quito o meridiano de Greenwich).
 */
export function isRealLocation(lat, lng) {
    return (
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat >= -90 &&
        lat <= 90 &&
        lng >= -180 &&
        lng <= 180 &&
        !(lat === 0 && lng === 0)
    );
}

/**
 * Detecta si un error corresponde a denegación explícita de permisos de geolocalización.
 */
function isPermissionDeniedError(err) {
    if (!err) return false;
    return err.code === 1 || // GeolocationPositionError.PERMISSION_DENIED
        err.name === 'NotAllowedError' ||
        (typeof err.message === 'string' && /permission|denied|bloquead/i.test(err.message));
}

/**
 * Función envoltorio para navigator.geolocation.getCurrentPosition con soporte para promesas y mock injection
 */
function requestPosition(nativeFn, options, timeoutMs) {
    return new Promise((resolve, reject) => {
        let finished = false;
        const timer = setTimeout(() => {
            if (!finished) {
                finished = true;
                reject(new Error(`Timeout de geolocalización tras ${timeoutMs}ms`));
            }
        }, timeoutMs);

        try {
            nativeFn(
                (pos) => {
                    if (!finished) {
                        finished = true;
                        clearTimeout(timer);
                        resolve(pos);
                    }
                },
                (err) => {
                    if (!finished) {
                        finished = true;
                        clearTimeout(timer);
                        reject(err);
                    }
                },
                options
            );
        } catch (callErr) {
            if (!finished) {
                finished = true;
                clearTimeout(timer);
                reject(callErr);
            }
        }
    });
}

/**
 * Obtiene una posición geográfica confiable ejecutando la cascada de 5 niveles.
 *
 * @param {Object} options
 * @param {React.MutableRefObject} [options.latestGpsRef] - Ref del watcher continuo
 * @param {React.MutableRefObject} [options.arrivalRef] - Ref de memoria de llegada al predio
 * @param {Function} [options.onLevelResolved] - Callback de observabilidad { level, source, accuracy, elapsedMs }
 * @param {number} [options.timeoutSatelite=7000] - Tiempo máximo de búsqueda satelital (ms)
 * @param {number} [options.timeoutWifi=3000] - Tiempo máximo de búsqueda Wi-Fi / interiores (ms)
 * @param {number} [options.maxWaitMs=10000] - Tiempo máximo total para resolver GPS (ms)
 * @param {Function} [options.getCurrentPosition] - Inyección para pruebas automatizadas
 * @returns {Promise<Object>} Objeto con coordenadas, metadatos y observabilidad
 */
export async function getReliableLocation(options = {}) {
    const {
        latestGpsRef = { current: null },
        arrivalRef = { current: null },
        onLevelResolved = null,
        timeoutSatelite = 7000,
        timeoutWifi = 3000,
        maxWaitMs = 10000,
        getCurrentPosition = null
    } = options;

    const startTimestamp = Date.now();
    const deadline = startTimestamp + maxWaitMs;
    const remainingTime = () => Math.max(0, deadline - Date.now());
    let permissionDenied = false;

    // Helper para empaquetar respuesta estándar compatible con Dashboard y RutaDashboard
    const packageResult = (lat, lng, acc, alt, spd, hdg, level, source, fromCache = false, timestamp = Date.now()) => {
        const elapsedMs = Date.now() - startTimestamp;
        const finalCoords = {
            latitude: lat,
            longitude: lng,
            accuracy: typeof acc === 'number' && !isNaN(acc) ? acc : null,
            altitude: typeof alt === 'number' && !isNaN(alt) ? alt : null,
            speed: typeof spd === 'number' && !isNaN(spd) ? spd : null,
            heading: typeof hdg === 'number' && !isNaN(hdg) ? hdg : null
        };

        const resultObj = {
            coords: finalCoords,
            latitude: lat,
            longitude: lng,
            accuracy: finalCoords.accuracy,
            altitude: finalCoords.altitude,
            speed: finalCoords.speed,
            heading: finalCoords.heading,
            timestamp: timestamp,
            level: level,
            source: source,
            fromCache: fromCache,
            elapsedMs: elapsedMs
        };

        // Auto-alimentar memoria de llegada únicamente si la lectura es de alta confianza (<= 65m) y fresca (< 30s)
        if (
            isRealLocation(lat, lng) &&
            typeof acc === 'number' &&
            acc >= 0 &&
            acc <= MAX_FEED_ARRIVAL_ACCURACY &&
            !fromCache &&
            isFreshTimestamp(timestamp, 30000)
        ) {
            if (arrivalRef) {
                arrivalRef.current = {
                    coords: finalCoords,
                    timestamp: timestamp
                };
            }
            try {
                if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
                    localStorage.setItem('lastKnownGps', JSON.stringify({
                        latitude: lat,
                        longitude: lng,
                        accuracy: finalCoords.accuracy,
                        altitude: finalCoords.altitude,
                        speed: finalCoords.speed,
                        heading: finalCoords.heading,
                        timestamp: timestamp
                    }));
                }
            } catch {
                // Ignore localStorage errors
            }
        }

        if (typeof onLevelResolved === 'function') {
            try {
                onLevelResolved(resultObj);
            } catch (cbErr) {
                console.warn("[getReliableLocation] Error en onLevelResolved:", cbErr);
            }
        }

        return resultObj;
    };

    // Driver de geolocalización (soporta inyección en Jest/tests y navegador real)
    const nativeGetPos = getCurrentPosition
        ? (opts) => {
            const ret = getCurrentPosition(opts);
            return ret instanceof Promise ? ret : Promise.resolve(ret);
        }
        : (typeof navigator !== 'undefined' && navigator.geolocation)
            ? (opts) => requestPosition(
                navigator.geolocation.getCurrentPosition.bind(navigator.geolocation),
                opts,
                opts.timeout || 3000
            )
            : null;

    // ─────────────────────────────────────────────────────────────────────────────
    // NIVEL 1: SATÉLITE INSTANTÁNEO EN WATCHER CONTINUO (0 ms)
    // ─────────────────────────────────────────────────────────────────────────────
    // Soporta polimórficamente formato plano y nativo (.coords).
    // Soporta accuracy: 0 (RTK) y latitudes de 0 en la línea del Ecuador.
    const warm = extractCoords(latestGpsRef?.current);
    if (
        warm &&
        isRealLocation(warm.latitude, warm.longitude) &&
        typeof warm.accuracy === 'number' &&
        warm.accuracy >= 0 &&
        warm.accuracy <= 65 &&
        isFreshTimestamp(warm.timestamp, 30000)
    ) {
        return packageResult(
            warm.latitude,
            warm.longitude,
            warm.accuracy,
            warm.altitude,
            warm.speed,
            warm.heading,
            1,
            'watcher-alta-precision',
            false,
            warm.timestamp
        );
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // NIVEL 2: BÚSQUEDA SATELITAL ACTIVA (Hasta 3.0s)
    // ─────────────────────────────────────────────────────────────────────────────
    if (nativeGetPos) {
        let checkInterval = null;
        let pollTimeout = null;

        const cleanupTimers = () => {
            if (checkInterval) {
                clearInterval(checkInterval);
                checkInterval = null;
            }
            if (pollTimeout) {
                clearTimeout(pollTimeout);
                pollTimeout = null;
            }
        };

        try {
            let sateliteError = null;
            const satCallStartMs = Date.now();
            const satCallTimeoutMs = Math.min(timeoutSatelite, remainingTime());
            const satelitePromise = nativeGetPos({
                enableHighAccuracy: true,
                timeout: satCallTimeoutMs,
                maximumAge: 0
            });

            // 🛡️ Safe wrapper:
            // Si el error es PERMISSION_DENIED, relanzamos para abortar inmediatamente el race y omitir Nivel 3 y 4.
            // Si es un error transitorio (POSITION_UNAVAILABLE, timeout), no abortamos prematuramente el race
            // para que pollWatcherPromise tenga su oportunidad de fijar dentro de timeoutSatelite.
            const safeSatelitePromise = (satelitePromise && typeof satelitePromise.catch === 'function')
                ? satelitePromise.catch((err) => {
                    sateliteError = err;
                    if (isPermissionDeniedError(err)) {
                        throw err;
                    }
                    return new Promise(() => {});
                })
                : satelitePromise;

            // Polling rápido con control total de ciclo de vida (cero fuga de intervalos)
            const pollWatcherPromise = new Promise((resolve) => {
                checkInterval = setInterval(() => {
                    const cur = extractCoords(latestGpsRef?.current);
                    if (
                        cur &&
                        isRealLocation(cur.latitude, cur.longitude) &&
                        typeof cur.accuracy === 'number' &&
                        cur.accuracy >= 0 &&
                        cur.accuracy <= 65 &&
                        isFreshDirectFix(cur.timestamp, 15000, satCallStartMs, satCallTimeoutMs)
                    ) {
                        cleanupTimers();
                        resolve({
                            coords: {
                                latitude: cur.latitude,
                                longitude: cur.longitude,
                                accuracy: cur.accuracy,
                                altitude: cur.altitude,
                                speed: cur.speed,
                                heading: cur.heading
                            },
                            timestamp: cur.timestamp
                        });
                    }
                }, 200);

                pollTimeout = setTimeout(() => {
                    cleanupTimers();
                    resolve(null);
            }, satCallTimeoutMs);
            });

            let sateliteWinner = null;
            try {
                sateliteWinner = await Promise.race([safeSatelitePromise, pollWatcherPromise]);
            } finally {
                // 🛑 Garantizar limpieza inmediata de temporizadores en cuanto termine la carrera
                cleanupTimers();
            }

            const satWinnerCoords = extractCoords(sateliteWinner);
            if (
                satWinnerCoords &&
                isRealLocation(satWinnerCoords.latitude, satWinnerCoords.longitude) &&
                typeof satWinnerCoords.accuracy === 'number' &&
                satWinnerCoords.accuracy >= 0 &&
                isFreshDirectFix(satWinnerCoords.timestamp, 30000, satCallStartMs, satCallTimeoutMs)
            ) {
                // Caso 2a: Satélite puro (<= 65m) -> Retorno Nivel 2
                if (satWinnerCoords.accuracy <= 65) {
                    return packageResult(
                        satWinnerCoords.latitude,
                        satWinnerCoords.longitude,
                        satWinnerCoords.accuracy,
                        satWinnerCoords.altitude,
                        satWinnerCoords.speed,
                        satWinnerCoords.heading,
                        2,
                        'alta-precision',
                        false,
                        satWinnerCoords.timestamp
                    );
                }

                // Caso 2b: Optimización techos delgados (<= 250m) -> Reutilizar sin esperar llamada extra de 1.5s
                if (satWinnerCoords.accuracy <= MAX_WIFI_ACCURACY) {
                    console.log(`📍 [GPS Nivel 2 Reutilizado] Fijación en interiores/techo (±${Math.round(satWinnerCoords.accuracy)}m <= ${MAX_WIFI_ACCURACY}m). Ahorrando llamada extra.`);
                    if (latestGpsRef) {
                        latestGpsRef.current = satWinnerCoords;
                    }
                    return packageResult(
                        satWinnerCoords.latitude,
                        satWinnerCoords.longitude,
                        satWinnerCoords.accuracy,
                        satWinnerCoords.altitude,
                        satWinnerCoords.speed,
                        satWinnerCoords.heading,
                        2,
                        'alta-precision-parcial',
                        false,
                        satWinnerCoords.timestamp
                    );
                }
            }

            if (!satWinnerCoords && sateliteError && isPermissionDeniedError(sateliteError)) {
                console.warn("🛑 [GPS Permiso Denegado] Permiso bloqueado en el navegador. Omitiendo Nivel 3 y Nivel 4 (cero bypass).");
                permissionDenied = true;
            }
        } catch (satErr) {
            // Si el error es PERMISSION_DENIED, marcamos la bandera para saltar Nivel 3 y Nivel 4 de inmediato
            if (isPermissionDeniedError(satErr)) {
                console.warn("🛑 [GPS Permiso Denegado] Permiso bloqueado en el navegador. Omitiendo Nivel 3 y Nivel 4 (cero bypass).");
                permissionDenied = true;
            }
        } finally {
            cleanupTimers();
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // NIVEL 3: MODO INTERIORES / RED WI-FI ASISTIDO CON GATE CRÍTICO (Hasta 1.5s)
    // ─────────────────────────────────────────────────────────────────────────────
    // Si los permisos fueron denegados por el usuario, saltamos Nivel 3 para no congelar la pantalla
    if (!permissionDenied && remainingTime() > 0) {
        // 3a. Evaluar si el watcher ya tiene una lectura Wi-Fi de interiores aceptable (<= 250m)
        const curWatcher = extractCoords(latestGpsRef?.current);
        if (
            curWatcher &&
            isRealLocation(curWatcher.latitude, curWatcher.longitude) &&
            typeof curWatcher.accuracy === 'number' &&
            curWatcher.accuracy >= 0 &&
            curWatcher.accuracy <= MAX_WIFI_ACCURACY &&
            isFreshTimestamp(curWatcher.timestamp, 45000)
        ) {
            return packageResult(
                curWatcher.latitude,
                curWatcher.longitude,
                curWatcher.accuracy,
                curWatcher.altitude,
                curWatcher.speed,
                curWatcher.heading,
                3,
                'ubicacion-red',
                false,
                curWatcher.timestamp
            );
        }

        // 3b. Consulta rápida sin forzar satélites (enableHighAccuracy: false)
        if (nativeGetPos) {
            try {
                const wifiCallStartMs = Date.now();
                const wifiCallTimeoutMs = Math.min(timeoutWifi, remainingTime());
                const wifiPos = await nativeGetPos({
                    enableHighAccuracy: false,
                    timeout: wifiCallTimeoutMs,
                    maximumAge: 60000
                });

                const wc = extractCoords(wifiPos);
                if (
                    wc &&
                    isRealLocation(wc.latitude, wc.longitude) &&
                    typeof wc.accuracy === 'number' &&
                    wc.accuracy >= 0 &&
                    isFreshDirectFix(wc.timestamp, 60000, wifiCallStartMs, wifiCallTimeoutMs)
                ) {
                    // 🛑 GATE CRÍTICO: Si la precisión supera 250m (es torre celular lejana),
                    // NO se acepta como Wi-Fi. Debe caer a memoria de llegada o fallo real.
                    if (wc.accuracy <= MAX_WIFI_ACCURACY) {
                        return packageResult(
                            wc.latitude,
                            wc.longitude,
                            wc.accuracy,
                            wc.altitude,
                            wc.speed,
                            wc.heading,
                            3,
                            'ubicacion-red',
                            false,
                            wc.timestamp
                        );
                    } else {
                        console.warn(`🛑 [Gate Crítico] Lectura de red celular lejana rechazada (±${Math.round(wc.accuracy)}m > ${MAX_WIFI_ACCURACY}m). Evitando salto.`);
                    }
                }
            } catch (wifiErr) {
                if (isPermissionDeniedError(wifiErr)) {
                    console.warn("🛑 [GPS Permiso Denegado] Detectado en Nivel 3. Bloqueando Nivel 4 (cero bypass).");
                    permissionDenied = true;
                }
                // Wi-Fi de interiores no disponible o timeout
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // NIVEL 4: MEMORIA DE LLEGADA RECIENTE (Hasta 7 min, <= 180m)
    // ─────────────────────────────────────────────────────────────────────────────
    // 🛡️ SEGURIDAD ESTRICTA: Si el usuario denegó explícitamente los permisos (PERMISSION_DENIED),
    // NO se permite el uso de memoria de llegada como bypass. Cae directo a Nivel 5 (fallo total).
    if (!permissionDenied) {
        // 4a. Evaluar arrivalRef en memoria
        const arrival = extractCoords(arrivalRef?.current);
        if (
            arrival &&
            isRealLocation(arrival.latitude, arrival.longitude) &&
            typeof arrival.accuracy === 'number' &&
            arrival.accuracy >= 0 &&
            arrival.accuracy <= MAX_ARRIVAL_ACCURACY &&
            isFreshTimestamp(arrival.timestamp, MAX_ARRIVAL_AGE_MS)
        ) {
            console.log(`📍 [GPS] Usando memoria de llegada en memoria (${Math.round((Date.now() - arrival.timestamp) / 1000)}s atrás, ±${Math.round(arrival.accuracy)}m)`);
            return packageResult(
                arrival.latitude,
                arrival.longitude,
                arrival.accuracy,
                arrival.altitude,
                arrival.speed,
                arrival.heading,
                4,
                'memoria-llegada',
                true,
                arrival.timestamp
            );
        }

        // 4b. Evaluar localStorage 'lastKnownGps'
        try {
            if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
                const cachedStr = localStorage.getItem('lastKnownGps');
                if (cachedStr) {
                    const cached = extractCoords(JSON.parse(cachedStr));
                    if (
                        cached &&
                        isRealLocation(cached.latitude, cached.longitude) &&
                        typeof cached.accuracy === 'number' &&
                        cached.accuracy >= 0 &&
                        cached.accuracy <= MAX_ARRIVAL_ACCURACY &&
                        isFreshTimestamp(cached.timestamp, MAX_ARRIVAL_AGE_MS)
                    ) {
                        console.log(`📍 [GPS] Usando memoria de llegada persistida (${Math.round((Date.now() - cached.timestamp) / 1000)}s atrás, ±${Math.round(cached.accuracy)}m)`);
                        return packageResult(
                            cached.latitude,
                            cached.longitude,
                            cached.accuracy,
                            cached.altitude,
                            cached.speed,
                            cached.heading,
                            4,
                            'memoria-llegada',
                            true,
                            cached.timestamp
                        );
                    }
                }
            }
        } catch (cacheReadErr) {
            console.warn("[getReliableLocation] Error leyendo lastKnownGps:", cacheReadErr);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // NIVEL 5: FALLO TOTAL REAL (0, 0)
    // ─────────────────────────────────────────────────────────────────────────────
    console.warn("📍 [GPS] Cobertura satelital y Wi-Fi agotada o permiso denegado. Retornando fallo nivel 5.");
    return packageResult(
        0,
        0,
        null, // 🟡 accuracy: null para no distorsionar promedios numéricos en informes
        null,
        null,
        null,
        5,
        permissionDenied ? 'permiso-denegado' : 'sin-cobertura',
        false,
        Date.now()
    );
}
