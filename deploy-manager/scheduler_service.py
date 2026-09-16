"""
scheduler_service.py — Service for managing scheduled/nightly deployment tasks in Windows.
Uses Windows Task Scheduler via PowerShell with Wake-To-Run and screen-off features.
"""
from __future__ import annotations

import os
import sys
import json
import subprocess
from datetime import datetime, timedelta
import db

TASK_NAME = "DeployManager_NightlyTask"
SETTING_PROJECTS = "scheduled_deploy_projects"
SETTING_TARGET_TIME = "scheduled_deploy_target_time"
SETTING_SUSPEND = "scheduled_deploy_suspend"
SETTING_SCREEN_OFF = "scheduled_deploy_screen_off"
SETTING_LAST_RESULT = "last_scheduled_deploy_result"


def _ps_quote(s: str) -> str:
    """Escapes single quotes for PowerShell single-quoted string literals."""
    return str(s).replace("'", "''")


def get_python_runner_path() -> str:
    """Returns the absolute path to scheduled_runner.py."""
    return os.path.abspath(os.path.join(os.path.dirname(__file__), "scheduled_runner.py"))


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

        # Validación estricta: nunca permitir programar fechas pasadas
        if run_dt <= now:
            return False, f"La fecha y hora elegida ({display_str}) ya pasó. Selecciona una fecha u hora futura."

        runner_script = get_python_runner_path()
        runner_dir = os.path.dirname(runner_script)
        python_exe = get_python_exe()

        # Quoting seguro contra apóstrofes en nombres de carpetas o usuarios
        q_task = _ps_quote(TASK_NAME)
        q_py = _ps_quote(python_exe)
        q_script = _ps_quote(runner_script)
        q_dir = _ps_quote(runner_dir)

        # Forzar UTF-8 en PowerShell y en Python para evitar UnicodeDecodeError con tildes
        # ExecutionTimeLimit ampliado a 4 horas para soportar despliegues completos
        ps_cmd = f"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$taskName = '{q_task}'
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

        # Guardar en BD ÚNICAMENTE cuando Windows Task Scheduler confirmó el registro
        db.set_setting(SETTING_PROJECTS, json.dumps(clean_project_ids))
        db.set_setting(SETTING_TARGET_TIME, run_dt.strftime("%Y-%m-%d %H:%M:%S"))
        db.set_setting(SETTING_SUSPEND, "1" if suspend_after else "0")
        db.set_setting(SETTING_SCREEN_OFF, "1" if screen_off else "0")

        return True, f"Despliegue nocturno programado con éxito para el {display_str}."

    except Exception as e:
        return False, f"Excepción al programar despliegue: {str(e)}"


def cancel_schedule() -> tuple[bool, str]:
    """Cancels and deletes the scheduled task from Windows Task Scheduler."""
    try:
        q_task = _ps_quote(TASK_NAME)
        ps_cmd = f"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
$taskName = '{q_task}'
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
"""
        subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )

        # Limpiar ajustes en BD completamente (sin dejar ajustes fantasmas)
        db.set_setting(SETTING_PROJECTS, "")
        db.set_setting(SETTING_TARGET_TIME, "")
        db.set_setting(SETTING_SUSPEND, "1")
        db.set_setting(SETTING_SCREEN_OFF, "1")

        return True, "Programación de despliegue cancelada exitosamente."
    except Exception as e:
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
        # Comprobación segura de NextRunTime contra [DateTime]::MinValue
        ps_cmd = f"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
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

        output = res.stdout.strip()
        if not output or output == "null":
            # Si no hay tarea en Windows pero sí quedaron registros en BD, sincronizar
            if db.get_setting(SETTING_TARGET_TIME, "").strip():
                cancel_schedule()
            return status

        data = json.loads(output)
        state = data.get("State") or ""
        next_run_raw = data.get("NextRunTime")
        next_run_str = "" if next_run_raw is None else str(next_run_raw).strip()

        is_future_run = False
        if next_run_str:
            for fmt in ("%Y-%m-%d %H:%M:%S", "%m/%d/%Y %H:%M:%S", "%d/%m/%Y %H:%M:%S"):
                try:
                    dt_next = datetime.strptime(next_run_str, fmt)
                    if dt_next > datetime.now():
                        is_future_run = True
                        next_run_str = dt_next.strftime("%Y-%m-%d %H:%M:%S")
                        break
                except Exception:
                    pass

        db_target = db.get_setting(SETTING_TARGET_TIME, "").strip()
        if not is_future_run and db_target:
            try:
                dt_db = datetime.strptime(db_target, "%Y-%m-%d %H:%M:%S")
                if dt_db > datetime.now():
                    is_future_run = True
                    next_run_str = db_target
            except Exception:
                pass

        # Lógica de estado no destructiva: nunca cancelar tareas en ejecución o en cola
        if state == "Running":
            status["is_scheduled"] = True
            status["next_run"] = "En ejecución..."
        elif state == "Queued":
            status["is_scheduled"] = True
            status["next_run"] = next_run_str or "En cola..."
        elif state == "Ready" and is_future_run:
            status["is_scheduled"] = True
            status["next_run"] = next_run_str
        elif state == "Ready" and not is_future_run and next_run_str:
            status["is_scheduled"] = True
            status["next_run"] = next_run_str
        else:
            # Solo cancelar si la tarea está explícitamente deshabilitada o expirada
            if state in ("Disabled", ""):
                cancel_schedule()
            status["is_scheduled"] = False
            status["next_run"] = ""

        if status["is_scheduled"]:
            raw_pids = db.get_setting(SETTING_PROJECTS, "")
            if raw_pids:
                try:
                    pids = json.loads(raw_pids)
                    status["project_ids"] = pids
                    names = []
                    for pid in pids:
                        p = db.get_project(pid)
                        if p:
                            names.append(p["name"])
                    status["project_names"] = names
                except Exception:
                    pass

            status["suspend_after"] = db.get_setting(SETTING_SUSPEND, "1") == "1"
            status["screen_off"] = db.get_setting(SETTING_SCREEN_OFF, "1") == "1"

    except Exception:
        pass

    return status


def get_last_scheduled_result() -> dict | None:
    """Returns the parsed dict of the last scheduled deployment result, if any."""
    raw = db.get_setting(SETTING_LAST_RESULT, "")
    if not raw:
        return None
    try:
        return json.loads(raw)
    except Exception:
        return None
