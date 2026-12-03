-- Enlace opcional a un vídeo de apoyo por tarea (la imagen sigue en media_url)
alter table public.tareas add column if not exists video_url text;
