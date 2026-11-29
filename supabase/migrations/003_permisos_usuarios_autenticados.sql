-- Quitar permisos innecesarios y conceder solo lo que la app usa.
-- Las políticas RLS siguen limitando cada usuario a sus propias filas.
revoke all on all tables in schema public from anon, authenticated;

-- Catálogo: solo lectura
grant select on public.planes, public.preguntas, public.opciones,
                public.sesiones, public.tareas, public.repeticiones, public.tiempos
  to authenticated;

-- Datos del usuario
grant select, update on public.usuarios to authenticated;
grant select, insert on public.evaluaciones to authenticated;
grant select, insert on public.respuestas_evaluacion to authenticated;
grant select, insert on public.registros_sesion to authenticated;
