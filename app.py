import os
import re
import time
from functools import wraps

from dotenv import load_dotenv
from flask import (Flask, flash, redirect, render_template, request,
                   session, url_for)
from supabase import create_client

load_dotenv()

app = Flask(__name__)


@app.template_filter("yt_embed")
def yt_embed(url, inicio=None, fin=None):
    """Convierte un enlace de YouTube en la URL para incrustarlo, con inicio/fin en segundos."""
    if not url:
        return None
    m = re.search(r"(?:v=|youtu\.be/|embed/)([A-Za-z0-9_-]{11})", url)
    if not m:
        return None
    q = ["rel=0", "modestbranding=1"]
    if inicio is not None:
        q.append("start=%d" % int(inicio))
    if fin is not None:
        q.append("end=%d" % int(fin))
    return "https://www.youtube-nocookie.com/embed/%s?%s" % (m.group(1), "&".join(q))
app.secret_key = os.environ["FLASK_SECRET_KEY"]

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


def db():
    """Cliente de Supabase que actúa como el usuario conectado (así se aplica RLS)."""
    if time.time() > (session.get("expires_at") or 0) - 60:
        nueva = anon_client().auth.refresh_session(session["refresh_token"])
        guardar_sesion(nueva.session, nueva.user)
    client = create_client(SUPABASE_URL, SUPABASE_KEY)
    client.postgrest.auth(session["access_token"])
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


# ---------------------------------------------------------------- Cuentas
@app.route("/registro", methods=["GET", "POST"])
def registro():
    if request.method == "POST":
        nombre = request.form["nombre_usuario"].strip()
        correo = request.form["correo"].strip()
        clave = request.form["clave"]
        if not nombre or len(clave) < 8:
            flash("Pon un nombre de usuario y una contraseña de al menos 8 caracteres.")
            return render_template("registro.html")
        try:
            res = anon_client().auth.sign_up({
                "email": correo,
                "password": clave,
                "options": {"data": {"nombre_usuario": nombre}},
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
            flash("Correo o contraseña incorrectos.")
            return render_template("login.html")
        guardar_sesion(res.session, res.user)
        return redirect(url_for("inicio"))
    return render_template("login.html")


@app.route("/salir")
def salir():
    session.clear()
    return redirect(url_for("login"))


# ---------------------------------------------------------------- Inicio
@app.route("/")
@login_required
def inicio():
    c = db()
    evaluacion = primero(
        c.table("evaluaciones").select("*, planes(*)")
        .eq("usuario_id", session["user_id"])
        .order("fecha_evaluacion", desc=True).limit(1).execute().data
    )
    sesiones, registros = [], []
    if evaluacion and evaluacion.get("plan_id"):
        sesiones = (c.table("sesiones").select("*")
                    .eq("plan_id", evaluacion["plan_id"]).order("id").execute().data)
    registros = (c.table("registros_sesion").select("*, sesiones(nombre)")
                 .eq("usuario_id", session["user_id"])
                 .order("fecha_sesion", desc=True).limit(10).execute().data)
    return render_template("inicio.html", evaluacion=evaluacion,
                           plan=primero(evaluacion["planes"]) if evaluacion else None,
                           sesiones=sesiones, registros=registros)


# ---------------------------------------------------------------- Test
def nivel_segun(puntos):
    if puntos >= NIVEL_ALTO_MIN:
        return "alto"
    if puntos >= NIVEL_MEDIO_MIN:
        return "medio"
    return "bajo"


def cargar_preguntas():
    return (db().table("preguntas")
            .select("id, cuerpo, foto, video_url, video_inicio, video_fin, opciones(id, texto, puntuacion)")
            .order("id").execute().data)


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
    """Empieza un test nuevo desde la pregunta 1."""
    if not cargar_preguntas():
        flash("Todavía no hay preguntas cargadas en la base de datos.")
        return redirect(url_for("inicio"))
    session["test"] = {"respuestas": {}, "objetivo": None}
    return redirect(url_for("test_paso", n=1))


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
        opciones = [{"valor": o, "texto": o} for o in OBJETIVOS]
        actual = estado["objetivo"]
    else:
        p = preguntas[n - 1]
        titulo, foto, video = p["cuerpo"], p["foto"], p.get("video_url")
        v_ini, v_fin = p.get("video_inicio"), p.get("video_fin")
        opciones = [{"valor": str(o["id"]), "texto": o["texto"]}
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
                           opciones=opciones, actual=actual, es_ultima=es_objetivo)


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
    datos = primero(
        db().table("sesiones")
        .select("*, tareas(id, nombre, descripcion, media_url, video_url, video_inicio, video_fin, repeticiones(*), tiempos(*))")
        .eq("id", sesion_id).execute().data
    )
    if not datos:
        return redirect(url_for("inicio"))
    tareas = sorted(datos["tareas"], key=lambda t: t["id"])
    for t in tareas:
        t["repeticiones"] = primero(t["repeticiones"])
        t["tiempos"] = primero(t["tiempos"])
    return render_template("sesion.html", sesion=datos, tareas=tareas)


@app.route("/sesion/<int:sesion_id>/registrar", methods=["POST"])
@login_required
def registrar_sesion(sesion_id):
    try:
        dificultad = int(request.form["dificultad"])
    except (KeyError, ValueError):
        dificultad = 0
    if not 1 <= dificultad <= 5:
        flash("Indica la dificultad percibida de 1 a 5.")
        return redirect(url_for("sesion", sesion_id=sesion_id))
    db().table("registros_sesion").insert({
        "usuario_id": session["user_id"],
        "sesion_id": sesion_id,
        "dificultad_percibida": dificultad,
    }).execute()
    flash("Sesión registrada. ¡Buen trabajo!")
    return redirect(url_for("inicio"))


if __name__ == "__main__":
    app.run(debug=True)
