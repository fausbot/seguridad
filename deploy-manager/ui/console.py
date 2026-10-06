"""
ui/console.py — Scrollable terminal-like console panel.
"""
import customtkinter as ctk
import tkinter as tk
from tkinter import messagebox
import deploy_engine
from ui import theme as T


class ConsolePanel(ctk.CTkFrame):
    """
    A dark console widget that displays colored log lines with scroll.
    Tags:
        info    → TEXT_PRI (white-ish)
        success → SUCCESS (green)
        error   → ERROR (red)
        muted   → MUTED (gray)
    """

    def __init__(self, parent, **kwargs):
        super().__init__(parent, fg_color=T.BG_DEEP,
                         corner_radius=T.RADIUS, **kwargs)
        self._build()

    def _build(self):
        # Header bar
        bar = ctk.CTkFrame(self, fg_color=T.BG_CARD,
                           corner_radius=0, height=36)
        bar.pack(fill="x")
        bar.pack_propagate(False)

        ctk.CTkLabel(bar, text="⬛  CONSOLA DE DEPLOY",
                     font=T.FONT_SMALL, text_color=T.MUTED).pack(
            side="left", padx=12, pady=8)

        self.btn_clear = ctk.CTkButton(
            bar, text="Limpiar", width=70, height=24,
            fg_color="transparent", hover_color=T.BG_INPUT,
            text_color=T.MUTED, font=T.FONT_SMALL, corner_radius=6,
            command=self.clear,
        )
        self.btn_clear.pack(side="right", padx=8, pady=6)

        self.btn_save = ctk.CTkButton(
            bar, text="💾 Guardar Log", width=110, height=24,
            fg_color="transparent", hover_color=T.BG_INPUT,
            text_color=T.MUTED, font=T.FONT_SMALL, corner_radius=6,
            command=self._save_log,
        )
        self.btn_save.pack(side="right", padx=(0, 4), pady=6)

        self.btn_nightly = ctk.CTkButton(
            bar, text="🌙 Ver Log Nocturno", width=130, height=24,
            fg_color="#1e1b4b", hover_color="#312e81",
            text_color="#c7d2fe", font=T.FONT_SMALL, corner_radius=6,
            command=self._load_latest_nightly_log,
        )
        self.btn_nightly.pack(side="right", padx=(0, 4), pady=6)

        # Text widget (not CTk — plain tk.Text for full color tag support)
        import tkinter as tk
        self.text = tk.Text(
            self,
            bg=T.BG_DEEP,
            fg=T.TEXT_PRI,
            font=T.FONT_MONO,
            wrap="word",
            bd=0,
            relief="flat",
            padx=12,
            pady=8,
            state="disabled",
            cursor="arrow",
        )
        scrollbar = ctk.CTkScrollbar(self, command=self.text.yview)
        self.text.configure(yscrollcommand=scrollbar.set)

        scrollbar.pack(side="right", fill="y", pady=(0, 0))
        self.text.pack(fill="both", expand=True)

        # Define color tags
        self.text.tag_configure("info",    foreground=T.TEXT_PRI)
        self.text.tag_configure("success", foreground=T.SUCCESS)
        self.text.tag_configure("error",   foreground=T.ERROR)
        self.text.tag_configure("muted",   foreground=T.MUTED)
        self.text.tag_configure("warning", foreground=T.WARNING)

        # Thread-safe batch queue
        import queue
        self._msg_queue = queue.Queue()
        self._flush_pending = False
        self._max_lines = 4000

    def append(self, text: str, tag: str = "info"):
        """Thread-safe line append with batching to avoid UI thread lag."""
        self._msg_queue.put((text, tag))
        if not self._flush_pending:
            self._flush_pending = True
            self.after(50, self._flush_queue)

    def _flush_queue(self):
        """Flushes buffered lines to the text widget in a single batch."""
        self._flush_pending = False
        chunks = []
        try:
            while not self._msg_queue.empty():
                chunks.append(self._msg_queue.get_nowait())
        except Exception:
            pass

        if not chunks:
            return

        self.text.configure(state="normal")
        for text, tag in chunks:
            self.text.insert("end", text, tag)

        # Auto-trim old lines if text exceeds max_lines to prevent memory exhaustion
        try:
            num_lines = int(self.text.index("end-1c").split(".")[0])
            if num_lines > self._max_lines:
                excess = num_lines - self._max_lines
                self.text.delete("1.0", f"{excess}.0")
        except Exception:
            pass

        self.text.see("end")
        self.text.configure(state="disabled")

    def clear(self):
        while not self._msg_queue.empty():
            try:
                self._msg_queue.get_nowait()
            except Exception:
                break
        self.text.configure(state="normal")
        self.text.delete("1.0", "end")
        self.text.configure(state="disabled")

    def get_text(self) -> str:
        """Returns all current console text."""
        return self.text.get("1.0", "end")

    def _save_log(self):
        content = self.get_text().strip()
        if not content:
            messagebox.showinfo("Log vacío", "No hay contenido en la consola para guardar.")
            return
        try:
            path = deploy_engine.save_log(content)
            messagebox.showinfo("Log guardado", f"Archivo guardado en:\n{path}")
        except Exception as e:
            messagebox.showerror("Error", f"No se pudo guardar el log:\n{e}")

    def _load_latest_nightly_log(self, target_path: str = None):
        """Loads the most recent scheduled/nightly deployment log into the console with syntax highlighting."""
        import os
        import glob
        import scheduler_service

        log_path = target_path or ""
        if not log_path:
            # 1. Intentar desde el último resultado registrado en SQLite
            last_res = scheduler_service.get_last_scheduled_result()
            if last_res and last_res.get("log_file") and os.path.exists(last_res["log_file"]):
                log_path = last_res["log_file"]
            else:
                # 2. Fallback: buscar el archivo deploy_nocturno_*.log más reciente
                logs_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "logs")
                files = sorted(
                    glob.glob(os.path.join(logs_dir, "deploy_nocturno_*.log")),
                    key=os.path.getmtime,
                    reverse=True
                )
                if files:
                    log_path = files[0]

        if not log_path or not os.path.exists(log_path):
            messagebox.showinfo("Sin registros", "No se encontró ningún archivo de log de despliegue nocturno.", parent=self)
            return

        try:
            with open(log_path, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()

            self.clear()
            fname = os.path.basename(log_path)
            self.append(f"{'═'*60}\n", "muted")
            self.append(f" 🌙 LOG DE DESPLIEGUE NOCTURNO: {fname}\n", "info")
            self.append(f"    Ruta: {log_path}\n", "muted")
            self.append(f"{'═'*60}\n\n", "muted")

            for line in content.splitlines(keepends=True):
                line_lower = line.lower()
                if "[error]" in line_lower or "falló" in line_lower or "fallido" in line_lower:
                    self.append(line, "error")
                elif "exitoso" in line_lower or "completado con éxito" in line_lower or "deploy complete" in line_lower or "✅" in line:
                    self.append(line, "success")
                elif "═══" in line or "───" in line or line.startswith("   "):
                    self.append(line, "muted")
                else:
                    self.append(line, "info")

        except Exception as e:
            messagebox.showerror("Error al leer log", f"No se pudo cargar el archivo:\n{e}", parent=self)

