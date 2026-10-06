import { getTimeZoneFromCoords, COLOMBIA_TZ } from './timezone.js';

/**
 * Abreviador inteligente de palabras comunes en direcciones para ganar espacio en la foto.
 */
export const abbreviateAddress = (text) => {
    if (!text) return '';
    return text
        .replace(/\burbanizaci[oó]n\b/gi, 'Urb.')
        .replace(/\bapartamento\b/gi, 'Apto.')
        .replace(/\bavenida\b/gi, 'Av.')
        .replace(/\bcarrera\b/gi, 'Cra.')
        .replace(/\bcalle\b/gi, 'Cll.')
        .replace(/\bautopista\b/gi, 'Autop.')
        .replace(/\bn[uú]mero\b/gi, 'No.')
        .replace(/\bdiagonal\b/gi, 'Diag.')
        .replace(/\btransversal\b/gi, 'Tv.')
        .replace(/\blocalidad\b/gi, 'Loc.')
        .replace(/\bcentro comercial\b/gi, 'C.C.')
        .replace(/\bcondominio\b/gi, 'Cond.')
        .replace(/\bedificio\b/gi, 'Edif.');
};

const COUNTRY_CODES = {
    'co': 'COL',
    'es': 'ESP',
    'us': 'USA',
    'mx': 'MEX',
    'ar': 'ARG',
    'cl': 'CHL',
    'pe': 'PER',
    'ec': 'ECU',
    'pa': 'PAN',
    've': 'VEN',
    'br': 'BRA',
    'ca': 'CAN',
    'gb': 'GBR',
    'fr': 'FRA',
    'de': 'DEU',
    'it': 'ITA',
    'pt': 'PRT'
};

export const addWatermarkToImage = async (imageSrc, data) => {
    return new Promise((resolve, reject) => {
        const img = new Image();
        const logo = new Image();
        logo.crossOrigin = "anonymous";
        logo.src = import.meta.env.VITE_CLIENT_LOGO_URL || "/logo.jpg"; // Path to the logo from env or default

        img.onload = () => {
            // Wait for logo to load as well
            if (!logo.complete) {
                logo.onload = () => drawCanvas();
                logo.onerror = () => drawCanvas(); // Draw even if logo fails
            } else {
                drawCanvas();
            }

            function drawCanvas() {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');

                // Canvas = same size as photo
                canvas.width = img.width;
                canvas.height = img.height;

                // Draw original image
                ctx.drawImage(img, 0, 0);

                // --- 1. Preparar tipografía y cálculo DINÁMICO de líneas del banner ---
                const fontSize = Math.max(20, img.width * 0.038);
                const lineHeight = fontSize * 1.38;
                const padding = 14;
                ctx.font = `bold ${fontSize}px monospace`;
                ctx.textBaseline = 'top';

                const maxWidth = canvas.width - (padding * 2);

                // Helper to wrap text based on canvas width
                const wrapText = (text, maxW) => {
                    const words = text.split(' ');
                    const lines = [];
                    let currentLine = '';

                    words.forEach(word => {
                        const testLine = currentLine ? `${currentLine} ${word}` : word;
                        const testWidth = ctx.measureText(testLine).width;
                        if (testWidth > maxW && currentLine) {
                            lines.push(currentLine);
                            currentLine = word;
                        } else {
                            currentLine = testLine;
                        }
                    });
                    if (currentLine) lines.push(currentLine);
                    return lines;
                };

                // Abreviar dirección y usar prefijo DIR:
                const cleanLocation = abbreviateAddress(data.locationName || '');
                const addressLines = wrapText(`DIR: ${cleanLocation}`, maxWidth);

                const headerLines = [
                    `ID: ${data.employeeId}`,
                    `FECHA: ${data.timestamp}`,
                    `UBICACION: ${data.coords}`
                ];

                // 2. Altura 100% DINÁMICA del banner: ajusta el fondo negro a las líneas reales
                const totalLines = headerLines.length + addressLines.length;
                const bannerHeight = (totalLines * lineHeight) + (padding * 2) + 8;
                const bannerY = canvas.height - bannerHeight;

                // Dibujar banner semi-transparente que cubre exactamente las líneas calculadas
                ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
                ctx.fillRect(0, bannerY, canvas.width, bannerHeight);

                // --- 3. Draw Mode Label (ENTRADA/SALIDA/INCIDENTE/VISITA) at Top ---
                let modeText = 'ENTRADA';
                if (data.mode === 'entry') modeText = 'ENTRADA';
                else if (data.mode === 'exit') modeText = 'SALIDA';
                else if (data.mode === 'incident') modeText = 'NOVEDAD';
                else if (data.mode === 'Llegada Cliente') modeText = 'LLEGADA A CLIENTE';
                else if (data.mode === 'Salida Cliente') modeText = 'SALIDA DEL CLIENTE';
                else if (data.mode) modeText = data.mode.toUpperCase();

                const isClientMode = data.mode === 'Llegada Cliente' || data.mode === 'Salida Cliente';

                // Tamaño de fuente — más pequeño para rótulos largos de cliente
                let modeFontSize = Math.max(35, img.width * 0.065);
                if (isClientMode) {
                    modeFontSize = Math.max(28, img.width * 0.048);
                }

                ctx.font = `bold ${modeFontSize}px Arial`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';

                // Medir texto
                const modeTextWidth = ctx.measureText(modeText).width;
                const modePadding = 12;
                const modeBoxWidth = modeTextWidth + (modePadding * 2);
                const modeBoxHeight = modeFontSize + (modePadding * 2);
                const modeBoxY = 20;

                // Posición X: para no chocar con el logo del cliente a la izquierda
                let modeBoxX;
                if (isClientMode) {
                    modeBoxX = canvas.width - modeBoxWidth - 18; // Pegado al borde derecho
                } else {
                    modeBoxX = (canvas.width - modeBoxWidth) / 2; // Centrado normal
                    const safetyRightEdge = (img.width * 0.25) + 30;
                    if (modeBoxX < safetyRightEdge) {
                        modeBoxX = safetyRightEdge;
                    }
                }

                // Centro del texto = centro de la caja
                const textCenterX = modeBoxX + modeBoxWidth / 2;

                // Color de fondo
                let modeColor = 'rgba(34, 197, 94, 0.85)'; // Green: entry
                if (data.mode === 'exit') modeColor = 'rgba(239, 68, 68, 0.85)'; // Red
                else if (data.mode === 'incident') modeColor = 'rgba(234, 88, 12, 0.92)'; // Orange
                else if (isClientMode) modeColor = 'rgba(59, 130, 246, 0.92)'; // Blue

                ctx.fillStyle = modeColor;
                ctx.fillRect(modeBoxX, modeBoxY, modeBoxWidth, modeBoxHeight);

                // Texto centrado dentro de su propia caja
                ctx.fillStyle = '#ffffff';
                ctx.fillText(modeText, textCenterX, modeBoxY + modePadding);

                // Reset text alignment for other text
                ctx.textAlign = 'left';

                // --- 4. Draw Logo ---
                const logoWidth = img.width * 0.25;
                const logoHeight = logoWidth * (logo.height / logo.width);
                if (logo.width > 0) {
                    ctx.drawImage(logo, 18, 18, logoWidth, logoHeight);
                }

                // --- 5. Draw Watermark Text ---
                ctx.font = `bold ${fontSize}px monospace`;
                ctx.textBaseline = 'top';
                ctx.fillStyle = '#ffffff';
                let currentY = bannerY + padding;
                const currentX = padding;

                headerLines.forEach(line => {
                    ctx.fillText(line, currentX, currentY);
                    currentY += lineHeight;
                });

                addressLines.forEach(line => {
                    ctx.fillText(line, currentX, currentY);
                    currentY += lineHeight;
                });

                resolve(canvas.toDataURL('image/jpeg', 0.8));
            }
        };
        img.onerror = reject;
        img.src = imageSrc;
    });
};

// ─────────────────────────────────────────────────────────────────────────────
// CONTROL DE TIMEZONE Y SERVIDORES DE HORA
// ─────────────────────────────────────────────────────────────────────────────
export const fetchServerDate = async () => {
    const fetchSingleSource = async (source) => {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), 1800); // 1.8s timeout
        try {
            const url = typeof source.url === 'function' ? source.url() : source.url;
            const response = await fetch(url, {
                method: source.method || 'GET',
                signal: controller.signal,
                cache: 'no-store',
                headers: source.headers || { 'Accept': 'application/json' }
            });
            clearTimeout(id);
            if (!response.ok) return null;

            if (source.fromHeader) {
                const headerDate = response.headers.get('date');
                if (headerDate) {
                    const parsed = new Date(headerDate);
                    // ⚠️ PROTECCIÓN ANTI-CACHÉ DE SERVICE WORKER:
                    // Si la cabecera 'date' difiere más de 15 minutos de Date.now(), proviene
                    // de una respuesta de Service Worker/CacheStorage precacheada y no de red en vivo.
                    if (!isNaN(parsed.getTime())) {
                        const diffWithLocal = Math.abs(Date.now() - parsed.getTime()) / 60000;
                        if (diffWithLocal > 15) {
                            console.warn(`⚠️ Cabecera HTTP Date obsoleta de Service Worker/Caché (${diffWithLocal.toFixed(0)} min antigua) descartada.`);
                            return null;
                        }
                        return parsed;
                    }
                }
                return null;
            }

            const data = await response.json();
            const dateStr = source.parse(data);
            if (!dateStr) return null;

            // Si la fuente ya es UTC o incluye offset, parsear directamente
            let safeDateStr = String(dateStr).trim();
            if (source.isUtc) {
                if (!safeDateStr.includes('Z') && !safeDateStr.includes('+') && !/-\d\d:\d\d$/.test(safeDateStr)) {
                    safeDateStr += 'Z';
                }
            } else if (!safeDateStr.includes('Z') && !safeDateStr.includes('+') && !/-\d\d:\d\d$/.test(safeDateStr)) {
                // Sufijo de zona horaria -05:00 de Colombia
                safeDateStr += '-05:00';
            }
            const parsed = new Date(safeDateStr);
            return !isNaN(parsed.getTime()) ? parsed : null;
        } catch {
            return null;
        }
    };

    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const sources = [
        // 1. Cabecera HTTP Date del propio servidor con cache-buster para forzar bypass del Service Worker
        { url: () => `${origin}/favicon.ico?_nocache=${Date.now()}`, method: 'HEAD', fromHeader: true },
        // 2. APIs NTP externas UTC globales y de respaldo
        { url: 'https://www.timeapi.io/api/Time/current/zone?timeZone=UTC', parse: (d) => d?.dateTime, isUtc: true },
        { url: 'https://worldtimeapi.org/api/timezone/Etc/UTC', parse: (d) => d?.datetime, isUtc: true },
        { url: 'https://www.timeapi.io/api/Time/current/zone?timeZone=America%2FBogota', parse: (d) => d?.dateTime },
        { url: 'https://worldtimeapi.org/api/timezone/America/Bogota', parse: (d) => d?.datetime }
    ];

    try {
        const results = await Promise.all(sources.map(s => fetchSingleSource(s)));
        const validDate = results.find(d => d && !isNaN(d.getTime()));
        if (validDate) {
            validDate.isNetworkTime = true; // Confirma que viene de la red
            return validDate;
        }
    } catch (e) {
        console.warn("[Timezone] Error en consulta paralela de servidores de tiempo:", e);
    }
    const fallback = new Date();
    fallback.isNetworkTime = false;
    return fallback;
};

/**
 * Retorna la hora formateada para la marca de agua.
 * Si se proporcionan coordenadas (lat, lng), detecta automáticamente la zona horaria del lugar.
 * Si no, usa Colombia ('America/Bogota') por defecto.
 */
export const fetchServerTime = async (coords = null) => {
    let targetTz = COLOMBIA_TZ;
    if (coords && typeof coords.latitude === 'number' && typeof coords.longitude === 'number') {
        targetTz = getTimeZoneFromCoords(coords.latitude, coords.longitude);
    }

    try {
        const serverDate = await fetchServerDate();
        return serverDate.toLocaleString('es-CO', {
            timeZone: targetTz
        });
    } catch (error) {
        console.warn("[Timezone] Servidores de tiempo no disponibles. Usando hora local para zona:", targetTz);
        return new Date().toLocaleString('es-CO', { timeZone: targetTz });
    }
};

// Caché en memoria para evitar llamadas redundantes de red a coordenadas cercanas (~11 metros)
/**
 * Calibración cartográfica de sectores oficiales en Bogotá cuando OpenStreetMap
 * carece de polígonos cerrados de barrio o sus límites desbordan hacia calles vecinas.
 */
const calibrateBogotaNeighbourhood = (lat, lng, rawNeighbourhood) => {
    const numLat = Number(lat);
    const numLng = Number(lng);
    if (isNaN(numLat) || isNaN(numLng)) return rawNeighbourhood;

    // Barrio 11 de Noviembre (Localidad Barrios Unidos, entre Cll 72 y Cll 76, Cra 24 y Cra 30 / Av. NQS)
    // En OpenStreetMap este cuadrante a veces desborda erróneamente como 'Jorge Eliécer Gaitán' o 'UPZs de Bogotá'
    if (numLat >= 4.6640 && numLat <= 4.6725 && numLng >= -74.0760 && numLng <= -74.0670) {
        return '11 de Noviembre';
    }

    return rawNeighbourhood;
};

const locationCache = new Map();

/**
 * Obtiene la dirección enriquecida mediante geocodificación inversa.
 * Estrategia de alta disponibilidad:
 * 1. Caché en memoria inmediata (0 ms).
 * 2. Proveedor principal: OpenStreetMap (Nominatim) con formateo detallado (POI, vía, barrio).
 * 3. Proveedor de respaldo (fallback): BigDataCloud Reverse Geocode Client API (ultra rápido, sin API key ni rate limit).
 */
export const fetchLocationName = async (lat, lng) => {
    if (!lat && !lng) return "GPS no disponible";
    const cacheKey = `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`;
    if (locationCache.has(cacheKey)) {
        return locationCache.get(cacheKey);
    }

    // ── 1. Proveedor Principal: Nominatim (OpenStreetMap) ──
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);

        const response = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
            {
                signal: controller.signal,
                headers: { 'Accept-Language': 'es' }
            }
        );
        clearTimeout(timeoutId);

        if (response.ok) {
            const data = await response.json();
            if (data && data.address) {
                const addr = data.address;
                const countryCode = (addr.country_code || '').toLowerCase();
                const country3 = COUNTRY_CODES[countryCode] || countryCode.toUpperCase();

                let rawCity = addr.city || addr.town || addr.village || addr.municipality || addr.county || '';
                let city = rawCity
                    .replace(/\s+ciudad\b/gi, '')
                    .replace(/\bciudad\s+de\s+bogot[aá]\b/gi, 'Bogotá')
                    .replace(/\bmunicipio\s+de\s+/gi, '')
                    .replace(/\bdistrito\s+capital\b/gi, '')
                    .replace(/\bd\.?c\.?\b/gi, '')
                    .replace(/\s+/g, ' ')
                    .trim();
                if (/^bogota$/i.test(city)) city = 'Bogotá';

                // 1. Vía y Número (Se excluyen completamente nombres de restaurantes, oficinas, hoteles o edificios)
                let road = addr.road || addr.pedestrian || addr.footway || addr.street || '';
                const houseNumber = (addr.house_number || '').trim();
                if (road && houseNumber) {
                    road = `${road} #${houseNumber}`;
                }

                // 2. Barrio (Prefijo explícito 'Barrio')
                let rawNeighbourhood = (addr.neighbourhood || addr.residential || addr.subdivision || '').trim();
                if (/^UPZ/i.test(rawNeighbourhood) || /UPZs\s+de\s+Bogot/i.test(rawNeighbourhood)) {
                    rawNeighbourhood = '';
                }
                // Calibración cartográfica de sectores oficiales
                rawNeighbourhood = calibrateBogotaNeighbourhood(lat, lng, rawNeighbourhood);

                let neighbourhood = '';
                if (rawNeighbourhood) {
                    const cleanB = rawNeighbourhood.replace(/^barrio\s+/gi, '').replace(/^b\.\s*/gi, '').trim();
                    if (cleanB) {
                        neighbourhood = `Barrio ${cleanB}`;
                    }
                }

                // 3. Localidad (Prefijo explícito 'Loc.')
                let rawSuburb = (addr.suburb || addr.city_district || addr.borough || '')
                    .replace(/^localidad\s+/gi, '')
                    .replace(/^loc\.\s*/gi, '')
                    .replace(/\bcomuna\s+/gi, 'Comuna ')
                    .trim();
                let suburb = '';
                if (rawSuburb) {
                    suburb = `Loc. ${rawSuburb}`;
                }

                // Armar partes en orden estricto: Vía + Barrio + Loc. + Ciudad + País
                const parts = [];
                if (road) parts.push(abbreviateAddress(road));
                if (neighbourhood && (!road || !road.toLowerCase().includes(rawNeighbourhood.toLowerCase()))) {
                    parts.push(neighbourhood);
                }
                if (suburb && (!neighbourhood || !neighbourhood.toLowerCase().includes(rawSuburb.toLowerCase()))) {
                    parts.push(suburb);
                }
                if (city) parts.push(city);
                if (country3) parts.push(country3);

                if (parts.length === 0 && data.display_name) {
                    const firstPart = data.display_name.split(',')[0]?.trim();
                    if (firstPart && firstPart.toLowerCase() !== city.toLowerCase()) parts.push(firstPart);
                    if (city) parts.push(city);
                    if (country3) parts.push(country3);
                }

                const formattedResult = parts.join(', ');

                if (formattedResult) {
                    locationCache.set(cacheKey, formattedResult);
                    return formattedResult;
                }
            }

            if (data && data.display_name) {
                const fallbackParts = data.display_name.split(',').slice(0, 3).map(p => p.trim());
                const res = abbreviateAddress(fallbackParts.join(', '));
                if (res) {
                    locationCache.set(cacheKey, res);
                    return res;
                }
            }
        }
    } catch (osmErr) {
        console.warn("[Ubicación] Nominatim no disponible o lento, probando proveedor secundario...", osmErr.message);
    }

    // ── 2. Proveedor Secundario: BigDataCloud Reverse Geocode Client API ──
    try {
        const bdcController = new AbortController();
        const bdcTimeoutId = setTimeout(() => bdcController.abort(), 2800);

        const bdcResp = await fetch(
            `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=es`,
            { signal: bdcController.signal }
        );
        clearTimeout(bdcTimeoutId);

        if (bdcResp.ok) {
            const bdcData = await bdcResp.json();
            const locality = (bdcData.locality || '').trim();
            const city = (bdcData.city || bdcData.principalSubdivision || '').trim();
            const countryCode = (bdcData.countryCode || 'CO').toLowerCase();
            const country3 = COUNTRY_CODES[countryCode] || countryCode.toUpperCase();

            let bdcResult = '';
            const bdcParts = [];
            if (locality) bdcParts.push(locality);
            if (city && city.toLowerCase() !== locality.toLowerCase()) bdcParts.push(city);
            if (country3) bdcParts.push(country3);
            bdcResult = bdcParts.join(', ');

            if (bdcResult) {
                console.log("📍 [Ubicación] Dirección resuelta exitosamente por BigDataCloud:", bdcResult);
                locationCache.set(cacheKey, bdcResult);
                return bdcResult;
            }
        }
    } catch (bdcErr) {
        console.warn("[Ubicación] Fallback BigDataCloud también falló:", bdcErr.message);
    }

    return "Sin conexión a mapas";
};
