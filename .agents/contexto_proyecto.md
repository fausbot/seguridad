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
Ubicado en el subdirectorio [/turnos](file:///c:/Users/fausb/Downloads/Seguridad/turnos), es una aplicación independiente basada en HTML/JS vanilla dedicada a la planificación de cuadrantes y liquidación de personal de seguridad privada.

### Componentes y Lógica de Archivos:
* **[index.html](file:///c:/Users/fausb/Downloads/Seguridad/turnos/index.html):** Interfaz interactiva de la malla con vistas de cuadrante, directorio y liquidaciones.
* **[style.css](file:///c:/Users/fausb/Downloads/Seguridad/turnos/style.css):** Hoja de estilos del roster dinámico.
* **[js/app.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/app.js):** Orquestador principal que maneja los eventos de UI y la coordinación de datos en el cliente.
* **[js/data.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/data.js):** Catálogo de tipos de turnos (`D` Día, `N` Noche, `X` Descanso, `D-REL`/`N-REL` Reemplazos), esquemas de rotación (`2D-2N-2X`, `4D-4N-2X`, etc.) y novedades (`INC` Incapacidad, `VAC` Vacaciones, etc.).
* **[js/firebase-store.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/firebase-store.js):** Módulo de sincronización en tiempo real con la base de datos Firestore bajo el documento `malla_turnos/actual`.
* **[js/holidays.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/holidays.js):** Base de datos local de días festivos oficiales en Colombia para calcular recargos específicos.
* **[js/payroll.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/payroll.js):** Motor de cálculo de nómina y recargos colombianos a partir de la malla asignada.
* **[js/scheduler.js](file:///c:/Users/fausb/Downloads/Seguridad/turnos/js/scheduler.js):** Algoritmo que asiste en el intercambio y traslado de turnos para relievistas y comodines.

### Reglas Clave de Turnos y Conflictos
* **Comodines (Relievistas):** NO se deben auto-asignar nunca a sedes con faltantes. La asignación es estrictamente manual.
* **Control de Posiciones (Offsets):** El usuario asigna la posición en el ciclo desde la UI. Si Firestore genera datos solapados (varios fijos en misma posición), `fixDuplicateOffsets()` lo auto-repara.

