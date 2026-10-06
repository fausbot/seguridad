import os
import sys
import subprocess

# Forzar salida UTF-8 en Windows
if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

TENANTS = {
    "multi_servicios": "gs://multi-servicios-6e45b.firebasestorage.app",
    "tkc_group": "gs://tkc-fumigaciones-group.firebasestorage.app"
}

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

def download_tenant_samples(tenant_key: str, bucket_root: str, max_count: int = 20):
    target_dir = os.path.join(BASE_DIR, "muestras", tenant_key)
    os.makedirs(target_dir, exist_ok=True)

    print("=" * 60)
    print(f"📥 EXTRACCIÓN AUTOMÁTICA DE FOTOS: {tenant_key.upper()}")
    print(f"Origen: {bucket_root}")
    print(f"Destino local: {target_dir}")
    print("=" * 60)

    # Listar objetos con gcloud recursivamente
    cmd_ls = f'gcloud storage ls --recursive "{bucket_root}/**.jpg"'
    res = subprocess.run(cmd_ls, shell=True, capture_output=True, text=True)

    if res.returncode != 0:
        print(f"Error listando objetos: {res.stderr}")
        return

    lines = [line.strip() for line in res.stdout.splitlines() if line.strip().lower().endswith(('.jpg', '.jpeg', '.png'))]
    selected_files = lines[:max_count]

    print(f"Encontradas {len(lines)} fotos en el bucket. Descargando lote de {len(selected_files)} muestras...")

    downloaded = 0
    for idx, remote_file in enumerate(selected_files, 1):
        filename = os.path.basename(remote_file)
        dest_file = os.path.join(target_dir, filename)

        cmd_cp = f'gcloud storage cp "{remote_file}" "{dest_file}"'
        cp_res = subprocess.run(cmd_cp, shell=True, capture_output=True, text=True)

        if cp_res.returncode == 0:
            downloaded += 1
            print(f" [{idx:02d}/{len(selected_files):02d}] Descargada: {filename}")
        else:
            print(f" [{idx:02d}/{len(selected_files):02d}] Error descargando {filename}")

    print(f"\n✅ Total descargadas para {tenant_key}: {downloaded} fotos reales.")


if __name__ == "__main__":
    for key, path in TENANTS.items():
        download_tenant_samples(key, path, max_count=20)
