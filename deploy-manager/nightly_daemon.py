"""
nightly_daemon.py — Lightweight background watcher for scheduled nightly deployments.
Keeps system CPU and network active while allowing the display to sleep normally,
ensuring execution at the exact scheduled second on Modern Standby (S0) and traditional PCs.
"""
from __future__ import annotations

import os
import sys
import time
import ctypes
import logging
import subprocess
from datetime import datetime

# Add deploy-manager directory to sys.path
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE_DIR)

import db
import scheduler_service

logger = logging.getLogger("nightly_daemon")

ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001


def _prevent_system_sleep():
    """Tells Windows kernel to keep CPU and networking active, display can still power off."""
    try:
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)
    except Exception as e:
        logger.warning("Could not set SetThreadExecutionState: %s", e)


def _restore_system_sleep():
    """Restores standard Windows sleep behavior."""
    try:
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS)
    except Exception:
        pass


def run_daemon():
    """Monitors scheduled time and triggers scheduled_runner at the designated minute."""
    db.init_db()
    _prevent_system_sleep()

    pid_file = os.path.join(BASE_DIR, "nightly_daemon.pid")
    try:
        with open(pid_file, "w") as f:
            f.write(str(os.getpid()))
    except Exception:
        pass

    try:
        while True:
            target_str = db.get_setting(scheduler_service.SETTING_TARGET_TIME, "").strip()
            if not target_str:
                # Schedule was cancelled or completed
                break

            try:
                target_dt = datetime.strptime(target_str, "%Y-%m-%d %H:%M:%S")
            except Exception:
                break

            now = datetime.now()
            diff_seconds = (target_dt - now).total_seconds()

            if diff_seconds <= 0:
                # Time reached! Execute runner via isolated subprocess
                runner_script = os.path.join(BASE_DIR, "scheduled_runner.py")
                py_exe = scheduler_service.get_python_exe()
                try:
                    subprocess.run(
                        [py_exe, runner_script],
                        cwd=BASE_DIR,
                        capture_output=True,
                        timeout=2400,  # Max 40 minutes for all projects
                    )
                except Exception as e:
                    logger.error("Error al ejecutar scheduled_runner: %s", e)
                break

            # Renovar continuamente el estado de energía en cada ciclo para evitar throttling
            _prevent_system_sleep()

            # Sleep in intervals up to 5s to stay responsive to cancellations
            sleep_chunk = min(5.0, max(0.5, diff_seconds))
            time.sleep(sleep_chunk)

    finally:
        _restore_system_sleep()
        try:
            if os.path.exists(pid_file):
                os.remove(pid_file)
        except Exception:
            pass


if __name__ == "__main__":
    run_daemon()
