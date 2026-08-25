# Contexto Técnico y Operativo Completo: ControlFace

Este documento sirve como memoria técnica persistente para el agente. Describe la arquitectura, lógica de negocio, bases de datos y flujos específicos de ControlFace (Versión 1.7.175).

---

## 🌐 1. Arquitectura General y Multitenancy
ControlFace es un software SaaS PWA Multitenant.
* **Múltiples Clientes (Tenants):** Los datos de configuración de cada empresa se definen dinámicamente. El archivo `projects.json` mapea dominios y IDs de clientes, aunque la configuración de campos dinámicos se extrae de la base de datos Firestore.
* **Control de Licencias (Buffer-Flex):**
  * La cuota de empleados permitida se define mediante tokens de licencia cifrados en AES-256 (CryptoJS) instalados a través de `deploy-manager`.
  * **Buffer-Flex:** Implementa un margen de cortesía (porcentaje extra sobre el límite contratado) antes de bloquear la creación de nuevos usuarios. Alertas visuales dinámicas (Verde, Naranja, Rojo) se muestran en la UI de administración según el consumo del cupo.

---

## 💾 2. Estructura de Datos en Cloud Firestore

### Colección: `employees`
Perfiles de usuarios autorizados.
* `email` (String, ID único/Filtro): Identificador del empleado.
* `nombres` (String) y `apellidos` (String).
* `descriptorFacial` (Array de 128 valores numéricos): Hash biométrico generado por `face-api.js`.
* Campos dinámicos definidos por el cliente (EPS, ARL, tallas, teléfono, etc.).

### Colección: `attendance`
Registros históricos de asistencia.
* `usuario` (String): Email del empleado.
* `tipo` (String): `"Entrada"`, `"Salida"`, o marcajes del modo visitas (`"Llegada a Cliente"`, `"Salida del Cliente"`).
* `fecha` (String): Formato `DD/MM/YYYY` (forzado a Timezone `America/Bogota`).
* `hora` (String): Formato `HH:MM:SS`.
* `coords` (Map): `{ lat: Number, lng: Number }`.
* `isSuspiciousGPS` (Boolean): Marcado como `true` si falla alguna prueba de geolocalización.
* `gpsAnomalies` (Array): Lista de errores encontrados (`ERR-01`, `ERR-02`, `ERR-04`).
* `fotoUrl` (String): Enlace de la evidencia fotográfica con marca de agua en Firebase Storage.

### Colección: `incidents`
Reportes de novedades.
* `usuario` (String), `fecha` (String), `hora` (String), `descripcion` (String), `fotoUrl` (String).

### Colección: `settings`
* Documento `employeeFields`: Controla qué campos dinámicos están activos para el formulario de registro de empleados.
* Parámetros globales: Umbral biométrico (default `0.63`), estado de la prueba de vida (On/Off), detección de pantalla activa/desactiva.

---

## 🔒 3. Lógica de Seguridad y Anti-Fraude

### A. Biometría IA (`face-api.js` / `@vladmandic/face-api`)
* **Registro:** Captura del rostro del empleado y almacenamiento del descriptor de 128 flotantes.
* **Validación de Vida Activa (Liveness):**
  * Desafío de rotación de cabeza: El usuario debe mirar al frente, girar a la izquierda (validando el ángulo Yaw de rotación facial) y volver al frente para completar el marcaje.
* **Validación de Vida Pasiva:**
  * **Frecuencias Moiré:** Análisis espectral para evitar fotos tomadas desde monitores o celulares.
  * **Reflejos y Marcos:** Análisis de bordes y anomalías lumínicas sintéticas para evitar spoofing físico. Genera error `ERR-07` si detecta marcos de pantallas.

### B. Auditoría GPS Avanzada
Evita el uso de aplicaciones de simulación de ubicación (Fake GPS).
* **ERR-01 (Altitud):** Compara la altitud reportada por el hardware del GPS del celular con la topografía local.
* **ERR-02 (Precisión Sospechosa):** Rechaza registros donde el reporte de precisión GPS sea exageradamente exacto o estático (patrón común de emuladores).
* **ERR-04 (Discrepancia Topográfica):** Realiza un llamado cruzado con la API de Open-Meteo para comprobar elevación topográfica real en la coordenada dada.

---

## ⏰ 4. Lógica de Negocio y Reportes

### Algoritmo de Cálculo de Horas (Cálculo Laboral Colombiano)
Implementado en `Informes.jsx`.
* **Clasificación de Horas:**
  * Horas Ordinarias Diurnas (6:00 AM - 9:00 PM).
  * Recargo Nocturno (9:00 PM - 6:00 AM).
  * Horas Extra Diurnas/Nocturnas.
  * Dominicales y Festivos (con sus respectivos recargos).
* **Descuento de Almuerzo:** Descuenta automáticamente un tiempo configurable de almuerzo si el turno laborado supera estrictamente las 8 horas.
* **Redondeo e Integridad:** Los tiempos de entrada y salida se emparejan cronológicamente por cada empleado. Se unificaron los cálculos de fracciones de minuto para evitar discrepancias entre los reportes detallados y el tiempo efectivo neto.

### PWA & Resiliencia Offline
* **IndexedDB Store:** Guarda de manera local los registros si falla la red (con la foto en formato Blob para optimizar peso).
* **Proceso de Sincronización:** Al detectar red (`window.addEventListener('online')` o mediante Service Worker Sync):
  1. Obtiene la dirección (reverse geocoding) usando las coordenadas guardadas.
  2. Sube la imagen a Firebase Storage.
  3. Escribe el registro en Cloud Firestore.
  4. Remueve el registro local.

### 📅 Módulo de Turnos y Configuración de Jornada (dailyWorkdayConfig)
* **Configuración Semanal Dinámica:** En `Configuracion.jsx`, se definen las horas y minutos obligatorios a laborar por cada día de la semana (`calc_dailyWorkdayConfig`).
* **Cálculo con Descuento de Almuerzo:** La lógica de cálculo (`timeCalculator.js`) descuenta el tiempo de almuerzo (`calc_lunchMins`) si la jornada total alcanza o supera el umbral configurado. Admite tres modos de almuerzo (`calc_lunchMode`):
  * **General / Automático:** Se deduce si el tiempo laborado supera el umbral diario configurado para ese día de la semana (por ejemplo, 8 horas + duración del almuerzo).
  * **Empresa:** El administrador decide manualmente la aplicación del descuento en el visor de asistencia.
  * **Individual:** El empleado registra si tomó o no almuerzo desde su interfaz de marcación.
* **Redondeo Inteligente:** Se aplican reglas de redondeo de entrada/salida opcionales (`calc_roundingMins`) sobre la marca de tiempo antes de procesar las horas.
* **División Automática en Medianoche:** Para turnos de varios días o nocturnos que cruzan la medianoche, el sistema divide automáticamente los segmentos para imputarlos al día correspondiente según la legislación colombiana (festivos/dominicales).

---

## 🛠️ 5. Flujos Clave en Páginas y Código

* **[Dashboard.jsx](file:///c:/Users/fausb/Downloads/Seguridad/src/pages/Dashboard.jsx):**
  * Controla los flujos de marcaje y llamadas a la cámara frontal.
  * Ejecuta la detección en bucle usando `faceapi.detectSingleFace().withFaceLandmarks().withFaceDescriptor()`.
  * Dibuja marcas de agua inmutables en tiempo real sobre el canvas que luego se exporta a JPEG/Storage (Incrustando Email, Hora Servidor, Coordenadas y Dirección).
* **[Informes.jsx](file:///c:/Users/fausb/Downloads/Seguridad/src/pages/Informes.jsx):**
  * Lee la colección `attendance`.
  * Filtra por usuario y rangos de fecha.
  * Utiliza la librería `xlsx-js-style` para generar reportes en formato Excel con hojas de estilos, cálculos estructurados y resúmenes de horas listos para liquidación de nómina.
* **[Configuracion.jsx](file:///c:/Users/fausb/Downloads/Seguridad/src/pages/Configuracion.jsx):**
  * Mapea y guarda la configuración de campos dinámicos en `settings/employeeFields`.
  * Permite cambiar las políticas de retención y auto-depuración de Storage (3, 30, 90, 540 días) para evitar costos excesivos en Firebase.
* **[functions/index.js](file:///c:/Users/fausb/Downloads/Seguridad/functions/index.js):**
  * Contiene funciones seguras de administración (ej: verificación de contraseñas con hashes en `bcrypt` y validación previa de creación de usuarios bajo cuota de licenciamiento).

---

## 🛡️ 6. Módulo Especializado: ControlVigilantes Pro (Malla de Turnos)
Ubicado en el subdirectorio [/turnos](file:///c:/Users/fausb/Downloads/Seguridad/turnos) (con réplica estática en [/public/turnos](file:///c:/Users/fausb/Downloads/Seguridad/public/turnos)), es una aplicación avanzada dedicada a la planificación de cuadrantes, gestión de comodines y liquidación legal de personal de seguridad privada (Ley 2101 / Ley 1846).

### Componentes y Lógica de Archivos:
* **[index.html](file:///c:/Users/fausb/Downloads/Seguridad/turnos/index.html):** Interfaz interactiva de la malla con vistas de cuadrante mensual, directorio general y panel de liquidación.
* **[style.css](file:///c:/Users/fausb/Downloads/Seguridad/turnos/style.css):** Hoja de estilos glassmorphic oscura, estados de celdas, tarjetas interactivas de búsqueda y badges.
* **[js/app.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/app.js):** Orquestador principal de eventos, navegación por teclado y formularios de administración.
* **[js/gridRenderer.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/gridRenderer.js):** Renderizador reactivo de la cuadrícula, cálculo de vacantes, indicadores `🔒 OCUP` y columnas compactas de `Total Horas` y `Total Descansos`.
* **[js/modalHandlers.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/modalHandlers.js):** Gestión de modales, buscador multicriterio de vigilantes (`isGuardMatchSearch`, `normalizeSearchText`), y traslado/intercambio de turnos.
* **[js/reliefEngine.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/reliefEngine.js):** Motor de asignación de comodines, anclajes fijos, desplazamientos y validación de descansos obligatorios (48h post-noche).
* **[js/scheduler.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/scheduler.js):** Generador de secuencias rotativas (`2D-2N-2X`, `4D-4N-2X`, `SOLO_DIA`, `SOLO_NOCHE`).
* **[js/stateManager.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/stateManager.js):** Almacén de estado reactivo, persistencia en Firestore (`malla_turnos/actual`) y LocalStorage para trabajo offline.
* **[js/payroll.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/payroll.js):** Motor de cálculo laboral de recargos nocturnos (35%), horas extras y dominicales/festivos diurnos (175%) y nocturnos (210%).
* **[js/exportManager.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/exportManager.js):** Generador de reportes Excel (.xlsx) estructurados con horas, descansos, esquemas y fechas con día de la semana.
* **[js/data.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/data.js):** Catálogo de esquemas de rotación, novedades (`INC`, `VAC`, `PRM`, `SNC`, `CAL`) y tipos de turno.
* **[js/holidays.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/holidays.js):** Calendario oficial de festivos en Colombia con cálculo de Ley Emiliani.

### Reglas Clave y Estado de Implementación:
1. **Buscador Inteligente de Vigilantes**:
   - Algoritmo de normalización sin tildes (`normalizeSearchText`).
   - Búsqueda por nombre completo, apellidos, cédula (completa o parcial), sede asignada, vigilante fijo (`fijo`), y comodines (`comodin`, `comodín`, `relievista`, `pool`, `rotativo`).
   - Navegación ágil por teclado (<kbd>Enter</kbd> para seleccionar, <kbd>↓</kbd> / <kbd>↑</kbd> para navegar, <kbd>Esc</kbd> y botón `✖` para limpiar).
2. **Comodines Ocupados en Otra Sede**:
   - Celdas bloqueadas con diseño minimalista `🔒 OCUP` (color ámbar con hover iluminado).
   - Tooltip descriptivo simplificado: `🔒 [Nombre Vigilante] (Comodín) • Asignado en: [Sede Destino]`.
   - Insignia `🔒 OCUP Ocupado en Otra Sede` en la barra de convenciones superior.
3. **Métricas de Horas y Descansos (Cuadrícula Web y Excel)**:
   - Encabezados compactos en dos líneas: `Total Horas` y `Total Descansos`.
   - Visualización de descansos como valor numérico limpio en verde (ej. `8`, `10`).
   - Exportación a Excel con columnas enriquecidas y archivo con nombre dinámico `Malla_Turnos_[Mes]_[Año].xlsx`.
4. **Sincronización Dual Obligatoria**:
   - Cualquier cambio en `turnos/` debe replicarse en `public/turnos/` antes de compilar con Vite (`npm run build`).
5. **Despliegue y Hosting Oficial**:
   - Proyecto exclusivo: **`seguridad-original`** ([https://seguridad-original.web.app/turnos/](https://seguridad-original.web.app/turnos/)).


