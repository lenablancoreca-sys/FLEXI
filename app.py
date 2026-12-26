import gzip
import os
import sys
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from functools import wraps

from dotenv import load_dotenv
from flask import (Flask, flash, jsonify, redirect, render_template, request,
                   session, url_for)
from supabase import create_client

load_dotenv()

app = Flask(__name__)
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 31536000          # estáticos en caché un año (la URL lleva versión, ver abajo)
VERSION = (os.environ.get("RENDER_GIT_COMMIT") or str(int(time.time())))[:10]


@app.url_defaults
def _version_estaticos(endpoint, values):
    """Añade ?v=<versión> a los archivos estáticos: se guardan en el móvil y solo se descargan de nuevo al desplegar."""
    if endpoint == "static":
        values.setdefault("v", VERSION)


_TIPOS_COMPRIMIBLES = ("text/html", "text/css", "text/javascript", "application/javascript", "application/json", "image/svg+xml")


@app.after_request
def _comprimir(resp):
    """Comprime con gzip las respuestas de texto: las páginas y los scripts pesan 3-5 veces menos."""
    try:
        if (resp.status_code != 200 or "gzip" not in request.headers.get("Accept-Encoding", "")
                or "Content-Encoding" in resp.headers or (resp.mimetype or "") not in _TIPOS_COMPRIMIBLES):
            return resp
        resp.direct_passthrough = False
        datos = resp.get_data()
        if len(datos) < 600:
            return resp
        resp.set_data(gzip.compress(datos, 5))
        resp.headers["Content-Encoding"] = "gzip"
        resp.headers.add("Vary", "Accept-Encoding")
    except Exception:
        pass
    return resp


_POOL = ThreadPoolExecutor(max_workers=8)


def en_paralelo(*funciones):
    """Lanza varias consultas independientes a la vez y devuelve sus resultados en orden."""
    futuros = [_POOL.submit(f) for f in funciones]
    return [f.result() for f in futuros]


@app.template_filter("yt_id")
def yt_id(url):
    m = re.search(r"(?:v=|youtu\.be/|embed/)([A-Za-z0-9_-]{11})", url or "")
    return m.group(1) if m else None


@app.template_filter("yt_embed")
def yt_embed(url, inicio=None, fin=None):
    """Convierte un enlace de YouTube en la URL para incrustarlo, con inicio/fin en segundos."""
    if not url:
        return None
    m = re.search(r"(?:v=|youtu\.be/|embed/)([A-Za-z0-9_-]{11})", url)
    if not m:
        return None
    # Reproducción automática (sin sonido, así lo permiten los navegadores) y en bucle del tramo.
    q = ["rel=0", "modestbranding=1", "autoplay=1", "mute=1", "playsinline=1",
         "controls=0", "disablekb=1", "iv_load_policy=3", "fs=0", "enablejsapi=1", "cc_load_policy=0"]
    if inicio is not None:
        q.append("start=%d" % int(inicio))
    # Sin «loop», «playlist» ni «end»: con lista de reproducción el móvil muestra los botones de anterior/siguiente/pausa
    # encima del vídeo. El bucle del tramo lo hace static/yt.js con la API.
    return "https://www.youtube-nocookie.com/embed/%s?%s" % (m.group(1), "&".join(q))
app.secret_key = os.environ["FLASK_SECRET_KEY"]
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024   # fotos y vídeos cortos de la ejecución

SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_KEY = os.environ["SUPABASE_PUBLISHABLE_KEY"]

# Pregunta 8 del cuestionario: objetivo que elige el usuario (no puntúa).
OBJETIVOS = [
    "Mantenimiento de movilidad",
    "Rendimiento",
]

# Niveles según la puntuación total (7 preguntas de 1 a 3 puntos = 7-21).
# Los planes de la base de datos deben usar estos nombres en la columna "nivel".
NIVEL_ALTO_MIN = 17   # alto: 17-21
NIVEL_MEDIO_MIN = 12  # medio: 12-16, bajo: 7-11


# ---------------------------------------------------------------- Supabase
def anon_client():
    return create_client(SUPABASE_URL, SUPABASE_KEY)


def guardar_sesion(auth_session, user):
    session["access_token"] = auth_session.access_token
    session["refresh_token"] = auth_session.refresh_token
    session["expires_at"] = auth_session.expires_at
    session["user_id"] = str(user.id)
    session["nombre"] = (user.user_metadata or {}).get("nombre_usuario", user.email)


_CLIENTES = {}


def db():
    """Cliente de Supabase que actúa como el usuario conectado (así se aplica RLS)."""
    if time.time() > (session.get("expires_at") or 0) - 60:
        nueva = anon_client().auth.refresh_session(session["refresh_token"])
        guardar_sesion(nueva.session, nueva.user)
    token = session["access_token"]
    client = _CLIENTES.get(token)
    if client is None:                      # crear el cliente cuesta; se reutiliza mientras el token sea el mismo
        if len(_CLIENTES) > 64:
            _CLIENTES.clear()
        client = create_client(SUPABASE_URL, SUPABASE_KEY)
        client.postgrest.auth(token)
        _CLIENTES[token] = client
    return client


def login_required(vista):
    @wraps(vista)
    def envoltorio(*args, **kwargs):
        if "access_token" not in session:
            return redirect(url_for("login"))
        try:
            return vista(*args, **kwargs)
        except Exception as e:  # sesión caducada y no renovable
            if "JWT" in str(e) or "refresh" in str(e).lower():
                session.clear()
                flash("Tu sesión ha caducado. Vuelve a entrar.")
                return redirect(url_for("login"))
            raise
    return envoltorio


def primero(valor):
    """PostgREST devuelve un objeto o una lista según la relación; unifícalo."""
    if isinstance(valor, list):
        return valor[0] if valor else None
    return valor


# ---------------------------------------------------------------- Plan y calendario
DIAS_CORTOS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"]
DIAS_LARGOS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]
MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]
DIAS_ENTRENO = (0, 2, 4)  # lunes, miércoles y viernes
# Iconos: emoticonos a color (Twemoji, CC-BY 4.0, en static/emoji) y unos pocos iconos de línea (sprite) para flechas y cerrar.
EMOJI_ICONOS = {
    "cara1": "1f604", "cara2": "1f642", "cara3": "1f610", "cara4": "1f613", "cara5": "1f975",
    "pierna": "1f9b5", "espalda": "1f9d8", "hombro": "1f4aa", "cuerpo": "1f938",
    "brote": "1f331", "hoja": "1f33f", "arbol": "1f333",
    "camara": "1f4f7", "foco": "1f4f8", "video": "1f3a5", "regla": "1f4cf",
    "ok": "2705", "alerta": "26a0", "idea": "1f4a1", "nube": "1f4be", "volumen": "1f50a", "mudo": "1f507",
    "repetir": "1f504", "voltear": "1f504", "repetirtest": "1f501", "calendario": "1f4c5", "candado": "1f512",
    "nota": "1f4dd", "reloj": "23f1", "zapatilla": "1f45f", "imagen": "1f5bc", "lupa": "1f50e", "ojo": "1f440",
    "grabar": "1f534", "play": "25b6", "pausa": "23f8",
}


@app.template_global()
def emoji_mapa():
    pre, suf = url_for("static", filename="emoji/XX_ID_XX.svg").split("XX_ID_XX")
    return {"mapa": EMOJI_ICONOS, "pre": pre, "suf": suf}


@app.template_global()
def ico(nombre, clase=""):
    """Icono: emoticono a color (static/emoji) o, para flechas/cerrar/check, icono de línea del sprite."""
    from markupsafe import Markup, escape
    if nombre in EMOJI_ICONOS:
        return Markup('<img class="ico emo %s" src="%s" alt="" aria-hidden="true" draggable="false">' % (
            escape(clase), url_for("static", filename="emoji/%s.svg" % EMOJI_ICONOS[nombre])))
    return Markup('<svg class="ico %s" aria-hidden="true"><use href="#i-%s"/></svg>' % (escape(clase), escape(nombre)))


# Zona del cuerpo -> nombre de icono (ver templates/_sprite.html)
EMOJIS_ZONA = [("cadera", "pierna"), ("pierna", "pierna"), ("espalda", "espalda"), ("hombro", "hombro"),
               ("integra", "cuerpo"), ("cuerpo", "cuerpo")]
CARAS = {1: ("cara1", "Muy fácil"), 2: ("cara2", "Fácil"), 3: ("cara3", "Normal"),
         4: ("cara4", "Difícil"), 5: ("cara5", "Muy difícil")}


def hoy():
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo("Europe/Madrid")).date()
    except Exception:
        return (datetime.utcnow() + timedelta(hours=1)).date()


def parse_fecha(valor):
    """Fecha (date) a partir de un timestamp ISO de Supabase, en hora de Madrid."""
    if not valor:
        return None
    try:
        dt = datetime.fromisoformat(str(valor).replace("Z", "+00:00"))
    except ValueError:
        return date.fromisoformat(str(valor)[:10])
    try:
        from zoneinfo import ZoneInfo
        return dt.astimezone(ZoneInfo("Europe/Madrid")).date()
    except Exception:
        return dt.date()


def dias_entreno(desde, n):
    """Las n primeras fechas de lunes/miércoles/viernes a partir de 'desde' (incluida)."""
    fechas, d = [], desde
    while len(fechas) < n:
        if d.weekday() in DIAS_ENTRENO:
            fechas.append(d)
        d += timedelta(days=1)
    return fechas


def lunes_de(d):
    return d - timedelta(days=d.weekday())


def fechas_por_defecto(semanas, f_eval):
    """Reparte las sesiones de cada semana del plan dentro de su semana natural (lunes a domingo).
    La semana 1 es la de la evaluación (o la siguiente si ya es sábado o domingo).
    Se prefieren lunes, miércoles y viernes; en la semana 1 solo valen los días desde la evaluación."""
    ancla = lunes_de(f_eval) + (timedelta(days=7) if f_eval.weekday() > 4 else timedelta())
    res = {}
    for w in sorted(set(semanas)):
        ini = ancla + timedelta(days=7 * (w - 1))
        n = semanas.count(w)
        libres = [ini + timedelta(days=i) for i in range(7) if ini + timedelta(days=i) >= f_eval]
        pref = [d for d in libres if d.weekday() in DIAS_ENTRENO]
        elegidos = pref[:n]
        for d in libres:
            if len(elegidos) >= n:
                break
            if d not in elegidos:
                elegidos.append(d)
        res[w] = (sorted(elegidos), ini, ini + timedelta(days=6))
    return res


def datos_sesion(nombre):
    """'Semana 2 · Sesión 3: Integración' -> (2, 3, 'Integración')."""
    m = re.match(r"Semana (\d+) · Sesión (\d+): (.+)", nombre or "")
    return (int(m.group(1)), int(m.group(2)), m.group(3)) if m else (1, 1, nombre or "")


def emoji_zona(zona):
    z = zona.lower()
    return next((e for k, e in EMOJIS_ZONA if k in z), "cuerpo")


def zona_corta(zona):
    return zona.replace("Integración de movimientos", "Integración").replace("Cadera y miembro inferior", "Cadera y piernas")


def ultima_evaluacion(c):
    return primero(
        c.table("evaluaciones").select("*, planes(*)")
        .eq("usuario_id", session["user_id"])
        .order("fecha_evaluacion", desc=True).limit(1).execute().data)


def estado_plan(c):
    """Todo lo que necesitan Plan, Perfil y Progreso sobre el plan actual del usuario."""
    ev = ultima_evaluacion(c)
    res = {"evaluacion": ev, "plan": None, "sesiones": [], "siguiente": None,
           "hechas": 0, "total": 0, "completado": False, "hoy": hoy()}
    if not ev or not ev.get("plan_id"):
        return res
    plan = primero(ev["planes"])
    uid = session["user_id"]
    sesiones, regs, planif = en_paralelo(
        lambda: c.table("sesiones").select("*").eq("plan_id", ev["plan_id"]).order("id").execute().data,
        lambda: (c.table("registros_sesion").select("sesion_id, dificultad_percibida, fecha_sesion")
                 .eq("usuario_id", uid).gte("fecha_sesion", ev["fecha_evaluacion"])
                 .order("fecha_sesion").execute().data),
        lambda: c.table("planificacion").select("sesion_id, fecha").eq("evaluacion_id", ev["id"]).execute().data)
    f_eval = parse_fecha(ev["fecha_evaluacion"]) or res["hoy"]
    por_sesion = {}
    for r in regs:
        por_sesion[r["sesion_id"]] = r  # el último registro manda
    meta = [datos_sesion(x["nombre"]) for x in sesiones]
    por_semana = fechas_por_defecto([m[0] for m in meta], f_eval)
    cursor = {}
    defecto = []
    for m in meta:
        k = cursor.get(m[0], 0)
        cursor[m[0]] = k + 1
        defecto.append(por_semana[m[0]][0][k])
    elegidas = {x["sesion_id"]: date.fromisoformat(str(x["fecha"])[:10]) for x in planif}
    hoy_ = res["hoy"]
    lista = []
    for s, f0 in zip(sesiones, defecto):
        sem, num, zona = datos_sesion(s["nombre"])
        r = por_sesion.get(s["id"])
        # Hecha: el día en que se hizo. Pendiente: el día elegido en el calendario o, si no, lun-mié-vie.
        f = (parse_fecha(r["fecha_sesion"]) if r else None) or elegidas.get(s["id"]) or f0
        lista.append({
            "sem_ini": por_semana[sem][1], "sem_fin": por_semana[sem][2],
            "id": s["id"], "semana": sem, "num": num, "zona": zona, "zona_corta": zona_corta(zona),
            "emoji": emoji_zona(zona), "duracion": s.get("duracion") or 0, "fecha": f,
            "dia_corto": DIAS_CORTOS[f.weekday()], "dia_largo": DIAS_LARGOS[f.weekday()],
            "dia_num": f.day, "mes": MESES[f.month - 1], "es_hoy": f == hoy_,
            "estado": "hecha" if r else "toca",
            "dificultad": r["dificultad_percibida"] if r else None,
            "dificultad_emoji": CARAS.get(r["dificultad_percibida"], ("", ""))[0] if r else "",
        })
    pendientes = [s for s in lista if s["estado"] != "hecha"]
    for k, s in enumerate(pendientes):
        if k > 0:
            s["estado"] = "bloqueada"  # hay que completar antes la anterior
        elif s["fecha"] < hoy_:
            s["estado"] = "atrasada"
    if pendientes:
        sig = pendientes[0]
        sig["cuando"] = "hoy" if sig["fecha"] == hoy_ else ("atrasada" if sig["fecha"] < hoy_ else "proxima")
        res["siguiente"] = sig
    res.update(plan=plan, sesiones=lista, defecto=defecto, hechas=len(lista) - len(pendientes),
               total=len(lista), completado=bool(lista) and not pendientes)
    return res


DESCANSO_MIN = 2   # días de diferencia mínimos entre dos sesiones: al menos un día de descanso entre ellas


def juntas(fechas):
    """Parejas de sesiones consecutivas del plan (en orden) separadas por menos de DESCANSO_MIN días.
    'fechas' es una lista [(id, fecha)] en el orden del plan."""
    return [(a[0], b[0]) for a, b in zip(fechas, fechas[1:]) if (b[1] - a[1]).days < DESCANSO_MIN]


def _empujar(misma, ids, k, destino, fin, paso):
    """Coloca la sesión k en 'destino' y empuja las siguientes pendientes de su semana 'paso' días hacia delante si hace falta."""
    cambios = {misma[k]["id"]: destino}
    ultima = destino
    for x in misma[k + 1:]:
        if x["estado"] == "hecha":
            continue
        if (x["fecha"] - ultima).days < paso:
            ultima = ultima + timedelta(days=paso)
            if ultima > fin:
                return None
            cambios[x["id"]] = ultima
        else:
            ultima = x["fecha"]
    return cambios


def calcular_movimiento(sesiones, sesion_id, destino, hoy_):
    """Mueve una sesión pendiente a 'destino', siempre dentro de su semana (lunes a domingo) y sin romper
    el orden. Reglas: nunca en un día pasado, después de la sesión anterior y con al menos un día de descanso
    entre sesiones (no dos días seguidos). Las siguientes de la semana se empujan si hace falta.
    Devuelve (cambios {sesion_id: fecha}, error)."""
    ids = [x["id"] for x in sesiones]
    if sesion_id not in ids:
        return None, "Esa sesión no es de tu plan."
    k_global = ids.index(sesion_id)
    me = sesiones[k_global]
    if me["estado"] == "hecha":
        return None, "Esa sesión ya está hecha."
    if not (me["sem_ini"] <= destino <= me["sem_fin"]):
        return None, "Cada sesión solo se puede mover dentro de su semana."
    if destino < hoy_:
        return None, "No puedes colocar una sesión en un día que ya pasó."
    misma = [x for x in sesiones if x["semana"] == me["semana"]]
    k = [x["id"] for x in misma].index(sesion_id)
    previas = [x["fecha"] for x in misma[:k]]
    if previas and destino <= max(previas):
        return None, "Debe ir después de la sesión anterior de esa semana."
    antes = juntas([(x["id"], x["fecha"]) for x in sesiones])
    nuevas = None
    for paso in (DESCANSO_MIN, 1):          # primero con descanso; si la semana no da más de sí, lo mínimo posible
        cambios = _empujar(misma, ids, k, destino, me["sem_fin"], paso)
        if cambios is None:
            continue
        despues = juntas([(x["id"], cambios.get(x["id"], x["fecha"])) for x in sesiones])
        creadas = [p for p in despues if p not in antes]      # parejas seguidas que antes no existían
        if not creadas:
            return cambios, None
        if nuevas is None:
            nuevas = creadas
    if nuevas:
        nom = {x["id"]: "S%d·%d" % (x["semana"], x["num"]) for x in sesiones}
        return None, "Ese día deja %s y %s en días seguidos. Deja al menos un día de descanso entre sesiones." % (nom[nuevas[0][0]], nom[nuevas[0][1]])
    return None, "No caben las demás sesiones de la semana después de ese día."


def reorganizar_con_descanso(sesiones, hoy_):
    """Recoloca todas las sesiones pendientes: lunes-miércoles-viernes si se puede, con al menos un día de descanso
    entre sesiones y dentro de su semana. Si una semana no da más de sí (por ejemplo, la primera empezada a mitad),
    se deja el mayor descanso posible. Devuelve {sesion_id: fecha}."""
    res = {}
    previa = None   # fecha de la sesión anterior en el plan
    por_semana = {}
    for x in sesiones:
        por_semana.setdefault(x["semana"], []).append(x)
    for sem in sorted(por_semana):
        grupo = por_semana[sem]
        for i, x in enumerate(grupo):
            if x["estado"] == "hecha":
                previa = x["fecha"]
                continue
            restantes = sum(1 for y in grupo[i + 1:] if y["estado"] != "hecha")
            for paso in (DESCANSO_MIN, 1):
                desde = max(x["sem_ini"], hoy_, (previa + timedelta(days=paso)) if previa else x["sem_ini"])
                hasta = x["sem_fin"] - timedelta(days=paso * restantes)
                dias = [desde + timedelta(days=n) for n in range((hasta - desde).days + 1)]
                if dias:
                    break
            if not dias:
                dias = [min(max(desde, x["sem_ini"]), x["sem_fin"])]
            elegido = next((d for d in dias if d.weekday() in DIAS_ENTRENO), dias[0])
            res[x["id"]] = elegido
            previa = elegido
    return res


def tarea_dosis(t):
    """Interpreta una tarea para el cronómetro o el contador: series, tiempos y ritmo."""
    desc = t.get("descripcion") or ""
    m = re.match(r"(\d+) (?:series?|rondas) de (\d+)", desc)
    series = int(m.group(1)) if m else 1
    lado = "por lado" in (t.get("nombre") or "")
    tiempo, reps = t.get("tiempos"), t.get("repeticiones")
    if tiempo:
        modo = "pnf" if desc.startswith(("2 rondas", "1 ronda", "3 rondas", "4 rondas")) or " rondas de " in desc else "tiempo"
        return {"modo": modo, "series": series, "valor": tiempo["tiempo_segundos"], "lado": lado}
    if reps:
        ritmo = {"lenta": 4, "moderada": 3, "rápida": 2, "mantenida": 7}.get((reps.get("velocidad") or "").lower(), 3)
        return {"modo": "reps", "series": series, "valor": reps["numero_repeticiones"], "lado": lado,
                "ritmo": ritmo, "velocidad": reps.get("velocidad") or ""}
    return {"modo": "libre", "series": 1, "valor": 0, "lado": False}


@app.route("/salud")
def salud():
    """Respuesta mínima, sin base de datos: sirve para que un servicio de pings mantenga la app despierta."""
    return "ok", 200, {"Cache-Control": "no-store"}


# ---------------------------------------------------------------- Cuentas
# Correo de confirmación. Si están puestas SUPABASE_SERVICE_KEY y BREVO_API_KEY (+ MAIL_FROM), lo manda la propia app
# (con su remitente y su diseño) y el enlace lleva directo a /confirmar, que abre la sesión y entra en la app.
# Si falta alguna, se usa el correo de confirmación de Supabase como hasta ahora.
APP_URL = (os.environ.get("APP_URL") or "https://flexi-jbyr.onrender.com").rstrip("/")


def correo_propio_activo():
    return all(os.environ.get(k) for k in ("SUPABASE_SERVICE_KEY", "BREVO_API_KEY", "MAIL_FROM"))


def enviar_correo(destino, asunto, html, texto):
    """Envía un correo por la API HTTPS de Brevo (los puertos SMTP suelen estar cerrados en el alojamiento gratuito)."""
    import httpx
    remite = os.environ["MAIL_FROM"].strip()
    r = httpx.post("https://api.brevo.com/v3/smtp/email", timeout=20,
                   headers={"api-key": os.environ["BREVO_API_KEY"], "accept": "application/json"},
                   json={"sender": {"name": "FLEXI", "email": remite}, "to": [{"email": destino}],
                         "subject": asunto, "htmlContent": html, "textContent": texto})
    if r.status_code >= 300:
        raise RuntimeError("Brevo %s: %s" % (r.status_code, r.text[:200]))


def correo_confirmacion(nombre, enlace):
    from markupsafe import escape
    n = escape(nombre)
    html = (
        '<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#0d2f3b">'
        '<h1 style="color:#0e7c86;margin:0 0 12px">FLEXI</h1>'
        '<p style="font-size:16px">Hola %s, ya casi estás dentro.</p>'
        '<p style="font-size:16px">Confirma tu correo para empezar con tu test de flexibilidad:</p>'
        '<p style="margin:24px 0"><a href="%s" style="background:#0e7c86;color:#fff;text-decoration:none;font-weight:bold;'
        'padding:14px 22px;border-radius:12px;display:inline-block">Confirmar y entrar</a></p>'
        '<p style="font-size:13px;color:#5b7480">Si el botón no funciona, copia este enlace en el navegador:<br>%s</p>'
        '<p style="font-size:13px;color:#5b7480">Si no has creado tú esta cuenta, ignora este correo.</p></div>'
    ) % (n, enlace, escape(enlace))
    texto = "Hola %s, confirma tu correo y entra en FLEXI: %s\n\nSi no has creado tú esta cuenta, ignora este correo." % (nombre, enlace)
    return html, texto


def registrar_con_correo_propio(nombre, correo, clave):
    """Crea la cuenta sin confirmar y manda el correo desde la app. Devuelve True si se ha enviado."""
    admin = create_client(SUPABASE_URL, os.environ["SUPABASE_SERVICE_KEY"])
    res = admin.auth.admin.generate_link({
        "type": "signup", "email": correo, "password": clave,
        "options": {"data": {"nombre_usuario": nombre}, "redirect_to": APP_URL},
    })
    th = res.properties.hashed_token
    enlace = "%s/confirmar?token_hash=%s&type=signup" % (APP_URL, th)
    html, texto = correo_confirmacion(nombre, enlace)
    enviar_correo(correo, "Confirma tu correo en FLEXI", html, texto)
    return True


@app.route("/confirmar")
def confirmar():
    """Destino del enlace del correo: confirma la cuenta, abre la sesión y entra directamente en la app."""
    th = request.args.get("token_hash", "")
    tipo = request.args.get("type", "signup")
    if not th or tipo not in ("signup", "email", "magiclink"):
        flash("El enlace no es válido. Pide uno nuevo creando la cuenta otra vez o entra con tu correo.")
        return redirect(url_for("login"))
    try:
        res = anon_client().auth.verify_otp({"token_hash": th, "type": tipo})
        guardar_sesion(res.session, res.user)
    except Exception:
        app.logger.exception("Fallo al confirmar el correo")
        flash("El enlace ha caducado o ya se usó. Si ya confirmaste tu correo, entra con tu contraseña.")
        return redirect(url_for("login"))
    flash("¡Correo confirmado! Bienvenido a FLEXI.")
    return redirect(url_for("inicio"))


@app.route("/registro", methods=["GET", "POST"])
def registro():
    if request.method == "POST":
        nombre = request.form["nombre_usuario"].strip()
        correo = request.form["correo"].strip()
        clave = request.form["clave"]
        if not nombre or len(clave) < 8:
            flash("Pon un nombre de usuario y una contraseña de al menos 8 caracteres.")
            return render_template("registro.html")
        if correo_propio_activo():
            try:
                registrar_con_correo_propio(nombre, correo, clave)
            except Exception:
                app.logger.exception("Fallo al registrar usuario (correo propio)")
                flash("No se pudo crear la cuenta. Puede que el correo o el nombre de usuario ya existan.")
                return render_template("registro.html")
            flash("Cuenta creada. Te hemos enviado un correo: pulsa «Confirmar y entrar» y entrarás directamente en la app.")
            return redirect(url_for("login"))
        try:
            res = anon_client().auth.sign_up({
                "email": correo,
                "password": clave,
                "options": {"data": {"nombre_usuario": nombre}, "email_redirect_to": APP_URL},
            })
        except Exception:
            app.logger.exception("Fallo al registrar usuario")
            flash("No se pudo crear la cuenta. Puede que el correo o el nombre de usuario ya existan.")
            return render_template("registro.html")
        if res.session is None:  # Supabase pide confirmar el correo
            flash("Cuenta creada. Revisa tu correo para confirmarla y después entra.")
            return redirect(url_for("login"))
        guardar_sesion(res.session, res.user)
        return redirect(url_for("inicio"))
    return render_template("registro.html")


@app.route("/entrar", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        try:
            res = anon_client().auth.sign_in_with_password({
                "email": request.form["correo"].strip(),
                "password": request.form["clave"],
            })
        except Exception:
            app.logger.exception("Fallo al iniciar sesión")
            flash("Todavía no has confirmado tu correo: abre el correo que te enviamos y pulsa el botón." if "not confirmed" in str(sys.exc_info()[1]).lower() else "Correo o contraseña incorrectos.")
            return render_template("login.html")
        guardar_sesion(res.session, res.user)
        return redirect(url_for("inicio"))
    return render_template("login.html")


@app.route("/salir")
def salir():
    session.clear()
    return redirect(url_for("login"))


# ---------------------------------------------------------------- Inicio, perfil y progreso
@app.route("/")
@login_required
def inicio():
    e = estado_plan(db())
    if not e["evaluacion"]:
        return redirect(url_for("test"))  # primera vez: presentación del test
    if e["completado"]:
        flash("¡Has completado tu plan! Repite el test para recibir el siguiente.")
        return redirect(url_for("test"))
    # Mini calendario de la semana de la próxima sesión, para la caja azul del plan.
    semana_mini = []
    if e["siguiente"]:
        lunes_ = e["siguiente"]["fecha"] - timedelta(days=e["siguiente"]["fecha"].weekday())
        for i in range(7):
            f = lunes_ + timedelta(days=i)
            semana_mini.append({"letra": "LMXJVSD"[i], "num": f.day, "hoy": f == e["hoy"],
                                "sesion": next((x for x in e["sesiones"] if x["fecha"] == f), None)})
    return render_template("plan.html", semana_mini=semana_mini, **e)


@app.route("/calendario")
@login_required
def calendario():
    e = estado_plan(db())
    if not e["evaluacion"] or not e["sesiones"]:
        return redirect(url_for("inicio"))
    ses = e["sesiones"]
    inicios = {x["sem_ini"]: x["semana"] for x in ses}
    desde = min(list(inicios) + [lunes_de(x["fecha"]) for x in ses])
    hasta = max(list(inicios) + [lunes_de(x["fecha"]) for x in ses])
    semanas = []
    d = desde
    while d <= hasta:
        dias = []
        for i in range(7):
            f = d + timedelta(days=i)
            dias.append({"fecha": f, "iso": f.isoformat(), "num": f.day,
                         "mes": MESES[f.month - 1] if (f.day == 1 or (d == desde and i == 0)) else "",
                         "hoy": f == e["hoy"], "pasado": f < e["hoy"],
                         "sesion": next((x for x in ses if x["fecha"] == f), None)})
        semanas.append({"num": inicios.get(d), "dias": dias})
        d += timedelta(days=7)
    datos = [{"id": x["id"], "fecha": x["fecha"].isoformat(), "estado": x["estado"], "num": x["num"], "semana": x["semana"],
              "ini": x["sem_ini"].isoformat(), "fin": x["sem_fin"].isoformat(),
              "zona": x["zona_corta"], "emoji": x["emoji"]} for x in ses]
    return render_template("calendario.html", semanas=semanas, datos=datos, hoy=e["hoy"].isoformat(),
                           dias_cab=["L", "M", "X", "J", "V", "S", "D"], plan=e["plan"])


@app.route("/calendario/mover", methods=["POST"])
@login_required
def calendario_mover():
    c = db()
    e = estado_plan(c)
    try:
        sesion_id = int(request.form["sesion_id"])
        destino = date.fromisoformat(request.form["fecha"])
    except (KeyError, ValueError):
        return jsonify(ok=False, error="Datos no válidos."), 400
    cambios, error = calcular_movimiento(e["sesiones"], sesion_id, destino, e["hoy"])
    if error:
        return jsonify(ok=False, error=error), 400
    filas = [{"evaluacion_id": e["evaluacion"]["id"], "sesion_id": sid, "usuario_id": session["user_id"],
              "fecha": f.isoformat()} for sid, f in cambios.items()]
    c.table("planificacion").upsert(filas, on_conflict="evaluacion_id,sesion_id").execute()
    return jsonify(ok=True, movidas=len(filas), cambios={str(sid): f.isoformat() for sid, f in cambios.items()})


@app.route("/calendario/restablecer", methods=["POST"])
@login_required
def calendario_restablecer():
    c = db()
    e = estado_plan(c)
    if e["evaluacion"]:
        pendientes = [x["id"] for x in e["sesiones"] if x["estado"] != "hecha"]
        if pendientes:
            (c.table("planificacion").delete().eq("evaluacion_id", e["evaluacion"]["id"])
             .in_("sesion_id", pendientes).execute())
    flash("Calendario restablecido: lunes, miércoles y viernes.")
    return redirect(url_for("calendario"))


@app.route("/calendario/reorganizar", methods=["POST"])
@login_required
def calendario_reorganizar():
    c = db()
    e = estado_plan(c)
    if e["evaluacion"] and e["sesiones"]:
        nuevas = reorganizar_con_descanso(e["sesiones"], e["hoy"])
        filas = [{"evaluacion_id": e["evaluacion"]["id"], "sesion_id": sid, "usuario_id": session["user_id"],
                  "fecha": f.isoformat()} for sid, f in nuevas.items()]
        if filas:
            c.table("planificacion").upsert(filas, on_conflict="evaluacion_id,sesion_id").execute()
        flash("Sesiones reorganizadas con días de descanso entre ellas.")
    return redirect(url_for("calendario"))


@app.route("/perfil")
@login_required
def perfil():
    c = db()
    e = estado_plan(c)
    cuenta = primero(c.table("usuarios").select("*").eq("id", session["user_id"]).execute().data) or {}
    return render_template("perfil.html", correo=cuenta.get("correo"), **e)


# ---------- Ejecuciones: fotos y vídeos de la técnica, en un almacén privado de Supabase ----------
BUCKET = "ejecuciones"
MIMES_OK = {"image/jpeg": "jpg", "video/webm": "webm", "video/mp4": "mp4", "video/quicktime": "mov"}


def _storage(metodo, ruta, **kw):
    """Llamada a Supabase Storage actuando como el usuario conectado (así se aplican sus políticas)."""
    import httpx
    cab = {"Authorization": "Bearer " + session["access_token"], "apikey": SUPABASE_KEY}
    cab.update(kw.pop("headers", {}))
    return httpx.request(metodo, f"{SUPABASE_URL}/storage/v1/{ruta}", headers=cab, timeout=60, **kw)


def _subir(archivo, carpeta_ext=None):
    """Sube un archivo al almacén privado; devuelve su ruta o None."""
    if not archivo or not archivo.filename:
        return None
    mime = (archivo.mimetype or "").split(";")[0]
    if mime not in MIMES_OK:
        raise ValueError("Tipo de archivo no permitido.")
    datos = archivo.read()
    ruta = f"{session['user_id']}/{int(time.time() * 1000)}-{os.urandom(3).hex()}.{MIMES_OK[mime]}"
    r = _storage("POST", f"object/{BUCKET}/{ruta}", content=datos, headers={"Content-Type": mime})
    if r.status_code >= 300:
        raise RuntimeError("No se pudo subir el archivo (%s)." % r.status_code)
    return ruta


def _firmar(ruta, segundos=3600):
    if not ruta:
        return None
    try:
        r = _storage("POST", f"object/sign/{BUCKET}/{ruta}", json={"expiresIn": segundos})
        if r.status_code < 300:
            return f"{SUPABASE_URL}/storage/v1{r.json()['signedURL']}"
    except Exception:
        pass
    return None


def _firmar_varias(rutas, segundos=3600):
    """Firma muchas rutas con una sola llamada a Supabase. Devuelve {ruta: url}."""
    rutas = [r for r in dict.fromkeys(rutas) if r]
    if not rutas:
        return {}
    try:
        r = _storage("POST", f"object/sign/{BUCKET}", json={"expiresIn": segundos, "paths": rutas})
        if r.status_code < 300:
            return {x["path"]: f"{SUPABASE_URL}/storage/v1{x['signedURL']}" for x in r.json() if x.get("signedURL")}
    except Exception:
        pass
    return {x: _firmar(x) for x in rutas}


@app.route("/ejecucion/guardar", methods=["POST"])
@login_required
def guardar_ejecucion():
    import json as _json
    tipo = request.form.get("tipo")
    if tipo not in ("foto", "video"):
        return {"ok": False, "error": "Tipo no válido."}, 400
    try:
        pr = (request.form.get("puntuacion") or "").strip()
        punt = max(0, min(100, int(float(pr)))) if pr else None
        feedback = _json.loads(request.form.get("feedback") or "{}")
        metricas = _json.loads(request.form.get("metricas") or "{}")
        tarea_id = int(request.form["tarea_id"]) if request.form.get("tarea_id", "").isdigit() else None
    except (ValueError, TypeError):
        return {"ok": False, "error": "Datos no válidos."}, 400
    archivo = miniatura = None
    try:
        archivo = _subir(request.files.get("archivo"))
        miniatura = _subir(request.files.get("miniatura")) if tipo == "video" else None
    except (ValueError, RuntimeError) as e:
        return {"ok": False, "error": str(e)}, 400
    except Exception:
        return {"ok": False, "error": "No se pudo guardar el archivo."}, 502
    fila = {"tarea_id": tarea_id, "ejercicio": (request.form.get("ejercicio") or "Ejercicio")[:200], "tipo": tipo,
            "archivo": archivo, "miniatura": miniatura, "puntuacion": punt, "feedback": feedback, "metricas": metricas}
    nueva = db().table("ejecuciones").insert(fila).execute().data
    return {"ok": True, "id": nueva[0]["id"] if nueva else None}


def _fecha_corta(v):
    try:
        f = parse_fecha(v)
        return "%d %s %d" % (f.day, MESES[f.month - 1], f.year)
    except Exception:
        return ""


@app.route("/galeria")
@login_required
def galeria():
    """Fotos y vídeos del usuario en un solo sitio: técnica por ejercicio y fotos de los tests por pregunta,
    ordenados del más antiguo al más reciente para ver el progreso de un vistazo."""
    c = db()
    filas, meds, preg_l = en_paralelo(
        lambda: c.table("ejecuciones").select("*").order("fecha").limit(300).execute().data,
        lambda: c.table("mediciones_test").select("*").not_.is_("evaluacion_id", "null").order("fecha").execute().data,
        lambda: c.table("preguntas").select("id, cuerpo").execute().data)
    urls = _firmar_varias([f["archivo"] for f in filas] + [f["miniatura"] for f in filas] + [m["archivo"] for m in meds])
    ejs = {}
    for f in filas:
        f["url"] = urls.get(f["archivo"])
        f["url_mini"] = urls.get(f["miniatura"]) if f["tipo"] == "video" else f["url"]
        f["fecha_txt"] = _fecha_corta(f["fecha"])
        f["corta"] = f["fecha_txt"].rsplit(" ", 1)[0]
        ejs.setdefault(f["ejercicio"], []).append(f)
    tecnica = []
    for nombre, fs in ejs.items():
        pts = [x["puntuacion"] for x in fs if x["puntuacion"] is not None]
        tecnica.append({"nombre": nombre, "ejs": fs, "n": len(fs), "ultima": pts[-1] if pts else None,
                        "cambio": (pts[-1] - pts[0]) if len(pts) > 1 else None, "reciente": fs[-1]["fecha"]})
    tecnica.sort(key=lambda g: g["reciente"], reverse=True)
    preg = {p["id"]: p["cuerpo"] for p in preg_l}
    grupos = {}
    for f in meds:
        f["url"] = urls.get(f["archivo"])
        f["fecha_txt"] = _fecha_corta(f["fecha"])
        grupos.setdefault(f["pregunta_id"], []).append(f)
    tests = [{"pregunta": preg.get(pid, "Pregunta %s" % pid), "fotos": fs} for pid, fs in sorted(grupos.items())]
    return render_template("galeria.html", tecnica=tecnica, tests=tests,
                           total=len(filas), total_tests=len(meds), tab=request.args.get("t", "tecnica"))


@app.route("/ejecuciones")
@login_required
def ejecuciones():
    return redirect(url_for("galeria"))


@app.route("/ejecucion/<int:eid>/pose")
@login_required
def pose_ejecucion(eid):
    fila = primero(db().table("ejecuciones").select("metricas").eq("id", eid).execute().data)
    m = (fila or {}).get("metricas") or {}
    return {"pose": m.get("pose"), "marcas": m.get("marcas") or []}


@app.route("/ejecucion/<int:eid>/borrar", methods=["POST"])
@login_required
def borrar_ejecucion(eid):
    fila = primero(db().table("ejecuciones").select("archivo, miniatura").eq("id", eid).execute().data)
    if fila:
        rutas = [x for x in (fila["archivo"], fila["miniatura"]) if x]
        if rutas:
            try:
                _storage("DELETE", f"object/{BUCKET}", json={"prefixes": rutas})
            except Exception:
                pass
        db().table("ejecuciones").delete().eq("id", eid).execute()
        flash("Ejecución borrada.")
    return redirect(url_for("galeria"))


@app.route("/fotos-test")
@login_required
def fotos_test():
    return redirect(url_for("galeria", t="tests"))


@app.route("/fotos-test/<int:mid>/borrar", methods=["POST"])
@login_required
def borrar_foto_test(mid):
    fila = primero(db().table("mediciones_test").select("archivo").eq("id", mid).execute().data)
    if fila:
        if fila["archivo"]:
            try:
                _storage("DELETE", f"object/{BUCKET}", json={"prefixes": [fila["archivo"]]})
            except Exception:
                pass
        db().table("mediciones_test").delete().eq("id", mid).execute()
        flash("Foto borrada.")
    return redirect(url_for("galeria", t="tests"))


@app.route("/progreso")
@login_required
def progreso():
    c = db()
    regs = (c.table("registros_sesion").select("sesion_id, dificultad_percibida, fecha_sesion, sesiones(nombre)")
            .eq("usuario_id", session["user_id"]).order("fecha_sesion").execute().data)
    evals = (c.table("evaluaciones").select("fecha_evaluacion, puntuacion_final, nivel, objetivo, planes(nombre)")
             .eq("usuario_id", session["user_id"]).order("fecha_evaluacion").execute().data)
    sesiones = []
    for i, r in enumerate(regs, start=1):
        sem, num, zona = datos_sesion((primero(r["sesiones"]) or {}).get("nombre"))
        f = parse_fecha(r["fecha_sesion"])
        d = r["dificultad_percibida"]
        sesiones.append({"n": i, "zona": zona, "emoji": emoji_zona(zona), "semana": sem, "num": num,
                         "fecha": "%s %d %s" % (DIAS_CORTOS[f.weekday()], f.day, MESES[f.month - 1]) if f else "",
                         "dificultad": d, "cara": CARAS.get(d, ("", ""))[0], "texto": CARAS.get(d, ("", ""))[1]})
    niveles = []
    for ev in evals:
        f = parse_fecha(ev["fecha_evaluacion"])
        niveles.append({"fecha": "%d %s" % (f.day, MESES[f.month - 1]) if f else "",
                        "puntos": ev["puntuacion_final"], "nivel": ev["nivel"], "objetivo": ev["objetivo"],
                        "plan": (primero(ev["planes"]) or {}).get("nombre", "")})
    return render_template("progreso.html", sesiones=sesiones, niveles=niveles, e=estado_plan(c))


# ---------------------------------------------------------------- Test
def nivel_segun(puntos):
    if puntos >= NIVEL_ALTO_MIN:
        return "alto"
    if puntos >= NIVEL_MEDIO_MIN:
        return "medio"
    return "bajo"


# Preguntas que se pueden contestar midiendo con la cámara (id de pregunta -> tipo de medición).
MEDIBLES = {1: "rodillas_talones", 2: "lunge", 3: "sit_reach", 4: "ely", 5: "thomas", 6: "flexion_pie", 7: "manos_espalda"}


_CAT_PREGUNTAS = {"t": 0, "v": None}


def cargar_preguntas():
    """Preguntas del test con sus opciones. Casi nunca cambian: se guardan 10 minutos en memoria para no consultarlas en cada paso."""
    if _CAT_PREGUNTAS["v"] is not None and time.time() - _CAT_PREGUNTAS["t"] < 600:
        return _CAT_PREGUNTAS["v"]
    datos = (db().table("preguntas")
             .select("id, cuerpo, foto, video_url, video_inicio, video_fin, opciones(id, texto, puntuacion)")
             .order("id").execute().data)
    if datos:
        _CAT_PREGUNTAS.update(t=time.time(), v=datos)
    return datos


def estado_test():
    """Respuestas del test en curso, guardadas en la sesión del usuario."""
    return session.setdefault("test", {"respuestas": {}, "objetivo": None})


def paso_pendiente(preguntas, estado):
    """Primer paso sin responder: 1..N = preguntas, N+1 = objetivo, N+2 = terminado."""
    for i, p in enumerate(preguntas, start=1):
        if str(p["id"]) not in estado["respuestas"]:
            return i
    return len(preguntas) + 1 if estado["objetivo"] not in OBJETIVOS else len(preguntas) + 2


@app.route("/test")
@login_required
def test():
    """Pantalla de presentación: avisa de que el test va a empezar."""
    if not cargar_preguntas():
        flash("Todavía no hay preguntas cargadas en la base de datos.")
        return redirect(url_for("inicio"))
    repite = ultima_evaluacion(db()) is not None
    return render_template("test_intro.html", repite=repite, preguntas=len(cargar_preguntas()))


@app.route("/test/empezar", methods=["POST"])
@login_required
def test_empezar():
    """Empieza un test nuevo desde la pregunta 1."""
    if not cargar_preguntas():
        return redirect(url_for("inicio"))
    session["test"] = {"respuestas": {}, "objetivo": None}
    return redirect(url_for("test_paso", n=1))


def altura_usuario():
    try:
        f = primero(db().table("usuarios").select("altura_cm").eq("id", session["user_id"]).execute().data) or {}
        return f.get("altura_cm")
    except Exception:
        return None


@app.route("/perfil/altura", methods=["POST"])
@login_required
def guardar_altura():
    """Guarda la altura (cm) del usuario; la usa la medición con cámara para pasar de píxeles a centímetros."""
    try:
        cm = int(request.form.get("altura", ""))
    except ValueError:
        return {"ok": False}, 400
    if not 100 <= cm <= 230:
        return {"ok": False}, 400
    db().table("usuarios").update({"altura_cm": cm}).eq("id", session["user_id"]).execute()
    return {"ok": True}


@app.route("/test/foto", methods=["POST"])
@login_required
def guardar_foto_test():
    """Guarda (en privado) la foto con la que se midió una pregunta del test."""
    import json as _json
    try:
        pid = int(request.form["pregunta_id"])
        if pid not in MEDIBLES:
            raise ValueError
        puntos = int(request.form["puntos"]) if (request.form.get("puntos") or "").lstrip("-").isdigit() else None
        valor = float(request.form["valor"]) if request.form.get("valor") else None
        datos = _json.loads(request.form.get("datos") or "[]")
    except (ValueError, TypeError, KeyError):
        return {"ok": False, "error": "Datos no válidos."}, 400
    try:
        ruta = _subir(request.files.get("archivo"))
    except (ValueError, RuntimeError) as e:
        return {"ok": False, "error": str(e)}, 400
    except Exception:
        return {"ok": False, "error": "No se pudo guardar la foto."}, 502
    if not ruta:
        return {"ok": False, "error": "Falta la foto."}, 400
    c = db()
    fila = c.table("mediciones_test").insert({
        "pregunta_id": pid, "archivo": ruta, "puntos": puntos, "valor": valor,
        "texto": (request.form.get("texto") or "")[:200], "datos": datos}).execute().data
    nueva = fila[0]["id"] if fila else None
    if nueva:       # se repitió la pregunta: las fotos anteriores sin test asociado ya no sirven
        try:
            viejas = (c.table("mediciones_test").select("id, archivo").eq("pregunta_id", pid)
                      .is_("evaluacion_id", "null").neq("id", nueva).execute().data)
            if viejas:
                c.table("mediciones_test").delete().in_("id", [v["id"] for v in viejas]).execute()
                rutas = [v["archivo"] for v in viejas if v.get("archivo")]
                if rutas:
                    _storage("DELETE", f"object/{BUCKET}", json={"prefixes": rutas})
        except Exception:
            pass
    return {"ok": True, "id": nueva}


@app.route("/test/<int:n>", methods=["GET", "POST"])
@login_required
def test_paso(n):
    preguntas = cargar_preguntas()
    if not preguntas:
        return redirect(url_for("inicio"))
    total = len(preguntas) + 1  # 7 preguntas puntuadas + la del objetivo
    estado = estado_test()

    # No se puede saltar a una pregunta si hay anteriores sin contestar.
    pendiente = paso_pendiente(preguntas, estado)
    if n < 1 or n > total or n > pendiente:
        return redirect(url_for("test_paso", n=min(max(pendiente, 1), total)))

    es_objetivo = n == total
    if es_objetivo:
        titulo = "¿Qué objetivo quieres lograr con FLEXI?"
        foto = None
        video = None
        v_ini = v_fin = None
        medir = None
        opciones = [{"valor": o, "texto": o} for o in OBJETIVOS]
        actual = estado["objetivo"]
    else:
        p = preguntas[n - 1]
        titulo, foto, video = p["cuerpo"], p["foto"], p.get("video_url")
        v_ini, v_fin = p.get("video_inicio"), p.get("video_fin")
        medir = MEDIBLES.get(p["id"])
        opciones = [{"valor": str(o["id"]), "texto": o["texto"], "puntos": o["puntuacion"]}
                    for o in sorted(p["opciones"], key=lambda o: o["id"])]
        actual = estado["respuestas"].get(str(p["id"]))

    if request.method == "POST":
        elegida = request.form.get("opcion")
        if elegida not in [o["valor"] for o in opciones]:
            flash("Elige una respuesta para continuar.")
            return redirect(url_for("test_paso", n=n))
        if es_objetivo:
            estado["objetivo"] = elegida
        else:
            estado["respuestas"][str(p["id"])] = elegida
        session["test"] = estado
        if not es_objetivo:
            return redirect(url_for("test_paso", n=n + 1))
        return finalizar_test(preguntas, estado)

    return render_template("test.html", n=n, total=total, titulo=titulo, foto=foto, video=video, v_ini=v_ini, v_fin=v_fin,
                           opciones=opciones, actual=actual, es_ultima=es_objetivo, medir=medir if not es_objetivo else None, altura=altura_usuario() if medir else None,
                           pregunta_id=None if es_objetivo else p["id"])


def finalizar_test(preguntas, estado):
    puntos, respuestas = 0, []
    for p in preguntas:
        elegida = estado["respuestas"].get(str(p["id"]))
        opciones = {str(o["id"]): o for o in p["opciones"]}
        if elegida not in opciones:
            flash("Falta responder alguna pregunta.")
            return redirect(url_for("test_paso", n=paso_pendiente(preguntas, estado)))
        puntos += opciones[elegida]["puntuacion"]
        respuestas.append({"pregunta_id": p["id"], "opcion_id": int(elegida)})

    nivel = nivel_segun(puntos)
    objetivo = estado["objetivo"]
    c = db()

    # Plan del mismo nivel; si hay uno con el mismo objetivo, se prefiere.
    planes = (c.table("planes").select("id, objetivo")
              .ilike("nivel", nivel).order("id").execute().data)
    plan = next((x for x in planes
                 if (x["objetivo"] or "").lower() == objetivo.lower()),
                planes[0] if planes else None)

    evaluacion = primero(c.table("evaluaciones").insert({
        "usuario_id": session["user_id"],
        "puntuacion_final": puntos,
        "nivel": nivel,
        "objetivo": objetivo,
        "plan_id": plan["id"] if plan else None,
    }).execute().data)
    for r in respuestas:
        r["evaluacion_id"] = evaluacion["id"]
    c.table("respuestas_evaluacion").insert(respuestas).execute()
    ids_fotos = []
    try:
        desde = (datetime.utcnow() - timedelta(hours=6)).isoformat()
        sueltas = (c.table("mediciones_test").select("id, pregunta_id").is_("evaluacion_id", "null")
                   .gte("fecha", desde).order("id").execute().data)
        ultima = {}
        for f in sueltas:
            ultima[f["pregunta_id"]] = f["id"]
        ids_fotos = [i for pid, i in ultima.items() if str(pid) in estado["respuestas"]]
    except Exception:
        ids_fotos = []
    if ids_fotos:
        try:
            c.table("mediciones_test").update({"evaluacion_id": evaluacion["id"]}).in_("id", ids_fotos).execute()
        except Exception:
            pass
    session.pop("test", None)
    return redirect(url_for("resultado", evaluacion_id=evaluacion["id"]))


@app.route("/resultado/<int:evaluacion_id>")
@login_required
def resultado(evaluacion_id):
    evaluacion = primero(
        db().table("evaluaciones").select("*, planes(*)")
        .eq("id", evaluacion_id).eq("usuario_id", session["user_id"])
        .execute().data
    )
    if not evaluacion:
        return redirect(url_for("inicio"))
    return render_template("resultado.html", evaluacion=evaluacion,
                           plan=primero(evaluacion["planes"]))


# ---------------------------------------------------------------- Sesiones
@app.route("/sesion/<int:sesion_id>")
@login_required
def sesion(sesion_id):
    c = db()
    # las tareas se piden en otro hilo mientras se calcula el plan (estado_plan usa la sesión, por eso va en este hilo)
    fut = _POOL.submit(lambda: primero(
        c.table("sesiones")
        .select("*, tareas(id, nombre, descripcion, media_url, video_url, video_inicio, video_fin, repeticiones(*), tiempos(*))")
        .eq("id", sesion_id).execute().data))
    e = estado_plan(c)
    datos = fut.result()
    actual = next((x for x in e["sesiones"] if x["id"] == sesion_id), None)
    if actual is None or actual["estado"] == "bloqueada":
        flash("Completa primero la sesión anterior para desbloquear esta.")
        return redirect(url_for("inicio"))
    if not datos:
        return redirect(url_for("inicio"))
    tareas = sorted(datos["tareas"], key=lambda t: t["id"])
    for t in tareas:
        t["repeticiones"] = primero(t["repeticiones"])
        t["tiempos"] = primero(t["tiempos"])
        t["dosis"] = tarea_dosis(t)
    sem, num, zona = datos_sesion(datos["nombre"])
    return render_template("sesion.html", sesion=datos, tareas=tareas, zona=zona, semana=sem, num=num,
                           caras=CARAS)


@app.route("/sesion/<int:sesion_id>/registrar", methods=["POST"])
@login_required
def registrar_sesion(sesion_id):
    sig = estado_plan(db())["siguiente"]
    if not sig or sig["id"] != sesion_id:
        flash("Esa sesión no es la que te toca ahora.")
        return redirect(url_for("inicio"))
    try:
        dificultad = int(request.form["dificultad"])
    except (KeyError, ValueError):
        dificultad = 0
    if not 1 <= dificultad <= 5:
        flash("Elige cómo te ha resultado la sesión.")
        return redirect(url_for("sesion", sesion_id=sesion_id))
    db().table("registros_sesion").insert({
        "usuario_id": session["user_id"],
        "sesion_id": sesion_id,
        "dificultad_percibida": dificultad,
    }).execute()
    if estado_plan(db())["completado"]:
        flash("¡Has completado tu plan! Repite el test para recibir el siguiente.")
        return redirect(url_for("test"))
    flash("Sesión registrada. ¡Buen trabajo!")
    return redirect(url_for("inicio"))


if __name__ == "__main__":
    app.run(debug=True)
