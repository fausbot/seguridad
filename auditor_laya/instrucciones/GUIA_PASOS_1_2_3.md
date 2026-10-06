# 📄 Guía Paso a Paso: Capítulos 1 al 3 de Laya (Oracle Cloud Always Free)

## 📌 Capítulo 1: Aprovisionamiento de la 2da VM en Oracle Cloud (OCI Always Free)

### 1.1 Especificaciones de la VM
- **Proveedor:** Oracle Cloud Infrastructure (OCI).
- **Tipo de Instancia:** `VM.Standard.A1.Flex` (ARM Ampere A1).
- **Recursos Gratuitos (Always Free):** 2 vCPUs, 12 GB de RAM, 50 GB de disco NVMe.
- **Sistema Operativo:** Ubuntu 22.04 LTS o 24.04 LTS (aarch64).
- **Costo:** $0.00 USD/mes vitalicio.

### 1.2 Reglas de Seguridad de Red (VCN Security List)
1. **Inbound Rules (Entrada):**
   - Permitir ÚNICAMENTE el puerto `22` (SSH) restringido a la IP del administrador o rango seguro.
   - **CERO puertos web expuestos** (no abrir puerto 80, 443, 8080, ni ningún otro).
2. **Outbound Rules (Salida):**
   - Permitir HTTPS (puerto 443) hacia `firestore.googleapis.com` y `firebasestorage.googleapis.com`.

---

## 📌 Capítulo 2: Configuración del Doble Prefijo y Purga en Firebase Storage

### 2.1 Archivo de Ciclo de Vida (`auditor_laya/config/lifecycle.json`)
```json
{
  "rule": [
    {
      "action": { "type": "Delete" },
      "condition": {
        "age": 15,
        "matchesPrefix": ["fotos/temp/"]
      }
    }
  ]
}
```

### 2.2 Comando para aplicar la regla en Google Cloud Storage:
```bash
gcloud storage buckets update gs://<TU-BUCKET-ID>.appspot.com --lifecycle-file=auditor_laya/config/lifecycle.json
```

---

## 📌 Capítulo 3: Estructura del Motor Auditor en Python (`auditor_laya/`)

La carpeta `auditor_laya/` en la VM contiene los siguientes módulos desarrollados:

1. `sandbox_decoder.py`: Decodificación en memoria RAM con validación de magic bytes (JPEG/PNG) y límite de resolución a 2048px.
2. `vision_liveness.py`: Análisis de textura y espectro de frecuencias FFT para detección de reaparición de pantalla (efecto Moiré).
3. `biometric_verifier.py`: Comparación euclidiana/coseno 1:1 contra la plantilla biométrica del empleado.
4. `laya_engine.py`: Motor de decisión que correlaciona Liveness + Biometría + Coordenadas en ~33 ms.
5. `dispatcher_daemon.py`: Proceso coordinador con pool de hilos y barredor de leases vencidos cada 30 segundos.
6. `config/laya.service`: Demonio `systemd` para mantener el servicio activo 24/7 en Ubuntu.

---

## 🚀 Instalación de Dependencias en la VM Ubuntu:
```bash
sudo apt update && sudo apt install -y python3-pip python3-pil python3-opencv
pip3 install numpy pillow opencv-python-headless firebase-admin
```
