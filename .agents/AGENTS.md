# Contexto y Reglas del Proyecto: ControlFace (Control de Entrada / Seguridad)

## 📌 Visión General
**ControlFace** es una aplicación web progresiva (PWA Multitenant) para el control de asistencia de personal, registro de novedades y seguimiento de visitas a clientes en ruta.

- **Stack Tecnológico**: React 19, Vite, Firebase (Firestore, Storage, Auth), TailwindCSS, `@vladmandic/face-api` (TensorFlow.js) para reconocimiento facial offline/online, PWA con Workbox.
- **Zona Horaria del Sistema**: **`America/Bogota` (UTC-5)** obligatoria para todos los cálculos, estampados de marca de agua y registros.

---

## 🏗️ Estructura Principal del Proyecto

```
src/
├── pages/
│   ├── Dashboard.jsx        # Pantalla principal de marcación (Entrada, Salida, Novedades).
│   ├── RutaDashboard.jsx    # Pantalla de visitas a clientes / marcado en ruta.
│   ├── Configuracion.jsx    # Configuración de empresa, parámetros de seguridad y etiquetas.
│   ├── Informes.jsx         # Reportes detallados y consolidados con exportación Excel.
│   ├── Datos.jsx            # Gestión de empleados, fotos y descriptores faciales.
│   └── Login.jsx / Register # Autenticación y registro de nuevos usuarios.
├── utils/
│   ├── cameraManager.js     # Gestor centralizado de cámaras (Selfie, Trasera, Variable).
│   ├── watermark.js        # Estampado visual de fecha, hora, GPS y dirección en fotos.
│   ├── timezone.js         # Módulo centralizado de fecha/hora formateado a America/Bogota.
│   └── timeCalculator.js   # Algoritmo de cálculo de horas laboradas, recargos y almuerzos.
└── services/
    ├── attendanceService.js # Operaciones Firestore para registros de asistencia.
    ├── storageService.js    # Compresión de imágenes y subida a Firebase Storage.
    ├── offlineStorage.js    # Cola offline IndexedDB/localStorage para sin conexión.
    └── licenseService.js    # Verificación de licencias de uso.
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

### 4. Gestor de Cámara (`cameraManager.js`)
- **Selfie**: Usa `acquireSelfieCamera` priorizando `{ facingMode: 'user' }` para compatibilidad máxima con iOS WebKit y Android.
- **Liberación de Hardware**: `releaseCamera` desconecta el elemento `<video>` y detiene todos los `MediaStreamTracks`.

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
