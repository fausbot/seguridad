import os
import sys
import re
import time
import subprocess
import xml.etree.ElementTree as ET
from datetime import datetime, date, timedelta

# Configuración de rutas
ADB_PATH = r"C:\Users\fausb\adb\platform-tools\adb.exe"
WORKSPACE_DIR = r"c:\Users\fausb\Downloads\Control de entrada"
DUMP_FILE_ON_PHONE = "/sdcard/window_dump.xml"
DUMP_FILE_LOCAL = os.path.join(WORKSPACE_DIR, "window_dump.xml")
REPORT_FILE = os.path.join(WORKSPACE_DIR, "reporte_colegio_andino.txt")

# Diccionario de meses para parseo en español
MESES = {
    'enero': 1, 'febrero': 2, 'marzo': 3, 'abril': 4, 'mayo': 5, 'junio': 6,
    'julio': 7, 'agosto': 8, 'septiembre': 9, 'octubre': 10, 'noviembre': 11, 'diciembre': 12
}

DIAS_SEMANA = {
    'lunes': 0, 'martes': 1, 'miércoles': 2, 'miercoles': 2, 'jueves': 3, 'viernes': 4, 'sábado': 5, 'sabado': 5, 'domingo': 6
}

# Variable de control del límite de fecha de borrado
LIMITE_FECHA = date(2026, 1, 1)

def run_adb(args):
    """Ejecuta un comando de ADB y devuelve la salida estándar."""
    cmd = [ADB_PATH] + args
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, check=True, encoding='utf-8', errors='ignore')
        return result.stdout.strip()
    except subprocess.CalledProcessError as e:
        print(f"Error al ejecutar comando ADB {' '.join(cmd)}: {e.stderr.strip()}")
        return None

def test_connection():
    """Valida la conexión con el dispositivo."""
    print("Verificando conexión con el celular...")
    output = run_adb(["devices"])
    if not output:
        return False
    lines = output.split('\n')
    devices = [line.split('\t')[0] for line in lines[1:] if line.strip() and 'device' in line]
    if devices:
        print(f"¡Dispositivo detectado con éxito!: {devices[0]}")
        return True
    else:
        print("Error: No hay ningún dispositivo autorizado conectado.")
        return False

def get_screen_size():
    """Obtiene el tamaño de pantalla del teléfono."""
    output = run_adb(["shell", "wm", "size"])
    if output and "Physical size:" in output:
        match = re.search(r"(\d+)x(\d+)", output)
        if match:
            width = int(match.group(1))
            height = int(match.group(2))
            return width, height
    # Resolución por defecto si falla
    return 1080, 2400

def parse_fecha(text):
    """Parsea textos de fecha de WhatsApp en español y devuelve un objeto date."""
    text = text.lower().strip()
    hoy = date.today()
    
    if text == "hoy":
        return hoy
    if text == "ayer":
        return hoy - timedelta(days=1)
        
    # Validar días de la semana
    for dia_nombre, dia_idx in DIAS_SEMANA.items():
        if text == dia_nombre:
            dias_atras = (hoy.weekday() - dia_idx) % 7
            if dias_atras == 0:
                dias_atras = 7
            return hoy - timedelta(days=dias_atras)
            
    # Validar formato "24 de mayo de 2026" o "24 de mayo"
    match = re.match(r"(\d+)\s+de\s+([a-zñáéíóú]+)(?:\s+de\s+(\d{4}))?", text)
    if match:
        dia = int(match.group(1))
        mes_nombre = match.group(2)
        ano = int(match.group(3)) if match.group(3) else hoy.year
        
        mes = MESES.get(mes_nombre)
        if mes:
            try:
                return date(ano, mes, dia)
            except ValueError:
                pass
                
    # Validar formatos numéricos comunes como "01/01/2026" o "1/1/26"
    match_num = re.match(r"(\d{1,2})/(\d{1,2})/(\d{2,4})", text)
    if match_num:
        dia = int(match_num.group(1))
        mes = int(match_num.group(2))
        ano_raw = match_num.group(3)
        if len(ano_raw) == 2:
            ano = 2000 + int(ano_raw)
        else:
            ano = int(ano_raw)
        try:
            return date(ano, mes, dia)
        except ValueError:
            pass

    return None

def analyze_dump(xml_path):
    """
    Parsea el XML de la pantalla actual de WhatsApp.
    Retorna una lista de diccionarios con la información de los mensajes detectados.
    """
    if not os.path.exists(xml_path):
        return [], None
        
    try:
        tree = ET.parse(xml_path)
        root = tree.getroot()
    except Exception as e:
        print(f"Error al procesar el archivo XML temporal: {e}")
        return [], None
        
    elementos = []
    fecha_pantalla = None
    
    # Recorrer todos los nodos del árbol XML
    for elem in root.iter('node'):
        resource_id = elem.get('resource-id', '')
        text = elem.get('text', '')
        content_desc = elem.get('content-desc', '')
        bounds = elem.get('bounds', '')
        
        # 1. Buscar separadores de fecha
        # Los separadores de fecha a menudo tienen el id 'conversation_row_date' o son textos centrados
        if 'conversation_row_date' in resource_id or (text and not resource_id and not content_desc and len(text) < 30):
            parsed = parse_fecha(text)
            if parsed:
                fecha_pantalla = parsed
                continue
                
        # 2. Identificar mensajes de texto, fotos, videos y otros archivos
        # Nos enfocamos en los contenedores de mensaje o textos específicos
        if text or content_desc:
            tipo = "mensaje"
            info_adicional = ""
            
            # Clasificar por contenido de texto o accesibilidad
            val = (text + " " + content_desc).lower()
            
            # Patrones multimedia de WhatsApp
            if "foto" in val or "imagen" in val:
                tipo = "foto"
            elif "video" in val:
                tipo = "video"
            elif "mensaje de voz" in val or "audio" in val or "reproducir" in val:
                tipo = "audio"
            elif "sticker" in val:
                tipo = "sticker"
            elif "documento" in val or any(ext in val for ext in [".pdf", ".docx", ".xlsx", ".pptx", ".zip", ".rar", ".txt"]):
                tipo = "documento"
                # Intentar extraer el nombre del archivo si es posible
                match_doc = re.search(r"([\w\-]+\.(?:pdf|docx|xlsx|pptx|zip|rar|txt))", text, re.IGNORECASE)
                if match_doc:
                    info_adicional = match_doc.group(1)
            
            # Si es un mensaje de texto plano, ignorar textos del sistema (ej. "Escribe un mensaje", botones, etc.)
            if tipo == "mensaje" and (text in ["Escribe un mensaje", "Colegio Andino", "Añadir a contactos"] or len(text) < 1):
                continue
                
            elementos.append({
                'tipo': tipo,
                'texto': text if text else content_desc,
                'info': info_adicional,
                'bounds': bounds
            })
            
    return elementos, fecha_pantalla

def perform_scroll_up(width, height):
    """
    Simula un gesto de deslizar hacia abajo (scroll de arriba a abajo en pantalla)
    para subir en el historial (ir a mensajes más antiguos).
    """
    x = int(width / 2)
    # Hacer swipe desde el 25% de la pantalla hacia el 85% de la pantalla
    y_start = int(height * 0.25)
    y_end = int(height * 0.85)
    run_adb(["shell", "input", "swipe", str(x), str(y_start), str(x), str(y_end), "900"])
    # Esperar un momento a que se complete la animación del scroll en el celular
    time.sleep(1.2)

def clean_temp_files():
    """Elimina los archivos temporales XML locales y del celular."""
    if os.path.exists(DUMP_FILE_LOCAL):
        try:
            os.remove(DUMP_FILE_LOCAL)
        except Exception:
            pass
    run_adb(["shell", "rm", DUMP_FILE_ON_PHONE])

def generate_report(colegio_andino_db):
    """Genera y guarda el reporte estructurado de los elementos detectados."""
    total_mensajes = 0
    total_fotos = 0
    total_videos = 0
    total_documentos = 0
    total_otros = 0
    
    total_mensajes_antiguos = 0
    total_fotos_antiguas = 0
    total_videos_antiguos = 0
    total_documentos_antiguos = 0
    total_otros_antiguos = 0
    
    lista_documentos_antiguos = []

    for item_key, item_info in colegio_andino_db.items():
        tipo = item_info['tipo']
        fecha = item_info['fecha']
        es_antiguo = fecha and fecha < LIMITE_FECHA
        
        if tipo == "mensaje":
            total_mensajes += 1
            if es_antiguo: total_mensajes_antiguos += 1
        elif tipo == "foto":
            total_fotos += 1
            if es_antiguo: total_fotos_antiguas += 1
        elif tipo == "video":
            total_videos += 1
            if es_antiguo: total_videos_antiguos += 1
        elif tipo == "documento":
            total_documentos += 1
            if es_antiguo: 
                total_documentos_antiguos += 1
                if item_info['info']:
                    lista_documentos_antiguos.append(item_info['info'])
        else:
            total_otros += 1
            if es_antiguo: total_otros_antiguas += 1
            
    reporte_content = f"""==================================================
REPORTE DE DETECCIÓN DE WHATSAPP: Colegio Andino
Generado el: {datetime.now().strftime('%d/%m/%Y a las %H:%M:%S')}
Fecha límite de borrado: antes del 01/01/2026
==================================================

RESUMEN DE HISTORIAL DETECTADO (TOTAL ESCANEADO):
- Mensajes de texto: {total_mensajes}
- Imágenes/Fotos: {total_fotos}
- Videos: {total_videos}
- Documentos: {total_documentos}
- Otros (Audios/Stickers): {total_otros}

--------------------------------------------------
ELEMENTOS A ELIMINAR (Anteriores al 01/01/2026):
--------------------------------------------------
- Mensajes de texto: {total_mensajes_antiguos}
- Imágenes/Fotos: {total_fotos_antiguas}
- Videos: {total_videos_antiguos}
- Documentos: {total_documentos_antiguos}
- Otros (Audios/Stickers): {total_otros_antiguos}

TOTAL DE ELEMENTOS A ELIMINAR: {total_mensajes_antiguos + total_fotos_antiguas + total_videos_antiguos + total_documentos_antiguos + total_otros_antiguos}

DOCUMENTOS ESPECÍFICOS A ELIMINAR (NOMBRES DETECTADOS):
"""
    if lista_documentos_antiguos:
        for idx, doc in enumerate(set(lista_documentos_antiguos), 1):
            reporte_content += f"  {idx}. {doc}\n"
    else:
        reporte_content += "  (No se identificaron nombres específicos de documentos anteriores a 2026)\n"
        
    reporte_content += """
==================================================
ESTADO DE SEGURIDAD: FASE 1 (SOLO DETECTAR)
==================================================
> NINGÚN MENSAJE O ARCHIVO HA SIDO ELIMINADO TODAVÍA.
> Este reporte sirve para validar el alcance exacto de la limpieza.
==================================================
"""
    
    with open(REPORT_FILE, "w", encoding="utf-8") as f:
        f.write(reporte_content)
        
    print(reporte_content)
    print(f"Reporte detallado guardado localmente en: {REPORT_FILE}")

def main():
    print("==================================================")
    print("  AUTOMATIZACIÓN DE WHATSAPP - FASE 1 (DETECCIÓN)  ")
    print("==================================================")
    
    if not test_connection():
        print("Por favor, asegúrate de que el celular esté conectado por USB y ADB esté autorizado.")
        sys.exit(1)
        
    width, height = get_screen_size()
    print(f"Resolución de pantalla detectada: {width}x{height} píxeles.")
    
    print("\n[INSTRUCCIÓN IMPORTANTE]")
    print("1. Abre WhatsApp en tu Tecno Pova 5.")
    print("2. Abre el chat del grupo 'Colegio Andino'.")
    print("3. Desplázate hasta la pantalla más reciente del grupo.")
    print("\nIniciando escaneo automático en 3 segundos (confirmado por el usuario)...")
    time.sleep(3)
    
    colegio_andino_db = {}
    fecha_actual_analisis = date.today()
    scrolls_sin_novedad = 0
    max_scrolls = 200  # Límite seguro para evitar bucles infinitos
    
    print("\nIniciando escaneo del historial. Presiona Ctrl+C en cualquier momento para detenerte y ver el reporte acumulado.")
    print("Retrocediendo en el tiempo mediante scrolls seguros...")
    
    scroll_count = 0
    try:
        while scroll_count < max_scrolls:
            scroll_count += 1
            print(f"\n--- Procesando scroll {scroll_count} de {max_scrolls} (Fecha de referencia actual: {fecha_actual_analisis.strftime('%d/%m/%Y')}) ---")
            
            # 1. Dump de la pantalla actual en el celular
            run_adb(["shell", "uiautomator", "dump", DUMP_FILE_ON_PHONE])
            
            # 2. Descargar el XML a la PC
            run_adb(["pull", DUMP_FILE_ON_PHONE, DUMP_FILE_LOCAL])
            
            if not os.path.exists(DUMP_FILE_LOCAL):
                print("Error: No se pudo obtener el volcado de pantalla actual. Reintentando...")
                time.sleep(1)
                continue
                
            # 3. Analizar la pantalla actual
            elementos, fecha_detectada = analyze_dump(DUMP_FILE_LOCAL)
            
            # Si encontramos un separador de fecha explícito en esta pantalla, actualizamos
            if fecha_detectada:
                # Como vamos subiendo, la fecha detectada es más vieja que la que teníamos
                fecha_actual_analisis = fecha_detectada
                print(f"[FECHA DETECTADA]: {fecha_actual_analisis.strftime('%d/%m/%Y')}")
                
            elementos_nuevos = 0
            for elem in elementos:
                # Crear una clave única para cada mensaje usando sus propiedades
                # Para evitar duplicados en la base de datos acumulada
                key = f"{elem['tipo']}_{elem['texto'][:50]}_{fecha_actual_analisis}"
                if key not in colegio_andino_db:
                    colegio_andino_db[key] = {
                        'tipo': elem['tipo'],
                        'texto': elem['texto'],
                        'info': elem['info'],
                        'fecha': fecha_actual_analisis
                    }
                    elementos_nuevos += 1
            
            print(f"Mensajes/archivos analizados en esta pantalla: {len(elementos)} (Nuevos detectados: {elementos_nuevos})")
            
            # Control de parada por inactividad (llegamos al inicio del chat)
            if elementos_nuevos == 0:
                scrolls_sin_novedad += 1
            else:
                scrolls_sin_novedad = 0
                
            if scrolls_sin_novedad >= 5:
                print("\n[INFO] Se han realizado 5 scrolls consecutivos sin detectar nuevos mensajes. ¡Hemos llegado al inicio del historial de chat!")
                break
                
            # Si llegamos a una fecha extremadamente antigua (ej. año 2024), podemos parar si es suficiente
            if fecha_actual_analisis < date(2025, 1, 1):
                print(f"\n[INFO] Hemos alcanzado la fecha {fecha_actual_analisis.strftime('%d/%m/%Y')} (anterior a 2025). Parando escaneo de forma segura.")
                break
                
            # 4. Deslizar hacia abajo (scroll de arriba a abajo) para subir en el historial
            perform_scroll_up(width, height)
            
    except KeyboardInterrupt:
        print("\n\n[PROCESO INTERRUMPIDO] Escaneo detenido manualmente por el usuario.")
        
    finally:
        print("\nLimpiando archivos temporales...")
        clean_temp_files()
        
    print("\nGenerando reporte final...")
    generate_report(colegio_andino_db)

if __name__ == "__main__":
    main()
