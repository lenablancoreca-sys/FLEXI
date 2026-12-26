# FLEXI

App web de sesiones para mejorar la flexibilidad: test inicial de nivel, plan según nivel y objetivo, sesiones con tareas y registro de lo realizado.

- **Código:** Flask (Python)
- **Datos y usuarios:** Supabase
- **Despliegue:** Render

## Estructura

```
app.py                  rutas de la app
templates/              páginas HTML
supabase/migrations/    SQL de la base de datos (ya aplicado en el proyecto FLEXI)
requirements.txt        dependencias
.env.example            variables de entorno necesarias
```

## Ejecutar en local

```bash
python -m venv .venv
source .venv/bin/activate        # en Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env             # y rellena SUPABASE_PUBLISHABLE_KEY y FLASK_SECRET_KEY
flask --app app run --debug
```

La app se abre en http://127.0.0.1:5000

## Datos de catálogo

Antes de usarla hay que cargar en Supabase (Table Editor) el contenido propio:
`preguntas` + `opciones` (con su puntuación), `planes` (con `nivel` = bajo, medio o alto),
`sesiones`, `tareas` y, para cada tarea, `repeticiones` y/o `tiempos`.

El nivel se calcula con la puntuación total del test (7 preguntas de 1 a 3 puntos): bajo 7-11, medio 12-16, alto 17-21. Los rangos están al principio de `app.py`.

La pregunta 8 (objetivo: *Mantenimiento de movilidad* o *Rendimiento*) no puntúa; el objetivo del plan se compara con ella.

Las imágenes de las preguntas se suben al bucket público `ejercicios` de Supabase (Storage) y su dirección se guarda en `preguntas.foto`.

## Despliegue en Render

- Build command: `pip install -r requirements.txt`
- Start command: `gunicorn app:app`
- Variables de entorno: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `FLASK_SECRET_KEY`

No subas nunca el archivo `.env` a GitHub.


## Créditos
Emoticonos: [Twemoji](https://github.com/jdecked/twemoji) (gráficos CC-BY 4.0), copiados en `static/emoji/`.

## Correo de confirmación enviado por la propia app (opcional)

Por defecto lo envía Supabase. Para que lo envíe la app y el enlace lleve directo a la app, añade en Render (Environment) estas variables:

| Variable | Qué es |
|---|---|
| `SUPABASE_SERVICE_KEY` | Supabase › Project Settings › API Keys › *Secret key*. Es secreta: solo en Render. |
| `BREVO_API_KEY` | Brevo › SMTP y API › Claves API (cuenta gratuita, 300 correos al día). |
| `MAIL_FROM` | Remitente verificado en Brevo (Brevo › Remitentes). |
| `APP_URL` | `https://flexi-jbyr.onrender.com` (opcional, es el valor por defecto). |

Con las tres primeras puestas, al registrarse la app crea la cuenta sin confirmar y manda un correo con el botón «Confirmar y entrar»; el enlace (`/confirmar`) confirma el correo, abre la sesión y lleva a la app. Si falta alguna, se usa el correo de Supabase.
