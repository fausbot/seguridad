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


def _clear_schedule_settings() -> None:
    """Clears scheduled task settings in SQLite DB without invoking PowerShell."""
    db.set_setting(SETTING_PROJECTS, "")
    db.set_setting(SETTING_TARGET_TIME, "")
    db.set_setting(SETTING_SUSPEND, "1")
    db.set_setting(SETTING_SCREEN_OFF, "1")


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

        clean_project_ids = []
        for pid in project_ids:
            try:
                clean_project_ids.append(int(pid))
            except (ValueError, TypeError):
                pass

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

        # Validación con margen mínimo de 1 minuto para evitar condiciones de carrera
        if run_dt <= now + timedelta(minutes=1):
            return False, f"La fecha y hora elegida ({display_str}) está demasiado cerca o ya pasó. Programa al menos con 1 minuto de antelación."

        runner_script = get_python_runner_path()
        runner_dir = os.path.dirname(runner_script)
        python_exe = get_python_exe()

        # Quoting seguro contra apóstrofes en nombres de carpetas o usuarios
        q_task = _ps_quote(TASK_NAME)
        q_py = _ps_quote(python_exe)
        q_script = _ps_quote(runner_script)
        q_dir = _ps_quote(runner_dir)

        # Forzar UTF-8 en PowerShell y silenciar warnings
        # Detener la tarea previa antes de desregistrarla
        ps_cmd = f"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
$ProgressPreference = 'SilentlyContinue'
$WarningPreference  = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
$taskName = '{q_task}'

Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

$action = New-ScheduledTaskAction -Execute '{q_py}' -Argument '"{q_script}"' -WorkingDirectory '{q_dir}'
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date -Year {run_dt.year} -Month {run_dt.month} -Day {run_dt.day} -Hour {run_dt.hour} -Minute {run_dt.minute} -Second 0)
$settings = New-ScheduledTaskSettingsSet -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -Priority 4 -ExecutionTimeLimit (New-TimeSpan -Hours 4)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Deploy Manager Despliegue Nocturno Automatico' -Force
"""

        result = subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )

        if result.returncode != 0:
            err_msg = result.stderr.strip() or result.stdout.strip()
            return False, f"Error de Windows al registrar tarea: {err_msg}"

        # Guardar en BD con protección ante excepciones
        try:
            db.set_setting(SETTING_PROJECTS, json.dumps(clean_project_ids))
            db.set_setting(SETTING_TARGET_TIME, run_dt.strftime("%Y-%m-%d %H:%M:%S"))
            db.set_setting(SETTING_SUSPEND, "1" if suspend_after else "0")
            db.set_setting(SETTING_SCREEN_OFF, "1" if screen_off else "0")
        except Exception as e:
            logger.exception("Error guardando settings de programación en base de datos")
            cancel_schedule()
            return False, f"La tarea se registró en Windows, pero ocurrió un error al guardar la configuración: {e}"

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

Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
"""
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )

        _clear_schedule_settings()

        if res.returncode != 0:
            err = res.stderr.strip() or res.stdout.strip()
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
        # Comprobación segura de NextRunTime contra [DateTime]::MinValue y supresión de warnings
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
        State = $task.State.ToString()
        NextRunTime = $nextRun
        WakeToRun = $task.Settings.WakeToRun
    }} | ConvertTo-Json -Compress
}} else {{
    Write-Output 'null'
}}
"""
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )

        output = res.stdout.strip().lstrip("\ufeff")

        # 1. Confirmación positiva: la tarea NO existe en Windows
        if output == "null":
            if (
                db.get_setting(SETTING_TARGET_TIME, "").strip()
                or db.get_setting(SETTING_PROJECTS, "").strip()
            ):
                _clear_schedule_settings()
            return status

        # 2. Salida vacía o error transitorio de PowerShell: NO destruir configuración
        if not output or res.returncode != 0:
            return status

        data = json.loads(output)
        state = str(data.get("State") or "").strip()
        next_run_raw = data.get("NextRunTime")
        next_run_str = "" if next_run_raw is None else str(next_run_raw).strip()

        now = datetime.now()
        next_dt = None
        if next_run_str:
            for fmt in ("%Y-%m-%d %H:%M:%S", "%m/%d/%Y %H:%M:%S", "%d/%m/%Y %H:%M:%S"):
                try:
                    next_dt = datetime.strptime(next_run_str, fmt)
                    next_run_str = next_dt.strftime("%Y-%m-%d %H:%M:%S")
                    break
                except Exception:
                    pass

        is_future_run = bool(next_dt and next_dt > now)
        # Margen de tolerancia de 5 minutos para tareas en proceso de disparo
        is_imminent = bool(next_dt and next_dt >= now - timedelta(minutes=5))

        db_target = db.get_setting(SETTING_TARGET_TIME, "").strip()
        db_future = False
        if db_target:
            try:
                dt_db = datetime.strptime(db_target, "%Y-%m-%d %H:%M:%S")
                db_future = dt_db > now
            except Exception:
                db_future = False

        # Lógica de estado no destructiva con control de expiración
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
            else:
                # Tarea Ready pero claramente vencida hace más de 5 minutos
                cancel_schedule()
                status["is_scheduled"] = False
                status["next_run"] = ""
        elif state == "Disabled":
            cancel_schedule()
            status["is_scheduled"] = False
            status["next_run"] = ""
        else:
            # Estado desconocido: no destruir, pero no marcar activa
            status["is_scheduled"] = False
            status["next_run"] = ""

        if status["is_scheduled"]:
            raw_pids = db.get_setting(SETTING_PROJECTS, "")
            if raw_pids:
                try:
                    pids = json.loads(raw_pids)
                except Exception:
                    pids = []

                if not isinstance(pids, list):
                    pids = []

                clean_pids = []
                for pid in pids:
                    try:
                        clean_pids.append(int(pid))
                    except (TypeError, ValueError):
                        pass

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
    except Exception:
        return None
