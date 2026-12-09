-- Fotos de las mediciones del test (privadas, ligadas a la evaluación) para comparar en el futuro.
create table if not exists public.mediciones_test (
  id bigint generated always as identity primary key,
  usuario_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  pregunta_id bigint not null references public.preguntas(id) on delete cascade,
  evaluacion_id bigint references public.evaluaciones(id) on delete set null,
  fecha timestamptz not null default now(),
  archivo text,
  puntos smallint,
  valor real,
  texto text,
  datos jsonb not null default '[]'::jsonb
);
create index if not exists mediciones_test_usuario on public.mediciones_test (usuario_id, pregunta_id, fecha desc);
alter table public.mediciones_test enable row level security;
create policy mediciones_test_select_propia on public.mediciones_test for select to authenticated using (usuario_id = auth.uid());
create policy mediciones_test_insert_propia on public.mediciones_test for insert to authenticated with check (usuario_id = auth.uid());
create policy mediciones_test_update_propia on public.mediciones_test for update to authenticated using (usuario_id = auth.uid());
create policy mediciones_test_delete_propia on public.mediciones_test for delete to authenticated using (usuario_id = auth.uid());
grant select, insert, update, delete on public.mediciones_test to authenticated;
