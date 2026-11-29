-- USUARIOS (perfil enlazado a la autenticación de Supabase)
create table public.usuarios (
  id uuid primary key references auth.users (id) on delete cascade,
  nombre_usuario text not null unique,
  correo text not null,
  fecha_registro timestamptz not null default now()
);

-- PLANES
create table public.planes (
  id bigint generated always as identity primary key,
  nombre text not null,
  fecha_plan date,
  duracion integer,
  nivel text,
  objetivo text
);

-- EVALUACIONES
create table public.evaluaciones (
  id bigint generated always as identity primary key,
  fecha_evaluacion timestamptz not null default now(),
  puntuacion_final numeric,
  nivel text,
  objetivo text,
  usuario_id uuid not null references public.usuarios (id) on delete cascade,
  plan_id bigint references public.planes (id)
);

-- PREGUNTAS Y OPCIONES
create table public.preguntas (
  id bigint generated always as identity primary key,
  cuerpo text not null,
  foto text
);

create table public.opciones (
  id bigint generated always as identity primary key,
  texto text not null,
  puntuacion integer not null,
  pregunta_id bigint not null references public.preguntas (id) on delete cascade
);

-- CONTIENE: respuesta escogida en cada evaluación
create table public.respuestas_evaluacion (
  evaluacion_id bigint not null references public.evaluaciones (id) on delete cascade,
  pregunta_id bigint not null references public.preguntas (id),
  opcion_id bigint not null references public.opciones (id),
  primary key (evaluacion_id, pregunta_id)
);

-- SESIONES, TAREAS, REPETICIONES, TIEMPO
create table public.sesiones (
  id bigint generated always as identity primary key,
  nombre text not null,
  duracion integer,
  nivel text,
  objetivo text,
  plan_id bigint not null references public.planes (id) on delete cascade
);

create table public.tareas (
  id bigint generated always as identity primary key,
  nombre text not null,
  descripcion text,
  media_url text,
  sesion_id bigint not null references public.sesiones (id) on delete cascade
);

create table public.repeticiones (
  id bigint generated always as identity primary key,
  numero_repeticiones integer not null,
  velocidad text,
  tarea_id bigint not null unique references public.tareas (id) on delete cascade
);

create table public.tiempos (
  id bigint generated always as identity primary key,
  tiempo_segundos integer not null,
  tarea_id bigint not null unique references public.tareas (id) on delete cascade
);

-- REGISTRA: sesiones que hace cada usuario (se puede repetir en otra fecha)
create table public.registros_sesion (
  usuario_id uuid not null references public.usuarios (id) on delete cascade,
  sesion_id bigint not null references public.sesiones (id),
  fecha_sesion timestamptz not null default now(),
  dificultad_percibida integer,
  primary key (usuario_id, sesion_id, fecha_sesion)
);

-- Índices en claves foráneas
create index on public.evaluaciones (usuario_id);
create index on public.evaluaciones (plan_id);
create index on public.opciones (pregunta_id);
create index on public.respuestas_evaluacion (pregunta_id);
create index on public.respuestas_evaluacion (opcion_id);
create index on public.sesiones (plan_id);
create index on public.tareas (sesion_id);
create index on public.registros_sesion (sesion_id);

-- Seguridad: RLS activado en todas las tablas
alter table public.usuarios enable row level security;
alter table public.planes enable row level security;
alter table public.evaluaciones enable row level security;
alter table public.preguntas enable row level security;
alter table public.opciones enable row level security;
alter table public.respuestas_evaluacion enable row level security;
alter table public.sesiones enable row level security;
alter table public.tareas enable row level security;
alter table public.repeticiones enable row level security;
alter table public.tiempos enable row level security;
alter table public.registros_sesion enable row level security;

-- Catálogo: lectura para usuarios autenticados
create policy "catalogo_lectura" on public.planes for select to authenticated using (true);
create policy "catalogo_lectura" on public.preguntas for select to authenticated using (true);
create policy "catalogo_lectura" on public.opciones for select to authenticated using (true);
create policy "catalogo_lectura" on public.sesiones for select to authenticated using (true);
create policy "catalogo_lectura" on public.tareas for select to authenticated using (true);
create policy "catalogo_lectura" on public.repeticiones for select to authenticated using (true);
create policy "catalogo_lectura" on public.tiempos for select to authenticated using (true);

-- Datos propios: cada usuario solo ve y modifica lo suyo
create policy "usuarios_propio" on public.usuarios for all to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "evaluaciones_propias" on public.evaluaciones for all to authenticated
  using (usuario_id = (select auth.uid())) with check (usuario_id = (select auth.uid()));

create policy "respuestas_propias" on public.respuestas_evaluacion for all to authenticated
  using (exists (select 1 from public.evaluaciones e
                 where e.id = evaluacion_id and e.usuario_id = (select auth.uid())))
  with check (exists (select 1 from public.evaluaciones e
                 where e.id = evaluacion_id and e.usuario_id = (select auth.uid())));

create policy "registros_propios" on public.registros_sesion for all to authenticated
  using (usuario_id = (select auth.uid())) with check (usuario_id = (select auth.uid()));
