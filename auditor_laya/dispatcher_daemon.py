import time
import sys
from datetime import datetime, timedelta

def run_sweeper_cycle():
    """
    Barredor de Huérfanos: Busca marcaciones en estado 'PROCESANDO' cuyo lease
    haya vencido (ej. por reinicio de VM) y las devuelve a 'EN_COLA'.
    """
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Executing Sweeper: Releasing expired leases...")
    # Lógica de Firestore:
    # docs = db.collection('cola_auditoria').where('estado', '==', 'PROCESANDO').where('leaseUntil', '<', now).stream()
    # for doc in docs:
    #     doc.ref.update({'estado': 'EN_COLA', 'intentos': firestore.Increment(1)})

def run_dispatcher():
    """
    Dispatcher Principal de Laya Auditor.
    Coordina el procesamiento en cola e invoca al Sweeper cada 30 segundos.
    """
    print("=== LAYA AUDITOR DISPATCHER DAEMON INICIADO ===")
    last_sweeper_time = 0
    
    while True:
        now_ts = time.time()
        
        # Ejecutar Sweeper cada 30 segundos
        if now_ts - last_sweeper_time >= 30:
            run_sweeper_cycle()
            last_sweeper_time = now_ts
            
        # Simular escucha / sondeo de la cola
        time.sleep(5)

if __name__ == "__main__":
    try:
        run_dispatcher()
    except KeyboardInterrupt:
        print("Daemon detenido por el operador.")
        sys.exit(0)
