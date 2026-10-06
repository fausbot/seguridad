import time
try:
    from vision_liveness import evaluate_liveness
    from biometric_verifier import verify_biometric_match
except ImportError:
    from auditor_laya.vision_liveness import evaluate_liveness
    from auditor_laya.biometric_verifier import verify_biometric_match


def evaluate_attendance_audit(pil_img, photo_descriptor=None, registered_descriptor=None, gps_data=None) -> dict:
    """
    Motor Laya: Evalúa en ~33 ms la marcación combinando Liveness, Biometría 1:1 y contexto.
    Retorna veredicto final: 🟢 APROBADO, 🟡 REVISION_SUGERIDA, 🔴 ALTA_SOSPECHA
    """
    start_time = time.time()
    
    # 1. Evaluación de Liveness
    liveness_res = evaluate_liveness(pil_img)
    
    # 2. Verificación Biométrica 1:1 si existe plantilla previa
    biometric_res = None
    if photo_descriptor and registered_descriptor:
        biometric_res = verify_biometric_match(photo_descriptor, registered_descriptor)

    # 3. Determinación de Veredicto
    veredicto = "APROBADO"
    motivos = []
    
    if not liveness_res["is_live"]:
        if liveness_res["liveness_score"] < 45.0:
            veredicto = "ALTA_SOSPECHA"
        else:
            veredicto = "REVISION_SUGERIDA"
            
        anomalies = liveness_res.get("anomalies", [])
        if anomalies:
            motivos.extend([f"Alerta Óptica: {a}" for a in anomalies])
        else:
            motivos.append("Fallo de Liveness Óptico (Posible foto a pantalla o papel)")
        
    if biometric_res and not biometric_res["match"]:
        if veredicto == "ALTA_SOSPECHA":
            motivos.append("Discrepancia biométrica 1:1 grave")
        else:
            veredicto = "REVISION_SUGERIDA"
            motivos.append("Distancia biométrica fuera de rango tolerable")
            
    # Validación GPS si viene reportada la precisión
    if gps_data and gps_data.get("accuracy", 0) > 500:
        if veredicto == "APROBADO":
            veredicto = "REVISION_SUGERIDA"
        motivos.append("Imprecisión de GPS alta (> 500m)")

    execution_ms = round((time.time() - start_time) * 1000, 2)
    
    return {
        "veredicto": veredicto,
        "motivos": motivos,
        "liveness": liveness_res,
        "biometria": biometric_res,
        "execution_ms": execution_ms
    }
