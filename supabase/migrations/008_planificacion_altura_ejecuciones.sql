-- Calendario: días que elige el usuario para cada sesión de su plan.
create table if not exists public.planificacion (
  evaluacion_id bigint not null references public.evaluaciones(id) on delete cascade,
  sesion_id bigint not null references public.sesiones(id) on delete cascade,
  usuario_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  fecha date not null,
  primary key (evaluacion_id, sesion_id)
);
alter table public.planificacion enable row level security;
create policy planificacion_select_propia on public.planificacion for select to authenticated using (usuario_id = auth.uid());
create policy planificacion_insert_propia on public.planificacion for insert to authenticated with check (usuario_id = auth.uid());
create policy planificacion_update_propia on public.planificacion for update to authenticated using (usuario_id = auth.uid());
create policy planificacion_delete_propia on public.planificacion for delete to authenticated using (usuario_id = auth.uid());
grant select, insert, update, delete on public.planificacion to authenticated;

-- Medición con cámara: altura del usuario (cm) para pasar de píxeles a centímetros.
alter table public.usuarios add column if not exists altura_cm smallint check (altura_cm between 100 and 230);

-- Revisión de la técnica: resultados y archivos (almacén privado «ejecuciones»).
create table if not exists public.ejecuciones (
  id bigint generated always as identity primary key,
  usuario_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tarea_id bigint references public.tareas(id) on delete set null,
  ejercicio text not null,
  fecha timestamptz not null default now(),
  tipo text not null check (tipo in ('foto','video')),
  archivo text,
  miniatura text,
  puntuacion smallint check (puntuacion between 0 and 100),
  feedback jsonb not null default '{}'::jsonb,
  metricas jsonb not null default '{}'::jsonb
);
create index if not exists ejecuciones_usuario_fecha on public.ejecuciones (usuario_id, fecha desc);
alter table public.ejecuciones enable row level security;
create policy ejecuciones_select_propia on public.ejecuciones for select to authenticated using (usuario_id = auth.uid());
create policy ejecuciones_insert_propia on public.ejecuciones for insert to authenticated with check (usuario_id = auth.uid());
create policy ejecuciones_delete_propia on public.ejecuciones for delete to authenticated using (usuario_id = auth.uid());
grant select, insert, delete on public.ejecuciones to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ejecuciones', 'ejecuciones', false, 20971520, array['image/jpeg','video/webm','video/mp4','video/quicktime'])
on conflict (id) do nothing;
create policy ejecuciones_obj_select on storage.objects for select to authenticated
  using (bucket_id = 'ejecuciones' and (storage.foldername(name))[1] = auth.uid()::text);
create policy ejecuciones_obj_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'ejecuciones' and (storage.foldername(name))[1] = auth.uid()::text);
create policy ejecuciones_obj_delete on storage.objects for delete to authenticated
  using (bucket_id = 'ejecuciones' and (storage.foldername(name))[1] = auth.uid()::text);
