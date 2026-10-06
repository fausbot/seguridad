import os
import sys
import json
import time
from datetime import datetime

# Forzar salida UTF-8 en Windows
if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(BASE_DIR, "config", "sombra_config.json")
LOG_PATH = os.path.join(BASE_DIR, "logs", "calibracion_sombra.json")

try:
    from sandbox_decoder import safe_decode_image
    from laya_engine import evaluate_attendance_audit
except ImportError:
    from auditor_laya.sandbox_decoder import safe_decode_image
    from auditor_laya.laya_engine import evaluate_attendance_audit

def load_sombra_config():
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        return json.load(f)

def append_calibration_log(entry: dict):
    """Guarda telemetría de calibración en el log local."""
    logs = []
    if os.path.exists(LOG_PATH):
        try:
            with open(LOG_PATH, "r", encoding="utf-8") as f:
                logs = json.load(f)
        except Exception:
            logs = []
    
    logs.append(entry)
    with open(LOG_PATH, "w", encoding="utf-8") as f:
        json.dump(logs, f, indent=2, ensure_ascii=False)

def audit_record_shadow(raw_image_bytes: bytes, record_id: str, tenant_id: str, photo_descriptor=None, registered_descriptor=None, gps_data=None) -> dict:
    """
    Audita una marcación en Modo Sombra (silencioso, sin emitir alertas ni alterar UI).
    """
    start_time = time.time()
    
    # 1. Decodificación segura en Sandbox
    pil_img = safe_decode_image(raw_image_bytes)
    
    # 2. Evaluación Laya
    audit_res = evaluate_attendance_audit(
        pil_img=pil_img,
        photo_descriptor=photo_descriptor,
        registered_descriptor=registered_descriptor,
        gps_data=gps_data
    )
    
    total_time_ms = round((time.time() - start_time) * 1000, 2)
    
    # Payload para escribir en Firestore (campo 'audit_sombra')
    payload = {
        "veredicto": audit_res["veredicto"],
        "liveness_score": audit_res["liveness"]["liveness_score"],
        "motivos": audit_res["motivos"],
        "tiempo_ms": total_time_ms,
        "timestamp_utc": datetime.utcnow().isoformat() + "Z",
        "fase": "MODO_SOMBRA_2_SEMANAS"
    }
    
    # Registrar en log local de calibración
    log_entry = {
        "record_id": record_id,
        "tenant_id": tenant_id,
        "payload": payload,
        "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }
    append_calibration_log(log_entry)
    
    return payload

if __name__ == "__main__":
    print("Módulo Shadow Worker Laya cargado correctamente.")
