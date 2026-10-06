import customtkinter as ctk
import tkinter as tk
from tkinter import messagebox
import datetime
try:
    from tkcalendar import DateEntry
except ImportError:
    # fallback to entry if not installed
    DateEntry = None

from ui import theme as T
import license_utils
import license_signer
import db

class LicenseDialog(ctk.CTkToplevel):
    """
    Modal window to generate and install licenses for clients.
    """

    def __init__(self, parent, project=None):
        super().__init__(parent)
        self.project = project
        self.all_projects = db.get_all_projects()
        
        self.title("🔑 Gestión de Licencias")
        
        # Tamaño base deseado
        w, h = 600, 550
        
        # Obtener dimensiones de la pantalla para evitar desbordes en laptops pequeñas
        screen_w = self.winfo_screenwidth()
        screen_h = self.winfo_screenheight()
        
        # Si la pantalla es muy pequeña, limitamos la altura del diálogo
        if screen_h < h + 80:
            h = max(400, screen_h - 100)
            
        self.geometry(f"{w}x{h}")
        self.resizable(True, True)
        self.configure(fg_color=T.BG_SURFACE)
        self.grab_set()
        self.focus_force()

        # Centrar con respecto al elemento padre, respetando los límites de pantalla
        self.update_idletasks()
        px = parent.winfo_rootx() + (parent.winfo_width() - w) // 2
        py = parent.winfo_rooty() + (parent.winfo_height() - h) // 2
        
        # Asegurar que px y py no ubiquen la ventana fuera de la pantalla
        px = max(10, min(px, screen_w - w - 10))
        py = max(10, min(py, screen_h - h - 40))
        
        self.geometry(f"+{px}+{py}")

        self._build_ui()
        self._populate_projects()

    def _build_ui(self):
        # Header
        header = ctk.CTkFrame(self, fg_color=T.BG_CARD, corner_radius=0, height=80)
        header.pack(fill="x")
        header.pack_propagate(False)

        ctk.CTkLabel(
            header, text="🔑 Generador de Licencias",
            font=T.FONT_TITLE, text_color=T.TEXT_PRI
        ).pack(side="left", padx=T.PAD, pady=T.PAD)

        # Scrollable area
        scroll = ctk.CTkScrollableFrame(self, fg_color=T.BG_SURFACE, corner_radius=0)
        scroll.pack(fill="both", expand=True, padx=T.PAD, pady=T.PAD)

        def _lbl(parent, text):
            ctk.CTkLabel(parent, text=text, font=T.FONT_SMALL,
                         text_color=T.TEXT_SEC).pack(anchor="w", pady=(10, 2))

        def _entry(parent, placeholder="", value=""):
            e = ctk.CTkEntry(
                parent, placeholder_text=placeholder, font=T.FONT_BODY,
                fg_color=T.BG_INPUT, border_color=T.BORDER, text_color=T.TEXT_PRI,
                corner_radius=8, height=38
            )
            e.pack(fill="x", pady=(0, 2))
            if value:
                e.insert(0, value)
            return e

        # Project Selection Dropdown
        _lbl(scroll, "SELECCIONAR CLIENTE PARA INSTALACIÓN")
        self.cb_projects = ctk.CTkComboBox(
            scroll, values=[], width=500, height=40,
            font=T.FONT_BODY, fg_color=T.BG_INPUT, border_color=T.BORDER,
            button_color=T.ACCENT, button_hover_color=T.ACCENT_HOV,
            corner_radius=8, command=self._on_project_change
        )
        self.cb_projects.pack(fill="x", pady=(0, 20))

        # Cargar últimos valores guardados globalmente
        last_max_emp = db.get_setting("last_license_max_emp", "50")
        last_buffer = db.get_setting("last_license_buffer", "10")
        last_provider = db.get_setting("last_license_provider", "FaceControl Software")
        last_phone = db.get_setting("last_license_phone", "+57 315 805 9309")
        last_master_key = db.get_setting("last_license_master_key", license_utils.DEFAULT_MASTER_KEY)

        # Fields
        _lbl(scroll, "LÍMITE DE EMPLEADOS PERMITIDOS")
        self.e_max_emp = _entry(scroll, "Ej: 50", last_max_emp)

        _lbl(scroll, "MARGEN DE CORTESÍA (% EXTRA)")
        self.e_buffer = _entry(scroll, "Ej: 10", last_buffer)

        _lbl(scroll, "FECHA DE VENCIMIENTO")
        # Default next year
        next_yr_dt = datetime.datetime.now() + datetime.timedelta(days=365)
        
        if DateEntry:
            # Container for DateEntry to control size/padding
            de_frame = ctk.CTkFrame(scroll, fg_color="transparent")
            de_frame.pack(fill="x", pady=(0, 2))
            
            self.e_expiry = DateEntry(
                de_frame, width=15, background=T.ACCENT, 
                foreground='white', borderwidth=2, 
                year=next_yr_dt.year, month=next_yr_dt.month, day=next_yr_dt.day,
                date_pattern='yyyy-mm-dd',
                font=T.FONT_BODY
            )
            self.e_expiry.pack(side="left", padx=2, pady=5)
        else:
            self.e_expiry = _entry(scroll, "Ej: 2026-12-31", next_yr_dt.strftime("%Y-%m-%d"))

        _lbl(scroll, "NOMBRE DEL PROVEEDOR (MENSAJE DE BLOQUEO)")
        self.e_provider = _entry(scroll, "Ej: FaceControl Software", last_provider)

        _lbl(scroll, "TELÉFONO DE SOPORTE")
        self.e_phone = _entry(scroll, "Ej: +57 315...", last_phone)

        # Key (Master Key)
        _lbl(scroll, "LLAVE MAESTRA (Debe coincidir con .env)")
        self.e_master_key = ctk.CTkEntry(
            scroll, font=T.FONT_SMALL, fg_color=T.BG_INPUT, border_color=T.BORDER,
            text_color=T.MUTED, corner_radius=8, height=38, show="*"
        )
        self.e_master_key.pack(fill="x", pady=(0, 2))
        self.e_master_key.insert(0, last_master_key)

        # Formato CF2 (firma digital Ed25519)
        _lbl(scroll, "FORMATO DE LICENCIA")
        self.var_cf2 = tk.BooleanVar(value=db.get_setting("license_use_cf2", "0") == "1")
        self.sw_cf2 = ctk.CTkSwitch(
            scroll, text="Firma digital CF2 (requiere app web actualizada en el cliente)",
            variable=self.var_cf2, font=T.FONT_SMALL, text_color=T.TEXT_PRI,
            command=lambda: db.set_setting("license_use_cf2", "1" if self.var_cf2.get() else "0")
        )
        self.sw_cf2.pack(anchor="w", pady=(0, 2))
        if not license_signer.private_key_exists():
            self.var_cf2.set(False)
            self.sw_cf2.configure(state="disabled", text="CF2 no disponible: falta llave privada en ~/.controlface")

        # Result box
        _lbl(scroll, "TOKEN GENERADO")
        self.t_result = ctk.CTkTextbox(
            scroll, height=100, font=("Courier New", 12),
            fg_color=T.BG_INPUT, border_color=T.SUCCESS, text_color=T.SUCCESS,
            corner_radius=8
        )
        self.t_result.pack(fill="x", pady=(0, 10))

        # Buttons Frame
        btn_frame = ctk.CTkFrame(scroll, fg_color="transparent")
        btn_frame.pack(fill="x", pady=20)

        self.btn_save = ctk.CTkButton(
            btn_frame, text="💾 Guardar Parámetros", font=T.FONT_H2,
            fg_color="#3B82F6", hover_color="#2563EB", height=45,
            command=self._save_parameters
        )
        self.btn_save.pack(fill="x", pady=5)

        self.btn_gen = ctk.CTkButton(
            btn_frame, text="✨ Generar Token", font=T.FONT_H2,
            fg_color=T.ACCENT, hover_color=T.ACCENT_HOV, height=45,
            command=self._generate
        )
        self.btn_gen.pack(fill="x", pady=5)

        self.btn_install = ctk.CTkButton(
            btn_frame, text="🚀 Instalar Directo en Cliente", font=T.FONT_H2,
            fg_color="#10B981", hover_color="#059669", height=45,
            command=self._install
        )
        self.btn_install.pack(fill="x", pady=5)

        # Footer
        footer = ctk.CTkFrame(self, fg_color=T.BG_CARD, corner_radius=0, height=60)
        footer.pack(fill="x", side="bottom")
        ctk.CTkButton(
            footer, text="Cerrar", width=100, height=34,
            fg_color=T.BG_INPUT, text_color=T.TEXT_SEC,
            command=self.destroy
        ).pack(side="right", padx=T.PAD, pady=13)

    def _populate_projects(self):
        project_names = [f"{p['name']} ({p['firebase_id']})" for p in self.all_projects]
        if not project_names:
            self.cb_projects.configure(state="disabled", values=["No hay proyectos registrados"])
            return
            
        self.cb_projects.configure(values=project_names)
        
        # Pre-select if project was passed
        if self.project:
            match_str = f"{self.project['name']} ({self.project['firebase_id']})"
            if match_str in project_names:
                self.cb_projects.set(match_str)
                self._load_project_license_fields()
        else:
            self.cb_projects.set("Seleccionar cliente...")

    def _on_project_change(self, choice):
        # find project by choice string
        for p in self.all_projects:
            if f"{p['name']} ({p['firebase_id']})" == choice:
                self.project = p
                self._load_project_license_fields()
                break

    def _load_project_license_fields(self):
        if not self.project:
            return
        
        # Obtener valores específicos del proyecto o usar los globales guardados
        max_emp = self.project.get("license_max_emp")
        if max_emp is None:
            max_emp = db.get_setting("last_license_max_emp", "50")
            
        buffer = self.project.get("license_buffer")
        if buffer is None:
            buffer = db.get_setting("last_license_buffer", "10")
            
        expiry = self.project.get("license_expiry") or ""
        
        # Rellenar inputs
        self.e_max_emp.delete(0, "end")
        self.e_max_emp.insert(0, str(max_emp))
        
        self.e_buffer.delete(0, "end")
        self.e_buffer.insert(0, str(buffer))
        
        if expiry:
            if hasattr(self.e_expiry, "set_date"):
                try:
                    dt = datetime.datetime.strptime(expiry, "%Y-%m-%d")
                    self.e_expiry.set_date(dt.date())
                except Exception as e:
                    print("Error set_date en e_expiry:", e)
            else:
                self.e_expiry.delete(0, "end")
                self.e_expiry.insert(0, expiry)
        else:
            # Default next year si está vacío
            next_yr_dt = datetime.datetime.now() + datetime.timedelta(days=365)
            if hasattr(self.e_expiry, "set_date"):
                self.e_expiry.set_date(next_yr_dt.date())
            else:
                self.e_expiry.delete(0, "end")
                self.e_expiry.insert(0, next_yr_dt.strftime("%Y-%m-%d"))

    def _get_payload(self):
        try:
            max_emp = self.e_max_emp.get().strip()
            buffer = self.e_buffer.get().strip()
            provider = self.e_provider.get().strip()
            phone = self.e_phone.get().strip()
            master_key = self.e_master_key.get().strip()
            
            # Guardar últimos valores en la BD local global
            db.set_setting("last_license_max_emp", max_emp)
            db.set_setting("last_license_buffer", buffer)
            db.set_setting("last_license_provider", provider)
            db.set_setting("last_license_phone", phone)
            db.set_setting("last_license_master_key", master_key)
            
            return {
                "maxEmployees": int(max_emp),
                "bufferPercentage": int(buffer),
                "expirationDate": self.e_expiry.get_date().strftime("%Y-%m-%d") if hasattr(self.e_expiry, "get_date") else self.e_expiry.get().strip(),
                "providerName": provider,
                "providerPhone": phone,
                "issueDate": datetime.datetime.now().isoformat()
            }
        except ValueError:
            messagebox.showerror("Error", "Los campos numéricos deben ser números válidos.")
            return None

    def _make_token(self, payload):
        """Genera token CF2 (firmado y atado al proyecto) o legado AES según el interruptor."""
        if self.var_cf2.get():
            signed = dict(payload)
            if self.project:
                signed["projectId"] = self.project["firebase_id"]
            return license_signer.sign_license(signed)
        return license_utils.encrypt_license(payload, self.e_master_key.get().strip())

    def _generate(self):
        payload = self._get_payload()
        if not payload: return
        
        token = self._make_token(payload)
        
        self.t_result.delete("1.0", "end")
        self.t_result.insert("1.0", token)

        # Guardar en base de datos local si hay proyecto seleccionado
        if self.project:
            max_emp = payload["maxEmployees"]
            buffer = payload["bufferPercentage"]
            expiry = payload["expirationDate"]
            db.update_project_license_params(self.project['id'], max_emp, buffer, expiry)
            # Actualizar en memoria local
            self.project["license_max_emp"] = max_emp
            self.project["license_buffer"] = buffer
            self.project["license_expiry"] = expiry
            for idx, p in enumerate(self.all_projects):
                if p["id"] == self.project["id"]:
                    self.all_projects[idx] = self.project
                    break
        
        # Auto-copy to clipboard
        self.clipboard_clear()
        self.clipboard_append(token)
        messagebox.showinfo("Copiado", "Token generado, copiado al portapapeles y guardado localmente.")

    def _install(self):
        if not self.project:
            messagebox.showerror("Error", "Por favor, selecciona un cliente del menú antes de instalar.")
            return

        payload = self._get_payload()
        if not payload: return

        token = self._make_token(payload)
        
        if not messagebox.askyesno("Confirmar", f"¿Instalar esta licencia en el proyecto '{self.project['name']}' ({self.project['firebase_id']})?\n\nEsto sobrescribirá la licencia actual."):
            return

        self.btn_install.configure(state="disabled", text="⌛ Instalando...")
        
        def run():
            success, output = license_utils.install_license_to_firebase(self.project['firebase_id'], token)
            def done():
                self.btn_install.configure(state="normal", text="🚀 Instalar Directo en Cliente")
                if success:
                    messagebox.showinfo("Éxito", f"Licencia instalada correctamente.\n\nSalida: {output}")
                    
                    max_emp = payload.get("maxEmployees", 50)
                    buffer = payload.get("bufferPercentage", 10)
                    expiry = payload.get("expirationDate", "")

                    # Update local database with license parameters
                    db.update_project_license_params(self.project['id'], max_emp, buffer, expiry)
                    
                    # Actualizar en memoria local
                    self.project["license_max_emp"] = max_emp
                    self.project["license_buffer"] = buffer
                    self.project["license_expiry"] = expiry
                    for idx, p in enumerate(self.all_projects):
                        if p["id"] == self.project["id"]:
                            self.all_projects[idx] = self.project
                            break
                    
                    # Also update local note for tracking
                    notes = self.project.get("notes", "") + f"\n[LICENCIA] Actualizada el {datetime.datetime.now().strftime('%Y-%m-%d')} (Vence: {expiry})"
                    db.update_project(self.project['id'], {**self.project, "notes": notes})
                else:
                    messagebox.showerror("Error", f"No se pudo instalar la licencia.\n\nDetalle: {output}")
            self.after(0, done)

        import threading
        threading.Thread(target=run, daemon=True).start()

    def _save_parameters(self):
        try:
            max_emp = self.e_max_emp.get().strip()
            buffer = self.e_buffer.get().strip()
            provider = self.e_provider.get().strip()
            phone = self.e_phone.get().strip()
            master_key = self.e_master_key.get().strip()
            expiry = self.e_expiry.get_date().strftime("%Y-%m-%d") if hasattr(self.e_expiry, "get_date") else self.e_expiry.get().strip()
            
            # Validaciones numéricas básicas
            max_emp_val = int(max_emp)
            buffer_val = int(buffer)
            
            # Guardar últimos valores en la BD local global
            db.set_setting("last_license_max_emp", max_emp)
            db.set_setting("last_license_buffer", buffer)
            db.set_setting("last_license_provider", provider)
            db.set_setting("last_license_phone", phone)
            db.set_setting("last_license_master_key", master_key)
            
            # Si hay un proyecto seleccionado, actualizar parámetros específicos del proyecto
            if self.project:
                db.update_project_license_params(self.project['id'], max_emp_val, buffer_val, expiry)
                # Actualizar en memoria local
                self.project["license_max_emp"] = max_emp_val
                self.project["license_buffer"] = buffer_val
                self.project["license_expiry"] = expiry
                for idx, p in enumerate(self.all_projects):
                    if p["id"] == self.project["id"]:
                        self.all_projects[idx] = self.project
                        break
            
            messagebox.showinfo("Guardado", "Parámetros de licencia guardados correctamente.")
        except ValueError:
            messagebox.showerror("Error", "Los campos numéricos deben ser números válidos.")
