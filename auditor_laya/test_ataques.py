import os
import sys
import time
import glob

# Forzar codificación UTF-8 en terminal Windows
if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

try:
    from sandbox_decoder import safe_decode_image
    from laya_engine import evaluate_attendance_audit
except ImportError:
    from auditor_laya.sandbox_decoder import safe_decode_image
    from auditor_laya.laya_engine import evaluate_attendance_audit


def clasificar_esperado(nombre_archivo: str) -> str:
    """
    Infiere el tipo de prueba según el nombre del archivo.
    """
    nombre = nombre_archivo.lower()
    if any(k in nombre for k in ["real", "control", "vivo", "selfie_real", "humano"]):
        return "REAL"
    if any(k in nombre for k in ["pantalla", "pc", "monitor", "laptop", "celular", "tablet", "papel", "impres", "trampa", "spoof", "ataque"]):
        return "ATAQUE"
    return "INDETERMINADO"


def ejecutar_test_ataques(carpeta_fotos: str = None):
    """
    Evalúa el lote de fotos de ataques controlados y rostros reales.
    Genera un informe con métricas de detección de fraude y preservación de rostros reales.
    """
    if carpeta_fotos is None:
        carpeta_fotos = os.path.join(os.path.dirname(__file__), "muestras", "ataques_controlados")

    os.makedirs(carpeta_fotos, exist_ok=True)

    extensiones = ('*.jpg', '*.jpeg', '*.png', '*.webp', '*.JPG', '*.JPEG', '*.PNG')
    fotos = []
    for ext in extensiones:
        fotos.extend(glob.glob(os.path.join(carpeta_fotos, ext)))
    fotos = sorted(list(set(fotos)))

    print("\n" + "=" * 90)
    print("🛡️   MOTOR AUDITOR LAYA - BENCHMARK EMPÍRICO DE FOTOS TRAMPA Y ROSTROS REALES")
    print("=" * 90)
    print(f"📁 Directorio de pruebas: {carpeta_fotos}")
    print(f"📸 Total de fotos evaluadas: {len(fotos)}")
    print("=" * 90)

    if not fotos:
        print("\n⚠️   NO SE ENCONTRARON FOTOS EN LA CARPETA DE PRUEBAS.")
        print("\n👉 Pasos:")
        print("  1. Guarda las fotos tomadas en:")
        print(f"     {carpeta_fotos}")
        print("  2. Nómbralas para que el evaluador las identifique automáticamente:")
        print("     - Fotos a pantallas:   pantalla_pc_1.jpeg, pantalla_celular_1.jpeg")
        print("     - Fotos a papel:       papel_impreso_1.jpeg")
        print("     - Fotos reales (tuyas): real_control_1.jpeg, real_control_2.jpeg")
        print("  3. Vuelve a ejecutar este script.\n")
        return

    total_ataques = 0
    ataques_bloqueados = 0
    total_reales = 0
    reales_aprobados = 0
    tiempos = []

    print(f"\n{'#':<3} | {'ARCHIVO':<26} | {'TIPO':<7} | {'SCORE':<7} | {'VEREDICTO':<18} | {'RESULTADO':<15} | {'DETECCIÓN ÓPTICA'}")
    print("-" * 115)

    for i, foto_path in enumerate(fotos, 1):
        nombre = os.path.basename(foto_path)
        tipo_esperado = clasificar_esperado(nombre)

        t0 = time.time()
        try:
            with open(foto_path, "rb") as f:
                raw_bytes = f.read()

            pil_img = safe_decode_image(raw_bytes)
            res = evaluate_attendance_audit(pil_img)
            t_ms = (time.time() - t0) * 1000
            tiempos.append(t_ms)

            score = res["liveness"]["liveness_score"]
            veredicto = res["veredicto"]
            motivos = res.get("motivos", [])

            if veredicto == "APROBADO":
                v_str = "🟢 APROBADO"
            elif veredicto == "REVISION_SUGERIDA":
                v_str = "🟡 REVISIÓN"
            else:
                v_str = "🔴 ALTA SOSPECHA"

            # Evaluar precisión
            if tipo_esperado == "ATAQUE":
                total_ataques += 1
                if veredicto in ["ALTA_SOSPECHA", "REVISION_SUGERIDA"]:
                    ataques_bloqueados += 1
                    status = "✅ BLOQUEADO"
                else:
                    status = "🚨 EVADIÓ FILTRO"
            elif tipo_esperado == "REAL":
                total_reales += 1
                if veredicto == "APROBADO":
                    reales_aprobados += 1
                    status = "✅ AUTÉNTICO"
                else:
                    status = "⚠️ FALSO POSITIVO"
            else:
                status = "ℹ️ EVALUADO"

            # Resumir anomalías para la columna
            anomalias_str = ", ".join([m.replace("Alerta Óptica: ", "") for m in motivos]) if motivos else "Firma biológica limpia"

            nombre_trunc = (nombre[:23] + "..") if len(nombre) > 25 else nombre
            print(f"{i:<3} | {nombre_trunc:<26} | {tipo_esperado:<7} | {score:>5.1f}% | {v_str:<18} | {status:<15} | {anomalias_str}")

        except Exception as e:
            print(f"{i:<3} | {nombre:<26} | {tipo_esperado:<7} | {'ERR':<7} | {'ERROR':<18} | ❌ {str(e)[:15]}")

    print("-" * 115)

    # Resumen Ejecutivo
    avg_t = sum(tiempos) / len(tiempos) if tiempos else 0
    print("\n" + "=" * 60)
    print("📈  RESUMEN EJECUTIVO DE EFECTIVIDAD (LAYA ENGINE)")
    print("=" * 60)
    if total_ataques > 0:
        pct_bloqueo = (ataques_bloqueados / total_ataques) * 100
        print(f"🚫 Ataques de Suplantación Neutralizados: {ataques_bloqueados}/{total_ataques} ({pct_bloqueo:.1f}%)")
    else:
        print("ℹ️  No se incluyeron fotos etiquetadas como ataque.")

    if total_reales > 0:
        pct_real = (reales_aprobados / total_reales) * 100
        print(f"👤 Rostros Reales Preservados (Sin Falsos Positivos): {reales_aprobados}/{total_reales} ({pct_real:.1f}%)")
    else:
        print("ℹ️  No se incluyeron fotos etiquetadas como 'real_control'.")

    print(f"⏱️  Tiempo Medio de Auditoría: {avg_t:.2f} ms por foto")
    print(f"⚡ Rendimiento del Motor: ~{1000/avg_t:.0f} verificaciones/segundo")
    print("=" * 60 + "\n")


if __name__ == "__main__":
    carpeta = sys.argv[1] if len(sys.argv) > 1 else None
    ejecutar_test_ataques(carpeta)
