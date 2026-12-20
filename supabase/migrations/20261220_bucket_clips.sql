-- Clips de ejercicios grabados por nosotros: lectura pública, subida desde el panel de Supabase.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clips','clips', true, 20971520, array['video/mp4','video/webm','video/quicktime'])
on conflict (id) do update set public = true;
