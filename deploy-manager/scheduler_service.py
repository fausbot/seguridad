"""
scheduler_service.py — Service for managing scheduled/nightly deployment tasks in Windows.
Uses Windows Task Scheduler via PowerShell with Wake-To-Run and screen-off features.
"""
from __future__ import annotations

import os
import sys
import json
import logging
import subprocess
from datetime import datetime, timedelta
import db

logger = logging.getLogger(__name__)

TASK_NAME = "DeployManager_NightlyTask"
SETTING_PROJECTS = "scheduled_deploy_projects"
SETTING_TARGET_TIME = "scheduled_deploy_target_time"
SETTING_SUSPEND = "scheduled_deploy_suspend"
SETTING_SCREEN_OFF = "scheduled_deploy_screen_off"
SETTING_LAST_RESULT = "last_scheduled_deploy_result"

BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def _ps_quote(s: str) -> str:
    """Escapes single quotes for PowerShell single-quoted string literals."""
    return str(s).replace("'", "''")


def _is_daemon_running() -> bool:
    """Checks if nightly_daemon process is alive."""
    pid_file = os.path.join(BASE_DIR, "nightly_daemon.pid")
    if not os.path.exists(pid_file):
        return False
    try:
        with open(pid_file, "r") as f:
            pid = int(f.read().strip())
        if os.name == "nt":
            import ctypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            h_proc = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if h_proc:
                exit_code = ctypes.c_ulong()
                ctypes.windll.kernel32.GetExitCodeProcess(h_proc, ctypes.byref(exit_code))
                ctypes.windll.kernel32.CloseHandle(h_proc)
                return exit_code.value == 259  # STILL_ACTIVE
            return False
        else:
            os.kill(pid, 0)
            return True
    except Exception:
        return False


def _start_nightly_daemon() -> None:
    """Launches nightly_daemon.py as a detached background process."""
    if _is_daemon_running():
        return
    _stop_nightly_daemon()
    daemon_script = os.path.join(BASE_DIR, "nightly_daemon.py")
    if not os.path.exists(daemon_script):
        return
    py_exe = get_python_exe()
    try:
        creationflags = 0
        if os.name == "nt":
            creationflags = subprocess.CREATE_NO_WINDOW | getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
        subprocess.Popen(
            [py_exe, daemon_script],
            cwd=BASE_DIR,
            creationflags=creationflags,
            close_fds=True,
        )
        logger.info("nightly_daemon iniciado en segundo plano")
    except Exception as e:
        logger.warning("No se pudo iniciar nightly_daemon: %s", e)


def _stop_nightly_daemon() -> None:
    """Stops any running nightly_daemon process using its PID file."""
    pid_file = os.path.join(BASE_DIR, "nightly_daemon.pid")
    if os.path.exists(pid_file):
        try:
            with open(pid_file, "r") as f:
                pid = int(f.read().strip())
            if os.name == "nt":
                subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True, timeout=5)
            else:
                os.kill(pid, 15)
        except Exception:
            pass
        try:
            if os.path.exists(pid_file):
                os.remove(pid_file)
        except Exception:
            pass


def _clear_schedule_settings() -> None:
    """Clears scheduled task settings in SQLite DB without invoking PowerShell."""
    db.set_setting(SETTING_PROJECTS, "")
    db.set_setting(SETTING_TARGET_TIME, "")
    db.set_setting(SETTING_SUSPEND, "1")
    db.set_setting(SETTING_SCREEN_OFF, "1")
    _stop_nightly_daemon()


def get_python_runner_path() -> str:
    """Returns the absolute path to scheduled_runner.py."""
    return os.path.join(BASE_DIR, "scheduled_runner.py")


def get_python_exe() -> str:
    """Returns pythonw.exe if available (for headless execution), or python.exe."""
    exe_dir = os.path.dirname(sys.executable)
    pythonw = os.path.join(exe_dir, "pythonw.exe")
    if os.path.exists(pythonw):
        return pythonw
    return sys.executable


def _run_powershell(ps_cmd: str, timeout: int = 15) -> subprocess.CompletedProcess:
    """Helper centralizado para ejecutar PowerShell de forma consistente."""
    return subprocess.run(
        [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy", "Bypass",
            "-Command", ps_cmd,
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )


def schedule_deploy(
    project_ids: list[int],
    hour: int = 4,
    minute: int = 30,
    target_date: str = "",  # "YYYY-MM-DD" or empty for next occurrence
    suspend_after: bool = True,
    screen_off: bool = True,
) -> tuple[bool, str]:
    """
    Creates or updates a scheduled wake-up task in Windows Task Scheduler.
    Saves project IDs and flags in DB only after successful registration.
    """
    try:
        # Validación estricta de parámetros
        if not (0 <= hour <= 23):
            return False, f"Hora inválida ({hour}). Debe estar entre 0 y 23."
        if not (0 <= minute <= 59):
            return False, f"Minuto inválido ({minute}). Debe estar entre 0 y 59."

        if not project_ids:
            return False, "No se seleccionó ningún proyecto para desplegar."

        clean_project_ids: list[int] = []
        for pid in project_ids:
            try:
                clean_project_ids.append(int(pid))
            except (ValueError, TypeError):
                continue

        if not clean_project_ids:
            return False, "Los identificadores de proyectos no son válidos."

        now = datetime.now()
        if target_date:
            try:
                base_date = datetime.strptime(target_date, "%Y-%m-%d")
                run_dt = base_date.replace(hour=hour, minute=minute, second=0, microsecond=0)
            except ValueError:
                return False, f"Formato de fecha inválido: {target_date}. Use YYYY-MM-DD."
        else:
            candidate = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
            if candidate <= now:
                candidate += timedelta(days=1)
            run_dt = candidate

        display_str = run_dt.strftime("%Y-%m-%d %I:%M %p")

        # Margen mínimo de 1 minuto para evitar condiciones de carrera
        if run_dt <= now + timedelta(minutes=1):
            return False, (
                f"La fecha y hora elegida ({display_str}) está demasiado cerca o ya pasó. "
                "Programa al menos con 1 minuto de antelación."
            )

        runner_script = get_python_runner_path()
        runner_dir = os.path.dirname(runner_script)
        python_exe = get_python_exe()

        q_task = _ps_quote(TASK_NAME)
        q_py = _ps_quote(python_exe)
        q_script = _ps_quote(runner_script)
        q_dir = _ps_quote(runner_dir)

        # PowerShell limpio y defensivo
        ps_cmd = f"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
$ProgressPreference = 'SilentlyContinue'
$WarningPreference  = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
$taskName = '{q_task}'

# Detener y eliminar tarea previa si existe
Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Out-Null
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null

$action = New-ScheduledTaskAction `
    -Execute '{q_py}' `
    -Argument '"{q_script}"' `
    -WorkingDirectory '{q_dir}'

$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date `
    -Year {run_dt.year} -Month {run_dt.month} -Day {run_dt.day} `
    -Hour {run_dt.hour} -Minute {run_dt.minute} -Second 0)

$settings = New-ScheduledTaskSettingsSet `
    -WakeToRun `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -Priority 4 `
    -ExecutionTimeLimit (New-TimeSpan -Hours 4)

$principal = New-ScheduledTaskPrincipal `
    -UserId $env:USERNAME `
    -LogonType Interactive `
    -RunLevel Limited

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description 'Deploy Manager - Despliegue Nocturno Automático' `
    -Force | Out-Null
"""

        result = _run_powershell(ps_cmd, timeout=15)

        if result.returncode != 0:
            err_msg = (result.stderr or result.stdout or "").strip()
            return False, f"Error de Windows al registrar tarea: {err_msg}"

        # Guardar configuración en BD
        try:
            db.set_setting(SETTING_PROJECTS, json.dumps(clean_project_ids))
            db.set_setting(SETTING_TARGET_TIME, run_dt.strftime("%Y-%m-%d %H:%M:%S"))
            db.set_setting(SETTING_SUSPEND, "1" if suspend_after else "0")
            db.set_setting(SETTING_SCREEN_OFF, "1" if screen_off else "0")
            # Iniciar daemon de guardia en segundo plano para Modern Standby (S0)
            _start_nightly_daemon()
        except Exception as e:
            logger.exception("Error guardando settings de programación en base de datos")
            # Intentamos limpiar la tarea de Windows para no dejar estado inconsistente
            cancel_ok, cancel_msg = cancel_schedule()
            if cancel_ok:
                return False, (
                    f"La tarea se registró en Windows, pero falló al guardar la configuración "
                    f"({e}). La tarea fue cancelada automáticamente."
                )
            else:
                return False, (
                    f"La tarea se registró en Windows, pero falló al guardar la configuración "
                    f"({e}). Además no se pudo cancelar la tarea: {cancel_msg}"
                )

        return True, f"Despliegue nocturno programado con éxito para el {display_str}."

    except Exception as e:
        logger.exception("Excepción al programar despliegue")
        return False, f"Excepción al programar despliegue: {str(e)}"


def cancel_schedule() -> tuple[bool, str]:
    """Cancels and deletes the scheduled task from Windows Task Scheduler."""
    try:
        q_task = _ps_quote(TASK_NAME)
        ps_cmd = f"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
$ProgressPreference = 'SilentlyContinue'
$WarningPreference  = 'SilentlyContinue'
$taskName = '{q_task}'

Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Out-Null
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
"""
        res = _run_powershell(ps_cmd, timeout=10)

        # Siempre limpiamos la BD y detenemos el daemon, aunque Windows falle
        _clear_schedule_settings()
        _stop_nightly_daemon()

        if res.returncode != 0:
            err = (res.stderr or res.stdout or "").strip()
            return False, f"Error al cancelar la tarea en Windows: {err}"

        return True, "Programación de despliegue cancelada exitosamente."

    except Exception as e:
        logger.exception("Excepción en cancel_schedule")
        _clear_schedule_settings()
        return False, f"Error al cancelar la programación: {str(e)}"


def get_schedule_status() -> dict:
    """
    Checks whether the task is currently registered and ready in Windows Task Scheduler.
    Returns a dict with state details.
    """
    status = {
        "is_scheduled": False,
        "task_name": TASK_NAME,
        "next_run": "",
        "project_ids": [],
        "project_names": [],
        "suspend_after": True,
        "screen_off": True,
    }

    try:
        q_task = _ps_quote(TASK_NAME)
        ps_cmd = f"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
$ProgressPreference = 'SilentlyContinue'
$WarningPreference  = 'SilentlyContinue'

$task = Get-ScheduledTask -TaskName '{q_task}' -ErrorAction SilentlyContinue
if ($task) {{
    $info = Get-ScheduledTaskInfo -TaskName '{q_task}' -ErrorAction SilentlyContinue
    $nextRun = ''
    if ($info -and $info.NextRunTime -and $info.NextRunTime -gt [DateTime]::MinValue) {{
        $nextRun = $info.NextRunTime.ToString('yyyy-MM-dd HH:mm:ss')
    }}
    [PSCustomObject]@{{
        State       = $task.State.ToString()
        NextRunTime = $nextRun
        WakeToRun   = $task.Settings.WakeToRun
    }} | ConvertTo-Json -Compress
}} else {{
    Write-Output 'null'
}}
"""
        res = _run_powershell(ps_cmd, timeout=10)
        output = (res.stdout or "").strip().lstrip("\ufeff")

        # 1. La tarea no existe en Windows
        if output == "null":
            if (
                db.get_setting(SETTING_TARGET_TIME, "").strip()
                or db.get_setting(SETTING_PROJECTS, "").strip()
            ):
                _clear_schedule_settings()
            return status

        # 2. Error o salida vacía → no tocamos la configuración
        if not output or res.returncode != 0:
            return status

        try:
            data = json.loads(output)
        except json.JSONDecodeError:
            logger.warning("Respuesta JSON inválida de PowerShell en get_schedule_status: %s", output)
            return status

        state = str(data.get("State") or "").strip()
        next_run_raw = data.get("NextRunTime")
        next_run_str = "" if next_run_raw is None else str(next_run_raw).strip()

        now = datetime.now()
        next_dt: datetime | None = None

        if next_run_str:
            # Priorizamos el formato ISO que forzamos en PowerShell
            for fmt in ("%Y-%m-%d %H:%M:%S", "%m/%d/%Y %H:%M:%S", "%d/%m/%Y %H:%M:%S"):
                try:
                    next_dt = datetime.strptime(next_run_str, fmt)
                    next_run_str = next_dt.strftime("%Y-%m-%d %H:%M:%S")
                    break
                except ValueError:
                    continue

        is_future_run = bool(next_dt and next_dt > now)
        is_imminent = bool(next_dt and next_dt >= now - timedelta(minutes=5))

        db_target = db.get_setting(SETTING_TARGET_TIME, "").strip()
        db_future = False
        if db_target:
            try:
                dt_db = datetime.strptime(db_target, "%Y-%m-%d %H:%M:%S")
                db_future = dt_db > now
            except ValueError:
                db_future = False

        # Decisión de estado (no destructiva)
        if state == "Running":
            status["is_scheduled"] = True
            status["next_run"] = "En ejecución..."
        elif state == "Queued":
            status["is_scheduled"] = True
            status["next_run"] = next_run_str or "En cola..."
        elif state == "Ready":
            if is_future_run or is_imminent or (next_dt is None and db_future):
                status["is_scheduled"] = True
                status["next_run"] = next_run_str or db_target
                # Asegurar que el daemon esté activo si hay una tarea futura programada
                if (is_future_run or db_future) and not _is_daemon_running():
                    _start_nightly_daemon()
            else:
                # Tarea Ready pero claramente vencida
                cancel_schedule()
                status["is_scheduled"] = False
                status["next_run"] = ""
        elif state == "Disabled":
            cancel_schedule()
            status["is_scheduled"] = False
            status["next_run"] = ""
        else:
            # Estado desconocido: no destruimos, pero no marcamos como activa
            status["is_scheduled"] = False
            status["next_run"] = ""

        # Cargar siempre los datos de la BD cuando la tarea se considera activa
        if status["is_scheduled"]:
            raw_pids = db.get_setting(SETTING_PROJECTS, "")
            clean_pids: list[int] = []
            if raw_pids:
                try:
                    pids = json.loads(raw_pids)
                    if isinstance(pids, list):
                        for pid in pids:
                            try:
                                clean_pids.append(int(pid))
                            except (TypeError, ValueError):
                                continue
                except (json.JSONDecodeError, TypeError):
                    clean_pids = []

            status["project_ids"] = clean_pids

            names = []
            for pid in clean_pids:
                p = db.get_project(pid)
                if isinstance(p, dict):
                    name = p.get("name")
                    if name:
                        names.append(name)
            status["project_names"] = names

            status["suspend_after"] = db.get_setting(SETTING_SUSPEND, "1") == "1"
            status["screen_off"] = db.get_setting(SETTING_SCREEN_OFF, "1") == "1"

    except Exception:
        logger.exception("Error al consultar el estado de la tarea programada en Windows")

    return status


def get_last_scheduled_result() -> dict | None:
    """Returns the parsed dict of the last scheduled deployment result, if any."""
    raw = db.get_setting(SETTING_LAST_RESULT, "")
    if not raw:
        return None
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else None
    except (json.JSONDecodeError, TypeError):
        return None
