# 🛡️ Seguridad — Control de Vigilantes

Sistema web para la gestión y control de turnos de vigilantes de seguridad privada en Colombia.

## 📋 Funcionalidades

- **Malla de Turnos Interactiva** — Visualización mensual/anual de los turnos de cada vigilante por sede
- **Gestión de Novedades** — Registro de incapacidades, permisos, vacaciones y ausencias con asignación de comodín
- **Liquidación de Nómina** — Cálculo automático de horas diurnas, nocturnas y recargos según Ley 2101 / Ley 1846 (Colombia)
- **Auditoría de Cobertura 24/7** — Verificación de brechas de cobertura por sede y turno
- **Multi-año** — Soporte para 2026, 2027 y 2028 con continuidad de rotaciones

## ⚙️ Esquemas de Rotación Soportados

| Patrón | Descripción |
|---|---|
| `2D-2N-2X` | 2 días, 2 noches, 2 descansos (ciclo 6 días) |
| `4D-4N-2X` | 4 días, 4 noches, 2 descansos (ciclo 10 días) |
| `SOLO_DIA_12H` | Solo turno día (Lun–Vie), con comodín en descansos |
| `SOLO_NOCHE_12H` | Solo turno noche (Lun–Vie), con comodín en descansos |

## 🚀 Cómo Ejecutar

No requiere instalación. Es una aplicación web estática (HTML + CSS + JS Vanilla con ES Modules).

```bash
# Usando Python (recomendado)
python -m http.server 8000

# Luego abrir en el navegador:
# http://localhost:8000
```

> ⚠️ **Debe servirse desde un servidor HTTP** (no abrir directamente como archivo) porque usa ES Modules (`import/export`).

## 🗂️ Estructura del Proyecto

```
Seguridad/
├── index.html          # Estructura principal de la UI
├── style.css           # Estilos (CSS Vanilla, dark mode)
├── js/
│   ├── app.js          # Controlador principal (UI, eventos, render)
│   ├── scheduler.js    # Motor de generación de rotaciones
│   ├── payroll.js      # Cálculo de liquidación de nómina
│   ├── data.js         # Datos iniciales (contratos, guardias, catálogos)
│   └── holidays.js     # Festivos oficiales de Colombia
└── Control de entrada/ # Subproyecto: control de acceso peatonal
```

## 📄 Licencia

Proyecto privado — Todos los derechos reservados.
