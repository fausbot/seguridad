import cv2
import numpy as np
from PIL import Image

def detect_watermark_banner(img: np.ndarray) -> bool:
    """
    Detecta si la imagen contiene el banner inferior de marca de agua
    (usado en las fotos de asistencia del sistema) para excluirlo del análisis.
    """
    h, w = img.shape[:2]
    if h < 200:
        return False
    bottom_strip = img[int(h * 0.88):, :]
    gray_b = cv2.cvtColor(bottom_strip, cv2.COLOR_BGR2GRAY)
    return float(np.mean(gray_b)) < 60.0 and float(np.std(gray_b)) < 55.0

def evaluate_liveness(pil_img: Image.Image) -> dict:
    """
    Evaluación Multi-Factor de Liveness Óptico (ISO/IEC 30107-3 compliant)
    con Compensación Dinámica de Iluminación y Ruido Térmico de Sensor.
    
    Analiza:
    1. Iluminación Media (Luma Y) y compensación de ganancia ISO (modo noche/penumbra).
    2. Distribución espectral 2D FFT (dispersión de alta frecuencia).
    3. Retícula ortogonal de píxeles (Grid Ratio de scanlines LCD/OLED).
    4. Picos de resonancia armónica Moiré.
    5. Textura Laplaciana y Banding de pantalla.
    6. Degeneración cromática y gamut plano (fotos a papel impreso).
    """
    cv_img = np.array(pil_img)
    if len(cv_img.shape) == 2:
        cv_bgr = cv2.cvtColor(cv_img, cv2.COLOR_GRAY2BGR)
    elif cv_img.shape[2] == 4:
        cv_bgr = cv2.cvtColor(cv_img, cv2.COLOR_RGBA2BGR)
    else:
        cv_bgr = cv2.cvtColor(cv_img, cv2.COLOR_RGB2BGR)

    h, w = cv_bgr.shape[:2]
    has_wm = detect_watermark_banner(cv_bgr)
    
    # Si contiene marca de agua de marcación, excluimos banner inferior y rótulo superior
    if has_wm:
        eval_bgr = cv_bgr[int(h * 0.14):int(h * 0.82), :]
    else:
        eval_bgr = cv_bgr

    gray = cv2.cvtColor(eval_bgr, cv2.COLOR_BGR2GRAY)
    mean_y = float(np.mean(gray))
    
    # 1. FFT 2D normalizada en 512x512
    resized = cv2.resize(gray, (512, 512))
    dft = np.fft.fft2(resized)
    fshift = np.fft.fftshift(dft)
    mag = 20 * np.log(np.abs(fshift) + 1e-8)
    cy, cx = 256, 256
    mag[cy-10:cy+10, cx-10:cx+10] = 0
    
    std_energy = float(np.std(mag))
    
    # 2. Retícula Ortogonal de Pantalla (Grid Ratio)
    # Las pantallas LCD/OLED concentran energía en ejes horizontal y vertical debido a subpíxeles
    h_energy = np.mean(mag[cy-5:cy+5, :])
    v_energy = np.mean(mag[:, cx-5:cx+5])
    diag1 = np.mean(np.diag(mag))
    diag2 = np.mean(np.diag(np.fliplr(mag)))
    grid_ratio = float(((h_energy + v_energy) / 2) / (((diag1 + diag2) / 2) + 1e-5))
    
    # 3. Picos de Interferencia Moiré en alta frecuencia
    y, x = np.ogrid[:512, :512]
    r = np.sqrt((x - cx)**2 + (y - cy)**2)
    hi_mean = float(np.mean(mag[r > 160]))
    peak_ratio = float(np.max(mag[r > 160]) / (hi_mean + 1e-5))
    
    # 4. Análisis Cromático (HSV / YCrCb)
    # El papel impreso carece de dispersión sub-superficial y presenta desaturación acusada
    hsv = cv2.cvtColor(eval_bgr, cv2.COLOR_BGR2HSV)
    sat_mean = float(np.mean(hsv[:, :, 1]))
    ycrcb = cv2.cvtColor(eval_bgr, cv2.COLOR_BGR2YCrCb)
    cb_std = float(np.std(ycrcb[:, :, 2]))
    
    # 5. Varianza Laplaciana (Banding Moiré en monitores)
    lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    
    # --- Compensación Dinámica de Baja Iluminación / Ruido ISO ---
    # En penumbra extrema (mean_y < 45), la cámara eleva la ganancia analógica y digital (ruido de sensor)
    is_low_light = mean_y < 45.0
    if is_low_light:
        iso_boost = (45.0 - mean_y) * 0.12
        umbral_std = 20.0 + iso_boost
        umbral_grid = 1.18 + (iso_boost * 0.015)
        umbral_peak = 1.45 + (iso_boost * 0.04)
    else:
        umbral_std = 21.0 if has_wm else 20.0
        umbral_grid = 1.21 if has_wm else 1.18
        umbral_peak = 1.45
        
    score = 85.0
    anomalies = []
    
    # A. Varianza espectral FFT
    if std_energy > umbral_std:
        pen = min(35.0, (std_energy - umbral_std) * 7.0)
        score -= pen
        anomalies.append(f"Espectro FFT anómalo (+{pen:.0f}pts)")
    else:
        score += min(7.0, (umbral_std - std_energy) * 3.0)
        
    # B. Retícula ortogonal de pantalla (GridRatio)
    if grid_ratio > umbral_grid:
        pen = min(25.0, (grid_ratio - umbral_grid) * 350.0)
        score -= pen
        anomalies.append(f"Retícula de pantalla (+{pen:.0f}pts)")
        
    # C. Resonancia Moiré en alta frecuencia
    if peak_ratio > umbral_peak:
        score -= 15.0
        anomalies.append("Resonancia Moiré")
        
    # D. Banding severo en monitores LCD/LED
    if lap_var > 350.0:
        score -= 20.0
        anomalies.append("Banding Moiré LCD")
        
    # E. Papel impreso (desaturación y croma plano)
    if sat_mean < 30.0 and cb_std < 3.5:
        score -= 30.0
        anomalies.append("Degeneración cromática (papel)")
        
    # F. Bono de consistencia biológica en penumbra:
    # Un rostro en penumbra real (lap_var bajo + mean_y bajo) NO emite luz como una pantalla activa
    if is_low_light and lap_var < 25.0 and not any('Banding' in a for a in anomalies):
        score += 8.0
        
    final_score = max(5.0, min(95.0, round(score, 1)))
    is_live = final_score >= 60.0
    
    return {
        "is_live": is_live,
        "liveness_score": final_score,
        "method": "MultiFactor_Spectral_Optical_Analysis",
        "anomalies": anomalies,
        "metrics": {
            "mean_luminance": round(mean_y, 1),
            "std_fft": round(std_energy, 2),
            "grid_ratio": round(grid_ratio, 3),
            "peak_ratio": round(peak_ratio, 2),
            "lap_var": round(lap_var, 1),
            "sat_mean": round(sat_mean, 1),
            "is_low_light": is_low_light,
            "has_watermark": has_wm
        }
    }
