import os
import sys
import time
import glob

# Forzar salida UTF-8 en Windows
if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from sandbox_decoder import safe_decode_image
from laya_engine import evaluate_attendance_audit

def run_benchmark(tenant_key: str = "multi_servicios"):
    """
    Ejecuta el Benchmark de Rendimiento y Precisión de Laya sobre las fotos de muestra.
    Mide tiempos de decodificación en Sandbox, evaluación FFT y veredicto final.
    """
    muestras_dir = os.path.join(os.path.dirname(__file__), "muestras", tenant_key)
    fotos = glob.glob(os.path.join(muestras_dir, "*.*"))
    fotos = [f for f in fotos if f.lower().endswith(('.jpg', '.jpeg', '.png'))]

    print("==========================================================")
    print(f"📊 INICIANDO BENCHMARK DE AUDITORÍA LAYA: {tenant_key.upper()}")
    print(f"Total de imágenes a evaluar: {len(fotos)}")
    print("==========================================================")

    if not fotos:
        print(f"No hay imágenes en '{muestras_dir}'.")
        print(f"Coloca imágenes de prueba en la carpeta de muestras para ejecutar el benchmark.")
        return

    tiempos_ms = []
    aprobadas = 0
    sospechosas = 0
    revision = 0

    for idx, foto_path in enumerate(fotos, 1):
        with open(foto_path, "rb") as f:
            raw_bytes = f.read()

        t0 = time.time()
        # 1. Decodificación segura en Sandbox
        pil_img = safe_decode_image(raw_bytes)
        
        # 2. Evaluación Laya
        resultado = evaluate_attendance_audit(pil_img)
        t_total_ms = (time.time() - t0) * 1000
        tiempos_ms.append(t_total_ms)

        veredicto = resultado["veredicto"]
        if veredicto == "APROBADO":
            aprobadas += 1
            icon = "🟢"
        elif veredicto == "REVISION_SUGERIDA":
            revision += 1
            icon = "🟡"
        else:
            sospechosas += 1
            icon = "🔴"

        print(f"[{idx:02d}/{len(fotos):02d}] {icon} {os.path.basename(foto_path)} | Tiempo: {t_total_ms:.1f} ms | Score Liveness: {resultado['liveness']['liveness_score']}%")

    avg_time = sum(tiempos_ms) / len(tiempos_ms)
    min_time = min(tiempos_ms)
    max_time = max(tiempos_ms)

    print("\n==========================================================")
    print("📈 RESUMEN ESTADÍSTICO DEL BENCHMARK")
    print("==========================================================")
    print(f"🟢 Aprobadas (Liveness Ok): {aprobadas} ({aprobadas/len(fotos)*100:.1f}%)")
    print(f"🟡 Revisión Sugerida:       {revision} ({revision/len(fotos)*100:.1f}%)")
    print(f"🔴 Alta Sospecha (Pantalla): {sospechosas} ({sospechosas/len(fotos)*100:.1f}%)")
    print("----------------------------------------------------------")
    print(f"⏱️ Tiempo Promedio por Foto: {avg_time:.2f} ms")
    print(f"⚡ Tiempo Mínimo:            {min_time:.2f} ms")
    print(f"⚠️ Tiempo Máximo:            {max_time:.2f} ms")
    print(f"🚀 Capacidad Estimada (1 Core): ~{1000/avg_time:.1f} fotos/segundo")
    print("==========================================================")

if __name__ == "__main__":
    import sys
    tenant = sys.argv[1] if len(sys.argv) > 1 else "multi_servicios"
    run_benchmark(tenant)
