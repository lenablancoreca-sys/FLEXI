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
`preguntas` + `opciones` (con su puntuación), `planes` (con `nivel` = principiante, intermedio o avanzado),
`sesiones`, `tareas` y, para cada tarea, `repeticiones` y/o `tiempos`.

El nivel se calcula con la puntuación obtenida respecto al máximo posible:
menos de 1/3 = principiante, menos de 2/3 = intermedio, el resto = avanzado.

## Despliegue en Render

- Build command: `pip install -r requirements.txt`
- Start command: `gunicorn app:app`
- Variables de entorno: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `FLASK_SECRET_KEY`

No subas nunca el archivo `.env` a GitHub.
