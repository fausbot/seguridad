import os
import json
import sys

# Forzar salida UTF-8 en Windows
if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

CONFIG_PATH = os.path.join(BASE_DIR, "config", "tenants_config.json")

TENANTS = {
    "multi_servicios": {
        "tenant_id": "multi-servicios-6e45b",
        "name": "Multi Servicios Integrales JH S.A.S.",
        "bucket": "multi-servicios-6e45b.firebasestorage.app",
    },
    "tkc_group": {
        "tenant_id": "tkc-fumigaciones-group",
        "name": "TKC Fumigaciones Group S.A.S.",
        "bucket": "tkc-fumigaciones-group.firebasestorage.app",
    }
}

def create_partition(tenant_key: str, info: dict):
    """Crea las carpetas de partición aisladas por tenant."""
    partitions = [
        os.path.join(BASE_DIR, "muestras", tenant_key),
        os.path.join(BASE_DIR, "muestras", tenant_key, "aprobadas"),
        os.path.join(BASE_DIR, "muestras", tenant_key, "revision"),
        os.path.join(BASE_DIR, "muestras", tenant_key, "sospechosas"),
        os.path.join(BASE_DIR, "resultados", tenant_key),
        os.path.join(BASE_DIR, "credentials"),
    ]
    for path in partitions:
        os.makedirs(path, exist_ok=True)

    # Archivo README de partición
    readme_path = os.path.join(BASE_DIR, "muestras", tenant_key, "README.txt")
    if not os.path.exists(readme_path):
        with open(readme_path, "w", encoding="utf-8") as f:
            f.write(f"PARTICIÓN AISLADA: {info['name']}\n")
            f.write(f"Tenant ID : {info['tenant_id']}\n")
            f.write(f"Bucket    : {info['bucket']}\n\n")
            f.write("INSTRUCCIONES:\n")
            f.write("Coloca aquí los archivos de imagen (.jpg/.jpeg/.png) para el benchmark.\n")
            f.write("Puedes copiar 20-30 fotos manualmente desde Firebase Storage Console:\n")
            f.write(f"  https://console.firebase.google.com/project/{info['tenant_id']}/storage\n\n")
            f.write("Esta carpeta está en .gitignore por seguridad (Ley 1581).\n")

    # Placeholder para credenciales
    cred_placeholder = os.path.join(BASE_DIR, "credentials", f"{info['tenant_id']}.COLOCA_AQUI.json")
    if not os.path.exists(cred_placeholder):
        with open(cred_placeholder, "w", encoding="utf-8") as f:
            json.dump({"instruccion": f"Renombra este archivo a {info['tenant_id']}.json y coloca el contenido de tu Service Account Key de Firebase."}, f, indent=2, ensure_ascii=False)

    print(f"  ✅ Partición creada: muestras/{tenant_key}/")


def setup_server_partitions():
    print("=" * 60)
    print("🛡️  LAYA AUDITOR - PARTICIONAMIENTO DEL SERVIDOR")
    print("=" * 60)

    for tenant_key, info in TENANTS.items():
        print(f"\n→ Configurando partición: {info['name']}")
        create_partition(tenant_key, info)

    # Crear carpeta de logs
    logs_dir = os.path.join(BASE_DIR, "logs")
    os.makedirs(logs_dir, exist_ok=True)
    print(f"\n  ✅ Directorio de logs creado: logs/")

    # Crear carpeta de resultados generales
    resultados_dir = os.path.join(BASE_DIR, "resultados")
    os.makedirs(resultados_dir, exist_ok=True)
    print(f"  ✅ Directorio de resultados creado: resultados/")

    print("\n" + "=" * 60)
    print("📋 ESTRUCTURA DEL SERVIDOR LAYA:")
    print("=" * 60)
    for root, dirs, files in os.walk(BASE_DIR):
        # Ignorar carpetas de Python y node_modules
        dirs[:] = [d for d in dirs if d not in ('__pycache__', '.git', 'node_modules')]
        level = root.replace(BASE_DIR, '').count(os.sep)
        indent = '  ' * level
        folder_name = os.path.basename(root)
        if level <= 3:
            print(f"{indent}📁 {folder_name}/")
            if level <= 2:
                subindent = '  ' * (level + 1)
                for f in files:
                    print(f"{subindent}📄 {f}")

    print("\n" + "=" * 60)
    print("⚡ PRÓXIMOS PASOS:")
    print("=" * 60)
    print("1. Ve a Firebase Console de Multi Servicios:")
    print("   https://console.firebase.google.com/project/multi-servicios-6e45b/storage")
    print("   → Descarga 20-30 fotos de asistencia y cópialas en:")
    print("   auditor_laya/muestras/multi_servicios/")
    print()
    print("2. Haz lo mismo para TKC Group:")
    print("   https://console.firebase.google.com/project/tkc-fumigaciones-group/storage")
    print("   → Cópialas en: auditor_laya/muestras/tkc_group/")
    print()
    print("3. Ejecuta el benchmark:")
    print("   python benchmark_laya.py multi_servicios")
    print("   python benchmark_laya.py tkc_group")
    print()
    print("✅ Particionamiento completado con éxito.")


if __name__ == "__main__":
    setup_server_partitions()
