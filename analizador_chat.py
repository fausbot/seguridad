import os
import re
import sys
from datetime import datetime, date

# Rutas
CHAT_FILE = r"C:\Users\fausb\Downloads\Chat de WhatsApp con Colegio Andino.txt"
REPORT_FILE = r"c:\Users\fausb\Downloads\Control de entrada\reporte_colegio_andino.txt"
LIMITE_FECHA = date(2026, 1, 1)

def detectar_formato(file_path):
    """
    Lee las primeras líneas del archivo para detectar el formato de fecha y hora
    que usa la exportación de WhatsApp en este teléfono.
    """
    if not os.path.exists(file_path):
        print(f"Error: El archivo no existe en la ruta especificada: {file_path}")
        sys.exit(1)
        
    patrones = {
        'corchetes_24h': (re.compile(r"^\[(\d{1,2})/(\d{1,2})/(\d{2,4}),?\s+(\d{1,2}):(\d{2}):?(\d{2})?\]"), "Con corchetes (ej: [25/05/26, 18:30:15])"),
        'guion_12h': (re.compile(r"^(\d{1,2})/(\d{1,2})/(\d{2,4}),?\s+(\d{1,2}):(\d{2})\s*(?:a\.\s*m\.|p\.\s*m\.|am|pm|AM|PM|a\.\s*M\.|p\.\s*M\.)?\s*-\s*"), "Con guion (ej: 25/05/26, 6:30 p. m. -)"),
        'guion_24h': (re.compile(r"^(\d{1,2})/(\d{1,2})/(\d{2,4}),?\s+(\d{1,2}):(\d{2})\s*-\s*"), "Con guion 24h (ej: 25/05/26, 18:30 -)"),
        'general': (re.compile(r"^\[?(\d{1,2})/(\d{1,2})/(\d{2,4})"), "General simplificado (ej: 25/05/26)")
    }
    
    lineas_prueba = []
    with open(file_path, 'r', encoding='utf-8', errors='ignore') as f:
        for _ in range(30):
            line = f.readline()
            if not line:
                break
            lineas_prueba.append(line.strip())
            
    print("Analizando formato de la exportación de WhatsApp...")
    for nombre, (regex, desc) in patrones.items():
        coincidencias = 0
        for line in lineas_prueba:
            if regex.match(line):
                coincidencias += 1
        if coincidencias > 2:
            print(f"-> Formato detectado con éxito: {desc} ({nombre})")
            return regex, nombre
            
    # Si falla, devolvemos el patrón general por defecto
    print("-> Formato no detectado de forma clara, usando patrón general flexible.")
    return patrones['general'][0], 'general'

def parsear_fecha(match, tipo_formato):
    """Convierte los grupos capturados por la expresión regular en un objeto date."""
    try:
        # En todos nuestros patrones de fecha, los grupos 1, 2 y 3 corresponden a día, mes y año
        # (o mes, día, año según la configuración regional de WhatsApp).
        # WhatsApp suele exportar en formato DD/MM/AAAA o MM/DD/AAAA.
        # Determinemos si el primer grupo es el mes o el día basándonos en si supera 12.
        g1 = int(match.group(1))
        g2 = int(match.group(2))
        g3 = int(match.group(3))
        
        # Ajustar año a 4 dígitos
        if g3 < 100:
            g3 = 2000 + g3
            
        # Asumimos por defecto DD/MM/AAAA (Latinoamérica/España)
        # Si g2 > 12, entonces g1 es el mes y g2 es el día (formato estadounidense MM/DD/AAAA).
        if g2 > 12:
            dia, mes, ano = g2, g1, g3
        else:
            dia, mes, ano = g1, g2, g3
            
        return date(ano, mes, dia)
    except Exception as e:
        return None

def analizar_archivo():
    print(f"Archivo de origen: {CHAT_FILE}")
    regex, nombre_formato = detectar_formato(CHAT_FILE)
    
    total_lineas = 0
    mensajes_leidos = 0
    
    # Contadores generales
    stats_total = {"mensaje": 0, "foto": 0, "video": 0, "documento": 0, "audio": 0, "sticker": 0}
    stats_borrar = {"mensaje": 0, "foto": 0, "video": 0, "documento": 0, "audio": 0, "sticker": 0}
    
    documentos_borrar = []
    fecha_actual = None
    
    # Expresiones regulares para identificar adjuntos omitidos
    # Ejemplos: <Archivo omitido>, <Media omitted>, [Foto], [Video], (archivo adjunto)
    patrones_media = {
        'foto': re.compile(r"(foto|imagen|image|\[foto\]|\[image\]|omitida.*foto|foto.*omitida)", re.IGNORECASE),
        'video': re.compile(r"(video|\[video\]|omitido.*video|video.*omitido)", re.IGNORECASE),
        'audio': re.compile(r"(audio|mensaje de voz|voice note|reproducir|\[audio\])", re.IGNORECASE),
        'sticker': re.compile(r"(sticker|\[sticker\])", re.IGNORECASE),
        'documento': re.compile(r"(\.pdf|\.docx|\.xlsx|\.pptx|\.zip|\.rar|\.txt|documento|archivo|file|adjunto)", re.IGNORECASE)
    }

    print("\nProcesando el historial del chat completo en memoria...")
    start_time = datetime.now()
    
    with open(CHAT_FILE, 'r', encoding='utf-8', errors='ignore') as f:
        for line in f:
            total_lineas += 1
            line_str = line.strip()
            if not line_str:
                continue
                
            match = regex.match(line_str)
            if match:
                # Es una nueva línea de mensaje con fecha
                mensajes_leidos += 1
                fecha_leida = parsear_fecha(match, nombre_formato)
                if fecha_leida:
                    fecha_actual = fecha_leida
                
                # Quitar la fecha del texto para analizar el contenido del mensaje
                contenido = line_str[match.end():].strip()
            else:
                # Es continuación de un mensaje anterior (multilínea)
                contenido = line_str
                
            if not fecha_actual:
                continue # Aún no hemos visto ninguna fecha válida al principio del archivo
                
            # Determinar si el mensaje está en el periodo de borrado (antes de 2026)
            es_borrable = fecha_actual < LIMITE_FECHA
            
            # Clasificar el tipo de contenido
            tipo = "mensaje" # Por defecto es un mensaje de texto plano
            
            # Ver si coincide con algún multimedia omitido de WhatsApp
            # Cuando exportamos sin archivos de medios, WhatsApp pone cosas como "<Archivo omitido>" o "<Media omitted>"
            # También analizamos si menciona algún archivo adjunto
            if "omitido" in contenido.lower() or "omitted" in contenido.lower() or "adjunto" in contenido.lower() or "attached" in contenido.lower() or "[" in contenido or "<" in contenido:
                for tipo_media, r in patrones_media.items():
                    if r.search(contenido):
                        tipo = tipo_media
                        break
                        
            # Si el tipo sigue siendo mensaje de texto, pero tiene extensiones de archivo, clasificar como documento
            if tipo == "mensaje" and any(ext in contenido.lower() for ext in [".pdf", ".docx", ".xlsx", ".pptx", ".zip", ".rar", ".txt"]):
                tipo = "documento"
            
            # Sumar a las estadísticas totales
            stats_total[tipo] += 1
            
            if es_borrable:
                stats_borrar[tipo] += 1
                if tipo == "documento":
                    # Intentar capturar el nombre del documento si aparece en la línea
                    match_doc = re.search(r"([\w\-\s_]+\.(?:pdf|docx|xlsx|pptx|zip|rar|txt))", contenido, re.IGNORECASE)
                    if match_doc:
                        documentos_borrar.append(match_doc.group(1).strip())
                    else:
                        # Si no tiene nombre claro, guardar un fragmento del texto
                        fragmento = contenido[:60].replace("\n", " ")
                        documentos_borrar.append(f"Adjunto/Documento: \"{fragmento}...\"")

    end_time = datetime.now()
    tiempo_transcurrido = (end_time - start_time).total_seconds()
    
    print(f"¡Procesamiento completado con éxito en {tiempo_transcurrido:.3f} segundos!")
    print(f"Líneas analizadas: {total_lineas:,}")
    print(f"Mensajes con fecha detectados: {mensajes_leidos:,}")
    
    # Generar el reporte estructurado
    total_borrar = sum(stats_borrar.values())
    total_conservar = sum(stats_total.values()) - total_borrar
    
    reporte_content = f"""==================================================
REPORTE DE DETECCIÓN DE WHATSAPP: Colegio Andino
Generado el: {datetime.now().strftime('%d/%m/%Y a las %H:%M:%S')}
Fecha límite de borrado: todo lo anterior al 01/01/2026
Origen de datos: Exportación de Chat (.txt)
==================================================

RESUMEN GENERAL DEL CHAT (HISTORIAL COMPLETO ESCANEADO):
- Mensajes de texto totales: {stats_total['mensaje']:,}
- Imágenes/Fotos totales: {stats_total['foto']:,}
- Videos totales: {stats_total['video']:,}
- Documentos totales: {stats_total['documento']:,}
- Audios/Mensajes de voz totales: {stats_total['audio']:,}
- Stickers totales: {stats_total['sticker']:,}

TOTAL DE ELEMENTOS ESCANEADOS: {sum(stats_total.values()):,}

--------------------------------------------------
ELEMENTOS A ELIMINAR (Anteriores al 01/01/2026):
--------------------------------------------------
- Mensajes de texto: {stats_borrar['mensaje']:,}
- Imágenes/Fotos: {stats_borrar['foto']:,}
- Videos: {stats_borrar['video']:,}
- Documentos: {stats_borrar['documento']:,}
- Audios/Mensajes de voz: {stats_borrar['audio']:,}
- Stickers: {stats_borrar['sticker']:,}

TOTAL DE ELEMENTOS A ELIMINAR: {total_borrar:,}
TOTAL DE ELEMENTOS A CONSERVAR (2026 en adelante): {total_conservar:,}

DOCUMENTOS Y ADJUNTOS DETECTADOS A ELIMINAR:
"""
    if documentos_borrar:
        # Usamos set() para quitar duplicados en la lista de nombres de documentos
        docs_unicos = sorted(list(set(documentos_borrar)))
        for idx, doc in enumerate(docs_unicos[:100], 1):  # Limitamos a los primeros 100 para no hacer gigante el reporte
            reporte_content += f"  {idx:02d}. {doc}\n"
        if len(docs_unicos) > 100:
            reporte_content += f"  ... y {len(docs_unicos) - 100} documentos adicionales.\n"
    else:
        reporte_content += "  (No se identificaron nombres específicos de documentos anteriores a 2026)\n"
        
    reporte_content += f"""
==================================================
ESTADO DE SEGURIDAD: FASE 1 (SOLO DETECTAR)
==================================================
> NINGÚN MENSAJE O ARCHIVO HA SIDO ELIMINADO TODAVÍA.
> Este reporte sirve para validar el alcance exacto de la limpieza.
==================================================
"""
    
    with open(REPORT_FILE, "w", encoding="utf-8") as f:
        f.write(reporte_content)
        
    print("\n" + "="*50)
    print("  RESULTADOS DE LA FASE 1 (DETECCIÓN COMPLETADA)")
    print("="*50)
    print(f"Total mensajes/archivos a borrar (Pre-2026): {total_borrar:,}")
    print(f"Total mensajes/archivos a conservar (Post-2026): {total_conservar:,}")
    print(f"Reporte detallado guardado localmente en:\n[Carpeta] {REPORT_FILE}")
    print("="*50)

if __name__ == "__main__":
    analizar_archivo()
