import os
import sys
import glob
import json
import time
from datetime import datetime

# Forzar salida UTF-8 en Windows
if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(BASE_DIR, "config", "sombra_config.json")

try:
    from shadow_worker import audit_record_shadow, load_sombra_config
except ImportError:
    from auditor_laya.shadow_worker import audit_record_shadow, load_sombra_config

def run_shadow_simulation_and_audit():
    """
    Ejecuta el ciclo de auditoría en Modo Sombra sobre las muestras de los clientes piloto.
    """
    config = load_sombra_config()
    print("=" * 65)
    print("🛡️  INICIANDO MOTOR LAYA: MODO SOMBRA (DURACIÓN: 2 SEMANAS)")
    print(f"Inicio: {config['fecha_inicio']} | Fin Estimado: {config['fecha_fin_estimada']}")
    print(f"Modo Silencioso: {config['silencioso']} | Alertas: {config['alertas_activadas']}")
    print("=" * 65)

    total_auditadas = 0
    tiempos = []
    aprobadas = 0
    sospechosas = 0

    for client in config["clientes_piloto"]:
        tenant_name = "multi_servicios" if "multi" in client["tenant_id"] else "tkc_group"
        muestras_dir = os.path.join(BASE_DIR, "muestras", tenant_name)
        fotos = glob.glob(os.path.join(muestras_dir, "*.*"))
        fotos = [f for f in fotos if f.lower().endswith(('.jpg', '.jpeg', '.png'))]

        print(f"\n→ Procesando en Sombra para: {client['nombre']} ({len(fotos)} fotos)")

        for foto_path in fotos:
            filename = os.path.basename(foto_path)
            with open(foto_path, "rb") as f:
                raw_bytes = f.read()

            res = audit_record_shadow(
                raw_image_bytes=raw_bytes,
                record_id=filename,
                tenant_id=client["tenant_id"]
            )

            total_auditadas += 1
            tiempos.append(res["tiempo_ms"])
            if res["veredicto"] == "APROBADO":
                aprobadas += 1
                icon = "🟢"
            else:
                sospechosas += 1
                icon = "🔴"

            print(f"  {icon} [SOMBRA] {filename[:38]}... | Liveness: {res['liveness_score']}% | {res['tiempo_ms']} ms")

    avg_time = sum(tiempos) / len(tiempos) if tiempos else 0

    print("\n" + "=" * 65)
    print("📊 REPORTE DE TELEMETRÍA - CICLO DE MODO SOMBRA")
    print("=" * 65)
    print(f"Total Marcaciones Auditadas: {total_auditadas}")
    print(f"🟢 Veredicto Aprobado (Vivos):  {aprobadas} ({aprobadas/total_auditadas*100:.1f}%)" if total_auditadas else "0")
    print(f"🔴 Veredicto Observado:        {sospechosas}")
    print(f"⏱️ Tiempo Medio de Inferencia:  {avg_time:.2f} ms")
    print(f"📁 Log de Calibración Guardado: logs/calibracion_sombra.json")
    print("=" * 65)

if __name__ == "__main__":
    run_shadow_simulation_and_audit()
