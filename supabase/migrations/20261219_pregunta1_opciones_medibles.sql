-- Pregunta 1 (seiza): las opciones pasan a describir una distancia que la cámara puede medir.
update opciones set texto = case id
  when 1 then 'Mis glúteos llegan a apoyarse sobre los talones'
  when 2 then 'Mis glúteos se quedan cerca de los talones, a menos de un puño de distancia'
  when 3 then 'Mis glúteos se quedan lejos de los talones, a más de un puño de distancia' end
where id in (1,2,3);
