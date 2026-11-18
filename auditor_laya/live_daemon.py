import os
import sys
import time
import json
import queue
import threading
import requests
import traceback
from datetime import datetime, timezone, timedelta

# Forzar UTF-8
if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CRED_PATH = os.path.join(BASE_DIR, "credentials", "firebase_admin.json")
REGISTRY_PATH = os.path.join(BASE_DIR, "config", "tenants_registry.json")

try:
    from sandbox_decoder import safe_decode_image
    from laya_engine import evaluate_attendance_audit, _score_riesgo, NOMBRES_ERR, UMBRAL_FRAUDE, UMBRAL_REVISION
except ImportError:
    from auditor_laya.sandbox_decoder import safe_decode_image
    from auditor_laya.laya_engine import evaluate_attendance_audit, _score_riesgo, NOMBRES_ERR, UMBRAL_FRAUDE, UMBRAL_REVISION

from google.cloud import firestore
from google.oauth2 import service_account

# Pool centralizado de clientes Firestore (Un solo juego de llaves central para todos los proyectos)
CLIENTES_FIRESTORE = {}
CRED_OBJ = None

# ─── MODO LISTENER EN TIEMPO REAL (on_snapshot) ──────────────────────────────
# Firestore solo cobra los documentos que entran o cambian dentro de la ventana escuchada,
# no hay sondeo repetitivo. La ventana se basa en 'timestamp' (hora de captura), por eso
# es amplia (48h): así se capturan marcaciones hechas sin conexión y sincronizadas tarde.
VENTANA_HORAS = 48
REINICIO_LISTENERS_SEG = 24 * 3600   # Re-anclar la ventana móvil una vez al día
RECARGA_TENANTS_SEG = 600            # Revisar si hay clientes nuevos cada 10 min
CICLO_MANTENIMIENTO_SEG = 15         # Revisión de diferidos y salud de listeners
COLECCIONES_ESCUCHADAS = ['attendance', 'visitas']

# Cola única de trabajo: los callbacks de Firestore solo encolan; un hilo trabajador audita.
COLA_AUDITORIA = queue.Queue()
# Documentos recién creados sin foto (<25s), reintentados por el mantenimiento.
# Formato: {(project_id, col_name, doc_id): epoch_primera_vez}
DOCUMENTOS_DIFERIDOS = {}
LOCK_DIFERIDOS = threading.Lock()
# Límite de re-auditorías por documento (evita bucles si la foto no se puede descargar)
REAUDITORIAS = {}
MAX_REAUDITORIAS = 2
# Listeners activos: {(project_id, col_name): watch}
LISTENERS = {}

def get_credentials():
    """Obtiene la credencial de Service Account central con scopes globales."""
    global CRED_OBJ
    if CRED_OBJ is None:
        if not os.path.exists(CRED_PATH):
            raise FileNotFoundError(f"No se encontró el archivo de credenciales central en {CRED_PATH}")
        CRED_OBJ = service_account.Credentials.from_service_account_file(
            CRED_PATH,
            scopes=[
                'https://www.googleapis.com/auth/cloud-platform',
                'https://www.googleapis.com/auth/datastore'
            ]
        )
    return CRED_OBJ

def obtener_db_tenant(project_id):
    """Obtiene o inicializa un cliente de Firestore para un proyecto específico."""
    if project_id not in CLIENTES_FIRESTORE:
        try:
            creds = get_credentials()
            CLIENTES_FIRESTORE[project_id] = firestore.Client(project=project_id, credentials=creds)
        except Exception as e:
            print(f"[LAYA] Error conectando a Firestore de {project_id}: {e}")
            return None
    return CLIENTES_FIRESTORE.get(project_id)

def cargar_tenants_registry():
    """Carga la lista de tenants configurados desde tenants_registry.json."""
    if os.path.exists(REGISTRY_PATH):
        try:
            with open(REGISTRY_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
                return [t for t in data.get("tenants", []) if t.get("active", True)]
        except Exception as e:
            print(f"[LAYA] Advertencia leyendo tenants_registry.json: {e}")

    # Fallback predeterminado: Proyecto principal
    return [{
        "project_id": "attendance-pwa-dev",
        "nombre": "PROPIEDAD HORIZONTAL JJ",
        "carpeta": "REstutante-pepito-ESTE-ES-EL-PRINCIPAL",
        "storage_bucket": "attendance-pwa-dev.firebasestorage.app",
        "active": True
    }]

def buscar_foto_en_coleccion(db, email, fecha, hora, hora_original=None):
    """Busca la URL de la foto en la colección 'fotos' si no viene en el registro (con respaldo a horaOriginal)."""
    if not email or not fecha or not hora:
        return None
    try:
        email_clean = email.strip().lower()
        fecha_clean = fecha.strip()
        horas_a_probar = [hora.strip()]
        if hora_original and str(hora_original).strip() and str(hora_original).strip() not in horas_a_probar:
            horas_a_probar.append(str(hora_original).strip())

        for h_test in horas_a_probar:
            key = f"{email_clean}_{fecha_clean}_{h_test}"
            
            # 1. Búsqueda directa por ID determinístico
            doc_snap = db.collection('fotos').document(key).get()
            if doc_snap.exists:
                data = doc_snap.to_dict()
                url = data.get('url') or data.get('fotoURL')
                if url:
                    return url
            
            # 2. Búsqueda por query
            query_fotos = db.collection('fotos').where('email', '==', email_clean).where('fecha', '==', fecha_clean).where('hora', '==', h_test).limit(1).stream()
            for f_doc in query_fotos:
                data = f_doc.to_dict()
                url = data.get('url') or data.get('fotoURL')
                if url:
                    return url
    except Exception as e:
        pass
    return None

def descargar_imagen(url, timeout_sec=4):
    """Descarga los bytes de una foto con timeout estricto."""
    if not url:
        return None
    try:
        resp = requests.get(url, timeout=timeout_sec)
        if resp.status_code == 200:
            return resp.content
    except Exception as e:
        print(f"[LAYA] Error descargando foto ({url[:40]}...): {e}")
    return None

def auditar_documento(db, doc_ref, doc_data, project_id, tenant_nombre, collection_name="attendance"):
    """Audita un registro de asistencia o visita con el motor Laya v2 y actualiza Firestore en su proyecto."""
    doc_id = doc_ref.id
    
    # Si ya tiene auditoría Laya completa de Oracle, omitir a menos que fuera evidencia incompleta y ahora tenga foto
    existente = doc_data.get('audit_laya') or (doc_data.get('metadata') or {}).get('audit_laya')
    foto_existente = doc_data.get('fotoURL') or doc_data.get('imageUrl') or doc_data.get('foto_url')
    if not foto_existente and doc_data.get('metadata'):
        foto_existente = (doc_data.get('metadata') or {}).get('imageUrl') or (doc_data.get('metadata') or {}).get('fotoURL')

    if existente and existente.get('auditado_por') == 'ORACLE_CLOUD_OCI':
        es_incompleta = existente.get('codigo_unico') == 'OBS_EVIDENCIA_INCOMPLETA' or 'SIN_FOTO' in existente.get('evidencia_faltante', [])
        if es_incompleta and foto_existente:
            clave_re = (project_id, collection_name, doc_id)
            if REAUDITORIAS.get(clave_re, 0) >= MAX_REAUDITORIAS:
                return False
            REAUDITORIAS[clave_re] = REAUDITORIAS.get(clave_re, 0) + 1
            print(f"[ORACLE LAYA] [{tenant_nombre}] Re-auditando {doc_id}: foto subida posteriormente a Storage...")
        else:
            return False

    email = doc_data.get('usuario') or doc_data.get('email') or ''
    fecha = doc_data.get('fecha') or ''
    hora = doc_data.get('hora') or ''
    
    # 1. Extraer telemetría GPS
    lat = doc_data.get('latitud')
    lon = doc_data.get('longitud')
    if lat is None and doc_data.get('metadata'):
        lat = (doc_data.get('metadata') or {}).get('latitud')
        lon = (doc_data.get('metadata') or {}).get('longitud')

    accuracy = doc_data.get('accuracy') or (doc_data.get('metadata') or {}).get('accuracy')
    altitude = doc_data.get('altitude') or (doc_data.get('metadata') or {}).get('altitude')
    speed = doc_data.get('speed') or (doc_data.get('metadata') or {}).get('speed')
    heading = doc_data.get('heading') or (doc_data.get('metadata') or {}).get('heading')

    gps_data = {
        "latitude": lat,
        "longitude": lon,
        "accuracy": accuracy,
        "altitude": altitude,
        "speed": speed,
        "heading": heading
    }

    # 2. Extraer tiempos
    dev_time = doc_data.get('capturedAt') or (doc_data.get('metadata') or {}).get('capturedAt')
    srv_time = doc_data.get('timestamp')
    if hasattr(srv_time, 'timestamp'):
        srv_time = srv_time.timestamp()

    time_data = {
        "device_time": dev_time,
        "server_time": srv_time,
        "is_international": bool(doc_data.get('is_international', False))
    }

    # 3. Extraer imagen
    foto_url = doc_data.get('fotoURL') or doc_data.get('imageUrl') or doc_data.get('foto_url')
    if not foto_url and doc_data.get('metadata'):
        foto_url = (doc_data.get('metadata') or {}).get('imageUrl') or (doc_data.get('metadata') or {}).get('fotoURL')
    
    if not foto_url:
        foto_url = buscar_foto_en_coleccion(db, email, fecha, hora, doc_data.get('horaOriginal'))

    # Si aún no tiene fotoURL pero el registro fue creado hace menos de 25 segundos, diferir
    if not foto_url:
        t_ref = srv_time or (float(dev_time) if dev_time else None)
        if t_ref:
            edad_seg = time.time() - t_ref
            if 0 <= edad_seg < 25.0:
                with LOCK_DIFERIDOS:
                    DOCUMENTOS_DIFERIDOS.setdefault((project_id, collection_name, doc_id), time.time())
                return False

    raw_bytes = descargar_imagen(foto_url) if foto_url else None
    pil_img = safe_decode_image(raw_bytes) if raw_bytes else None

    # 4. Inferencia con Laya v2
    res = evaluate_attendance_audit(
        pil_img=pil_img,
        gps_data=gps_data,
        time_data=time_data
    )

    # 5. Integrar anomalías detectadas en el teléfono móvil
    mobile_anomalies = doc_data.get('gpsAnomalies') or (doc_data.get('metadata') or {}).get('gpsAnomalies') or []
    cambio_anomalias = False
    for a in mobile_anomalies:
        if a not in res['codigos_error']:
            res['codigos_error'].append(a)
            cambio_anomalias = True
            res['vectores'].append({
                "codigo": a,
                "nombre": NOMBRES_ERR.get(a, a),
                "peso": 0.75 if a == "ERR-09" else (0.25 if a == "ERR-02" else 0.55),
                "evidencia": "Detectado por centinela GPS en móvil"
            })

    if cambio_anomalias:
        nuevo_score, firma_mock = _score_riesgo(res['codigos_error'], {}, res['evidencia_faltante'])
        res['score_riesgo'] = nuevo_score
        res['probabilidad_trampa_pct'] = nuevo_score
        cods = set(res['codigos_error'])

        if nuevo_score >= UMBRAL_FRAUDE:
            res['veredicto_definitivo'] = "FRAUDE_PROBABLE"
            res['es_probable_trampa'] = True
            res['gravedad'] = "ALTA"
            
            if "ERR-08" in cods and "ERR-02" not in cods:
                res['codigo_unico'] = "ERR_MANIPULACION_HORARIA"
                res['diagnostico_unificado'] = "🚨 MANIPULACIÓN HORARIA: Reloj del dispositivo manipulado deliberadamente (>15 min de desfase comprobado)."
            elif "ERR-03" in cods and "ERR-02" not in cods:
                res['codigo_unico'] = "ERR_DESPLAZAMIENTO_IMPOSIBLE"
                res['diagnostico_unificado'] = "🚨 SALTO ESPACIAL IMPOSIBLE: Desplazamiento a velocidad inverosímil entre marcaciones consecutivas."
            elif ("ERR-07" in cods or "ERR-07_BIOMETRIA" in cods) and not firma_mock:
                res['codigo_unico'] = "ERR_FRAUDE_BIOMETRICO"
                res['diagnostico_unificado'] = "🚨 SUPLANTACIÓN BIOMÉTRICA: Foto de pantalla digital o papel impreso."
            elif "ERR-09" in cods and "ERR-02" not in cods and not firma_mock:
                res['codigo_unico'] = "ERR_GPS_DESACTIVADO"
                res['diagnostico_unificado'] = "🚨 GPS APAGADO / DESACTIVADO: La marcación se realizó con la ubicación apagada o permisos revocados para ocultar la posición real."
            elif firma_mock or "ERR-02" in cods or "ERR-04" in cods:
                res['codigo_unico'] = "ERR_UBICACION_SIMULADA"
                res['diagnostico_unificado'] = "🚨 UBICACIÓN SIMULADA: Coordenadas inyectadas mediante Fake GPS o discordancia topográfica severa."
            else:
                res['codigo_unico'] = "FRAUDE_COMBINADO"
                res['diagnostico_unificado'] = "🚨 FRAUDE PREMEDITADO: Múltiples inconsistencias de seguridad concurrentes."
        elif nuevo_score >= UMBRAL_REVISION:
            res['veredicto_definitivo'] = "REVISION_SUGERIDA"
            res['es_probable_trampa'] = False
            res['gravedad'] = "MEDIA"
            if "ERR-09" in cods and "ERR-02" not in cods and not firma_mock:
                res['codigo_unico'] = "ERR_GPS_DESACTIVADO"
                res['diagnostico_unificado'] = "⚠️ GPS APAGADO / NO DISPONIBLE: No se reportaron coordenadas geográficas al momento del registro (ubicación desactivada en dispositivo)."
            else:
                res['codigo_unico'] = "OBS_INCONSISTENCIA_AMBIENTAL"
                res['diagnostico_unificado'] = "⚠️ INCONSISTENCIA SENSORIAL: Ruido en sensores de altitud o movimiento durante el marcaje."

    now_utc = datetime.now(timezone.utc).isoformat()
    audit_payload = {
        "veredicto": res["veredicto_definitivo"],
        "veredicto_definitivo": res["veredicto_definitivo"],
        "codigo_unico": res["codigo_unico"],
        "es_probable_trampa": res["es_probable_trampa"],
        "probabilidad_trampa_pct": res["probabilidad_trampa_pct"],
        "score_riesgo": res["score_riesgo"],
        "gravedad": res["gravedad"],
        "diagnostico_unificado": res["diagnostico_unificado"],
        "motivos": [res["diagnostico_unificado"]],
        "codigos_error": res["codigos_error"],
        "anomalies_detectadas": res["codigos_error"],
        "vectores": res["vectores"],
        "evidencia_faltante": res["evidencia_faltante"],
        "exoneraciones_aplicadas": res["evaluacion_conjunta"]["exoneraciones_aplicadas"],
        "liveness_score": res["evaluacion_conjunta"]["liveness_score"],
        "desfase_minutos_reloj": res["evaluacion_conjunta"]["desfase_minutos_reloj"],
        "tiempo_ms": res["execution_ms"],
        "auditado_por": "ORACLE_CLOUD_OCI",
        "timestamp_utc": now_utc,
        "tenant_id": project_id
    }

    # 6. Actualizar Firestore en el proyecto correspondiente
    doc_ref.update({
        "audit_laya": audit_payload,
        "auditVerdict": audit_payload,
        "audit_sombra": audit_payload
    })

    print(f"[{datetime.now().strftime('%H:%M:%S')}] ✅ [ORACLE LAYA] [{tenant_nombre}] {doc_id} ({email}) -> {res['veredicto_definitivo']} ({res['score_riesgo']}%) | {res['codigo_unico']}")
    return True

def _log(msg):
    print(f"[{datetime.now().strftime('%H:%M:%S')}] {msg}")


def _necesita_auditoria(data):
    """Pre-filtro barato (sin lecturas): descarta documentos ya auditados y completos."""
    existente = data.get('audit_laya') or (data.get('metadata') or {}).get('audit_laya')
    if not existente or existente.get('auditado_por') != 'ORACLE_CLOUD_OCI':
        return True
    es_incompleta = existente.get('codigo_unico') == 'OBS_EVIDENCIA_INCOMPLETA' or \
        'SIN_FOTO' in (existente.get('evidencia_faltante') or [])
    if not es_incompleta:
        return False
    meta = data.get('metadata') or {}
    tiene_foto = data.get('fotoURL') or data.get('imageUrl') or data.get('foto_url') or \
        meta.get('imageUrl') or meta.get('fotoURL')
    return bool(tiene_foto)


def _crear_callback(pid, col_name):
    """Callback de on_snapshot: corre en un hilo de Firestore, solo encola (nunca bloquea)."""
    def _callback(col_snapshot, changes, read_time):
        for change in changes:
            try:
                if change.type.name == 'REMOVED':
                    continue
                data = change.document.to_dict() or {}
                if _necesita_auditoria(data):
                    COLA_AUDITORIA.put((pid, col_name, change.document.reference, data))
            except Exception as e:
                _log(f"[ORACLE LAYA] Error en callback {pid}/{col_name}: {e}")
    return _callback


def _iniciar_listener(tenant, col_name):
    pid = tenant["project_id"]
    db = obtener_db_tenant(pid)
    if not db:
        return None
    desde = datetime.now(timezone.utc) - timedelta(hours=VENTANA_HORAS)
    consulta = db.collection(col_name).where('timestamp', '>=', desde)
    return consulta.on_snapshot(_crear_callback(pid, col_name))


def _detener_listener(key):
    watch = LISTENERS.pop(key, None)
    if watch is not None:
        try:
            watch.unsubscribe()
        except Exception:
            pass


def _listener_activo(watch):
    """Verifica (de forma defensiva) si el stream del listener sigue vivo."""
    try:
        if getattr(watch, '_closed', False):
            return False
        consumer = getattr(watch, '_consumer', None)
        if consumer is not None and hasattr(consumer, 'is_active'):
            return bool(consumer.is_active)
    except Exception:
        pass
    return True


def sincronizar_listeners(tenants, forzar_reinicio=False):
    """Crea listeners para tenants nuevos, elimina los de tenants retirados y revive los caídos."""
    claves_deseadas = set()
    for t in tenants:
        for col_name in COLECCIONES_ESCUCHADAS:
            claves_deseadas.add((t["project_id"], col_name))

    for key in list(LISTENERS.keys()):
        if key not in claves_deseadas or forzar_reinicio:
            _detener_listener(key)

    por_pid = {t["project_id"]: t for t in tenants}
    for key in claves_deseadas:
        watch = LISTENERS.get(key)
        if watch is not None and _listener_activo(watch):
            continue
        if watch is not None:
            _log(f"[ORACLE LAYA] ♻️ Listener caído en {key[0]}/{key[1]}, reconectando...")
            _detener_listener(key)
        try:
            nuevo = _iniciar_listener(por_pid[key[0]], key[1])
            if nuevo is not None:
                LISTENERS[key] = nuevo
        except Exception as e:
            _log(f"[ORACLE LAYA] No se pudo escuchar {key[0]}/{key[1]}: {e}")


def _trabajador_auditoria(nombres):
    """Hilo único que consume la cola y audita (serializado: sin carreras en Firestore)."""
    while True:
        item = COLA_AUDITORIA.get()
        try:
            pid, col_name, doc_ref, data = item
            db = obtener_db_tenant(pid)
            if db is None:
                continue
            if data is None:
                snap = doc_ref.get()          # Solo para diferidos: 1 lectura puntual
                if not snap.exists:
                    continue
                data = snap.to_dict() or {}
                if not _necesita_auditoria(data):
                    continue
            auditar_documento(db, doc_ref, data, pid, nombres.get(pid, pid), col_name)
        except Exception as e:
            _log(f"[ORACLE LAYA] Error auditando documento: {e}")
        finally:
            COLA_AUDITORIA.task_done()


def _procesar_diferidos():
    """Re-encola documentos que esperaban su foto (creados hace <25s cuando se vieron)."""
    ahora = time.time()
    with LOCK_DIFERIDOS:
        vencidos = [(k, t0) for k, t0 in DOCUMENTOS_DIFERIDOS.items() if ahora - t0 >= 20.0]
        for k, _ in vencidos:
            DOCUMENTOS_DIFERIDOS.pop(k, None)
    for (pid, col_name, doc_id), _ in vencidos:
        db = obtener_db_tenant(pid)
        if db is not None:
            COLA_AUDITORIA.put((pid, col_name, db.collection(col_name).document(doc_id), None))


def iniciar_daemon():
    """Inicia el auditor multitenant con listeners en tiempo real (on_snapshot)."""
    print("=" * 75)
    print("🚀 MOTOR AUDITOR LAYA v2 - LISTENERS EN TIEMPO REAL (ORACLE CLOUD)")
    nodename = os.uname().nodename if hasattr(os, "uname") else "local"
    print(f"Servidor: {nodename} | Modo: on_snapshot | Ventana: {VENTANA_HORAS}h | Re-anclaje: 24h")
    print("=" * 75)

    tenants = cargar_tenants_registry()
    nombres = {t["project_id"]: t.get("nombre", t["project_id"]) for t in tenants}
    print(f"📋 Clientes registrados activos ({len(tenants)}):")
    for t in tenants:
        print(f"   • {t.get('nombre')} ({t['project_id']})")
    print("=" * 75)

    hilo = threading.Thread(target=_trabajador_auditoria, args=(nombres,), daemon=True)
    hilo.start()

    sincronizar_listeners(tenants)
    _log(f"👀 [ORACLE LAYA] {len(LISTENERS)} listeners activos. Auditando en tiempo real...")

    ultimo_reinicio = time.time()
    ultima_recarga = time.time()

    while True:
        try:
            time.sleep(CICLO_MANTENIMIENTO_SEG)
            ahora = time.time()

            _procesar_diferidos()

            if ahora - ultima_recarga >= RECARGA_TENANTS_SEG:
                ultima_recarga = ahora
                tenants = cargar_tenants_registry()
                nombres.clear()
                nombres.update({t["project_id"]: t.get("nombre", t["project_id"]) for t in tenants})

            if ahora - ultimo_reinicio >= REINICIO_LISTENERS_SEG:
                ultimo_reinicio = ahora
                REAUDITORIAS.clear()
                _log("[ORACLE LAYA] 🔄 Re-anclando ventana de 48h de todos los listeners...")
                sincronizar_listeners(tenants, forzar_reinicio=True)
            else:
                sincronizar_listeners(tenants)
        except KeyboardInterrupt:
            print("Daemon detenido por el operador.")
            break
        except Exception as e:
            _log(f"[ORACLE LAYA] Error en mantenimiento: {e}")
            time.sleep(10)

    for key in list(LISTENERS.keys()):
        _detener_listener(key)


if __name__ == "__main__":
    iniciar_daemon()
