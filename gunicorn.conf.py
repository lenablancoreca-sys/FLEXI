# Gunicorn lo carga solo (está junto a app.py). Varios hilos por proceso: atienden a la vez peticiones que esperan a Supabase.
import os
workers = int(os.environ.get("WEB_CONCURRENCY", "2"))
threads = 4
worker_class = "gthread"
timeout = 60
keepalive = 10
preload_app = True
