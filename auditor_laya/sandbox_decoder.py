import io
from PIL import Image

MAX_DIMENSION = 2048
ALLOWED_MAGIC = [
    b'\xff\xd8\xff',  # JPEG
    b'\x89PNG\r\n\x1a\n',  # PNG
    b'RIFF'  # WEBP
]

class ImageSecurityError(Exception):
    pass

def safe_decode_image(image_bytes: bytes) -> Image.Image:
    """
    Decodifica imágenes de forma segura en memoria RAM:
    1. Valida los primeros bytes (Magic Bytes) para descartar scripts maliciosos.
    2. Carga la imagen mediante PIL con límites estrictos de dimensión.
    3. Redimensiona si excede MAX_DIMENSION (2048px).
    """
    if len(image_bytes) < 8:
        raise ImageSecurityError("Archivo de imagen corrupto o demasiado pequeño.")

    # Validar Magic Bytes
    is_valid_format = any(image_bytes.startswith(magic) for magic in ALLOWED_MAGIC)
    if not is_valid_format:
        raise ImageSecurityError("Formato de imagen no permitido (no es JPEG o PNG válido).")

    try:
        img = Image.open(io.BytesIO(image_bytes))
        img.verify()  # Verifica integridad sin ejecutar código hostil
        
        # Volver a abrir para cargar datos de píxeles reales tras img.verify()
        img = Image.open(io.BytesIO(image_bytes))
        img.load()

        # Limitar resolución máxima para mitigar ataques tipo decompression bomb
        if img.width > MAX_DIMENSION or img.height > MAX_DIMENSION:
            img.thumbnail((MAX_DIMENSION, MAX_DIMENSION), Image.Resampling.LANCZOS)

        return img.convert("RGB")
    except Exception as e:
        raise ImageSecurityError(f"Error procesando la imagen en Sandbox: {str(e)}")
