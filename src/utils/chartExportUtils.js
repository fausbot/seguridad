// src/utils/chartExportUtils.js
// Utilidades para exportar gráficas SVG nativas a SVG puro (Word / PowerPoint) y PNG HD (300 DPI)

/**
 * Prepara y descarga un archivo SVG vectorial puro 100% compatible con Microsoft Word y PowerPoint.
 * Clona el SVG, inyecta fuentes del sistema legibles y colores computados para que no dependa de CSS externo.
 */
export function exportSvgAsVector(svgElement, filename = 'grafica.svg', title = '') {
    if (!svgElement) {
        console.error('Elemento SVG no encontrado para exportar');
        return;
    }

    try {
        const clone = svgElement.cloneNode(true);
        const bbox = svgElement.getBoundingClientRect();
        const width = bbox.width || 800;
        const height = bbox.height || 450;

        // Asegurar atributos estándar de dimensiones y viewBox
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
        if (!clone.getAttribute('viewBox')) {
            clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
        }
        clone.setAttribute('width', width);
        clone.setAttribute('height', height);

        // Inyectar estilos limpios incrustados para compatibilidad total con Word
        const styleEl = document.createElement('style');
        styleEl.textContent = `
            text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
            .no-export { display: none !important; }
        `;
        clone.insertBefore(styleEl, clone.firstChild);

        // Si se especificó título, agregar metadato SVG
        if (title) {
            const titleEl = document.createElement('title');
            titleEl.textContent = title;
            clone.insertBefore(titleEl, clone.firstChild);
        }

        const serializer = new XMLSerializer();
        let svgString = serializer.serializeToString(clone);

        // Añadir encabezado XML estándar
        if (!svgString.startsWith('<?xml')) {
            svgString = '<?xml version="1.0" standalone="no"?>\r\n' + svgString;
        }

        const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename.endsWith('.svg') ? filename : `${filename}.svg`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    } catch (err) {
        console.error('Error exportando SVG vectorial:', err);
        alert('No se pudo generar el archivo SVG.');
    }
}

/**
 * Renderiza el SVG sobre un Canvas virtual a alta resolución (2.5x) y lo descarga en formato PNG HD.
 * Añade membrete corporativo superior y marco limpio para presentaciones ejecutivas.
 */
export function exportSvgAsPngHD(svgElement, filename = 'grafica.png', title = '', subtitle = '') {
    if (!svgElement) {
        console.error('Elemento SVG no encontrado para exportar');
        return;
    }

    try {
        const bbox = svgElement.getBoundingClientRect();
        const baseWidth = Math.max(bbox.width || 800, 600);
        const baseHeight = Math.max(bbox.height || 450, 400);

        const scale = 2.5; // Factor de alta resolución (HD / 300 DPI equivalente)
        const headerHeight = title ? 80 : 20;
        const footerHeight = 30;

        const canvas = document.createElement('canvas');
        canvas.width = (baseWidth + 40) * scale;
        canvas.height = (baseHeight + headerHeight + footerHeight) * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);

        // Fondo blanco corporativo
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, baseWidth + 40, baseHeight + headerHeight + footerHeight);

        // Membrete opcional
        if (title) {
            ctx.fillStyle = '#0f172a';
            ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
            ctx.fillText(title, 20, 36);

            if (subtitle) {
                ctx.fillStyle = '#64748b';
                ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
                ctx.fillText(subtitle, 20, 58);
            }

            // Línea divisoria suave
            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(20, 68);
            ctx.lineTo(baseWidth + 20, 68);
            ctx.stroke();
        }

        // Clonar y serializar SVG
        const clone = svgElement.cloneNode(true);
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        clone.setAttribute('width', baseWidth);
        clone.setAttribute('height', baseHeight);

        const serializer = new XMLSerializer();
        const svgString = serializer.serializeToString(clone);
        const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(svgBlob);

        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            ctx.drawImage(img, 20, headerHeight, baseWidth, baseHeight);

            // Pie de imagen con marca de agua discreta
            ctx.fillStyle = '#94a3b8';
            ctx.font = '400 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
            const company = import.meta.env.VITE_CLIENT_NAME || 'Control de Asistencia';
            ctx.fillText(`${company} • ControlFace Analytics`, 20, baseHeight + headerHeight + 20);

            canvas.toBlob((blob) => {
                if (!blob) return;
                const pngUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = pngUrl;
                a.download = filename.endsWith('.png') ? filename : `${filename}.png`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(pngUrl);
                URL.revokeObjectURL(url);
            }, 'image/png');
        };

        img.onerror = (e) => {
            console.error('Error dibujando SVG en Canvas:', e);
            URL.revokeObjectURL(url);
            alert('Error al generar la imagen PNG.');
        };

        img.src = url;
    } catch (err) {
        console.error('Error exportando PNG HD:', err);
        alert('No se pudo generar la imagen.');
    }
}

/**
 * Genera un SVG vectorial de alta fidelidad para el Ranking de Horas Laboradas y lo descarga en SVG o PNG
 */
export function exportRankingChart({
    list = [],
    basePeriodHours = 168,
    maxHoras = 200,
    monthLabel = '',
    format = 'svg', // 'svg' | 'png'
    filename = 'ranking_horas'
}) {
    if (!list || !list.length) {
        alert('No hay datos en el ranking para exportar.');
        return;
    }

    const rowHeight = 36;
    const headerHeight = 90;
    const footerHeight = 45;
    const width = 850;
    const height = headerHeight + (list.length * rowHeight) + footerHeight;

    const barAreaX = 220;
    const barAreaWidth = 460;
    const safeMax = Math.max(maxHoras, basePeriodHours * 1.1, 10);
    const basePct = Math.min(1, Math.max(0, basePeriodHours / safeMax));
    const baseLineX = barAreaX + (barAreaWidth * basePct);

    let rowsSvg = '';
    list.forEach((emp, idx) => {
        const y = headerHeight + (idx * rowHeight);
        const ratio = Math.min(1, Math.max(0, (emp.horasNetas || 0) / safeMax));
        const barW = Math.max(4, barAreaWidth * ratio);
        const hasExtra = (emp.horasNetas || 0) >= basePeriodHours;
        const barColor = hasExtra ? '#10B981' : '#F43F5E';
        const balanceText = emp.balance >= 0 ? `+${emp.balance}h` : `${emp.balance}h`;
        const balanceColor = emp.balance >= 0 ? '#059669' : '#E11D48';

        rowsSvg += `
            <g transform="translate(0, ${y})">
                <rect x="0" y="0" width="${width}" height="${rowHeight}" fill="${idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC'}" />
                <text x="25" y="22" font-size="11" font-weight="bold" fill="#94A3B8">#${idx + 1}</text>
                <text x="55" y="22" font-size="12" font-weight="bold" fill="#0F172A">${emp.nombre}</text>
                <rect x="${barAreaX}" y="10" width="${barAreaWidth}" height="16" rx="6" fill="#F1F5F9" />
                <rect x="${barAreaX}" y="10" width="${barW}" height="16" rx="6" fill="${barColor}" />
                <text x="${barAreaX + barW + 8}" y="22" font-size="11" font-weight="bold" fill="#334155">${emp.horasNetas}h</text>
                <text x="${width - 30}" y="22" text-anchor="end" font-size="12" font-weight="bold" fill="${balanceColor}">${balanceText}</text>
            </g>
        `;
    });

    const svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <style>
                text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
            </style>
        </defs>
        <rect width="${width}" height="${height}" fill="#FFFFFF" rx="16" />
        <text x="25" y="38" font-size="18" font-weight="bold" fill="#0F172A">Ranking de Horas Laboradas vs. Base</text>
        <text x="25" y="60" font-size="12" fill="#64748B">Periodo: ${monthLabel || 'Activo'} • Meta Legal Base: ${basePeriodHours}h • Total: ${list.length} colaboradores</text>
        <rect x="${width - 250}" y="28" width="10" height="10" rx="2" fill="#10B981" />
        <text x="${width - 235}" y="37" font-size="10" font-weight="bold" fill="#475569">Cumplió (+Extras)</text>
        <rect x="${width - 130}" y="28" width="10" height="10" rx="2" fill="#F43F5E" />
        <text x="${width - 115}" y="37" font-size="10" font-weight="bold" fill="#475569">Déficit de Horas</text>
        <line x1="25" y1="76" x2="${width - 25}" y2="76" stroke="#E2E8F0" stroke-width="1" />
        ${rowsSvg}
        <line x1="${baseLineX}" y1="${headerHeight}" x2="${baseLineX}" y2="${headerHeight + (list.length * rowHeight)}" stroke="#7E22CE" stroke-width="2" stroke-dasharray="4 3" />
        <rect x="${baseLineX - 40}" y="${headerHeight + (list.length * rowHeight) + 8}" width="80" height="20" rx="6" fill="#7E22CE" />
        <text x="${baseLineX}" y="${headerHeight + (list.length * rowHeight) + 22}" text-anchor="middle" font-size="10" font-weight="bold" fill="#FFFFFF">Meta: ${basePeriodHours}h</text>
    </svg>`;

    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    const svgEl = doc.documentElement;

    const title = `Ranking de Horas Laboradas - ${monthLabel}`;
    const subtitle = `Meta Legal del Periodo: ${basePeriodHours} h`;

    if (format === 'svg') {
        exportSvgAsVector(svgEl, `${filename}.svg`, title);
    } else {
        exportSvgAsPngHD(svgEl, `${filename}.png`, title, subtitle);
    }
}

/**
 * Genera un SVG y PNG vectorial de alta fidelidad para la Dona General de Recargos de Ley
 * con la dona, total de nómina en el centro y las tarjetas detalladas de horas y porcentajes.
 */
export function exportDonaRecargosChart({
    recargosData,
    monthLabel = '',
    format = 'svg',
    filename = 'recargos_nomina'
}) {
    if (!recargosData || !recargosData.items || !recargosData.items.length) {
        alert('No hay datos de recargos para exportar.');
        return;
    }

    const width = 880;
    const height = 440;
    const size = 200;
    const strokeWidth = 28;
    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    const cx = 160;
    const cy = 240;

    let accumulatedPercent = 0;
    let circlesSvg = '';

    recargosData.items.forEach(item => {
        if (item.horas === 0) return;
        const gap = recargosData.activeCount > 1 ? 3.5 : 0;
        const arcLength = Math.max(2, ((item.porcentaje / 100) * circumference) - gap);
        const strokeDasharray = `${arcLength} ${circumference}`;
        const strokeDashoffset = -((accumulatedPercent / 100) * circumference + (gap / 2));
        accumulatedPercent += item.porcentaje;

        circlesSvg += `
            <circle
                cx="${cx}"
                cy="${cy}"
                r="${radius}"
                stroke="${item.color}"
                stroke-width="${strokeWidth}"
                stroke-dasharray="${strokeDasharray}"
                stroke-dashoffset="${strokeDashoffset}"
                fill="transparent"
                transform="rotate(-90 ${cx} ${cy})"
            />
        `;
    });

    let cardsSvg = '';
    const cardX = 330;
    const cardW = 520;
    const cardH = 62;
    const startY = 105;

    recargosData.items.forEach((item, idx) => {
        const y = startY + (idx * 74);
        cardsSvg += `
            <g transform="translate(${cardX}, ${y})">
                <rect x="0" y="0" width="${cardW}" height="${cardH}" rx="14" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1" />
                <rect x="0" y="0" width="6" height="${cardH}" rx="3" fill="${item.color}" />
                <circle cx="28" cy="${cardH / 2}" r="12" fill="${item.color}" />
                <text x="50" y="26" font-size="13" font-weight="bold" fill="#0F172A">${item.label}</text>
                <rect x="230" y="12" width="46" height="20" rx="10" fill="${item.color}20" />
                <text x="253" y="26" text-anchor="middle" font-size="11" font-weight="bold" fill="${item.color}">${item.porcentaje}%</text>
                <text x="50" y="47" font-size="11" fill="#64748B">${item.recargoText}</text>
                <text x="${cardW - 20}" y="27" text-anchor="end" font-size="16" font-weight="900" fill="#0F172A">${item.horas} h</text>
                <text x="${cardW - 20}" y="45" text-anchor="end" font-size="10" font-weight="500" fill="#94A3B8">acumuladas</text>
            </g>
        `;
    });

    const company = import.meta.env.VITE_CLIENT_NAME || 'Control de Asistencia';

    const svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <style>
                text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
            </style>
        </defs>
        <rect width="${width}" height="${height}" fill="#F8FAFC" rx="16" stroke="#E2E8F0" stroke-width="1" />
        
        <!-- Encabezado -->
        <text x="30" y="38" font-size="18" font-weight="900" fill="#0F172A">Distribución General de Recargos de Ley</text>
        <text x="30" y="60" font-size="12" fill="#64748B">Periodo: ${monthLabel || 'Activo'} • Proporción global de horas ordinarias, nocturnas y festivas</text>
        <line x1="30" y1="78" x2="${width - 30}" y2="78" stroke="#E2E8F0" stroke-width="1" />

        <!-- Dona Fondo -->
        <circle cx="${cx}" cy="${cy}" r="${radius}" stroke="#E2E8F0" stroke-width="${strokeWidth}" fill="transparent" />
        ${circlesSvg}

        <!-- Centro de la Dona -->
        <text x="${cx}" y="${cy - 16}" text-anchor="middle" font-size="10" font-weight="bold" fill="#94A3B8" letter-spacing="1">TOTAL NÓMINA</text>
        <text x="${cx}" y="${cy + 12}" text-anchor="middle" font-size="22" font-weight="900" fill="#0F172A">${recargosData.total} h</text>
        <text x="${cx}" y="${cy + 30}" text-anchor="middle" font-size="10" font-weight="bold" fill="#64748B">100% horas</text>

        <!-- Tarjetas Detalladas a la Derecha -->
        ${cardsSvg}

        <!-- Pie de Página -->
        <line x1="30" y1="405" x2="${width - 30}" y2="405" stroke="#E2E8F0" stroke-width="1" />
        <text x="30" y="424" font-size="10" fill="#94A3B8">${company} • ControlFace Analytics</text>
    </svg>`;

    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    const svgEl = doc.documentElement;

    const title = `Distribución General de Recargos - ${monthLabel}`;
    const subtitle = `Total Nómina: ${recargosData.total} h`;

    if (format === 'svg') {
        exportSvgAsVector(svgEl, `${filename}.svg`, title);
    } else {
        exportSvgAsPngHD(svgEl, `${filename}.png`, title, subtitle);
    }
}

/**
 * Genera un SVG y PNG vectorial para los Recargos por Colaborador (Barras Apiladas)
 */
export function exportRecargosEmpleadosChart({
    list = [],
    maxHoras = 100,
    monthLabel = '',
    format = 'svg',
    filename = 'recargos_por_colaborador'
}) {
    if (!list || !list.length) {
        alert('No hay colaboradores con recargos para exportar.');
        return;
    }

    const rowHeight = 44;
    const headerHeight = 110;
    const footerHeight = 45;
    const width = 880;
    const height = headerHeight + (list.length * rowHeight) + footerHeight;

    const barAreaX = 220;
    const barAreaWidth = 460;
    const safeMax = Math.max(maxHoras, 10);

    let rowsSvg = '';
    list.forEach((emp, idx) => {
        const y = headerHeight + (idx * rowHeight);
        const total = emp.totalRecargosHoras || 0;

        const wD = (emp.diurnas / safeMax) * barAreaWidth;
        const wN = (emp.nocturnas / safeMax) * barAreaWidth;
        const wDD = (emp.domDiurnas / safeMax) * barAreaWidth;
        const wDN = (emp.domNocturnas / safeMax) * barAreaWidth;

        let curX = barAreaX;
        let segmentsSvg = '';

        if (wD > 0) {
            segmentsSvg += `<rect x="${curX}" y="12" width="${wD}" height="20" fill="#2563EB" />`;
            if (wD > 28) {
                segmentsSvg += `<text x="${curX + wD / 2}" y="26" text-anchor="middle" font-size="10" font-weight="bold" fill="#FFFFFF">${emp.diurnas}h</text>`;
            }
            curX += wD;
        }
        if (wN > 0) {
            segmentsSvg += `<rect x="${curX}" y="12" width="${wN}" height="20" fill="#C026D3" />`;
            if (wN > 28) {
                segmentsSvg += `<text x="${curX + wN / 2}" y="26" text-anchor="middle" font-size="10" font-weight="bold" fill="#FFFFFF">${emp.nocturnas}h</text>`;
            }
            curX += wN;
        }
        if (wDD > 0) {
            segmentsSvg += `<rect x="${curX}" y="12" width="${wDD}" height="20" fill="#EA580C" />`;
            if (wDD > 28) {
                segmentsSvg += `<text x="${curX + wDD / 2}" y="26" text-anchor="middle" font-size="10" font-weight="bold" fill="#FFFFFF">${emp.domDiurnas}h</text>`;
            }
            curX += wDD;
        }
        if (wDN > 0) {
            segmentsSvg += `<rect x="${curX}" y="12" width="${wDN}" height="20" fill="#DC2626" />`;
            if (wDN > 28) {
                segmentsSvg += `<text x="${curX + wDN / 2}" y="26" text-anchor="middle" font-size="10" font-weight="bold" fill="#FFFFFF">${emp.domNocturnas}h</text>`;
            }
            curX += wDN;
        }

        const totalBarW = Math.max(0, curX - barAreaX);
        const hasExtraBadge = (emp.totalRecargosEspeciales || 0) > 0;

        rowsSvg += `
            <g transform="translate(0, ${y})">
                <rect x="0" y="0" width="${width}" height="${rowHeight}" fill="${idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC'}" />
                <text x="25" y="27" font-size="11" font-weight="bold" fill="#94A3B8">#${idx + 1}</text>
                <text x="55" y="27" font-size="12" font-weight="bold" fill="#0F172A">${emp.nombre}</text>
                
                <rect x="${barAreaX}" y="12" width="${barAreaWidth}" height="20" rx="6" fill="#F1F5F9" />
                
                <g clip-path="url(#bar-clip-rec-${idx})">
                    ${segmentsSvg}
                </g>
                <clipPath id="bar-clip-rec-${idx}">
                    <rect x="${barAreaX}" y="12" width="${totalBarW}" height="20" rx="6" />
                </clipPath>

                <text x="${width - 30}" y="21" text-anchor="end" font-size="13" font-weight="900" fill="#0F172A">${total} h</text>
                ${hasExtraBadge ? `<text x="${width - 30}" y="34" text-anchor="end" font-size="10" font-weight="bold" fill="#EA580C">Rec: +${emp.totalRecargosEspeciales}h</text>` : ''}
            </g>
        `;
    });

    const company = import.meta.env.VITE_CLIENT_NAME || 'Control de Asistencia';

    const svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <style>
                text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
            </style>
        </defs>
        <rect width="${width}" height="${height}" fill="#FFFFFF" rx="16" stroke="#E2E8F0" stroke-width="1" />
        
        <text x="25" y="38" font-size="18" font-weight="900" fill="#0F172A">Recargos de Nómina por Colaborador</text>
        <text x="25" y="60" font-size="12" fill="#64748B">Periodo: ${monthLabel || 'Activo'} • Total: ${list.length} colaboradores listados</text>

        <rect x="220" y="75" width="10" height="10" rx="2" fill="#2563EB" />
        <text x="235" y="84" font-size="10" font-weight="bold" fill="#475569">Diurna (100%)</text>
        
        <rect x="340" y="75" width="10" height="10" rx="2" fill="#C026D3" />
        <text x="355" y="84" font-size="10" font-weight="bold" fill="#475569">Nocturna (35%)</text>

        <rect x="470" y="75" width="10" height="10" rx="2" fill="#EA580C" />
        <text x="485" y="84" font-size="10" font-weight="bold" fill="#475569">Fest. Diurna (75%)</text>

        <rect x="610" y="75" width="10" height="10" rx="2" fill="#DC2626" />
        <text x="625" y="84" font-size="10" font-weight="bold" fill="#475569">Fest. Nocturna (110%)</text>

        <line x1="25" y1="96" x2="${width - 25}" y2="96" stroke="#E2E8F0" stroke-width="1" />

        ${rowsSvg}

        <line x1="25" y1="${height - 35}" x2="${width - 25}" y2="${height - 35}" stroke="#E2E8F0" stroke-width="1" />
        <text x="25" y="${height - 18}" font-size="10" fill="#94A3B8">${company} • ControlFace Analytics</text>
    </svg>`;

    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    const svgEl = doc.documentElement;

    const title = `Recargos por Colaborador - ${monthLabel}`;
    const subtitle = `Total ${list.length} colaboradores`;

    if (format === 'svg') {
        exportSvgAsVector(svgEl, `${filename}.svg`, title);
    } else {
        exportSvgAsPngHD(svgEl, `${filename}.png`, title, subtitle);
    }
}

/**
 * Genera un SVG y PNG vectorial para la Dona General de Composición de Jornada
 */
export function exportDonaComposicionChart({
    composicionDonaData,
    monthLabel = '',
    format = 'svg',
    filename = 'composicion_jornada'
}) {
    if (!composicionDonaData || !composicionDonaData.items || !composicionDonaData.items.length) {
        alert('No hay datos de composición para exportar.');
        return;
    }

    const width = 880;
    const height = 400;
    const size = 200;
    const strokeWidth = 28;
    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    const cx = 160;
    const cy = 220;

    let accumulatedPercent = 0;
    let circlesSvg = '';

    composicionDonaData.items.forEach(item => {
        if (item.horas === 0) return;
        const gap = composicionDonaData.activeCount > 1 ? 3.5 : 0;
        const arcLength = Math.max(2, ((item.porcentaje / 100) * circumference) - gap);
        const strokeDasharray = `${arcLength} ${circumference}`;
        const strokeDashoffset = -((accumulatedPercent / 100) * circumference + (gap / 2));
        accumulatedPercent += item.porcentaje;

        circlesSvg += `
            <circle
                cx="${cx}"
                cy="${cy}"
                r="${radius}"
                stroke="${item.color}"
                stroke-width="${strokeWidth}"
                stroke-dasharray="${strokeDasharray}"
                stroke-dashoffset="${strokeDashoffset}"
                fill="transparent"
                transform="rotate(-90 ${cx} ${cy})"
            />
        `;
    });

    let cardsSvg = '';
    const cardX = 330;
    const cardW = 520;
    const cardH = 68;
    const startY = 100;

    composicionDonaData.items.forEach((item, idx) => {
        const y = startY + (idx * 80);
        cardsSvg += `
            <g transform="translate(${cardX}, ${y})">
                <rect x="0" y="0" width="${cardW}" height="${cardH}" rx="14" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1" />
                <rect x="0" y="0" width="6" height="${cardH}" rx="3" fill="${item.color}" />
                <circle cx="28" cy="${cardH / 2}" r="12" fill="${item.color}" />
                <text x="50" y="28" font-size="13" font-weight="bold" fill="#0F172A">${item.label}</text>
                <rect x="230" y="14" width="48" height="20" rx="10" fill="${item.color}20" />
                <text x="254" y="28" text-anchor="middle" font-size="11" font-weight="bold" fill="${item.color}">${item.porcentaje}%</text>
                <text x="50" y="50" font-size="11" fill="#64748B">${item.sublabel}</text>
                <text x="${cardW - 20}" y="30" text-anchor="end" font-size="16" font-weight="900" fill="#0F172A">${item.horas} h</text>
                <text x="${cardW - 20}" y="48" text-anchor="end" font-size="10" font-weight="500" fill="#94A3B8">acumuladas</text>
            </g>
        `;
    });

    const company = import.meta.env.VITE_CLIENT_NAME || 'Control de Asistencia';

    const svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <style>
                text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
            </style>
        </defs>
        <rect width="${width}" height="${height}" fill="#F8FAFC" rx="16" stroke="#E2E8F0" stroke-width="1" />
        
        <text x="30" y="38" font-size="18" font-weight="900" fill="#0F172A">Composición General de la Jornada Laboral</text>
        <text x="30" y="60" font-size="12" fill="#64748B">Periodo: ${monthLabel || 'Activo'} • Proporción de tiempo en Clientes, Traslados y Almuerzos</text>
        <line x1="30" y1="78" x2="${width - 30}" y2="78" stroke="#E2E8F0" stroke-width="1" />

        <circle cx="${cx}" cy="${cy}" r="${radius}" stroke="#E2E8F0" stroke-width="${strokeWidth}" fill="transparent" />
        ${circlesSvg}

        <text x="${cx}" y="${cy - 16}" text-anchor="middle" font-size="10" font-weight="bold" fill="#94A3B8" letter-spacing="1">TOTAL JORNADA</text>
        <text x="${cx}" y="${cy + 12}" text-anchor="middle" font-size="22" font-weight="900" fill="#0F172A">${composicionDonaData.total} h</text>
        <text x="${cx}" y="${cy + 30}" text-anchor="middle" font-size="10" font-weight="bold" fill="#64748B">100% tiempo</text>

        ${cardsSvg}

        <line x1="30" y1="365" x2="${width - 30}" y2="365" stroke="#E2E8F0" stroke-width="1" />
        <text x="30" y="384" font-size="10" fill="#94A3B8">${company} • ControlFace Analytics</text>
    </svg>`;

    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    const svgEl = doc.documentElement;

    const title = `Composición de Jornada - ${monthLabel}`;
    const subtitle = `Total Jornada: ${composicionDonaData.total} h`;

    if (format === 'svg') {
        exportSvgAsVector(svgEl, `${filename}.svg`, title);
    } else {
        exportSvgAsPngHD(svgEl, `${filename}.png`, title, subtitle);
    }
}

/**
 * Genera un SVG y PNG vectorial para la Composición de Jornada por Colaborador
 */
export function exportComposicionEmpleadosChart({
    list = [],
    maxTotalHoras = 100,
    monthLabel = '',
    format = 'svg',
    filename = 'composicion_por_colaborador'
}) {
    if (!list || !list.length) {
        alert('No hay datos de colaboradores para exportar.');
        return;
    }

    const rowHeight = 44;
    const headerHeight = 110;
    const footerHeight = 45;
    const width = 880;
    const height = headerHeight + (list.length * rowHeight) + footerHeight;

    const barAreaX = 220;
    const barAreaWidth = 460;
    const safeMax = Math.max(maxTotalHoras, 10);

    let rowsSvg = '';
    list.forEach((emp, idx) => {
        const y = headerHeight + (idx * rowHeight);
        const total = emp.totalJornadaCalc || 0;

        const wServ = (emp.horasServicioCalc / safeMax) * barAreaWidth;
        const wTras = (emp.horasTrasladoCalc / safeMax) * barAreaWidth;
        const wAlm = (emp.horasAlmuerzoCalc / safeMax) * barAreaWidth;

        let curX = barAreaX;
        let segmentsSvg = '';

        if (wServ > 0) {
            segmentsSvg += `<rect x="${curX}" y="12" width="${wServ}" height="20" fill="#10B981" />`;
            if (wServ > 28) {
                segmentsSvg += `<text x="${curX + wServ / 2}" y="26" text-anchor="middle" font-size="10" font-weight="bold" fill="#FFFFFF">${emp.horasServicioCalc}h</text>`;
            }
            curX += wServ;
        }
        if (wTras > 0) {
            segmentsSvg += `<rect x="${curX}" y="12" width="${wTras}" height="20" fill="#6366F1" />`;
            if (wTras > 28) {
                segmentsSvg += `<text x="${curX + wTras / 2}" y="26" text-anchor="middle" font-size="10" font-weight="bold" fill="#FFFFFF">${emp.horasTrasladoCalc}h</text>`;
            }
            curX += wTras;
        }
        if (wAlm > 0) {
            segmentsSvg += `<rect x="${curX}" y="12" width="${wAlm}" height="20" fill="#F59E0B" />`;
            if (wAlm > 28) {
                segmentsSvg += `<text x="${curX + wAlm / 2}" y="26" text-anchor="middle" font-size="10" font-weight="bold" fill="#FFFFFF">${emp.horasAlmuerzoCalc}h</text>`;
            }
            curX += wAlm;
        }

        const totalBarW = Math.max(0, curX - barAreaX);

        rowsSvg += `
            <g transform="translate(0, ${y})">
                <rect x="0" y="0" width="${width}" height="${rowHeight}" fill="${idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC'}" />
                <text x="25" y="27" font-size="11" font-weight="bold" fill="#94A3B8">#${idx + 1}</text>
                <text x="55" y="27" font-size="12" font-weight="bold" fill="#0F172A">${emp.nombre}</text>
                
                <rect x="${barAreaX}" y="12" width="${barAreaWidth}" height="20" rx="6" fill="#F1F5F9" />
                
                <g clip-path="url(#bar-clip-comp-${idx})">
                    ${segmentsSvg}
                </g>
                <clipPath id="bar-clip-comp-${idx}">
                    <rect x="${barAreaX}" y="12" width="${totalBarW}" height="20" rx="6" />
                </clipPath>

                <text x="${width - 30}" y="26" text-anchor="end" font-size="13" font-weight="900" fill="#0F172A">${total} h</text>
            </g>
        `;
    });

    const company = import.meta.env.VITE_CLIENT_NAME || 'Control de Asistencia';

    const svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <style>
                text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
            </style>
        </defs>
        <rect width="${width}" height="${height}" fill="#FFFFFF" rx="16" stroke="#E2E8F0" stroke-width="1" />
        
        <text x="25" y="38" font-size="18" font-weight="900" fill="#0F172A">Composición de Jornada por Colaborador</text>
        <text x="25" y="60" font-size="12" fill="#64748B">Periodo: ${monthLabel || 'Activo'} • Total: ${list.length} colaboradores listados</text>

        <rect x="220" y="75" width="10" height="10" rx="2" fill="#10B981" />
        <text x="235" y="84" font-size="10" font-weight="bold" fill="#475569">Atención a Clientes</text>
        
        <rect x="370" y="75" width="10" height="10" rx="2" fill="#6366F1" />
        <text x="385" y="84" font-size="10" font-weight="bold" fill="#475569">Traslados en Ruta</text>

        <rect x="510" y="75" width="10" height="10" rx="2" fill="#F59E0B" />
        <text x="525" y="84" font-size="10" font-weight="bold" fill="#475569">Almuerzo / Descanso</text>

        <line x1="25" y1="96" x2="${width - 25}" y2="96" stroke="#E2E8F0" stroke-width="1" />

        ${rowsSvg}

        <line x1="25" y1="${height - 35}" x2="${width - 25}" y2="${height - 35}" stroke="#E2E8F0" stroke-width="1" />
        <text x="25" y="${height - 18}" font-size="10" fill="#94A3B8">${company} • ControlFace Analytics</text>
    </svg>`;

    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    const svgEl = doc.documentElement;

    const title = `Composición de Jornada por Colaborador - ${monthLabel}`;
    const subtitle = `Total ${list.length} colaboradores`;

    if (format === 'svg') {
        exportSvgAsVector(svgEl, `${filename}.svg`, title);
    } else {
        exportSvgAsPngHD(svgEl, `${filename}.png`, title, subtitle);
    }
}

/**
 * Genera un SVG y PNG vectorial para la Eficiencia de Rutas
 */
export function exportRutasChart({
    list = [],
    monthLabel = '',
    format = 'svg',
    filename = 'eficiencia_rutas'
}) {
    if (!list || !list.length) {
        alert('No hay datos de rutas para exportar.');
        return;
    }

    const rowHeight = 44;
    const headerHeight = 90;
    const footerHeight = 45;
    const width = 880;
    const height = headerHeight + (list.length * rowHeight) + footerHeight;

    let rowsSvg = '';
    list.forEach((emp, idx) => {
        const y = headerHeight + (idx * rowHeight);

        rowsSvg += `
            <g transform="translate(0, ${y})">
                <rect x="0" y="0" width="${width}" height="${rowHeight}" fill="${idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC'}" />
                <text x="25" y="27" font-size="11" font-weight="bold" fill="#94A3B8">#${idx + 1}</text>
                <text x="55" y="27" font-size="12" font-weight="bold" fill="#0F172A">${emp.nombre}</text>
                <text x="320" y="27" text-anchor="middle" font-size="12" font-weight="bold" fill="#059669">${emp.totalVisitas || 0} visitas</text>
                <text x="480" y="27" text-anchor="middle" font-size="12" font-weight="bold" fill="#2563EB">${emp.horasServicio || 0} h en clientes</text>
                <text x="640" y="27" text-anchor="middle" font-size="12" font-weight="bold" fill="#6366F1">${emp.horasTraslado || 0} h en ruta</text>
                <text x="${width - 30}" y="27" text-anchor="end" font-size="11" fill="#64748B">${emp.textoViajePromedio || ''}</text>
            </g>
        `;
    });

    const company = import.meta.env.VITE_CLIENT_NAME || 'Control de Asistencia';

    const svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
            <style>
                text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
            </style>
        </defs>
        <rect width="${width}" height="${height}" fill="#FFFFFF" rx="16" stroke="#E2E8F0" stroke-width="1" />
        
        <text x="25" y="38" font-size="18" font-weight="900" fill="#0F172A">Eficiencia Operativa en Rutas y Clientes</text>
        <text x="25" y="60" font-size="12" fill="#64748B">Periodo: ${monthLabel || 'Activo'} • ${list.length} colaboradores con visitas en campo</text>

        <line x1="25" y1="76" x2="${width - 25}" y2="76" stroke="#E2E8F0" stroke-width="1" />

        ${rowsSvg}

        <line x1="25" y1="${height - 35}" x2="${width - 25}" y2="${height - 35}" stroke="#E2E8F0" stroke-width="1" />
        <text x="25" y="${height - 18}" font-size="10" fill="#94A3B8">${company} • ControlFace Analytics</text>
    </svg>`;

    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    const svgEl = doc.documentElement;

    const title = `Eficiencia en Rutas - ${monthLabel}`;
    const subtitle = `${list.length} colaboradores con actividad en ruta`;

    if (format === 'svg') {
        exportSvgAsVector(svgEl, `${filename}.svg`, title);
    } else {
        exportSvgAsPngHD(svgEl, `${filename}.png`, title, subtitle);
    }
}

