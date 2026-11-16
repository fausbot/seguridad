# Contexto y Reglas del Proyecto: ControlFace (Control de Entrada / Seguridad)

## 📌 Visión General
**ControlFace** es una aplicación web progresiva (PWA Multitenant) para el control de asistencia de personal, registro de novedades, seguimiento de visitas a clientes en ruta y programación avanzada de mallas de turnos de vigilancia (`/turnos/`).

- **Stack Tecnológico**: React 19, Vite, Firebase (Firestore, Storage, Auth, Hosting), TailwindCSS, `@vladmandic/face-api` (TensorFlow.js) para reconocimiento facial offline/online, PWA con Workbox, SheetJS (XLSX).
- **Zona Horaria del Sistema**: **`America/Bogota` (UTC-5)** obligatoria para todos los cálculos, estampados de marca de agua y registros.
- **Proyecto Firebase Oficial**: **`seguridad-original`** ([https://seguridad-original.web.app](https://seguridad-original.web.app)).

---

## 🏗️ Estructura Principal del Proyecto

```
Seguridad/
├── src/                     # Núcleo de la PWA React (Marcación y Administración)
│   ├── pages/
│   │   ├── Dashboard.jsx        # Pantalla principal de marcación (Entrada, Salida, Novedades).
│   │   ├── RutaDashboard.jsx    # Pantalla de visitas a clientes / marcado en ruta.
│   │   ├── Configuracion.jsx    # Configuración de empresa, parámetros de seguridad y etiquetas.
│   │   ├── Informes.jsx         # Reportes detallados y consolidados con exportación Excel.
│   │   ├── Datos.jsx            # Gestión de empleados, fotos y descriptores faciales.
│   │   └── Login.jsx / Register # Autenticación y registro de nuevos usuarios.
│   ├── utils/
│   │   ├── cameraManager.js     # Gestor centralizado de cámaras (Selfie, Trasera, Variable).
│   │   ├── watermark.js        # Estampado visual de fecha, hora, GPS y dirección en fotos.
│   │   ├── timezone.js         # Módulo centralizado de fecha/hora formateado a America/Bogota.
│   │   └── timeCalculator.js   # Algoritmo de cálculo de horas laboradas, recargos y almuerzos.
│   └── services/
│       ├── attendanceService.js # Operaciones Firestore para registros de asistencia.
│       ├── storageService.js    # Compresión de imágenes y subida a Firebase Storage.
│       ├── offlineStorage.js    # Cola offline IndexedDB/localStorage para sin conexión.
│       └── licenseService.js    # Verificación de licencias de uso.
│
├── turnos/                  # Módulo de Programación y Malla de Turnos de Vigilancia
│   ├── index.html           # Cuadrícula mensual, filtros por sede, modales y leyendas.
│   ├── style.css            # Tema dark glassmorphic, tarjetas y estados de celdas.
│   └── js/
│       ├── app.js           # Inicialización, listeners de eventos e integración general.
│       ├── gridRenderer.js  # Renderizado de la malla interactiva, vacantes y totales.
│       ├── modalHandlers.js # Modales (crear/editar vigilante, traslados, buscador inteligente).
│       ├── reliefEngine.js  # Motor de asignación de comodines, anclajes y descansos.
│       ├── scheduler.js     # Generador de patrones rotativos (2D-2N-2X, 4D-4N-2X, etc.).
│       ├── stateManager.js  # Estado reactivo, persistencia en Firestore y LocalStorage.
│       ├── payroll.js       # Liquidación legal colombiana (Ley 2101 / Ley 1846).
│       ├── exportManager.js # Exportación a Excel enriquecida con horas y descansos.
│       └── holidays.js      # Festivos oficiales de Colombia y validación de domingos.
│
└── public/turnos/           # Réplica estática servida por Vite (DEBE SINCRONIZARSE CON turnos/)
```

---

## ⚡ Patrones Arquitectónicos y Optimizaciones Clave

### 1. Manejo de Geolocalización (GPS Warm-Up)
- **Problema en iOS**: El chip GPS en iPhones sufre de "cold start" (15-45s) en el primer intento si no se pre-calienta.
- **Solución implementada**: `Dashboard.jsx` y `RutaDashboard.jsx` inician `navigator.geolocation.watchPosition` inmediatamente al montar el componente (`useEffect`), guardando las coordenadas en `latestGpsRef.current`. Al presionar "Registrar Entrada", la posición está lista en **0 ms**.

### 2. Reconocimiento Facial (GPU / WebGL Warm-Up)
- **Carga de Modelos**: Se cargan desde `/models/` (`tinyFaceDetector`, `faceLandmark68Net`, `faceRecognitionNet`).
- **WebGL Warm-Up**: Al llamar `setModelsLoaded(true)`, se ejecuta una micro-inferencia silenciosa sobre un canvas de 112x112 px para obligar a iOS Safari / Chrome a precompilar los shaders GLSL en la GPU antes del uso del operario.

### 3. Control de Tiempo y Hora del Servidor (`timezone.js` / `watermark.js`)
- `fetchServerDate()` realiza peticiones paralelas ultrarrápidas (1.5s timeout) a servidores NTP externos (`worldtimeapi`, `timeapi`). Si fallan o hay red móvil lenta, cae a la hora del dispositivo usando el formateador estricto `America/Bogota`.
- Nunca usar `new Date().toISOString()` sin convertir o formatear explícitamente a `America/Bogota`.

### 4. Malla de Turnos y Gestión de Comodines
- **Sincronización Dual Obligatoria**: Todo cambio realizado en `turnos/` debe copiarse a `public/turnos/` antes de compilar con Vite (`npm run build`).
- **Buscador Inteligente de Vigilantes**: Normalización sin tildes (`normalizeSearchText`), búsqueda por tokens de nombre, cédula, comodines (`comodin`, `relievista`, `pool`) o vigilante fijo (`fijo`, sede), navegación por teclado (Enter, Flechas, Esc) y carga en vivo.
- **Comodines Ocupados en Otra Sede**: Celdas bloqueadas con diseño minimalista `🔒 OCUP`, tooltip informativo simplificado (`🔒 [Nombre] • Asignado en: [Sede]`) y etiqueta en la leyenda.
- **Columnas de Totales Compactas**: Encabezados en dos líneas (`Total Horas` y `Total Descansos`) con valores numéricos limpios tanto en la cuadrícula web como en el archivo Excel generado.

## 📋 Bitácora de Estado Actual del Proyecto (Punto Exacto de la Causa)

### ✅ Últimas Funcionalidades Implementadas y Desplegadas:
1. **Buscador Inteligente de Vigilantes en Modal y Directorio**:
   - Algoritmo de normalización sin tildes (`normalizeSearchText` / `isGuardMatchSearch`).
   - Soporte para búsqueda por nombre completo, apellidos, cédula (completa o parcial), sede asignada, vigilante fijo (`fijo`), y comodines (`comodin`, `comodín`, `relievista`, `pool`, `rotativo`).
   - Despliegue de tarjetas interactivas de resultados con insignias `🛡️ COMODÍN` y `🏢 FIJO`.
   - Navegación ágil por teclado (<kbd>Enter</kbd> para seleccionar, <kbd>↓</kbd> / <kbd>↑</kbd> para navegar, <kbd>Esc</kbd> y botón `✖` para limpiar).
   - Sincronización automática de datos en el formulario de edición (`loadGuardIntoForm`).

2. **Indicador Visual de Comodines Ocupados en Otra Sede**:
   - Si un comodín está cubriendo un turno en otra sede fuera del filtro activo, la celda se bloquea mostrando:
     - Símbolo de candado `🔒`
     - Microetiqueta en negrita `OCUP` (color ámbar con iluminación al hover).
   - Tooltip simplificado: `🔒 [Nombre Vigilante] (Comodín) • Asignado en: [Sede Destino]`.
   - Insignia `🔒 OCUP Ocupado en Otra Sede` añadida en la barra de leyenda superior.

3. **Métricas de Horas y Descansos (Cuadrícula Web y Excel)**:
   - Encabezados compactos en dos líneas: `Total Horas` y `Total Descansos`.
   - Visualización de descansos como valor numérico limpio en verde (ej. `8`, `10`).
   - Exportación a Excel (`exportToExcel`) con columnas enriquecidas: `Cédula`, `Nombre`, `Tipo`, `Sede`, `Puesto`, `Esquema`, fechas con día de la semana (`01/08 (Sáb)`), `Total Horas` y `Total Descansos`.

4. **Sincronización Dual y Despliegue**:
   - `turnos/` y `public/turnos/` sincronizados al 100%.
   - Proyecto compilado con Vite (`npm run build`) y desplegado en Firebase Hosting (`seguridad-original` -> [https://seguridad-original.web.app/turnos/](https://seguridad-original.web.app/turnos/)).
   - Permisos de terminal configurados en `Always Proceed` para automatización sin interrupciones.

---

## 🛡️ Reglas y Convenciones del Desarrollo
1. **Ámbito Estricto de Proyecto y Directorio (REGLA MANDATORIA)**:
   - **Directorio Único**: Solo se opera, lee y modifica código dentro del workspace actual (`c:\Users\fausb\Downloads\Seguridad`). Ningún otro directorio externo o proyecto debe ser tocado.
   - **Proyecto de Firebase Exclusivo**: El único proyecto de Firebase vinculado y autorizado para compilar y desplegar es **`seguridad-original`** (`https://seguridad-original.web.app`). No se debe desplegar ni conmutar a ningún otro proyecto de Firebase (`attendance-pwa-dev`, etc.).
2. **Commits Automáticos por Instrucción (REGLA MANDATORIA)**:
   - Realizar siempre un commit de Git al finalizar con éxito los cambios de cada instrucción/tarea solicitada por el usuario.
   - El mensaje del commit debe ser descriptivo y redactado en **español**.
3. **Preservar la Resiliencia Offline**: Todas las vistas deben funcionar sin conexión a internet utilizando almacenamiento en `localStorage` e `IndexedDB`.
4. **Cero Bloqueos en el Hilo Principal**: Ninguna consulta de red externa (NTP, Nominatim, Firestore) debe bloquear la captura de la foto ni la previsualización del usuario.
5. **Validaciones de Seguridad GPS / Fake GPS**: La app audita anomalías como la manipulación de reloj del dispositivo (`ERR-08`), discrepancias de precisión o altitud, guardándolas como metadatos para auditoría del administrador.
6. **Flujo Estándar de Construcción y Despliegue**:
   - `npm run build`
   - `firebase deploy --only hosting --project seguridad-original`
7. **Control de Calidad y ESLint Obligatorio**: Antes de dar por finalizada cualquier tarea de código, el asistente DEBE ejecutar siempre **ESLint** sobre los archivos modificados o nuevos (`npx eslint <archivos>`) además de `npm run build`, verificando cero errores de sintaxis, `no-undef`, `no-unused-vars` ni advertencias críticas de React Hooks introducidas por el cambio.
8. **Aislamiento Estricto de la Base de Datos de `/turnos/` (REGLA MANDATORIA)**:
   - El módulo `/turnos/` debe continuar utilizando exclusivamente su propia base de datos independiente de pruebas (`ROSTER_DOC_REF` en `malla_turnos/estado_actual`, `INITIAL_GUARDS`, `INITIAL_CONTRACTS` y `localStorage` propio).
   - **PROHIBIDO** enlazar, modificar o alterar el módulo de registro de personal principal (`Datos.jsx`, `employeeService.js`, etc.) ni mezclar las bases de datos de vigilantes hasta que el usuario dé la orden explícita cuando el modelo de `/turnos/` esté 100% validado y terminado.



