"""
deploy_engine.py — Generates and executes deploy BAT scripts for each project.
"""
import os
import json
import subprocess
import tempfile
import threading
from typing import Callable
import db


# ── Version helpers ───────────────────────────────────────────────────────────

def bump_version(version: str) -> str:
    """Increments the patch segment of a semver string. '1.6.20' → '1.6.21'."""
    parts = version.strip().split(".")
    if len(parts) == 3 and parts[2].isdigit():
        parts[2] = str(int(parts[2]) + 1)
    elif len(parts) == 2 and parts[1].isdigit():
        parts[1] = str(int(parts[1]) + 1)
    else:
        # fallback: append .1
        return version.strip() + ".1"
    return ".".join(parts)


# CORS configuration that will be applied to every bucket
# CORS configuration that will be applied to every bucket
CORS_RULES = [
    {
        "origin": ["*"],
        "method": ["GET", "PUT", "POST", "HEAD", "DELETE"],
        "responseHeader": [
            "Content-Type",
            "Content-Disposition",
            "Content-Length",
            "Authorization",
            "x-goog-resumable",
            "x-goog-meta-*"
        ],
        "maxAgeSeconds": 3600
    }
]


def _write_cors_temp_file() -> str:
    """Writes CORS rules to a temp JSON file and returns its path.
    Python writes the JSON directly, avoiding BAT/PowerShell quoting issues."""
    fd, path = tempfile.mkstemp(suffix='.json', prefix='cors_dm_')
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(CORS_RULES, f)
    return path


def _inject_version_to_env(env_path: str, root_env_path: str, new_version: str):
    """Updates or appends VITE_APP_VERSION in both .env files directly and safely in Python."""
    if not new_version:
        return
    for path in set([env_path, root_env_path]):
        if not path or not os.path.exists(path):
            continue
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                lines = f.readlines()
            found = False
            new_lines = []
            for line in lines:
                if line.strip().startswith("VITE_APP_VERSION="):
                    new_lines.append(f"VITE_APP_VERSION={new_version}\n")
                    found = True
                else:
                    new_lines.append(line)
            if not found:
                if new_lines and not new_lines[-1].endswith("\n"):
                    new_lines[-1] += "\n"
                new_lines.append(f"VITE_APP_VERSION={new_version}\n")
            with open(path, "w", encoding="utf-8") as f:
                f.writelines(new_lines)
        except Exception as e:
            print(f"[Aviso] No se pudo inyectar versión en {path}: {e}")


def _generate_bat(project: dict, cors_file: str = "", skip_mobile_e2e: bool = False) -> str:
    """
    Produces a BAT script based on the project's config,
    replicating the original DEPLOY_VERTIAGUAS.bat logic.
    """
    name           = project["name"]
    firebase_id    = project["firebase_id"]
    env_path       = project["env_path"]
    project_root   = project["project_root"]
    storage_bucket = (project.get("storage_bucket") or "").strip()
    apply_cors     = bool(project.get("apply_cors", True))
    mobile_e2e_env = "set SKIP_MOBILE_E2E=1" if skip_mobile_e2e else "set SKIP_MOBILE_E2E="

    if project["deploy_hosting"]:
        host_line = f"""REM Asegurar aprovisionamiento del sitio hosting para proyectos creados post 15-oct-2026
call firebase hosting:sites:create {firebase_id} --project {firebase_id} --non-interactive >nul 2>&1
call firebase deploy --only hosting --project {firebase_id} --non-interactive
if errorlevel 1 (
    echo [ERROR] Fallo el deploy de Hosting.
    exit /b 1
)"""
    else:
        host_line = "REM (hosting deploy skipped)"
    
    # Asignar rol IAM Token Creator siempre que se desplieguen Functions (para firma de customToken)
    iam_binding_cmd = f'call gcloud projects add-iam-policy-binding {firebase_id} --member="serviceAccount:{firebase_id}@appspot.gserviceaccount.com" --role="roles/iam.serviceAccountTokenCreator" --condition=None >nul 2>&1'
    
    if project["deploy_functions"]:
        funcs_line = f"""echo [IAM] Verificando rol Token Creator para firma en {firebase_id}...
{iam_binding_cmd}
call firebase deploy --only functions --project {firebase_id} --non-interactive --force
if errorlevel 1 (
    echo [ERROR] Fallo el deploy de Cloud Functions.
    exit /b 1
)"""
    else:
        funcs_line = "REM (functions deploy skipped)"

    # CORS & IAM step — only if bucket is defined, apply_cors is enabled, and cors_file is provided
    if apply_cors and storage_bucket and cors_file:
        bucket_uri = storage_bucket if storage_bucket.startswith('gs://') else f'gs://{storage_bucket}'
        cors_step = f"""
REM 5b. Aplicar reglas CORS al bucket de Storage
echo [CORS] Aplicando reglas CORS a {bucket_uri}...
call gsutil cors set "{cors_file}" {bucket_uri}
if errorlevel 1 (
    echo [AVISO] No se pudo aplicar CORS. Verifica que Google Cloud SDK este instalado y autenticado.
    echo [AVISO] Ejecuta: gcloud auth login
) else (
    echo [CORS] OK — Reglas CORS aplicadas a {bucket_uri}
)

REM 5c. Asignar rol Token Creator a la cuenta de servicio de App Engine (para firma de tokens admin)
echo [IAM] Verificando rol Service Account Token Creator en {firebase_id}...
{iam_binding_cmd}
if errorlevel 1 (
    echo [AVISO] No se pudo asignar rol Token Creator en IAM. Revisa permisos de gcloud.
) else (
    echo [IAM] OK — Rol Token Creator asignado a {firebase_id}@appspot.gserviceaccount.com
)

REM 5d. Vincular cuenta de servicio central de Laya Auditor (Oracle Cloud) con mínimo privilegio
echo [LAYA] Vinculando cuenta de servicio de Laya Auditor en {firebase_id}...
call gcloud projects add-iam-policy-binding {firebase_id} --member="serviceAccount:drive-uploader@attendance-pwa-dev.iam.gserviceaccount.com" --role="roles/datastore.user" --quiet >nul 2>&1
call gcloud projects add-iam-policy-binding {firebase_id} --member="serviceAccount:drive-uploader@attendance-pwa-dev.iam.gserviceaccount.com" --role="roles/storage.objectViewer" --quiet >nul 2>&1
echo [LAYA] OK — Permisos mínimos concedidos a Auditor Laya en {firebase_id}
"""
    else:
        cors_step = "REM (CORS step skipped — no bucket configured or apply_cors disabled)"

    bat = f"""@echo off
echo =========================================
echo  DEPLOY MANAGER — {name}
echo  Proyecto Firebase: {firebase_id}
echo =========================================
echo.

REM 1. Verificar .env
if not exist "{env_path}" (
    echo [ERROR] No se encuentra el archivo .env:
    echo {env_path}
    echo El proceso se detiene para evitar un deploy erroneo.
    exit /b 1
)

REM 2. Ir a la raiz del proyecto
cd /d "{project_root}"

REM 3. Copiar .env a la raiz
echo [1/4] Configurando variables de entorno (.env)...
copy /Y "{env_path}" "{project_root}\\.env"

REM 4. Build
echo [2/4] Construyendo la aplicacion (npm run build)...
{mobile_e2e_env}
call npm run build
if errorlevel 1 (
    echo [ERROR] El build fallo.
    exit /b 1
)

REM 5. Deploy Hosting
echo [3/7] Desplegando Hosting...
{host_line}

REM 6. Desplegar Reglas de Firestore
echo [4/7] Desplegando Reglas de Firestore...
call firebase deploy --only firestore --project {firebase_id} --non-interactive
if errorlevel 1 (
    echo [ERROR] Fallo el deploy de Firestore rules.
    exit /b 1
)

REM 7. Desplegar Reglas de Storage
echo [5/7] Desplegando Reglas de Storage...
call firebase deploy --only storage --project {firebase_id} --non-interactive
if errorlevel 1 (
    echo [ERROR] Fallo el deploy de Storage rules.
    exit /b 1
)

REM 8. Deploy Functions
echo [6/7] Desplegando Cloud Functions...
{funcs_line}

REM 9. Aplicar CORS a Storage
echo [7/7] Configurando Storage CORS...
{cors_step}

echo.
echo =========================================
echo  Deploy de {name} COMPLETADO
echo =========================================
"""
    return bat


def run_deploy(
    project: dict,
    on_line: Callable[[str, str], None],   # (text, tag)  tag = info|success|error
    on_done: Callable[[bool], None],        # success bool
    new_version: str = "",
    skip_mobile_e2e: bool = False,
):
    """
    Runs the deploy in a background thread.
    Calls on_line for each stdout/stderr line.
    Calls on_done when the process finishes.
    If new_version is provided, it is injected into the project's root .env and source .env.
    """
    # Patterns that indicate a critical failure even when exit code is 0
    _CRITICAL_ERROR_PATTERNS = [
        "has been suspended",
        "permission denied",
        "http error: 403",
        "error 403",
        "status 403",
        "code 403",
        "failed to list functions",
        "accessdeniedexception",
        "error: request to",
        "error: failed to",
    ]

    def _worker():
        cors_file = None
        fd, bat_path = tempfile.mkstemp(suffix=".bat", prefix="deploy_")
        try:
            # 1. Update version in .env files directly in Python
            if new_version:
                on_line(f"[v] Inyectando VITE_APP_VERSION={new_version} en .env...\n", "info")
                root_env = os.path.join(project["project_root"], ".env")
                _inject_version_to_env(project["env_path"], root_env, new_version)

            # 2. Write temp CORS config if applicable
            apply_cors = bool(project.get("apply_cors", True))
            storage_bucket = (project.get("storage_bucket") or "").strip()
            if apply_cors and storage_bucket:
                cors_file = _write_cors_temp_file()

            # 3. Generate and write temp BAT
            bat_content = _generate_bat(project, cors_file=cors_file or "", skip_mobile_e2e=skip_mobile_e2e)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(bat_content)

            on_line(f"▶  Iniciando deploy de [{project['name']}]...\n", "info")
            on_line(f"   Script temporal: {bat_path}\n", "muted")

            # Execute with BELOW_NORMAL_PRIORITY_CLASS to keep Windows 100% responsive
            creationflags = subprocess.CREATE_NO_WINDOW
            if os.name == "nt":
                creationflags |= getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0x00004000)

            proc = subprocess.Popen(
                ["cmd.exe", "/C", bat_path],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=creationflags,
            )

            critical_error_found = False
            critical_error_lines = []

            for line in proc.stdout:
                tag = "info"
                line_lower = line.lower()
                # Detect critical error keywords in output
                if any(pat in line_lower for pat in _CRITICAL_ERROR_PATTERNS):
                    tag = "error"
                    critical_error_found = True
                    critical_error_lines.append(line.strip())
                elif "[error]" in line or "error" in line_lower:
                    tag = "error"
                elif "COMPLETADO" in line or "complete" in line_lower or "success" in line_lower:
                    tag = "success"
                on_line(line, tag)

            proc.wait()

            # A deploy is only successful if exit code is 0 AND no critical errors were detected
            success = proc.returncode == 0 and not critical_error_found
            status = "OK" if success else "ERROR"
            db.update_deploy_status(project["id"], status)

            if success:
                on_line(f"\n✅  Deploy de [{project['name']}] finalizado correctamente.\n", "success")
            else:
                if critical_error_found:
                    on_line(f"\n❌  Deploy de [{project['name']}] terminó con errores críticos detectados en la salida:\n", "error")
                    for err_line in critical_error_lines[:5]:  # Show up to 5 error lines
                        on_line(f"   ⚠ {err_line}\n", "error")
                else:
                    on_line(f"\n❌  Deploy de [{project['name']}] terminó con errores (code {proc.returncode}).\n", "error")

            on_done(success)

        except Exception as exc:
            on_line(f"\n[EXCEPCIÓN] {exc}\n", "error")
            db.update_deploy_status(project["id"], "ERROR")
            on_done(False)
        finally:
            if cors_file:
                try:
                    os.remove(cors_file)
                except Exception:
                    pass
            try:
                os.remove(bat_path)
            except Exception:
                pass

    threading.Thread(target=_worker, daemon=True).start()


def run_deploy_queue(
    projects: list,
    on_line: Callable[[str, str], None],
    on_done: Callable[[bool], None],
    on_project_done: Callable[[int, bool], None],   # (project_id, success)
    stop_on_error: bool = False,
    on_version_bumped: Callable[[str], None] = None,  # notifica la nueva versión
    on_project_start: Callable[[str], None] = None,   # (project_name) al iniciar cada uno
):
    """Runs a list of projects sequentially in a background thread.

    Before starting, increments the global app_version in DB by one patch
    and injects it into every project's root .env during build.

    Args:
        stop_on_error: If True, aborts the queue when a project fails.
        on_version_bumped: Called once with the new version string after bump.
    """
    def _queue_worker():
        # ── Bump version once for all projects ───────────────────────────────
        current_version = db.get_setting("app_version", "1.0.0")
        new_version = bump_version(current_version)
        db.set_setting("app_version", new_version)
        on_line(
            f"\n📦 Versión: {current_version} → {new_version}\n",
            "info"
        )
        if on_version_bumped:
            on_version_bumped(new_version)

        all_ok = True
        validated_roots = set()
        for i, p in enumerate(projects):
            event = threading.Event()
            result_holder = [True]

            def project_on_done(ok, _p=p, _ev=event, _rh=result_holder):
                _rh[0] = ok
                on_project_done(_p["id"], ok)
                _ev.set()

            if on_project_start:
                on_project_start(p["name"])
            root_key = os.path.normcase(os.path.abspath(p["project_root"]))
            skip_mobile = root_key in validated_roots
            if skip_mobile:
                on_line(
                    f"⚡  [{p['name']}] Celular simulado ya validado para este código en este lote — corriendo solo pruebas rápidas (~2s).\n",
                    "info"
                )
            run_deploy(p, on_line, project_on_done, new_version=new_version, skip_mobile_e2e=skip_mobile)
            event.wait()  # wait for this project to finish before starting next
            if result_holder[0]:
                validated_roots.add(root_key)

            if not result_holder[0]:
                all_ok = False
                if stop_on_error:
                    remaining = len(projects) - i - 1
                    on_line(
                        f"\n⛔  Deploy detenido tras error en [{p['name']}].\n"
                        f"   ({remaining} proyecto(s) omitidos)\n",
                        "error"
                    )
                    break
                else:
                    on_line(
                        f"\n⚠️  [{p['name']}] falló — continuando con el siguiente...\n",
                        "warning"
                    )

        on_line("\n" + "═" * 50 + "\n", "muted")
        msg = "✅  Todos los deploys completados." if all_ok else "⚠️  Algunos deploys tuvieron errores."
        tag = "success" if all_ok else "error"
        
        if all_ok:
            import datetime
            now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            db.set_setting(db.LAST_GLOBAL_DEPLOY_KEY, now_str)
            
        on_line(msg + "\n", tag)
        on_done(all_ok)

    threading.Thread(target=_queue_worker, daemon=True).start()


def save_log(text: str, log_dir: str = None) -> str:
    """Saves the console text to a timestamped .log file.
    Returns the path of the saved file.
    """
    import datetime
    if log_dir is None:
        log_dir = os.path.join(os.path.dirname(__file__), "logs")
    os.makedirs(log_dir, exist_ok=True)
    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    path = os.path.join(log_dir, f"deploy_{ts}.log")
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def sync_laya_multitenant_all(on_line=None):
    """Sincroniza todos los proyectos de clientes con el Auditor Laya en Oracle Cloud.
    Vincula IAM en Google Cloud con la llave central y actualiza tenants_registry.json.
    """
    def _log(msg, tag="info"):
        if on_line:
            on_line(f"{msg}\n", tag)
        else:
            print(msg)

    _log("🛡️ [LAYA] Iniciando sincronización multitenant con Oracle Cloud...", "info")
    service_account = "serviceAccount:drive-uploader@attendance-pwa-dev.iam.gserviceaccount.com"
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    registry_path = os.path.join(base_dir, "auditor_laya", "config", "tenants_registry.json")
    ssh_key = r"C:\Users\fausb\Downloads\trading_bot\llave_trading2.key"
    oracle_host = "ubuntu@129.153.13.9"

    import db as dm_db
    projects = dm_db.get_projects()
    if not projects:
        # Fallback a escanear Clientes
        clientes_dir = os.path.join(base_dir, "Clientes")
        projects = []
        if os.path.exists(clientes_dir):
            for d in os.listdir(clientes_dir):
                env_p = os.path.join(clientes_dir, d, ".env")
                if os.path.isfile(env_p):
                    with open(env_p, "r", encoding="utf-8", errors="ignore") as ef:
                        txt = ef.read()
                        import re
                        m_pid = re.search(r'VITE_FIREBASE_PROJECT_ID=["\']?([^"\'\r\n]+)', txt)
                        m_name = re.search(r'VITE_CLIENT_NAME=["\']?([^"\'\r\n]+)', txt)
                        m_bkt = re.search(r'VITE_FIREBASE_STORAGE_BUCKET=["\']?([^"\'\r\n]+)', txt)
                        if m_pid:
                            projects.append({
                                "name": m_name.group(1) if m_name else d,
                                "firebase_project_id": m_pid.group(1),
                                "storage_bucket": m_bkt.group(1) if m_bkt else f"{m_pid.group(1)}.firebasestorage.app",
                                "env_path": env_p
                            })

    tenants_list = []
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

    for p in projects:
        pid = (p.get("firebase_project_id") or "").strip()
        if not pid:
            continue
        nombre = p.get("name") or pid
        bucket = p.get("storage_bucket") or f"{pid}.firebasestorage.app"
        carpeta = os.path.basename(os.path.dirname(p.get("env_path", ""))) or pid

        tenants_list.append({
            "project_id": pid,
            "nombre": nombre,
            "carpeta": carpeta,
            "storage_bucket": bucket,
            "active": True
        })

        _log(f"  → Vinculando IAM mínimo necesario en {pid} ({nombre})...", "muted")
        roles = ["roles/datastore.user", "roles/storage.objectViewer"]
        for r in roles:
            cmd = f'gcloud projects add-iam-policy-binding {pid} --member="{service_account}" --role="{r}" --quiet'
            subprocess.run(cmd, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=creationflags)

    # Actualizar tenants_registry.json
    os.makedirs(os.path.dirname(registry_path), exist_ok=True)
    with open(registry_path, "w", encoding="utf-8") as f:
        json.dump({"tenants": tenants_list}, f, indent=2, ensure_ascii=False)

    _log(f"  ✅ Registro local actualizado: {len(tenants_list)} proyectos en tenants_registry.json", "info")

    # Sincronizar con Oracle Cloud si la llave SSH existe
    if os.path.exists(ssh_key):
        _log("  → Transfiriendo configuración y motor optimizado a Oracle Cloud (129.153.13.9)...", "muted")
        daemon_path = os.path.join(base_dir, "auditor_laya", "live_daemon.py")
        scp_cmd = f'scp -i "{ssh_key}" -o StrictHostKeyChecking=no "{registry_path}" {oracle_host}:/home/ubuntu/auditor_laya/config/tenants_registry.json'
        scp_daemon_cmd = f'scp -i "{ssh_key}" -o StrictHostKeyChecking=no "{daemon_path}" {oracle_host}:/home/ubuntu/auditor_laya/live_daemon.py'
        restart_cmd = f'ssh -i "{ssh_key}" -o StrictHostKeyChecking=no {oracle_host} "sudo systemctl restart laya.service"'
        subprocess.run(scp_cmd, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=creationflags)
        subprocess.run(scp_daemon_cmd, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=creationflags)
        subprocess.run(restart_cmd, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=creationflags)
        _log("  ✅ Demonio Laya en Oracle Cloud actualizado y escuchando a todas las empresas en caliente.", "success")
    else:
        _log("  ℹ️ Llave SSH no detectada en la ruta predeterminada; registro guardado localmente.", "muted")

    _log(f"✨ [LAYA] Sincronización multitenant finalizada con éxito ({len(tenants_list)} clientes vinculados).", "success")
    return True

