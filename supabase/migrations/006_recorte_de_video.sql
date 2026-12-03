-- Segundo (inicio y fin) del vídeo que se muestra incrustado; null = vídeo entero.
alter table public.preguntas add column if not exists video_inicio integer;
alter table public.preguntas add column if not exists video_fin integer;
alter table public.tareas add column if not exists video_inicio integer;
alter table public.tareas add column if not exists video_fin integer;
