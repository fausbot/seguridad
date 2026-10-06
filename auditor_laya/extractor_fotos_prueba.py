import os
import json
import firebase_admin
from firebase_admin import credentials, firestore, storage

CONFIG_PATH = os.path.join(os.path.dirname(__file__), "config", "tenants_config.json")

def load_tenants_config():
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        return json.load(f)

def extract_sample_photos(tenant_key: str, max_samples: int = 25):
    """
    Descarga un lote controlado de fotos de asistencia para pruebas locales de benchmark
    en una carpeta aislada y protegida por .gitignore.
    """
    config = load_tenants_config()
    tenant_info = config["tenants_pilot"].get(tenant_key)
    
    if not tenant_info:
        print(f"Error: Tenant '{tenant_key}' no encontrado en tenants_config.json.")
        return

    output_dir = os.path.join(os.path.dirname(__file__), "muestras", tenant_key)
    os.makedirs(output_dir, exist_ok=True)
    
    print(f"==================================================")
    print(f"Extracción de Muestras: {tenant_info['name']}")
    print(f"Bucket: {tenant_info['storage_bucket']}")
    print(f"Directorio de salida aislado: {output_dir}")
    print(f"==================================================")
    
    # Nota: Requiere la inicialización con el archivo de credenciales de Firebase correspondiente
    cred_file = os.path.join(os.path.dirname(__file__), "credentials", f"{tenant_info['tenant_id']}.json")
    if not os.path.exists(cred_file):
        print(f"Aviso: Para descargar fotos de la nube, coloca el archivo de cuenta de servicio en:")
        print(f" -> {cred_file}")
        print(f"Por seguridad, también puedes copiar manualmente un paquete de 20-30 fotos en la carpeta:")
        print(f" -> {output_dir}")
        return

    try:
        app_name = f"app_{tenant_key}"
        cred = credentials.Certificate(cred_file)
        app = firebase_admin.initialize_app(cred, {
            'storageBucket': tenant_info['storage_bucket']
        }, name=app_name)

        bucket = storage.bucket(app=app)
        blobs = bucket.list_blobs(max_results=max_samples)
        
        count = 0
        for blob in blobs:
            if blob.name.lower().endswith(('.jpg', '.jpeg', '.png')):
                filename = os.path.basename(blob.name)
                dest_path = os.path.join(output_dir, filename)
                blob.download_to_filename(dest_path)
                count += 1
                print(f"[{count}/{max_samples}] Descargada: {filename}")
                
        print(f"Extracción completada con éxito. Total fotos descargadas: {count}")
    except Exception as e:
        print(f"Error durante la extracción: {str(e)}")

if __name__ == "__main__":
    import sys
    tenant = sys.argv[1] if len(sys.argv) > 1 else "multi_servicios"
    extract_sample_photos(tenant)
