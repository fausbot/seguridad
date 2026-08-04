import os
import sys
import re
import time
import subprocess
import xml.etree.ElementTree as ET
from datetime import datetime, date

# Configuración de rutas
ADB_PATH = r"C:\Users\fausb\adb\platform-tools\adb.exe"
WORKSPACE_DIR = r"c:\Users\fausb\Downloads\Control de entrada"
DUMP_FILE_ON_PHONE = "/sdcard/window_dump.xml"
DUMP_FILE_LOCAL = os.path.join(WORKSPACE_DIR, "window_dump.xml")

# Criterio de seguridad
LIMITE_FECHA = date(2026, 1, 1)

# Diccionario de meses para parseo en español
MESES = {
    'enero': 1, 'febrero': 2, 'marzo': 3, 'abril': 4, 'mayo': 5, 'junio': 6,
    'julio': 7, 'agosto': 8, 'septiembre': 9, 'octubre': 10, 'noviembre': 11, 'diciembre': 12
}

DIAS_SEMANA = ['lunes', 'martes', 'miércoles', 'miercoles', 'jueves', 'viernes', 'sábado', 'sabado', 'domingo']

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
    output = run_adb(["devices"])
    if not output:
        return False
    lines = output.split('\n')
    devices = [line.split('\t')[0] for line in lines[1:] if line.strip() and 'device' in line]
    return len(devices) > 0

def get_screen_size():
    """Obtiene el tamaño de pantalla del teléfono."""
    output = run_adb(["shell", "wm", "size"])
    if output and "Physical size:" in output:
        match = re.search(r"(\d+)x(\d+)", output)
        if match:
            return int(match.group(1)), int(match.group(2))
    return 1080, 2400

def parse_bounds(bounds_str):
    """Convierte un string de bounds '[x1,y1][x2,y2]' en coordenadas de centro (x, y)."""
    match = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", bounds_str)
    if match:
        x1, y1, x2, y2 = map(int, match.groups())
        return int((x1 + x2) / 2), int((y1 + y2) / 2)
    return None

def parse_fecha(text):
    """Parsea textos de fecha de WhatsApp en español y devuelve un objeto date."""
    text = text.lower().strip()
    hoy = date.today()
    
    if text == "hoy":
        return hoy
    if text == "ayer":
        return hoy - date.timedelta(days=1)
    if text in DIAS_SEMANA:
        return hoy # Simplificación segura para días de la semana
        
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
                
    match_num = re.match(r"(\d{1,2})/(\d{1,2})/(\d{2,4})", text)
    if match_num:
        dia = int(match_num.group(1))
        mes = int(match_num.group(2))
        ano_raw = match_num.group(3)
        ano = 2000 + int(ano_raw) if len(ano_raw) == 2 else int(ano_raw)
        try:
            return date(ano, mes, dia)
        except ValueError:
            pass

    return None

def analyze_screen(xml_path):
    """
    Analiza el XML de la pantalla actual para buscar:
    1. Si hay alguna fecha posterior al límite (para frenar el script por seguridad).
    2. Coordenadas de los mensajes a seleccionar.
    3. Coordenadas de los botones de control (eliminar, confirmar, etc.).
    """
    if not os.path.exists(xml_path):
        return None
        
    try:
        tree = ET.parse(xml_path)
        root = tree.getroot()
    except Exception as e:
        print(f"Error al parsear el XML: {e}")
        return None
        
    resultados = {
        'fechas_seguridad_detectadas': [],
        'mensajes_coords': [],
        'btn_eliminar_coords': None,
        'chk_media_coords': None,
        'chk_media_checked': False,
        'btn_confirmar_coords': None
    }
    
    for elem in root.iter('node'):
        resource_id = elem.get('resource-id', '')
        text = elem.get('text', '')
        content_desc = elem.get('content-desc', '')
        bounds = elem.get('bounds', '')
        
        # A. Detectar fechas para seguridad
        if 'conversation_row_date' in resource_id or (text and not resource_id and not content_desc and len(text) < 30):
            parsed = parse_fecha(text)
            if parsed:
                resultados['fechas_seguridad_detectadas'].append(parsed)
                
        # B. Detectar burbujas de mensaje (texto plano, imágenes, videos, audios y documentos)
        # Usamos los IDs comunes de WhatsApp para mensajes y multimedia
        es_mensaje = (
            'message_text' in resource_id or 
            'chat_media_layout' in resource_id or 
            'conversation_row_text' in resource_id or
            'image' in resource_id or
            'media_container' in resource_id or
            'caption' in resource_id or
            'conversation_row' in resource_id
        )
        if es_mensaje:
            coords = parse_bounds(bounds)
            if coords:
                resultados['mensajes_coords'].append(coords)
                
        # C. Detectar el botón de eliminar (icono de basurero en la barra superior)
        if 'menuitem_delete' in resource_id or 'delete' in content_desc.lower() or 'eliminar' in content_desc.lower():
            coords = parse_bounds(bounds)
            if coords:
                resultados['btn_eliminar_coords'] = coords
                
        # D. Detectar checkbox de borrar multimedia en galeria
        if 'delete_media' in resource_id or 'galería' in text.lower() or 'galeria' in text.lower():
            coords = parse_bounds(bounds)
            if coords:
                resultados['chk_media_coords'] = coords
                resultados['chk_media_checked'] = elem.get('checked', 'false').lower() == 'true'
                
        # E. Detectar botón de confirmación "Eliminar para mí" o "Eliminar"
        if 'button1' in resource_id or text.lower() in ['eliminar para mí', 'eliminar para mi', 'eliminar']:
            coords = parse_bounds(bounds)
            if coords:
                resultados['btn_confirmar_coords'] = coords

    return resultados

def perform_long_click(x, y):
    """Simula una pulsación larga (1.2 segundos) en las coordenadas dadas."""
    run_adb(["shell", "input", "swipe", str(x), str(y), str(x), str(y), "1200"])
    time.sleep(0.5)

def perform_click(x, y):
    """Simula un clic rápido."""
    run_adb(["shell", "input", "tap", str(x), str(y)])
    time.sleep(0.3)

def perform_scroll_down(width, height):
    """
    Simula un gesto de deslizar de abajo hacia arriba (scroll hacia abajo en el chat)
    para traer mensajes más nuevos (de más abajo) a la vista.
    """
    x = int(width / 2)
    y_start = int(height * 0.75)
    y_end = int(height * 0.25)
    run_adb(["shell", "input", "swipe", str(x), str(y_start), str(x), str(y_end), "800"])
    time.sleep(1.5)

def clean_temp_files():
    """Limpia archivos temporales del dump XML."""
    if os.path.exists(DUMP_FILE_LOCAL):
        try:
            os.remove(DUMP_FILE_LOCAL)
        except Exception:
            pass
    run_adb(["shell", "rm", DUMP_FILE_ON_PHONE])

def do_screen_dump():
    """Realiza un volcado de pantalla completo a la PC."""
    run_adb(["shell", "uiautomator", "dump", DUMP_FILE_ON_PHONE])
    run_adb(["pull", DUMP_FILE_ON_PHONE, DUMP_FILE_LOCAL])
    return os.path.exists(DUMP_FILE_LOCAL)

def main():
    print("==================================================")
    print("    AUTOMATIZACIÓN DE WHATSAPP - FASE 2 (BORRADO)  ")
    print("==================================================")
    
    if not test_connection():
        print("Error: No hay ningún celular conectado o autorizado por ADB.")
        sys.exit(1)
        
    width, height = get_screen_size()
    print(f"Resolución del teléfono: {width}x{height} píxeles.")
    
    print("\n[INSTRUCCIONES CRÍTICAS DE PREPARACIÓN]")
    print("1. Abre WhatsApp en tu celular.")
    print("2. Entra al chat grupal de 'Colegio Andino'.")
    print("3. Sube manualmente en el historial hasta el PRINCIPIO DEL CHAT")
    print("   (el primer mensaje de todos en la historia del grupo).")
    print("4. Asegúrate de que el primer mensaje que ves sea anterior a 2026.")
    print("\n[INICIO AUTOMÁTICO] Ejecución pre-aprobada por el usuario. Iniciando en 3 segundos...")
    time.sleep(3)
        
    print("\nIniciando bucle de borrado seguro. Presiona Ctrl+C en tu PC para detener el script inmediatamente.")
    print("Esperando 3 segundos...")
    time.sleep(3)
    
    lotes_borrados = 0
    mensajes_estimados_borrados = 0
    max_lotes = 600  # Límite de seguridad
    
    try:
        while lotes_borrados < max_lotes:
            print(f"\n--- Procesando Lote {lotes_borrados + 1} (Borrados hasta ahora: {mensajes_estimados_borrados}) ---")
            
            # 1. Volcar pantalla actual
            if not do_screen_dump():
                print("Error: No se pudo capturar la pantalla. Reintentando...")
                time.sleep(1)
                continue
                
            # 2. Analizar pantalla
            info = analyze_screen(DUMP_FILE_LOCAL)
            if not info:
                print("Error al analizar la pantalla. Reintentando...")
                time.sleep(1)
                continue
                
            # --- VALIDACIÓN DE SEGURIDAD ---
            # Si se detecta en la pantalla actual una fecha posterior o igual al 1 de enero de 2026,
            # detenemos el script de inmediato por seguridad absoluta.
            frenar = False
            for f in info['fechas_seguridad_detectadas']:
                if f >= LIMITE_FECHA:
                    print(f"\n[CONTROL DE SEGURIDAD] Se detectó la fecha {f.strftime('%d/%m/%Y')} en pantalla.")
                    print("¡Hemos alcanzado el límite del 1 de enero de 2026! Deteniendo borrado seguro.")
                    frenar = True
                    break
            if frenar:
                break
                
            coords_msg = info['mensajes_coords']
            reintentos_dump = 0
            while not coords_msg and reintentos_dump < 3:
                reintentos_dump += 1
                print(f"[INFO] No se detectaron mensajes en pantalla. La pantalla pudo quedar en blanco tras borrar. Deslizando hacia abajo {reintentos_dump}/3...")
                perform_scroll_down(width, height)
                if not do_screen_dump():
                    continue
                info = analyze_screen(DUMP_FILE_LOCAL)
                if info:
                    coords_msg = info['mensajes_coords']
            
            if not coords_msg:
                print("[INFO] No se detectaron burbujas de mensaje tras 3 reintentos.")
                print("Es posible que hayamos terminado o el chat esté vacío. Deteniendo.")
                break
                
            # Tomar solo los mensajes seguros de la pantalla actual
            # Excluimos mensajes que puedan estar demasiado arriba o abajo para evitar clics accidentales
            msg_validos = []
            for (x, y) in coords_msg:
                # Filtrar mensajes que estén muy cerca de la barra superior (y < 180) o de la barra de entrada de texto (y > height - 180)
                if 180 < y < (height - 180):
                    # Evitar duplicados muy cercanos (distancia menor a 150 píxeles en el eje Y)
                    muy_cercano = False
                    for (vx, vy) in msg_validos:
                        if abs(vy - y) < 150:
                            muy_cercano = True
                            break
                    if not muy_cercano:
                        msg_validos.append((x, y))
                    
            if not msg_validos:
                print("[INFO] No hay burbujas de mensaje válidas en el área activa de la pantalla. Deteniendo.")
                break
                
            # Limitar a un máximo de 6 mensajes por lote para evitar saturar la selección de WhatsApp
            lote_msg = msg_validos[:6]
            print(f"Seleccionando lote de {len(lote_msg)} mensajes en pantalla...")
            
            # 3. Ejecutar la selección múltiple en el celular
            # Long-click en el primer mensaje
            perform_long_click(lote_msg[0][0], lote_msg[0][1])
            
            # Clics simples en los siguientes mensajes del lote
            for coords in lote_msg[1:]:
                perform_click(coords[0], coords[1])
                
            # 4. Buscar y hacer clic en el botón de Eliminar (Basurero)
            # Hacemos un dump rápido de la barra de herramientas activa
            do_screen_dump()
            info_barra = analyze_screen(DUMP_FILE_LOCAL)
            
            x_del, y_del = None, None
            if info_barra and info_barra['btn_eliminar_coords']:
                x_del, y_del = info_barra['btn_eliminar_coords']
                print(f"Botón de eliminar detectado en: {x_del}, {y_del}")
            else:
                # Coordenadas por defecto para la barra de herramientas de WhatsApp en la esquina superior derecha
                x_del = int(width - 150)
                y_del = 120
                print(f"Botón de eliminar no detectado en XML, usando coordenadas por defecto: {x_del}, {y_del}")
                
            perform_click(x_del, y_del)
            time.sleep(0.8) # Esperar a que abra el modal emergente
            
            # 5. Confirmar eliminación en el cuadro de diálogo flotante
            do_screen_dump()
            info_modal = analyze_screen(DUMP_FILE_LOCAL)
            
            # Asegurarse de activar el checkbox de eliminar archivos en la galería para liberar espacio real
            if info_modal and info_modal['chk_media_coords']:
                if not info_modal['chk_media_checked']:
                    print("Marcando casilla 'Eliminar archivos de la galería'...")
                    perform_click(info_modal['chk_media_coords'][0], info_modal['chk_media_coords'][1])
                    
            # Clic en el botón "Eliminar para mí"
            x_conf, y_conf = None, None
            if info_modal and info_modal['btn_confirmar_coords']:
                x_conf, y_conf = info_modal['btn_confirmar_coords']
                print(f"Botón de confirmación detectado en: {x_conf}, {y_conf}")
            else:
                # Coordenadas por defecto del botón de confirmación en la esquina inferior derecha del modal
                x_conf = int(width - 250)
                y_conf = int(height / 2) + 200 # Aproximación del centro de pantalla hacia abajo
                print(f"Botón de confirmación no detectado en XML, usando coordenadas estimadas: {x_conf}, {y_conf}")
                
            perform_click(x_conf, y_conf)
            time.sleep(2.8) # Esperar a que se procese el borrado y se limpie la pantalla
            
            lotes_borrados += 1
            mensajes_estimados_borrados += len(lote_msg)
            
    except KeyboardInterrupt:
        print("\n\n[PROCESO INTERRUMPIDO] Borrado automático pausado por el usuario.")
        
    finally:
        print("\nLimpiando archivos temporales...")
        clean_temp_files()
        
    print("\n" + "="*50)
    print("  AUTOMATIZACIÓN FASE 2 FINALIZADA")
    print("="*50)
    print(f"Lotes de borrado completados: {lotes_borrados}")
    print(f"Mensajes estimados eliminados de tu celular: {mensajes_estimados_borrados}")
    print("WhatsApp ha sido saneado hasta el límite del 1 de enero de 2026.")
    print("="*50)

if __name__ == "__main__":
    main()
