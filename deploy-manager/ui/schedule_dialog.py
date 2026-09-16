"""
ui/schedule_dialog.py — Modal dialog for scheduling automated nightly deployments.
Allows setting target date, time, project selection, screen-off enforcement,
and auto-suspension with real-time countdown and fixed footer action bar.
"""
import os
import customtkinter as ctk
import tkinter as tk
from tkinter import messagebox
from datetime import datetime, timedelta
from ui import theme as T
import scheduler_service
import db

MESES_ES = [
    "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
    "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
]
MES_A_NUM = {m: i + 1 for i, m in enumerate(MESES_ES)}
DIAS_SEMANA_ES = [
    "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"
]


class ScheduleDialog(ctk.CTkToplevel):
    """
    Modal window for setting or cancelling scheduled deployments.
    """

    def __init__(self, parent, selected_projects: list[dict] = None, on_scheduled=None):
        super().__init__(parent)
        self._parent = parent
        self._selected_projects = selected_projects or []
        self._on_scheduled = on_scheduled
        self.project_vars = {}
        self._auto_refresh_id = None
        self._last_fingerprint = None

        # Window configuration
        self.title("Programar Despliegue Nocturno")

        # Dimensiones compactas universales (caben con holgura en cualquier monitor, 768p, laptops o pantallas escaladas)
        dialog_w = 580
        dialog_h = 470

        self.geometry(f"{dialog_w}x{dialog_h}")
        self.minsize(460, 360)
        self.resizable(True, True)
        self.configure(fg_color=T.BG_SURFACE)

        # Modalidad y foco al frente
        self.transient(parent)
        self.grab_set()
        self.lift()
        self.attributes("-topmost", True)
        self.after(120, lambda: self.attributes("-topmost", False))
        self.focus_force()

        # Protocolos de cierre y atajo de teclado Escape para cerrar siempre al instante
        self.protocol("WM_DELETE_WINDOW", self._on_close)
        self.bind("<Destroy>", self._on_destroy)
        self.bind("<Escape>", lambda _e: self._on_close())

        # Centrado seguro sobre ventana principal asegurando que NUNCA quede fuera de la pantalla
        self.update_idletasks()
        try:
            p_x = parent.winfo_rootx()
            p_y = parent.winfo_rooty()
            p_w = parent.winfo_width()
            p_h = parent.winfo_height()
            px = max(15, p_x + max(10, (p_w - dialog_w) // 2))
            py = max(45, p_y + max(10, (p_h - dialog_h) // 2))
        except Exception:
            px = 100
            py = 70
        self.geometry(f"{dialog_w}x{dialog_h}+{px}+{py}")

        self._build_ui()
        self._schedule_tick()

    def _build_ui(self):
        # ── Header fijo arriba ────────────────────────────────────────────────
        header = ctk.CTkFrame(self, fg_color=T.BG_CARD, corner_radius=0, height=44)
        header.pack(fill="x", side="top")
        header.pack_propagate(False)

        ctk.CTkLabel(
            header, text="🌙  Programación de Despliegue",
            font=T.FONT_H2, text_color=T.TEXT_PRI
        ).pack(side="left", padx=14, pady=6)

        # Botón Cerrar en el Header superior (visible 100% garantizado)
        ctk.CTkButton(
            header, text="✕ Cerrar", width=70, height=26,
            fg_color="#334155", hover_color=T.ERROR, text_color="white",
            font=T.FONT_SMALL, corner_radius=6, command=self._on_close
        ).pack(side="right", padx=10, pady=8)

        # ── Footer fijo abajo (SIEMPRE VISIBLE Y COMPACTO) ───────────────────
        self.footer = ctk.CTkFrame(self, fg_color="#0f172a", corner_radius=0, height=54)
        self.footer.pack(fill="x", side="bottom")
        self.footer.pack_propagate(False)

        self.footer_actions = ctk.CTkFrame(self.footer, fg_color="transparent")
        self.footer_actions.pack(fill="both", expand=True, padx=12, pady=9)

        # ── Body Scrollable en medio ──────────────────────────────────────────
        self.scroll = ctk.CTkScrollableFrame(self, fg_color=T.BG_SURFACE, corner_radius=0)
        self.scroll.pack(fill="both", expand=True, padx=10, pady=4)

        status = scheduler_service.get_schedule_status()
        self._render_content(status)

    def _render_content(self, status: dict):
        for w in self.scroll.winfo_children():
            w.destroy()

        for w in self.footer_actions.winfo_children():
            w.destroy()

        # 1. Tarjeta compacta del último resultado histórico
        last_res = scheduler_service.get_last_scheduled_result()
        if last_res:
            self._render_last_result_banner(last_res)

        # 2. Comprobar si la programación activa está vigente
        is_scheduled = bool(status.get("is_scheduled", False))
        next_run = status.get("next_run", "").strip()

        if is_scheduled and not next_run:
            is_scheduled = False
        elif is_scheduled and next_run and next_run != "En ejecución...":
            try:
                dt_obj = datetime.strptime(next_run, "%Y-%m-%d %H:%M:%S")
                if dt_obj <= datetime.now():
                    is_scheduled = False
            except Exception:
                pass

        if is_scheduled:
            self._render_active_status(status)

            # Botón para cerrar en el footer
            ctk.CTkButton(
                self.footer_actions, text="✕ Cerrar Ventana", width=110, height=34,
                fg_color="#334155", hover_color="#475569", text_color="white",
                font=T.FONT_BODY, corner_radius=7, command=self._on_close
            ).pack(side="right", padx=(8, 0))

            # Botón de cancelación de tarea activa
            ctk.CTkButton(
                self.footer_actions, text="❌  Cancelar Esta Programación", height=34,
                fg_color="#991b1b", hover_color=T.ERROR,
                text_color="white", font=(T.FONT_FAMILY, 12, "bold"),
                corner_radius=7, command=self._cancel_scheduled_task
            ).pack(side="left", fill="x", expand=True)

        else:
            self._render_scheduler_form()

            # Botón para cerrar en el footer
            ctk.CTkButton(
                self.footer_actions, text="Cerrar", width=85, height=34,
                fg_color="#334155", hover_color="#475569", text_color="white",
                font=T.FONT_BODY, corner_radius=7, command=self._on_close
            ).pack(side="right", padx=(8, 0))

            self.btn_footer_action = ctk.CTkButton(
                self.footer_actions, text="🌙  Confirmar y Programar Despliegue",
                height=34, fg_color="#4f46e5", hover_color="#4338ca",
                text_color="white", font=(T.FONT_FAMILY, 12, "bold"),
                corner_radius=7, command=self._confirm_schedule
            )
            self.btn_footer_action.pack(side="left", fill="x", expand=True)

    def _render_last_result_banner(self, last_res: dict):
        """Displays a compact summary card of the last automated execution."""
        is_ok = last_res.get("success", False)
        border_col = "#059669" if is_ok else "#dc2626"
        status_text = "✅  ÚLTIMO DESPLIEGUE AUTOMÁTICO: EXITOSO" if is_ok else "⚠️  ÚLTIMO DESPLIEGUE AUTOMÁTICO: CON ERRORES"
        status_color = "#34d399" if is_ok else "#f87171"

        card = ctk.CTkFrame(
            self.scroll,
            fg_color="#0f172a",
            corner_radius=10,
            border_width=1,
            border_color=border_col
        )
        card.pack(fill="x", pady=(0, 10), padx=4)

        top_frame = ctk.CTkFrame(card, fg_color="transparent")
        top_frame.pack(fill="x", padx=12, pady=6)

        ctk.CTkLabel(
            top_frame,
            text=status_text,
            font=(T.FONT_FAMILY, 11, "bold"),
            text_color=status_color
        ).pack(side="left")

        ts_start = last_res.get("timestamp", "—")
        duration = last_res.get("duration", "—")
        ver_str = last_res.get("version", "")
        log_path = last_res.get("log_file", "")

        def _open_log_viewer():
            self._open_log_modal(log_path)

        def _send_to_main_console():
            if hasattr(self._parent, "console"):
                self._parent.console._load_latest_nightly_log(log_path)
                try:
                    self._parent.deiconify()
                    self._parent.lift()
                except Exception:
                    pass
                messagebox.showinfo("Log cargado", "El log se ha cargado en la Consola Principal.", parent=self)

        ctk.CTkButton(
            top_frame, text="Consola", width=68, height=24,
            fg_color="#312e81", hover_color="#3730a3", text_color="#c7d2fe",
            font=T.FONT_SMALL, corner_radius=6, command=_send_to_main_console
        ).pack(side="right", padx=(4, 0))

        ctk.CTkButton(
            top_frame, text="Ver Log", width=68, height=24,
            fg_color="#1e293b", hover_color="#334155", text_color=T.TEXT_PRI,
            font=T.FONT_SMALL, corner_radius=6, command=_open_log_viewer
        ).pack(side="right", padx=(4, 0))

        projs = ", ".join(last_res.get("projects", [])) or "Ninguno"
        sub_text = f"Ejecutado: {ts_start} (Duración: {duration}) | Proyectos: {projs}"
        ctk.CTkLabel(
            card, text=sub_text, font=T.FONT_SMALL,
            text_color=T.TEXT_SEC, anchor="w"
        ).pack(fill="x", padx=12, pady=(0, 6))

    def _open_log_modal(self, log_path: str):
        if not log_path or not os.path.exists(log_path):
            messagebox.showinfo("Log no disponible", f"No se encontró el archivo de log:\n{log_path}", parent=self)
            return

        viewer = ctk.CTkToplevel(self)
        viewer.title(f"Visor de Log — {os.path.basename(log_path)}")
        viewer.geometry("720x520")
        viewer.minsize(500, 360)
        viewer.configure(fg_color=T.BG_SURFACE)

        v_header = ctk.CTkFrame(viewer, fg_color=T.BG_CARD, height=45)
        v_header.pack(fill="x")
        v_header.pack_propagate(False)

        ctk.CTkLabel(
            v_header, text=f"📄  {os.path.basename(log_path)}",
            font=T.FONT_H2, text_color=T.TEXT_PRI
        ).pack(side="left", padx=14, pady=8)

        def _copy_all():
            self.clipboard_clear()
            self.clipboard_append(txt.get("1.0", "end"))
            messagebox.showinfo("Copiado", "Contenido copiado al portapapeles.", parent=viewer)

        def _open_notepad():
            try:
                os.startfile(log_path)
            except Exception as e:
                messagebox.showerror("Error", str(e), parent=viewer)

        ctk.CTkButton(
            v_header, text="Abrir en Bloc de Notas", width=155, height=26,
            fg_color="#1e293b", hover_color="#334155", text_color=T.TEXT_PRI,
            font=T.FONT_SMALL, corner_radius=6, command=_open_notepad
        ).pack(side="right", padx=12, pady=9)

        ctk.CTkButton(
            v_header, text="Copiar Todo", width=95, height=26,
            fg_color="#1e293b", hover_color="#334155", text_color=T.TEXT_PRI,
            font=T.FONT_SMALL, corner_radius=6, command=_copy_all
        ).pack(side="right", padx=(0, 6), pady=9)

        txt_frame = ctk.CTkFrame(viewer, fg_color=T.BG_DEEP, corner_radius=0)
        txt_frame.pack(fill="both", expand=True, padx=10, pady=10)

        txt = tk.Text(
            txt_frame, bg=T.BG_DEEP, fg=T.TEXT_PRI, font=T.FONT_MONO,
            wrap="word", bd=0, relief="flat", padx=12, pady=10
        )
        scroll = ctk.CTkScrollbar(txt_frame, command=txt.yview)
        txt.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        txt.pack(fill="both", expand=True)

        try:
            with open(log_path, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()
            txt.insert("1.0", content)
        except Exception as e:
            txt.insert("1.0", f"Error al abrir archivo: {e}")

        txt.configure(state="disabled")

    def _render_active_status(self, status: dict):
        """Shows current active scheduled task and details."""
        banner = ctk.CTkFrame(self.scroll, fg_color="#1e1b4b", corner_radius=12, border_width=1, border_color="#6366f1")
        banner.pack(fill="x", pady=(0, 12), padx=4)

        ctk.CTkLabel(
            banner, text="⏰  PROGRAMACIÓN ACTIVA Y LISTA",
            font=(T.FONT_FAMILY, 14, "bold"), text_color="#a5b4fc"
        ).pack(anchor="w", padx=14, pady=(12, 4))

        next_run = status.get("next_run", "—")
        try:
            dt_obj = datetime.strptime(next_run, "%Y-%m-%d %H:%M:%S")
            dia_sem = DIAS_SEMANA_ES[dt_obj.weekday()]
            mes_nom = MESES_ES[dt_obj.month - 1]
            ampm_str = dt_obj.strftime("%I:%M %p")
            next_run_display = f"{dia_sem}, {dt_obj.day} de {mes_nom} de {dt_obj.year} a las {ampm_str}"
        except Exception:
            next_run_display = next_run

        ctk.CTkLabel(
            banner, text=f"Próxima ejecución: {next_run_display}",
            font=(T.FONT_FAMILY, 14, "bold"), text_color="white"
        ).pack(anchor="w", padx=14, pady=(0, 8))

        pnames = status.get("project_names", [])
        p_text = ", ".join(pnames) if pnames else "Todos los proyectos registrados"
        ctk.CTkLabel(
            banner, text=f"Proyectos ({len(pnames)}):\n{p_text}",
            font=T.FONT_BODY, text_color=T.TEXT_SEC, justify="left", wraplength=500
        ).pack(anchor="w", padx=14, pady=(0, 10))

        features = []
        if status.get("screen_off", True):
            features.append("🔇 Pantalla 100% apagada")
        if status.get("suspend_after", True):
            features.append("💤 Auto-suspensión al terminar")

        ctk.CTkLabel(
            banner, text="Modo: " + " | ".join(features),
            font=T.FONT_SMALL, text_color=T.SUCCESS
        ).pack(anchor="w", padx=14, pady=(0, 14))

        # Botón para reprogramar
        ctk.CTkButton(
            self.scroll, text="🔄 Modificar o Reprogramar Fecha/Hora",
            height=34, fg_color="#1e293b", hover_color="#334155",
            text_color=T.TEXT_PRI, font=T.FONT_BODY, corner_radius=8,
            command=lambda: self._render_scheduler_form(is_reschedule=True)
        ).pack(fill="x", pady=(0, 8), padx=4)

    def _render_scheduler_form(self, is_reschedule=False):
        """Renders the configuration form for a new schedule."""
        all_projects = db.get_all_projects()

        # ── 1. Selector de Proyectos ──────────────────────────────────────────
        p_card = ctk.CTkFrame(self.scroll, fg_color=T.BG_CARD, corner_radius=10)
        p_card.pack(fill="x", pady=(0, 10), padx=4)

        p_top = ctk.CTkFrame(p_card, fg_color="transparent")
        p_top.pack(fill="x", padx=12, pady=(10, 4))

        ctk.CTkLabel(
            p_top, text="1. Proyectos para Desplegar",
            font=T.FONT_H2, text_color=T.TEXT_PRI
        ).pack(side="left")

        self.lbl_selected_count = ctk.CTkLabel(
            p_top, text="", font=T.FONT_SMALL, text_color=T.ACCENT
        )
        self.lbl_selected_count.pack(side="right")

        selected_ids = {p["id"] for p in self._selected_projects}
        default_all = (len(selected_ids) == 0)

        self.project_vars = {}
        for p in all_projects:
            is_checked = (p["id"] in selected_ids) if not default_all else True
            self.project_vars[p["id"]] = tk.BooleanVar(value=is_checked)

        p_actions = ctk.CTkFrame(p_card, fg_color="transparent")
        p_actions.pack(fill="x", padx=12, pady=(0, 6))

        def _update_counter():
            sel_count = sum(1 for v in self.project_vars.values() if v.get())
            total = len(all_projects)
            self.lbl_selected_count.configure(
                text=f"{sel_count} de {total} seleccionados",
                text_color=T.SUCCESS if sel_count > 0 else T.ERROR
            )
            _recalculate_schedule()

        def _select_all():
            for v in self.project_vars.values():
                v.set(True)
            _update_counter()

        def _deselect_all():
            for v in self.project_vars.values():
                v.set(False)
            _update_counter()

        btn_all = ctk.CTkButton(
            p_actions, text="✓ Seleccionar Todos", width=125, height=26,
            fg_color="#1e293b", hover_color="#334155", text_color=T.TEXT_PRI,
            font=T.FONT_SMALL, corner_radius=6, command=_select_all
        )
        btn_all.pack(side="left", padx=(0, 8))

        btn_none = ctk.CTkButton(
            p_actions, text="☐ Desmarcar Todos", width=125, height=26,
            fg_color="#1e293b", hover_color="#334155", text_color=T.TEXT_SEC,
            font=T.FONT_SMALL, corner_radius=6, command=_deselect_all
        )
        btn_none.pack(side="left")

        # Lista scrolleable de proyectos
        p_scroll = ctk.CTkScrollableFrame(
            p_card, fg_color="#0f172a", corner_radius=8,
            height=min(125, max(65, len(all_projects) * 30))
        )
        p_scroll.pack(fill="x", padx=12, pady=(2, 10))

        if not all_projects:
            ctk.CTkLabel(
                p_scroll, text="No hay proyectos registrados en la base de datos.",
                font=T.FONT_SMALL, text_color=T.MUTED
            ).pack(anchor="w", padx=8, pady=6)
        else:
            for p in all_projects:
                pid = p["id"]
                row = ctk.CTkFrame(p_scroll, fg_color="transparent")
                row.pack(fill="x", pady=2)

                chk = ctk.CTkCheckBox(
                    row,
                    text=p["name"],
                    variable=self.project_vars[pid],
                    command=_update_counter,
                    font=T.FONT_BODY,
                    text_color=T.TEXT_PRI,
                    fg_color=T.ACCENT,
                    hover_color=T.ACCENT_HOV
                )
                chk.pack(side="left", padx=4)

                fb_id = p.get("firebase_id", "")
                if fb_id:
                    ctk.CTkLabel(
                        row,
                        text=f"({fb_id})",
                        font=T.FONT_SMALL,
                        text_color=T.MUTED
                    ).pack(side="right", padx=6)

        # ── 2. Selector de Fecha y Horario ────────────────────────────────────
        t_card = ctk.CTkFrame(self.scroll, fg_color=T.BG_CARD, corner_radius=10)
        t_card.pack(fill="x", pady=(0, 10), padx=4)

        ctk.CTkLabel(
            t_card, text="2. Fecha y Horario de Ejecución",
            font=T.FONT_H2, text_color=T.TEXT_PRI
        ).pack(anchor="w", padx=12, pady=(10, 4))

        now = datetime.now()
        dt_tomorrow = now + timedelta(days=1)
        dt_in2 = now + timedelta(days=2)
        dt_in3 = now + timedelta(days=3)

        row_shortcuts = ctk.CTkFrame(t_card, fg_color="transparent")
        row_shortcuts.pack(fill="x", padx=12, pady=(0, 8))

        ctk.CTkLabel(
            row_shortcuts, text="Atajos rápidos:",
            font=T.FONT_SMALL, text_color=T.TEXT_SEC
        ).pack(side="left", padx=(0, 8))

        def _set_preset(target_dt: datetime, h_str: str, m_str: str, ampm_str: str):
            self.combo_day.set(f"{target_dt.day:02d}")
            self.combo_month.set(MESES_ES[target_dt.month - 1])
            self.combo_year.set(str(target_dt.year))
            self.combo_hour.set(h_str)
            self.combo_minute.set(m_str)
            self.combo_ampm.set(ampm_str)
            _recalculate_schedule()

        btn_t = ctk.CTkButton(
            row_shortcuts, text=f"Mañana (04:30 AM)",
            width=135, height=26, fg_color="#1e293b", hover_color="#334155",
            font=T.FONT_SMALL, corner_radius=6,
            command=lambda: _set_preset(dt_tomorrow, "04", "30", "AM")
        )
        btn_t.pack(side="left", padx=(0, 6))

        # Atajo para hoy en la noche (11:00 PM) si aún no son las 11 PM
        if now.hour < 23:
            btn_tonight = ctk.CTkButton(
                row_shortcuts, text=f"Hoy noche (11:00 PM)",
                width=135, height=26, fg_color="#1e293b", hover_color="#334155",
                font=T.FONT_SMALL, corner_radius=6,
                command=lambda: _set_preset(now, "11", "00", "PM")
            )
            btn_tonight.pack(side="left", padx=(0, 6))

        btn_2 = ctk.CTkButton(
            row_shortcuts, text=f"+2 días ({dt_in2.day} {MESES_ES[dt_in2.month-1][:3]})",
            width=95, height=26, fg_color="#1e293b", hover_color="#334155",
            font=T.FONT_SMALL, corner_radius=6,
            command=lambda: _set_preset(dt_in2, "04", "30", "AM")
        )
        btn_2.pack(side="left")

        # Fila de selección de FECHA
        row_date = ctk.CTkFrame(t_card, fg_color="transparent")
        row_date.pack(fill="x", padx=12, pady=(0, 8))

        ctk.CTkLabel(row_date, text="📅 Fecha:", font=T.FONT_BODY, text_color=T.TEXT_PRI).pack(side="left", padx=(0, 6))

        days = [f"{d:02d}" for d in range(1, 32)]
        self.combo_day = ctk.CTkComboBox(row_date, values=days, width=65, state="readonly")
        self.combo_day.set(f"{dt_tomorrow.day:02d}")
        self.combo_day.pack(side="left", padx=(0, 8))

        self.combo_month = ctk.CTkComboBox(row_date, values=MESES_ES, width=120, state="readonly")
        self.combo_month.set(MESES_ES[dt_tomorrow.month - 1])
        self.combo_month.pack(side="left", padx=(0, 8))

        current_year = now.year
        years = [str(y) for y in range(current_year, current_year + 3)]
        self.combo_year = ctk.CTkComboBox(row_date, values=years, width=75, state="readonly")
        self.combo_year.set(str(dt_tomorrow.year))
        self.combo_year.pack(side="left")

        # Fila de selección de HORA
        row_time = ctk.CTkFrame(t_card, fg_color="transparent")
        row_time.pack(fill="x", padx=12, pady=(0, 10))

        ctk.CTkLabel(row_time, text="⏰ Hora: ", font=T.FONT_BODY, text_color=T.TEXT_PRI).pack(side="left", padx=(0, 6))

        hours = [f"{h:02d}" for h in range(1, 13)]
        self.combo_hour = ctk.CTkComboBox(row_time, values=hours, width=65, state="readonly")
        self.combo_hour.set("04")
        self.combo_hour.pack(side="left", padx=(0, 8))

        ctk.CTkLabel(row_time, text="Minuto:", font=T.FONT_BODY, text_color=T.TEXT_PRI).pack(side="left", padx=(0, 6))
        minutes = [f"{m:02d}" for m in range(0, 60, 5)]
        self.combo_minute = ctk.CTkComboBox(row_time, values=minutes, width=65, state="readonly")
        self.combo_minute.set("30")
        self.combo_minute.pack(side="left", padx=(0, 8))

        self.combo_ampm = ctk.CTkComboBox(row_time, values=["AM", "PM"], width=65, state="readonly")
        self.combo_ampm.set("AM")
        self.combo_ampm.pack(side="left", padx=(0, 12))

        ctk.CTkLabel(
            row_time, text="(Recomendado: 04:30 AM)",
            font=T.FONT_SMALL, text_color=T.MUTED
        ).pack(side="left")

        # Tarjeta Callout de Confirmación Visual en Vivo (Claridad Absoluta)
        self.card_eta = ctk.CTkFrame(
            t_card, fg_color="#1e1b4b", corner_radius=8,
            border_width=1, border_color="#6366f1"
        )
        self.card_eta.pack(fill="x", padx=12, pady=(2, 10))

        self.lbl_scheduled_eta = ctk.CTkLabel(
            self.card_eta, text="",
            font=(T.FONT_FAMILY, 12, "bold"), text_color="#c7d2fe",
            justify="left"
        )
        self.lbl_scheduled_eta.pack(anchor="w", padx=12, pady=(8, 3))

        self.lbl_scheduled_countdown = ctk.CTkLabel(
            self.card_eta, text="",
            font=T.FONT_SMALL, text_color=T.SUCCESS,
            justify="left"
        )
        self.lbl_scheduled_countdown.pack(anchor="w", padx=12, pady=(0, 8))

        # ── 3. Opciones de Energía y Pantalla ──────────────────────────────────
        opts_card = ctk.CTkFrame(self.scroll, fg_color=T.BG_CARD, corner_radius=10)
        opts_card.pack(fill="x", pady=(0, 10), padx=4)

        ctk.CTkLabel(
            opts_card, text="3. Opciones de Energía y Pantalla",
            font=T.FONT_H2, text_color=T.TEXT_PRI
        ).pack(anchor="w", padx=12, pady=(10, 4))

        self.var_screen_off = tk.BooleanVar(value=True)
        self.var_suspend = tk.BooleanVar(value=True)

        chk_screen = ctk.CTkCheckBox(
            opts_card,
            text="🔇 Mantener pantalla 100% apagada durante todo el proceso (A oscuras)",
            variable=self.var_screen_off,
            font=T.FONT_BODY, text_color=T.TEXT_PRI,
            fg_color=T.ACCENT, hover_color=T.ACCENT_HOV
        )
        chk_screen.pack(anchor="w", padx=12, pady=(3, 5))

        chk_suspend = ctk.CTkCheckBox(
            opts_card,
            text="💤 Volver a suspender el equipo tras finalizar todos los deploys",
            variable=self.var_suspend,
            font=T.FONT_BODY, text_color=T.TEXT_PRI,
            fg_color=T.ACCENT, hover_color=T.ACCENT_HOV
        )
        chk_suspend.pack(anchor="w", padx=12, pady=(3, 10))

        # ── Recalcular ETA y actualizar footer en tiempo real ─────────────────
        def _recalculate_schedule(*_):
            try:
                d = int(self.combo_day.get())
                m = MES_A_NUM.get(self.combo_month.get(), 1)
                y = int(self.combo_year.get())
                h = int(self.combo_hour.get())
                minu = int(self.combo_minute.get())
                ampm = self.combo_ampm.get()

                if ampm == "PM" and h != 12:
                    h_24 = h + 12
                elif ampm == "AM" and h == 12:
                    h_24 = 0
                else:
                    h_24 = h

                target_dt = datetime(y, m, d, h_24, minu)
                now_dt = datetime.now()
                dia_sem = DIAS_SEMANA_ES[target_dt.weekday()]
                mes_nom = MESES_ES[m - 1]
                sel_count = sum(1 for v in self.project_vars.values() if v.get())

                self.lbl_scheduled_eta.configure(
                    text=f"🗓️ Se ejecutará el: {dia_sem}, {d} de {mes_nom} de {y} a las {h:02d}:{minu:02d} {ampm}",
                    text_color="#c7d2fe"
                )

                diff = target_dt - now_dt
                if diff.total_seconds() <= 0:
                    self.lbl_scheduled_countdown.configure(
                        text="⚠️ Esta fecha y hora ya pasaron. Por favor selecciona una fecha futura.",
                        text_color=T.ERROR
                    )
                    if hasattr(self, "btn_footer_action"):
                        self.btn_footer_action.configure(
                            text=f"⚠️ Fecha en el pasado ({d} {mes_nom[:3]})",
                            state="disabled",
                            fg_color="#475569"
                        )
                else:
                    days_left = diff.days
                    hours_left = diff.seconds // 3600
                    mins_left = (diff.seconds % 3600) // 60

                    if days_left == 0 and hours_left == 0:
                        countdown_str = f"⏱️ Faltan: {mins_left} minutos"
                    elif days_left == 0:
                        countdown_str = f"⏱️ Faltan: {hours_left} horas y {mins_left} minutos (Hoy/Madrugada)"
                    elif days_left == 1:
                        countdown_str = f"⏱️ Faltan: 1 día y {hours_left} horas (Mañana)"
                    else:
                        countdown_str = f"⏱️ Faltan: {days_left} días y {hours_left} horas"

                    self.lbl_scheduled_countdown.configure(
                        text=countdown_str,
                        text_color=T.SUCCESS
                    )

                    if hasattr(self, "btn_footer_action"):
                        self.btn_footer_action.configure(
                            text=f"🌙  Confirmar Despliegue ({d} {mes_nom[:3]} - {h:02d}:{minu:02d} {ampm})",
                            state="normal",
                            fg_color="#4f46e5"
                        )
            except Exception as e:
                self.lbl_scheduled_eta.configure(text=f"Verifique la fecha: {e}", text_color=T.WARNING)

        self.combo_day.configure(command=_recalculate_schedule)
        self.combo_month.configure(command=_recalculate_schedule)
        self.combo_year.configure(command=_recalculate_schedule)
        self.combo_hour.configure(command=_recalculate_schedule)
        self.combo_minute.configure(command=_recalculate_schedule)
        self.combo_ampm.configure(command=_recalculate_schedule)

        _update_counter()
        _recalculate_schedule()

    def _confirm_schedule(self):
        try:
            day = int(self.combo_day.get())
            month = MES_A_NUM.get(self.combo_month.get(), 1)
            year = int(self.combo_year.get())
            h = int(self.combo_hour.get())
            m = int(self.combo_minute.get())
            ampm = self.combo_ampm.get()
        except Exception:
            messagebox.showerror("Fecha inválida", "Por favor verifica los valores de fecha y hora.", parent=self)
            return

        if ampm == "PM" and h != 12:
            h_24 = h + 12
        elif ampm == "AM" and h == 12:
            h_24 = 0
        else:
            h_24 = h

        try:
            target_dt = datetime(year, month, day, h_24, m)
        except ValueError as e:
            messagebox.showerror("Fecha inválida", f"La fecha seleccionada no es válida en el calendario:\n{e}", parent=self)
            return

        now = datetime.now()
        if target_dt <= now:
            messagebox.showwarning(
                "Fecha en el pasado",
                f"La fecha y hora seleccionada ({target_dt.strftime('%d/%m/%Y %I:%M %p')}) ya pasó.\nPor favor elige una fecha y hora futura.",
                parent=self
            )
            return

        all_projects = db.get_all_projects()
        target_ids = [
            p["id"] for p in all_projects
            if self.project_vars.get(p["id"], tk.BooleanVar()).get()
        ]

        if not target_ids:
            messagebox.showwarning(
                "Sin proyectos seleccionados",
                "Por favor selecciona al menos un proyecto de la lista para programar el despliegue.",
                parent=self
            )
            return

        target_date_str = target_dt.strftime("%Y-%m-%d")

        ok, msg = scheduler_service.schedule_deploy(
            project_ids=target_ids,
            hour=h_24,
            minute=m,
            target_date=target_date_str,
            suspend_after=self.var_suspend.get(),
            screen_off=self.var_screen_off.get(),
        )

        if ok:
            dia_sem = DIAS_SEMANA_ES[target_dt.weekday()]
            mes_nom = MESES_ES[month - 1]
            fecha_legible = f"{dia_sem}, {day} de {mes_nom} de {year} a las {h:02d}:{m:02d} {ampm}"
            mensaje_exito = (
                f"¡Despliegue programado exitosamente en Windows!\n\n"
                f"📅 Fecha y hora: {fecha_legible}\n"
                f"🏢 Proyectos a desplegar: {len(target_ids)} empresas\n"
                f"💤 Estado: El equipo se despertará automáticamente a esa hora, ejecutará el deploy a oscuras y volverá a suspenderse."
            )
            messagebox.showinfo("Programación Exitosa", mensaje_exito, parent=self)
            if self._on_scheduled:
                self._on_scheduled()
            status = scheduler_service.get_schedule_status()
            self._render_content(status)
        else:
            messagebox.showerror("Error al programar", msg, parent=self)

    def _cancel_scheduled_task(self):
        if messagebox.askyesno(
            "Cancelar Programación",
            "¿Deseas cancelar el despliegue automático programado?",
            icon="question",
            parent=self
        ):
            ok, msg = scheduler_service.cancel_schedule()
            if ok:
                messagebox.showinfo("Cancelado", msg, parent=self)
                if self._on_scheduled:
                    self._on_scheduled()
                status = scheduler_service.get_schedule_status()
                self._render_content(status)
            else:
                messagebox.showerror("Error", msg, parent=self)

    # ── Auto-refresco y ciclo de vida de la ventana ──────────────────────────────

    def _schedule_tick(self):
        self._auto_refresh_id = self.after(3000, self._check_and_refresh)

    def _check_and_refresh(self):
        try:
            status = scheduler_service.get_schedule_status()
            last_res = scheduler_service.get_last_scheduled_result()
            curr_fingerprint = (
                status.get("is_scheduled"),
                status.get("next_run"),
                last_res.get("finish_time") if last_res else ""
            )
            if self._last_fingerprint is None:
                self._last_fingerprint = curr_fingerprint
            elif curr_fingerprint != self._last_fingerprint:
                self._last_fingerprint = curr_fingerprint
                self._render_content(status)
                if self._on_scheduled:
                    self._on_scheduled()
        except Exception:
            pass
        finally:
            self._schedule_tick()

    def _on_close(self):
        try:
            self.grab_release()
        except Exception:
            pass
        if self._auto_refresh_id:
            try:
                self.after_cancel(self._auto_refresh_id)
            except Exception:
                pass
            self._auto_refresh_id = None
        if hasattr(self._parent, "_schedule_dlg"):
            self._parent._schedule_dlg = None
        self.destroy()

    def _on_destroy(self, event):
        if event.widget == self:
            try:
                self.grab_release()
            except Exception:
                pass
            if self._auto_refresh_id:
                try:
                    self.after_cancel(self._auto_refresh_id)
                except Exception:
                    pass
                self._auto_refresh_id = None
