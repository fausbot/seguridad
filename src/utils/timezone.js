// src/utils/timezone.js
// ─────────────────────────────────────────────────────────────────────────────
// MÓDULO CENTRALIZADO DE ZONA HORARIA — Colombia (America/Bogota, UTC-5)
//
// PROBLEMA RESUELTO:
//   El sistema consultaba APIs de tiempo en UTC y usaba toLocaleString() sin
//   especificar timezone. Si el dispositivo NO tiene zona horaria configurada
//   como Colombia, la hora se mostraba 5 horas adelantada (en UTC).
//
// SOLUCIÓN:
//   Toda conversión de fecha/hora en el sistema DEBE pasar por esta utilidad,
//   que siempre fuerza la zona horaria 'America/Bogota' explícitamente.
// ─────────────────────────────────────────────────────────────────────────────

export const COLOMBIA_TZ     = 'America/Bogota';
export const COLOMBIA_LOCALE = 'es-CO';

/**
 * Resuelve la zona horaria a partir de coordenadas GPS de forma 100% offline.
 * Prioriza Colombia por defecto si las coordenadas corresponden a territorio colombiano,
 * y mapea España/Europa u otras regiones conocidas.
 *
 * @param {number} lat
 * @param {number} lng
 * @returns {string} IANA TimeZone identifier (ej: 'America/Bogota', 'Europe/Madrid')
 */
export const getTimeZoneFromCoords = (lat, lng) => {
    if (typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) {
        return COLOMBIA_TZ;
    }
    if (lat === 0 && lng === 0) {
        return COLOMBIA_TZ;
    }

    // 🇨🇴 COLOMBIA: Lat -4.5 a 13.5, Lon -79.5 a -66.5
    if (lat >= -4.5 && lat <= 13.5 && lng >= -79.5 && lng <= -66.5) {
        return COLOMBIA_TZ;
    }

    // 🇪🇸 ESPAÑA (Canarias): Lat 27.0 a 29.5, Lon -18.5 a -13.0
    if (lat >= 27.0 && lat <= 29.5 && lng >= -18.5 && lng <= -13.0) {
        return 'Atlantic/Canary';
    }

    // 🇪🇸 ESPAÑA (Península, Baleares, Ceuta, Melilla): Lat 35.0 a 44.5, Lon -10.0 a 5.0
    if (lat >= 35.0 && lat <= 44.5 && lng >= -10.0 && lng <= 5.0) {
        return 'Europe/Madrid';
    }

    // 🇲🇽 MÉXICO: Lat 14.0 a 33.0, Lon -118.0 a -86.0
    if (lat >= 14.0 && lat <= 33.0 && lng >= -118.0 && lng <= -86.0) {
        return 'America/Mexico_City';
    }

    // 🇺🇸 EE.UU. (Este / Miami / NY): Lat 24.0 a 46.0, Lon -85.0 a -67.0
    if (lat >= 24.0 && lat <= 46.0 && lng >= -85.0 && lng <= -67.0) {
        return 'America/New_York';
    }

    // Si está fuera de Colombia y de las cajas anteriores, verificar si el dispositivo
    // tiene una zona horaria coherente de IANA
    try {
        const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (deviceTz && deviceTz !== 'UTC' && deviceTz !== COLOMBIA_TZ) {
            return deviceTz;
        }
    } catch {
        // Fallback seguro
    }

    return COLOMBIA_TZ;
};

// Variables para anclaje monotónico de tiempo en memoria
let inMemoryClockAnchor = null;

/**
 * Actualiza la calibración del reloj con una hora confirmada de red (NTP/HTTP).
 * Guarda tanto el offset en memoria como un anclaje monotónico (performance.now())
 * que no es susceptible a manipulaciones del reloj del dispositivo durante la sesión.
 *
 * @param {Date} networkDate - Fecha verificada proveniente de red
 * @returns {number} offset en milisegundos (networkTime - deviceTime)
 */
export const updateClockCalibration = (networkDate) => {
    if (!networkDate || !(networkDate instanceof Date) || isNaN(networkDate.getTime())) return 0;
    const nowDevice = Date.now();
    const refDeviceMs = (typeof networkDate.fetchedAtDeviceMs === 'number' && networkDate.fetchedAtDeviceMs > 0)
        ? networkDate.fetchedAtDeviceMs
        : nowDevice;
    const offsetMs = networkDate.getTime() - refDeviceMs;
    inMemoryClockAnchor = {
        offsetMs,
        serverTime: networkDate.getTime() + Math.max(0, nowDevice - refDeviceMs),
        perfAnchor: typeof performance !== 'undefined' ? performance.now() : 0,
        calibratedAt: nowDevice
    };
    try {
        localStorage.setItem('controlface_clock_calibration', JSON.stringify({
            offsetMs,
            calibratedAt: nowDevice
        }));
    } catch {
        // Ignorar fallos de almacenamiento local
    }
    return offsetMs;
};

/**
 * Obtiene la hora exacta calibrada contra los servidores de tiempo.
 * - Si se suministra una fecha de red en vivo (networkDate), calibra y corrige al instante.
 * - Si no hay red disponible en el momento (offline), usa el anclaje monotónico de la sesión.
 * - Si la sesión es fría y no hay calibración reciente (< 1h), preserva el reloj local para evitar
 *   descontar desfases antiguos que el usuario ya pudo haber corregido.
 *
 * @param {Date|number|string} deviceDate - Hora local de captura
 * @param {Date|null} networkDate - Hora de red obtenida en paralelo (opcional)
 * @returns {Date} Objeto Date con la hora exacta real
 */
export const getExactDate = (deviceDate = new Date(), networkDate = null) => {
    const base = deviceDate instanceof Date ? deviceDate : new Date(deviceDate);
    if (isNaN(base.getTime())) return new Date();

    // 1. Red en vivo disponible: máxima prioridad y calibración instantánea
    if (networkDate && networkDate instanceof Date && !isNaN(networkDate.getTime()) && networkDate.isNetworkTime === true) {
        const offsetMs = updateClockCalibration(networkDate);
        // Si el desfase es perceptible (> 3 segundos para ignorar latencias normales de red)
        if (Math.abs(offsetMs) > 3000) {
            return new Date(base.getTime() + offsetMs);
        }
        return base;
    }

    // 2. Modo sin conexión pero con anclaje monotónico de la sesión activa
    if (inMemoryClockAnchor && typeof performance !== 'undefined') {
        const perfElapsed = performance.now() - inMemoryClockAnchor.perfAnchor;
        const wallElapsed = Date.now() - (inMemoryClockAnchor.calibratedAt || Date.now());
        const perfMatchesWall = Math.abs(wallElapsed - perfElapsed) <= 5000;

        // Válido solo si no hubo suspensión del dispositivo (performance.now se congela en Deep Sleep iOS/Android)
        if (perfElapsed >= 0 && perfElapsed < 8 * 3600 * 1000 && perfMatchesWall) {
            const calculatedServerMs = inMemoryClockAnchor.serverTime + perfElapsed;
            const implicitOffset = calculatedServerMs - base.getTime();
            if (Math.abs(implicitOffset) > 3000) {
                return new Date(base.getTime() + implicitOffset);
            }
            return base;
        }

        // Tras suspensión prolongada, solo aplicar offset reciente (< 60 min) sobre la hora del dispositivo
        if (!perfMatchesWall && wallElapsed >= 0 && wallElapsed < 60 * 60 * 1000) {
            if (Math.abs(inMemoryClockAnchor.offsetMs || 0) > 3000) {
                return new Date(base.getTime() + inMemoryClockAnchor.offsetMs);
            }
            return base;
        }
    }

    // 3. Fallback de localStorage: solo si la calibración es muy reciente (< 60 minutos)
    // Esto garantiza que si el usuario corrigió el reloj hoy tras estar desfasado ayer, no se aplique un desfase obsoleto.
    try {
        const savedRaw = localStorage.getItem('controlface_clock_calibration');
        if (savedRaw) {
            const saved = JSON.parse(savedRaw);
            const ageMs = Date.now() - (saved.calibratedAt || 0);
            if (ageMs >= 0 && ageMs < 60 * 60 * 1000) {
                if (Math.abs(saved.offsetMs) > 3000) {
                    return new Date(base.getTime() + saved.offsetMs);
                }
            }
        }
    } catch {
        // Fallback silencioso
    }

    // 4. Si no hay calibración reciente confiable, retornar la hora del dispositivo
    return base;
};

/**
 * Retorna la fecha y hora actuales en la zona horaria indicada (por defecto Colombia),
 * independiente de la zona horaria del dispositivo o servidor.
 *
 * @param {Date|string|number} dateInput
 * @param {string} targetTz - Zona IANA (ej. 'America/Bogota', 'Europe/Madrid')
 * @param {string} targetLocale - Locale (ej. 'es-CO', 'es-ES')
 * @returns {{ fecha: string, hora: string, display: string }}
 *   - fecha:   "14/4/2026"      (formato DD/M/YYYY que usa Firestore)
 *   - hora:    "10:23:14"       (HH:MM:SS)
 *   - display: "14/4/2026, 10:23:14 a. m." (para la marca de agua)
 */
export const getColombiaDateTime = (dateInput = new Date(), targetTz = COLOMBIA_TZ, targetLocale = COLOMBIA_LOCALE) => {
    const now = dateInput instanceof Date ? dateInput : new Date(dateInput);
    const tz = targetTz || COLOMBIA_TZ;
    const locale = targetLocale || COLOMBIA_LOCALE;

    const fecha = now.toLocaleDateString(locale, {
        timeZone: tz,
        day:   'numeric',
        month: 'numeric',
        year:  'numeric'
    });

    let hora = now.toLocaleTimeString(locale, {
        timeZone: tz,
        hour:   '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    });

    // Sanitización contra bug de Safari/WebKit que reporta '24:xx:xx' a medianoche
    if (hora.startsWith('24:')) {
        hora = '00:' + hora.slice(3);
    }

    const display = now.toLocaleString(locale, {
        timeZone: tz
    });

    return { fecha, hora, display };
};

/**
 * Convierte cualquier fecha/string/timestamp a la representación
 * de Colombia para mostrársela al usuario.
 *
 * ✅ Usar esta función para display de timestamps guardados.
 *
 * @param {Date|string|number} dateInput
 * @returns {string}  Ej: "14/4/2026, 10:23:14 a. m."
 */
export const toColombiaDisplay = (dateInput) => {
    try {
        return new Date(dateInput).toLocaleString(COLOMBIA_LOCALE, {
            timeZone: COLOMBIA_TZ
        });
    } catch {
        return String(dateInput);
    }
};

/**
 * Retorna la fecha actual o indicada en formato ISO YYYY-MM-DD en zona horaria Colombia (America/Bogota).
 */
export const getTodayColombiaISO = (dateInput = new Date()) => {
    try {
        const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
        if (isNaN(d.getTime())) return '';
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: COLOMBIA_TZ,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(d);
    } catch {
        const d = new Date(dateInput);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
};

/**
 * Convierte cualquier fecha y hora (12h o 24h) a milisegundos seguros en Colombia (UTC-5).
 * Soporta 'a. m.', 'p. m.', 'AM', 'PM', formatos militares y separadores / o -.
 */
export const getMillisFromDateTime = (fecha, hora) => {
    if (!fecha) return 0;
    try {
        const fechaStr = String(fecha).trim();
        const separator = fechaStr.includes('/') ? '/' : '-';
        const parts = fechaStr.split(separator);
        if (parts.length !== 3) return 0;

        let d, m, y;
        if (parts[0].length === 4) {
            [y, m, d] = parts;
        } else {
            [d, m, y] = parts;
        }

        const yNum = parseInt(y, 10);
        const mNum = parseInt(m, 10) - 1;
        const dNum = parseInt(d, 10);

        if (isNaN(yNum) || isNaN(mNum) || isNaN(dNum)) return 0;

        if (!hora) {
            // 00:00:00 en Colombia (UTC-5) = 05:00:00 UTC
            const millis = Date.UTC(yNum, mNum, dNum, 5, 0, 0);
            return isNaN(millis) ? 0 : millis;
        }

        const horaStr = String(hora).trim();
        const isPM = /p\.?\s*m\.?|pm/i.test(horaStr);
        const isAM = /a\.?\s*m\.?|am/i.test(horaStr);

        const cleanHora = horaStr.replace(/[^0-9:]/g, '');
        const timeParts = cleanHora.split(':');
        if (timeParts.length < 2) return 0;

        let h = parseInt(timeParts[0], 10);
        const min = parseInt(timeParts[1], 10);
        const s = parseInt(timeParts[2] || '0', 10);

        if (isNaN(h) || isNaN(min)) return 0;

        if (isPM && h < 12) {
            h += 12;
        } else if (isAM && h === 12) {
            h = 0;
        }

        // Forzar UTC-5 (America/Bogota no usa horario de verano) independiente del SO del navegador
        const millis = Date.UTC(yNum, mNum, dNum, h + 5, min, isNaN(s) ? 0 : s);
        return isNaN(millis) ? 0 : millis;
    } catch {
        return 0;
    }
};

