"""
scheduled_runner.py — Headless runner for scheduled nightly deployments.
Executed automatically by Windows Task Scheduler at the designated time (e.g. 4:30 AM).
Features:
- Enforces screen-off state via Windows API to keep room dark.
- Runs build and deployments sequentially for scheduled projects.
- Writes comprehensive execution log.
- Saves result metadata to SQLite.
- Re-suspends the machine upon completion to save power.
"""
import os
import sys
import time
import json
import threading
import subprocess
from datetime import datetime

# Add deploy-manager directory to sys.path
sys.path.insert(0, os.path.dirname(__file__))

import db
import deploy_engine
import scheduler_service


def prevent_sleep():
    """Tells Windows not to suspend the system or throttle CPU/network while running."""
    try:
        import ctypes
        ES_CONTINUOUS = 0x80000000
        ES_SYSTEM_REQUIRED = 0x00000001
        # DO NOT use ES_AWAYMODE_REQUIRED on Modern Standby machines as it causes power state conflicts
        ctypes.windll.kernel32.SetThreadExecutionState(
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        )
    except Exception as e:
        print(f"[Aviso] No se pudo fijar SetThreadExecutionState: {e}")


def restore_sleep():
    """Restores default Windows sleep behavior."""
    try:
        import ctypes
        ES_CONTINUOUS = 0x80000000
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS)
    except Exception:
        pass


def suspend_machine():
    """Suspends the computer (Sleep) using Windows PowrProf API safely via ctypes."""
    try:
        restore_sleep()
        time.sleep(5)  # Grace period to flush files to disk
        import ctypes
        powrprof = ctypes.windll.powrprof
        powrprof.SetSuspendState.argtypes = [ctypes.c_bool, ctypes.c_bool, ctypes.c_bool]
        powrprof.SetSuspendState.restype = ctypes.c_bool
        # SetSuspendState(bHibernate=False, bForce=False, bWakeupEventsDisabled=False)
        success = powrprof.SetSuspendState(False, False, False)
        if not success:
            print("[Aviso] SetSuspendState no pudo suspender el equipo.")
    except Exception as e:
        print(f"[Aviso] Error al suspender equipo: {e}")



_deploy_lock_file = None


def acquire_deploy_lock() -> bool:
    """Acquires an exclusive OS-level file lock to prevent duplicate runs."""
    global _deploy_lock_file
    if os.name != "nt":
        return True
    import msvcrt
    lock_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "scheduled_deploy.lock")
    try:
        f = open(lock_path, "a+b")
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        _deploy_lock_file = f
        return True
    except (IOError, OSError):
        return False


def release_deploy_lock() -> None:
    """Releases the exclusive file lock."""
    global _deploy_lock_file
    if _deploy_lock_file:
        try:
            import msvcrt
            msvcrt.locking(_deploy_lock_file.fileno(), msvcrt.LK_UNLCK, 1)
            _deploy_lock_file.close()
        except Exception:
            pass
        _deploy_lock_file = None
        lock_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "scheduled_deploy.lock")
        try:
            if os.path.exists(lock_path):
                os.remove(lock_path)
        except Exception:
            pass


def main():
    os.chdir(os.path.dirname(os.path.abspath(__file__)))

    # Candado atómico: evitar ejecuciones concurrentes / duplicadas
    if not acquire_deploy_lock():
        try:
            print("[AVISO] Ya hay otro despliegue nocturno en ejecución. Abortando instancia duplicada.")
        except Exception:
            pass
        return

    try:
        prevent_sleep()
        db.init_db()

        # Cancelar de inmediato la tarea de Task Scheduler para evitar disparos tardíos duplicados
        try:
            scheduler_service.cancel_schedule()
        except Exception:
            pass

        # 1. Check screen-off preference
        screen_off = db.get_setting(scheduler_service.SETTING_SCREEN_OFF, "1") == "1"

        # 2. Setup log file
        logs_dir = os.path.join(os.path.dirname(__file__), "logs")
        os.makedirs(logs_dir, exist_ok=True)
        start_dt = datetime.now()
        log_filename = f"deploy_nocturno_{start_dt.strftime('%Y%m%d_%H%M%S')}.log"
        log_path = os.path.join(logs_dir, log_filename)

        log_file = open(log_path, "w", encoding="utf-8")

        def log(text: str):
            try:
                print(text, end="")
            except Exception:
                pass
            log_file.write(text)
            log_file.flush()

        log("=" * 70 + "\n")
        log("  DEPLOY MANAGER — DESPLIEGUE NOCTURNO AUTOMÁTICO\n")
        log(f"  Fecha y Hora de Inicio: {start_dt.strftime('%Y-%m-%d %H:%M:%S')}\n")
        log(f"  Modo Pantalla: {'Ahorro pasivo' if screen_off else 'Normal'}\n")
        log("=" * 70 + "\n\n")

        # 3. Read scheduled projects
        raw_pids = db.get_setting(scheduler_service.SETTING_PROJECTS, "")
        projects = []
        if raw_pids:
            try:
                pids = json.loads(raw_pids)
                for pid in pids:
                    p = db.get_project(pid)
                    if p:
                        projects.append(p)
            except Exception as e:
                log(f"[ERROR] Error al leer lista de proyectos programados: {e}\n")

        if not projects:
            # Fallback: if no specific list, load all projects marked as active
            log("[AVISO] No se encontraron IDs específicos programados. Cargando todos los proyectos...\n")
            projects = db.get_all_projects()

        if not projects:
            log("[ERROR] No hay proyectos configurados en la base de datos para desplegar. Abortando.\n")
            log_file.close()
            scheduler_service.cancel_schedule()
            return

        proj_names = [p["name"] for p in projects]
        log(f"Proyectos a desplegar ({len(projects)}): {', '.join(proj_names)}\n\n")

        # 4. Execute deploy queue synchronously
        done_event = threading.Event()
        final_success = [False]

        def on_line(text, tag):
            prefix = f"[{tag.upper()}] " if tag in ("error", "warning") else ""
            log(f"{prefix}{text}")

        def on_all_done(success):
            final_success[0] = success
            done_event.set()

        def on_project_done(project_id, success):
            p = db.get_project(project_id)
            pname = p["name"] if p else f"ID {project_id}"
            status_txt = "EXITOSO" if success else "FALLIDO"
            log(f"\n--- Resultado [{pname}]: {status_txt} ---\n\n")

        log("Iniciando cola de compilación y despliegue...\n")
        deploy_engine.run_deploy_queue(
            projects,
            on_line=on_line,
            on_done=on_all_done,
            on_project_done=on_project_done,
            stop_on_error=False,
        )

        # Wait for queue worker to finish
        done_event.wait()

        end_dt = datetime.now()
        duration = end_dt - start_dt

        log("\n" + "=" * 70 + "\n")
        log(f"  DESPLIEGUE NOCTURNO FINALIZADO\n")
        log(f"  Hora de Fin : {end_dt.strftime('%Y-%m-%d %H:%M:%S')}\n")
        log(f"  Duración    : {str(duration).split('.')[0]}\n")
        log(f"  Resultado   : {'TODOS COMPLETADOS CON ÉXITO ✅' if final_success[0] else 'COMPLETADO CON ALGUNOS ERRORES ⚠️'}\n")
        log("=" * 70 + "\n")
        log_file.close()

        # 5. Save metadata result to DB
        result_data = {
            "timestamp": start_dt.strftime("%Y-%m-%d %H:%M:%S"),
            "finish_time": end_dt.strftime("%Y-%m-%d %H:%M:%S"),
            "duration": str(duration).split('.')[0],
            "success": final_success[0],
            "projects": proj_names,
            "log_file": log_path,
            "version": db.get_setting("app_version", "1.8.x"),
        }
        db.set_setting(scheduler_service.SETTING_LAST_RESULT, json.dumps(result_data))

        # 6. Clean up schedule task from Windows
        scheduler_service.cancel_schedule()

        # 7. Check suspend preference and re-suspend
        suspend_after = db.get_setting(scheduler_service.SETTING_SUSPEND, "1") == "1"
        if suspend_after:
            try:
                print("Re-suspendiendo el equipo automáticamente...")
            except Exception:
                pass
            suspend_machine()
        else:
            restore_sleep()
    finally:
        release_deploy_lock()


if __name__ == "__main__":
    import traceback
    try:
        main()
    except Exception as fatal_exc:
        tb = traceback.format_exc()
        try:
            logs_d = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logs")
            os.makedirs(logs_d, exist_ok=True)
            crash_p = os.path.join(logs_d, "crash_nocturno.log")
            with open(crash_p, "w", encoding="utf-8") as f_crash:
                f_crash.write(f"FATAL ERROR EN DESPLIEGUE NOCTURNO:\n{tb}\n")
            
            # Intentar registrar en base de datos para que la interfaz alerte al usuario
            db.init_db()
            err_data = {
                "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "finish_time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "duration": "0:00:00",
                "success": False,
                "projects": [],
                "log_file": crash_p,
                "version": "ERROR",
                "error": str(fatal_exc),
            }
            db.set_setting(scheduler_service.SETTING_LAST_RESULT, json.dumps(err_data))
        except Exception:
            pass
        finally:
            scheduler_service.cancel_schedule()
            restore_sleep()
