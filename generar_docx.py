import docx
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import qn, nsdecls

def set_cell_background(cell, fill_hex):
    tcPr = cell._element.get_or_add_tcPr()
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill_hex}"/>')
    tcPr.append(shd)

def create_proposal_docx(filename):
    doc = docx.Document()
    
    # Page Margins
    sections = doc.sections
    for section in sections:
        section.top_margin = Inches(1)
        section.bottom_margin = Inches(1)
        section.left_margin = Inches(1)
        section.right_margin = Inches(1)
        
    # Styles & Colors
    PRIMARY_COLOR = RGBColor(14, 56, 122)     # Dark Blue
    SECONDARY_COLOR = RGBColor(40, 40, 40)   # Dark Gray
    ACCENT_COLOR = RGBColor(0, 102, 204)     # Blue Accent
    LIGHT_BG = "F0F4F8"
    
    # Set default font
    normal_style = doc.styles['Normal']
    normal_style.font.name = 'Calibri'
    normal_style.font.size = Pt(11)
    normal_style.font.color.rgb = SECONDARY_COLOR

    # --- TITLE & SUBTITLE ---
    title_p = doc.add_paragraph()
    title_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run_title = title_p.add_run("PROPUESTA COMERCIAL\nPROGRAMA DE SOCIOS ESTRATÉGICOS")
    run_title.font.name = 'Calibri'
    run_title.font.size = Pt(20)
    run_title.font.bold = True
    run_title.font.color.rgb = PRIMARY_COLOR
    title_p.paragraph_format.space_after = Pt(4)

    sub_p = doc.add_paragraph()
    sub_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run_sub = sub_p.add_run("FACE CONTROL\nSoftware de Registro y Control de Entrada y Asistencia")
    run_sub.font.name = 'Calibri'
    run_sub.font.size = Pt(14)
    run_sub.font.bold = True
    run_sub.font.color.rgb = ACCENT_COLOR
    sub_p.paragraph_format.space_after = Pt(4)

    meta_p = doc.add_paragraph()
    meta_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run_meta = meta_p.add_run("Propiedad Intelectual y Marca Registrada de FaceControl | Operación a Nivel Nacional")
    run_meta.font.name = 'Calibri'
    run_meta.font.size = Pt(10)
    run_meta.font.italic = True
    run_meta.font.color.rgb = RGBColor(100, 100, 100)
    meta_p.paragraph_format.space_after = Pt(20)

    def add_heading_1(text):
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(14)
        p.paragraph_format.space_after = Pt(6)
        p.paragraph_format.keep_with_next = True
        run = p.add_run(text)
        run.font.name = 'Calibri'
        run.font.size = Pt(14)
        run.font.bold = True
        run.font.color.rgb = PRIMARY_COLOR
        return p

    def add_heading_2(text):
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(10)
        p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.keep_with_next = True
        run = p.add_run(text)
        run.font.name = 'Calibri'
        run.font.size = Pt(12)
        run.font.bold = True
        run.font.color.rgb = ACCENT_COLOR
        return p

    def add_body(text, bold=False, italic=False, space_after=6):
        p = doc.add_paragraph()
        p.paragraph_format.space_after = Pt(space_after)
        p.paragraph_format.line_spacing = 1.15
        run = p.add_run(text)
        run.font.name = 'Calibri'
        run.font.size = Pt(11)
        run.font.bold = bold
        run.font.italic = italic
        return p

    def add_bullet(bold_prefix, text):
        p = doc.add_paragraph(style='List Bullet')
        p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.line_spacing = 1.15
        run_b = p.add_run(bold_prefix)
        run_b.font.bold = True
        run_b.font.color.rgb = SECONDARY_COLOR
        run_t = p.add_run(text)
        run_t.font.color.rgb = SECONDARY_COLOR
        return p

    # --- 1. RESUMEN EJECUTIVO ---
    add_heading_1("1. RESUMEN EJECUTIVO")
    add_body("Le presentamos una oportunidad de negocio estratégica para expandir su portafolio de servicios tecnológicos mediante la distribución comercial de FaceControl, una solución innovadora de registro y control de asistencia para empresas basada en reconocimiento facial.")
    add_body("Bajo este modelo de alianza, su empresa actúa como Socio Comercial Estratégico, encargándose de la prospección, cierre comercial, atención al cliente y gestión de cartera. A cambio, usted recibe una comisión recurrente del 20% sobre la facturación mensual por licencias, mientras que FaceControl asume la propiedad intelectual, el mantenimiento técnico, la infraestructura cloud y el soporte especializado de nivel avanzado.")

    # --- 2. DESCRIPCIÓN DE LA SOLUCIÓN ---
    add_heading_1("2. DESCRIPCIÓN DE LA SOLUCIÓN (FACE CONTROL)")
    add_body("FaceControl es un software desarrollado bajo tecnología de Aplicación Web Progresiva (PWA) que permite gestionar la entrada, salida y asistencia de personal en tiempo real.")
    add_bullet("Reconocimiento Facial de Alta Precisión: ", "Identificación automática sin necesidad de tarjetas físicas, huelleros ni dispositivos dedicados de alto costo.")
    add_bullet("Acceso Multiplataforma (PWA): ", "Operativo desde cualquier dispositivo (Smartphones, Tablets o PCs) sin descargas complejas.")
    add_bullet("Dashboards y Reportes en Tiempo Real: ", "Visualización instantánea de retardos, ausencias, horas trabajadas e incidencias.")
    add_bullet("Arquitectura Escalable Multi-tenant: ", "Capaz de atender desde pequeñas empresas hasta corporativos multisucursal.")
    add_bullet("Seguridad y Encriptación: ", "Encriptación de datos de punta a punta y estricto cumplimiento de normativas de privacidad de datos biométricos.")

    # --- 3. MODELO ECONÓMICO Y TARIFAS ---
    add_heading_1("3. MODELO ECONÓMICO Y TARIFAS")
    add_heading_2("3.1 Estructura de Precios al Cliente Final")
    add_body("El esquema comercial hacia el cliente final se compone de dos rubros:")
    add_bullet("1. Suscripción Recurrente Mensual: ", "$12.000 COP al mes por cada empleado registrado en la plataforma.")
    add_bullet("2. Costo Único de Instalación y Configuración Inicial: ", "Valor adicional definido según la cantidad de sedes, dispositivos a parametrizar y alcance del despliegue del cliente.")

    add_heading_2("3.2 Esquema de Comisiones para el Socio Estratégico")
    add_body("El Socio Estratégico obtendrá una comisión mensual del 20% sobre el total efectivamente recaudado por concepto de licencias mensuales.")

    add_body("Proyección de Ingresos Recurrentes:", bold=True, space_after=4)

    # TABLE
    table = doc.add_table(rows=3, cols=4)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False

    headers = ["Empleados Registrados", "Facturación Mensual", "Comisión Socio (20%)", "Ingreso Anual Estimado"]
    hdr_cells = table.rows[0].cells
    for i, title in enumerate(headers):
        hdr_cells[i].text = title
        set_cell_background(hdr_cells[i], "0E387A")
        p = hdr_cells[i].paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        for run in p.runs:
            run.font.bold = True
            run.font.color.rgb = RGBColor(255, 255, 255)

    data = [
        ["50 empleados", "$600.000 COP", "$120.000 COP / mes", "$1.440.000 COP"],
        ["1.000 empleados", "$12.000.000 COP", "$2.400.000 COP / mes", "$28.800.000 COP"]
    ]

    for row_idx, row_data in enumerate(data):
        row_cells = table.rows[row_idx + 1].cells
        bg_color = LIGHT_BG if row_idx % 2 == 0 else "FFFFFF"
        for col_idx, cell_value in enumerate(row_data):
            row_cells[col_idx].text = cell_value
            set_cell_background(row_cells[col_idx], bg_color)
            p = row_cells[col_idx].paragraphs[0]
            if col_idx > 0:
                p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            else:
                p.alignment = WD_ALIGN_PARAGRAPH.LEFT

    doc.add_paragraph().paragraph_format.space_after = Pt(4)
    add_body("*(Nota: Los ingresos derivados del cobro de instalación inicial se definirán de común acuerdo según el esquema de reparto por puesta en marcha).*", italic=True)

    # --- 4. ROLES Y RESPONSABILIDADES ---
    add_heading_1("4. ROLES Y RESPONSABILIDADES")
    add_heading_2("4.1 Responsabilidades del Socio Estratégico")
    add_bullet("Prospección y Cierre Comercial: ", "Identificar oportunidades de mercado, presentar demostraciones y cerrar acuerdos con clientes finales.")
    add_bullet("Contacto Directo con el Cliente: ", "Ser la cara visible frente al cliente final para soporte de uso diario (Nivel 1).")
    add_bullet("Gestión de Cartera y Cobranza: ", "Solicitar a FaceControl la factura correspondiente al cliente final, realizar el cobro oportuno y gestionar la cartera.")
    add_bullet("Consolidación y Reporte: ", "Liquidar y transferir mensualmente a FaceControl el reporte correspondiente a las licencias administradas.")

    add_heading_2("4.2 Responsabilidades de Face Control")
    add_bullet("Propiedad Intelectual: ", "Titularidad exclusiva del código fuente, marcas, algoritmos y desarrollos de Face Control.")
    add_bullet("Infraestructura y Servidores: ", "Garantizar la alta disponibilidad del servicio (SLA), mantenimiento cloud.")
    add_bullet("Configuración Inicial: ", "Puesta a punto de la cuenta multi-tenant de cada nuevo cliente en la plataforma.")
    add_bullet("Soporte Técnico Especializado: ", "Corrección de incidencias avanzadas, actualizaciones continuas de software y soporte de Nivel 2 y 3.")

    # --- 5. PROPIEDAD DEL SOFTWARE Y TITULARIDAD DE CLIENTES ---
    add_heading_1("5. PROPIEDAD DEL SOFTWARE Y TITULARIDAD DE CLIENTES")
    add_bullet("1. Propiedad Intelectual: ", "Face Control mantiene la titularidad 100% exclusiva del software, sus desarrollos presentes y futuros.")
    add_bullet("2. Custodia y Continuidad de la Cartera de Clientes: ", "El Socio Estratégico administra la relación comercial durante la vigencia del contrato de afiliación. En caso de finalización, cancelación o no renovación del convenio entre las partes, la cartera de clientes y las licencias activas continuarán bajo la gestión y atención directa de FaceControl, garantizando la continuidad ininterrumpida del servicio a las empresas usuarias.")
    add_bullet("3. Cláusula de No Competencia y Protección Comercial (12 Meses): ", "El Socio Comercial Estratégico se compromete a no desarrollar, programar, revender, promocionar, representar ni comercializar —directamente ni por interpuesta persona, filial o sociedad vinculada— ninguna solución de software, aplicación o plataforma competidora directa basada en reconocimiento facial para el control de entrada y asistencia de personal. Esta prohibición estará vigente durante la relación comercial y se mantendrá surtiendo plenos efectos por doce (12) meses posteriores a su terminación o rescisión.")

    # --- 6. PLAN DE IMPLEMENTACIÓN Y ONBOARDING ---
    add_heading_1("6. PLAN DE IMPLEMENTACIÓN Y ONBOARDING")
    add_bullet("Fase 1: Acuerdo de Afiliación: ", "Firma del contrato formal de distribución y acuerdo de confidencialidad (NDA).")
    add_bullet("Fase 2: Capacitación: ", "Formación integral en el uso del dashboard, administración de la PWA y técnicas de venta.")
    add_bullet("Fase 3: Entrega de Kit Comercial: ", "Fichas técnicas, argumentos de venta, y modelos de propuesta.")
    add_bullet("Fase 4: Lanzamiento Comercial: ", "Inicio de prospección activa con acompañamiento técnico en reuniones clave.")

    # --- 7. TÉRMINOS Y CONDICIONES GENERALES ---
    add_heading_1("7. TÉRMINOS Y CONDICIONES GENERALES")
    add_bullet("Vigencia: ", "Indefinida, con facultad de terminación por cualquiera de las partes mediante preaviso escrito de 30 días calendario.")
    add_bullet("Pago Anticipado y Suspensión del Servicio por Mora: ", "El cobro por concepto de licencias mensuales se causará de manera anticipada dentro de los primeros cinco (5) días calendario de cada mes de servicio. Si vencida la fecha de pago transcurren quince (15) días calendario sin que se haya registrado el pago correspondiente, FaceControl procederá con la suspensión automática del acceso a la plataforma PWA y del motor de reconocimiento facial del cliente en mora hasta el pago total adeudado.")
    add_bullet("Pago de Comisiones: ", "Liquidación mensual sobre los valores efectivamente recaudados, pagaderos dentro de los primeros 10 días hábiles del mes siguiente.")
    add_bullet("Protección de Datos: ", "Cumplimiento estricto de la legislación sobre Protección de Datos Personales (Habeas Data / Ley 1581) respecto al tratamiento de información biométrica.")

    # Footer / Contact
    p_foot = doc.add_paragraph()
    p_foot.paragraph_format.space_before = Pt(20)
    p_foot.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run_f = p_foot.add_run("Documento elaborado para el Programa de Distribución Nacional de Face Control.\nContacto: comercial@facecontrol.com | www.facecontrol.com")
    run_f.font.italic = True
    run_f.font.size = Pt(9.5)
    run_f.font.color.rgb = RGBColor(120, 120, 120)

    doc.save(filename)
    print(f"Document saved successfully as {filename}")

if __name__ == "__main__":
    create_proposal_docx("c:\\Users\\fausb\\Downloads\\Control de entrada\\PROPUESTA_COMERCIAL_SOCIO_FACECONTROL.docx")
