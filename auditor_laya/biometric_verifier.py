import numpy as np

def calculate_cosine_similarity(vec1: list, vec2: list) -> float:
    """
    Calcula la similitud de coseno entre dos vectores de características faciales.
    """
    a = np.array(vec1, dtype=np.float32)
    b = np.array(vec2, dtype=np.float32)
    
    norm_a = np.linalg.norm(a)
    norm_b = np.linalg.norm(b)
    
    if norm_a == 0 or norm_b == 0:
        return 0.0
        
    return float(np.dot(a, b) / (norm_a * norm_b))

def verify_biometric_match(photo_descriptor: list, registered_descriptor: list, threshold: float = 0.65) -> dict:
    """
    Compara 1:1 el descriptor de la foto capturada contra la plantilla biométrica del empleado.
    Retorna resultado de coincidencia y porcentaje de confianza.
    """
    if not photo_descriptor or not registered_descriptor:
        return {
            "match": False,
            "similarity": 0.0,
            "reason": "Descriptor biométrico no disponible o inválido."
        }
        
    similarity = calculate_cosine_similarity(photo_descriptor, registered_descriptor)
    is_match = similarity >= threshold
    
    return {
        "match": is_match,
        "similarity": round(similarity * 100, 2),
        "threshold_used": threshold
    }
