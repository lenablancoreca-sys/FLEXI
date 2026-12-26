/* FLEXI · revisión de la técnica de cada ejercicio con la cámara (foto o vídeo).
   Usa MediaPipe Pose (a través de medir.js) en el propio móvil y reglas por tipo de ejercicio.
   Es una ayuda orientativa: no sustituye a un profesional. */
window.FlexiTecnica = (function () {
  var M = window.FlexiMedir.util, dist = M.dist, ang = M.ang;
  var norm = function (s) { return (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""); };
  var F0 = function (v) { return Math.round(v); };

  /* ---------- contexto de un fotograma ---------- */
  function mk(lm, w, h) {
    var P = function (i) { var p = lm[i] || { x: 0, y: 0, visibility: 0 }; return { x: p.x * w, y: p.y * h, v: p.visibility == null ? 1 : p.visibility }; };
    var lado = function (ids) { var a = 0, b = 0; ids.forEach(function (i) { a += P(i).v; b += P(i + 1).v; }); return b > a ? 1 : 0; };
    var c = { P: P, lado: lado, w: w, h: h };
    c.s = lado([11, 23, 25, 27]);
    c.pts = function (s) { s = s == null ? c.s : s; return { ear: P(7 + s), sh: P(11 + s), el: P(13 + s), wr: P(15 + s), ix: P(19 + s), hip: P(23 + s), kn: P(25 + s), an: P(27 + s), he: P(29 + s), to: P(31 + s) }; };
    return c;
  }
  var ok = function () { for (var i = 0; i < arguments.length; i++) if (arguments[i].v < 0.3) return false; return true; };
  var leanV = function (a, b) { return Math.abs(Math.atan2(a.x - b.x, b.y - a.y)) * 180 / Math.PI; };   // inclinación de b→a respecto a la vertical (0 = erguido)
  var tilt = function (a, b) { var g = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI); return Math.min(g, 180 - g); };   // inclinación de la recta a-b respecto a la horizontal
  var mid = function (a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) }; };
  var torsoLen = function (c) { var a = mid(c.P(11), c.P(12)), b = mid(c.P(23), c.P(24)); return ok(a, b) ? dist(a, b) : null; };

  /* ---------- medidas reutilizables: devuelven un número o null si no se ven los puntos ---------- */
  var M_ = {
    tronco: function (c) { var p = c.pts(); return ok(p.sh, p.hip) ? leanV(p.sh, p.hip) : null; },
    rodilla: function (c) { var p = c.pts(); return ok(p.hip, p.kn, p.an) ? ang(p.hip, p.kn, p.an) : null; },
    rodillaMin: function (c) { var a = c.pts(0), b = c.pts(1), r = []; if (ok(a.hip, a.kn, a.an)) r.push(ang(a.hip, a.kn, a.an)); if (ok(b.hip, b.kn, b.an)) r.push(ang(b.hip, b.kn, b.an)); return r.length ? Math.min.apply(0, r) : null; },
    rodillaMax: function (c) { var a = c.pts(0), b = c.pts(1), r = []; if (ok(a.hip, a.kn, a.an)) r.push(ang(a.hip, a.kn, a.an)); if (ok(b.hip, b.kn, b.an)) r.push(ang(b.hip, b.kn, b.an)); return r.length ? Math.max.apply(0, r) : null; },
    talonLevantado: function (c) { var p = c.pts(); if (!ok(p.he, p.to)) return null; return (p.to.y - p.he.y) / (dist(p.he, p.to) || 1) * 100; },
    profundidad: function (c) { var p = c.pts(); if (!ok(p.hip, p.kn)) return null; return (p.hip.y - p.kn.y) / (dist(p.hip, p.kn) || 1) * 100; },
    caderaTalon: function (c) {         // del punto más bajo del glúteo al punto más alto del talón, en longitudes de muslo (0 = sentado sobre los talones)
      var p = c.pts(); if (!ok(p.hip, p.kn, p.an)) return null;
      var mu = dist(p.hip, p.kn) || 1, atras = -(Math.sign(p.kn.x - p.hip.x) || 1), b = p.he.v >= 0.3 ? p.he : p.an;
      return dist({ x: p.hip.x + atras * 0.10 * mu, y: p.hip.y + 0.24 * mu }, { x: b.x, y: b.y - 0.06 * mu }) / mu; },
    espalda: function (c) { var p = c.pts(); return ok(p.ear, p.sh, p.hip) ? ang(p.ear, p.sh, p.hip) : null; },
    flexCadera: function (c) { var p = c.pts(); return ok(p.sh, p.hip, p.kn) ? 180 - ang(p.sh, p.hip, p.kn) : null; },
    codo: function (c) { var p = c.pts(); return ok(p.sh, p.el, p.wr) ? ang(p.sh, p.el, p.wr) : null; },
    hombros: function (c) { var a = c.P(11), b = c.P(12); return ok(a, b) ? tilt(a, b) : null; },
    cuello: function (c) { var a = c.P(7), b = c.P(8); return ok(a, b) ? tilt(a, b) : null; },
    troncoLateral: function (c) { var a = mid(c.P(11), c.P(12)), b = mid(c.P(23), c.P(24)); return ok(a, b) ? leanV(a, b) : null; },
    manosHueco: function (c) { var a = c.P(19), b = c.P(20), s = dist(c.P(11), c.P(12)); return ok(a, b) && s > 0 ? dist(a, b) / s : null; },
    rodillaAdelante: function (c) {     // punto más adelantado de la rodilla (rótula ≈ 5,5 cm por delante del centro) respecto a la punta del pie, en longitudes de tibia
      var p = c.pts(); if (!ok(p.kn, p.an, p.to)) return null; var d = Math.sign(p.to.x - p.an.x) || 1, ti = dist(p.kn, p.an) || 1;
      return (p.kn.x - p.to.x) * d / ti + 0.13; },
    tibia: function (c) { var p = c.pts(); if (!ok(p.kn, p.an)) return null; var d = Math.sign(p.to.x - p.an.x) || 1; return Math.atan2((p.kn.x - p.an.x) * d, p.an.y - p.kn.y) * 180 / Math.PI; },
    rodillaAltura: function (c) {        // % del muslo: rodilla más alta que la cadera = positivo
      var r = [0, 1].map(function (s) { var p = c.pts(s); return ok(p.hip, p.kn) ? (p.hip.y - p.kn.y) / (dist(p.hip, p.kn) || 1) * 100 : null; }).filter(function (v) { return v != null; });
      return r.length ? Math.max.apply(0, r) : null; },
    rotacion: function (c) { var s = dist(c.P(11), c.P(12)), hh = dist(c.P(23), c.P(24)); return ok(c.P(11), c.P(12), c.P(23), c.P(24)) && hh > 0 ? s / hh : null; }
  };

  /* ---------- reglas: ck(id, nombre, unidad, [min,max] ideal, tolerancia, medida, bien, si_bajo, si_alto, {modo}) ---------- */
  function ck(id, n, u, ideal, tol, fn, bien, bajo, alto, o) { return Object.assign({ id: id, n: n, u: u, ideal: ideal, tol: tol, fn: fn, bien: bien, bajo: bajo, alto: alto }, o || {}); }

  var FAM = {
    sentadilla: { vista: "de perfil", consejo: "Piensa en «pecho alto, talones pesados»: la cadera baja entre las rodillas, no hacia atrás.", din: true,
      serie: function (c) { return M_.profundidad(c); },
      checks: [
        ck("prof", "Profundidad", "%", [-15, 200], 40, M_.profundidad, "Bajas lo suficiente: la cadera llega a la altura de las rodillas o más.", "Puedes bajar algo más la cadera, hasta donde controles con la espalda recta.", "", { modo: "max" }),
        ck("talon", "Talones apoyados", "%", [-100, 20], 30, M_.talonLevantado, "Los talones se mantienen apoyados.", "", "Se te levantan los talones: separa un poco más los pies o apoya los talones sobre una toalla enrollada."),
        ck("tronco", "Inclinación del tronco", "°", [0, 50], 25, M_.tronco, "El tronco se mantiene bastante erguido.", "", "Inclinas mucho el tronco hacia delante: saca el pecho, mira al frente y lleva los codos hacia fuera.") ] },
    bisagra: { vista: "de perfil", consejo: "Empuja la cadera hacia atrás como si cerraras una puerta con ella; las rodillas casi no se doblan.", din: true,
      serie: function (c) { return M_.tronco(c); },
      checks: [
        ck("rod", "Rodillas", "°", [145, 180], 30, M_.rodilla, "Las rodillas apenas se flexionan: es una bisagra de cadera.", "Doblas demasiado las rodillas. Lleva la cadera atrás y deja las rodillas casi estiradas.", ""),
        ck("tronco", "Inclinación desde la cadera", "°", [35, 140], 30, M_.tronco, "Te inclinas bien desde la cadera.", "Inclínate más desde la cadera, no desde la espalda.", "", { modo: "max" }),
        ck("esp", "Espalda larga", "°", [140, 185], 30, M_.espalda, "Espalda y cuello alineados.", "La espalda se redondea: imagina que alargas la cabeza lejos de la cadera.", "") ] },
    zancada: { vista: "de perfil", consejo: "Cadera al frente, glúteo de atrás apretado y tronco alto: el estiramiento se nota delante de la cadera de la pierna trasera.",
      checks: [
        ck("rodDel", "Rodilla delantera", "°", [80, 115], 25, function (c) { var a = c.pts(0), b = c.pts(1); var f = (ok(a.kn) && ok(b.kn)) ? (a.kn.y < b.kn.y ? a : b) : null; return f && ok(f.hip, f.kn, f.an) ? ang(f.hip, f.kn, f.an) : null; }, "La rodilla delantera está en un ángulo seguro (≈90°).", "La rodilla delantera está muy flexionada: da un paso algo más largo.", "La rodilla delantera está muy estirada: baja un poco más la pelvis."),
        ck("tronco", "Tronco erguido", "°", [0, 20], 20, M_.tronco, "Mantienes el tronco erguido.", "", "Inclinas el tronco hacia delante: sube el pecho y aprieta el glúteo de atrás."),
        ck("adel", "Rodilla sobre el pie", "", [-0.4, 0.5], 0.3, function (c) { var a = c.pts(0), b = c.pts(1); var f = (ok(a.kn) && ok(b.kn)) ? (a.kn.y < b.kn.y ? 0 : 1) : null; if (f == null) return null; return M_.rodillaAdelante({ pts: function () { return c.pts(f); } }); }, "La rodilla delantera queda sobre el pie.", "", "La rodilla pasa mucho los dedos del pie: da un paso más largo.") ] },
    gemelo: { vista: "de perfil", consejo: "Talón pegado al suelo y pierna de atrás estirada: la tensión se nota en la pantorrilla, sin rebotes.",
      checks: [
        ck("talon", "Talón apoyado", "%", [-100, 15], 25, M_.talonLevantado, "El talón de atrás está apoyado.", "", "Se te levanta el talón: acorta el paso o inclínate menos hacia la pared."),
        ck("rod", "Rodilla de atrás extendida", "°", [160, 185], 20, M_.rodillaMax, "La pierna de atrás está estirada.", "La rodilla de atrás está doblada: estírala para estirar el gemelo.", "") ] },
    soleo: { vista: "de perfil", consejo: "Rodilla de atrás flexionada y talón en el suelo: lleva la rodilla hacia delante sin levantar el talón.",
      checks: [
        ck("talon", "Talón apoyado", "%", [-100, 15], 25, M_.talonLevantado, "El talón de atrás está apoyado.", "", "Se te levanta el talón: mantenlo pegado al suelo."),
        ck("rod", "Rodilla de atrás flexionada", "°", [105, 160], 25, M_.rodillaMin, "La rodilla de atrás está flexionada, como pide el ejercicio.", "Flexiona más la rodilla de atrás para estirar el sóleo.", "Doblas demasiado la rodilla: con una flexión suave basta.") ] },
    rodpared: { vista: "de perfil", consejo: "Rodilla alineada con el segundo dedo del pie y talón siempre apoyado; mantén 2 s al final.", din: true,
      serie: function (c) { return M_.tibia(c); },
      checks: [
        ck("talon", "Talón apoyado", "%", [-100, 15], 25, M_.talonLevantado, "El talón se queda en el suelo.", "", "Se te levanta el talón: aleja el pie de la pared unos centímetros."),
        ck("tibia", "Inclinación de la tibia", "°", [30, 80], 20, M_.tibia, "Buen avance de la rodilla sobre el pie.", "Lleva la rodilla algo más hacia la pared (sin levantar el talón).", "", { modo: "max" }) ] },
    isquio_supino: { vista: "de perfil", consejo: "Pierna recta y pelvis quieta: sube solo hasta donde notes tensión, sin doblar la rodilla.",
      checks: [
        ck("rod", "Rodilla de la pierna elevada", "°", [160, 185], 20, function (c) { var a = c.pts(0), b = c.pts(1), r = []; [a, b].forEach(function (p) { if (ok(p.sh, p.hip, p.kn, p.an)) r.push({ cad: ang(p.sh, p.hip, p.kn), rod: ang(p.hip, p.kn, p.an) }); }); if (!r.length) return null; r.sort(function (x, y) { return x.cad - y.cad; }); return r[0].rod; }, "La pierna elevada está recta.", "Estás doblando la rodilla: estira la pierna aunque suba menos.", ""),
        ck("rango", "Elevación de la pierna", "°", [60, 140], 30, function (c) { var a = c.pts(0), b = c.pts(1), r = []; [a, b].forEach(function (p) { if (ok(p.sh, p.hip, p.kn)) r.push(180 - ang(p.sh, p.hip, p.kn)); }); return r.length ? Math.max.apply(0, r) : null; }, "Buen rango de elevación.", "Puedes elevar algo más la pierna sin doblar la rodilla ni despegar la pelvis.", "", { modo: "max" }) ] },
    sentado_flex: { vista: "de perfil", consejo: "Dobla desde la cadera con el pecho largo: es mejor llegar menos con la espalda recta que más con ella redondeada.",
      checks: [
        ck("rod", "Pierna extendida", "°", [155, 185], 25, M_.rodillaMax, "La pierna está extendida.", "Estira más la rodilla; apóyate en una toalla bajo ella si hace falta.", ""),
        ck("esp", "Espalda larga", "°", [140, 185], 30, M_.espalda, "Mantienes la espalda larga.", "La espalda se redondea: sube el pecho y dobla desde la cadera.", ""),
        ck("flex", "Inclinación desde la cadera", "°", [20, 120], 25, M_.flexCadera, "Te inclinas desde la cadera.", "Inclínate un poco más hacia delante desde la cadera.", "", { modo: "max" }) ] },
    mariposa: { vista: "de perfil", consejo: "Siéntate sobre un cojín si las rodillas quedan altas, y alarga la espalda antes de inclinarte.",
      checks: [
        ck("esp", "Espalda larga", "°", [140, 185], 30, M_.espalda, "Mantienes la espalda larga.", "La espalda se redondea: siéntate sobre un cojín y sube el pecho.", ""),
        ck("flex", "Inclinación desde la cadera", "°", [10, 120], 25, M_.flexCadera, "Te inclinas desde la cadera.", "Inclínate un poco más hacia los pies, sin redondear.", "", { modo: "max" }) ] },
    figura4: { vista: "de perfil", consejo: "Mantén la cabeza y los hombros apoyados y abraza la pierna de abajo sin tirar del cuello.",
      checks: [
        ck("cruce", "Pierna cruzada", "", [0, 0.7], 0.5, function (c) { var a = c.pts(0), b = c.pts(1); if (!ok(a.hip, a.kn, a.an, b.kn, b.an)) return null; var t = dist(a.hip, a.kn) || 1; return Math.min(dist(a.an, b.kn), dist(b.an, a.kn)) / t; }, "El tobillo queda sobre la rodilla contraria.", "", "Cruza el tobillo sobre el muslo, cerca de la rodilla contraria."),
        ck("flex", "Rodilla de apoyo hacia el pecho", "°", [40, 140], 30, function (c) { var a = c.pts(0), b = c.pts(1), r = []; [a, b].forEach(function (p) { if (ok(p.sh, p.hip, p.kn)) r.push(180 - ang(p.sh, p.hip, p.kn)); }); return r.length ? Math.max.apply(0, r) : null; }, "Llevas la pierna de apoyo hacia el pecho.", "Acerca más el muslo de abajo hacia el pecho para notar el glúteo.", "") ] },
    cuadrupedia: { vista: "de perfil", consejo: "Manos bajo los hombros, rodillas bajo la cadera, y mueve la columna despacio, vértebra a vértebra.", din: true,
      serie: function (c) { return M_.espalda(c); },
      checks: [
        ck("cad", "Cadera sobre las rodillas", "", [0, 0.4], 0.4, function (c) { var p = c.pts(); return ok(p.hip, p.kn) ? Math.abs(p.hip.x - p.kn.x) / (dist(p.hip, p.kn) || 1) : null; }, "La cadera está sobre las rodillas.", "", "Coloca la cadera justo encima de las rodillas."),
        ck("man", "Manos bajo los hombros", "", [0, 0.3], 0.3, function (c) { var p = c.pts(), t = torsoLen(c); return ok(p.wr, p.sh) && t ? Math.abs(p.wr.x - p.sh.x) / t : null; }, "Las manos están bajo los hombros.", "", "Coloca las manos justo debajo de los hombros.") ] },
    nino: { vista: "de perfil", consejo: "Respira hacia la espalda baja y las costillas; si no llegas con las caderas a los talones, pon un cojín.",
      checks: [
        ck("cad", "Caderas hacia los talones", "", [0, 0.6], 0.45, M_.caderaTalon, "Las caderas están cerca de los talones.", "", "Lleva las caderas más hacia atrás o usa un cojín entre glúteos y talones."),
        ck("brazos", "Brazos extendidos", "°", [150, 185], 30, M_.codo, "Los brazos están estirados al frente.", "Estira más los brazos hacia delante.", "") ] },
    seiza: { vista: "de perfil", consejo: "Si notas molestia en rodillas o tobillos, usa un cojín y vete quitando altura con las semanas.",
      checks: [
        ck("cad", "Sentado sobre los talones", "", [0, 0.45], 0.35, M_.caderaTalon, "Estás sentado sobre los talones.", "", "Baja un poco más la cadera hacia los talones (o usa un cojín si molesta)."),
        ck("tronco", "Tronco", "°", [0, 45], 25, M_.tronco, "El tronco está bien colocado.", "", "Inclinas mucho el tronco: sube el pecho, o apoya las manos detrás si es la variante con inclinación.") ] },
    prono_cuad: { vista: "de perfil", consejo: "Cadera pegada al suelo y rodillas juntas: lleva el talón al glúteo sin arquear la zona lumbar.",
      checks: [
        ck("tal", "Talón hacia el glúteo", "", [0, 0.8], 0.6, function (c) { var a = c.pts(0), b = c.pts(1), r = []; [a, b].forEach(function (p) { if (ok(p.hip, p.kn, p.an)) r.push(dist(p.hip, p.he.v >= 0.3 ? p.he : p.an) / (dist(p.hip, p.kn) || 1)); }); return r.length ? Math.min.apply(0, r) : null; }, "El talón se acerca bien al glúteo.", "", "Acerca más el talón al glúteo, ayudándote con la toalla."),
        ck("cad", "Cadera pegada al suelo", "%", [-100, 40], 30, function (c) { var a = c.pts(0), b = c.pts(1); var f = (ok(a.kn, a.hip) && ok(b.kn, b.hip)) ? (a.kn.y > b.kn.y ? b : a) : null; if (!f) return null; var apoyo = (a === f ? b : a); return (apoyo.kn.y - f.hip.y) / (dist(f.hip, f.kn) || 1) * 100; }, "La cadera se queda pegada al suelo.", "", "Se te levanta la cadera: tira menos del pie y aprieta el abdomen.") ] },
    esfinge: { vista: "de perfil", consejo: "Codos bajo los hombros, glúteos relajados y mirada al frente. Sin dolor en la zona lumbar.",
      checks: [
        ck("codos", "Codos bajo los hombros", "", [0, 0.25], 0.3, function (c) { var p = c.pts(), t = torsoLen(c) || dist(p.sh, p.hip); return ok(p.el, p.sh) && t ? Math.abs(p.el.x - p.sh.x) / t : null; }, "Los codos están bajo los hombros.", "", "Coloca los codos justo debajo de los hombros."),
        ck("pecho", "Altura del pecho", "°", [20, 55], 20, function (c) { var p = c.pts(); return ok(p.sh, p.hip) ? tilt(p.hip, p.sh) : null; }, "El pecho está a buena altura.", "Eleva más el pecho empujando con los antebrazos.", "Subes demasiado: baja el pecho para no comprimir la zona lumbar."),
        ck("cuello", "Cuello alineado", "°", [140, 185], 30, M_.espalda, "Cuello neutro.", "", "") ] },
    cuad_pie: { vista: "de perfil", consejo: "Rodillas juntas y pelvis neutra: lleva el talón al glúteo sin echar el tronco hacia delante.",
      checks: [
        ck("tal", "Talón al glúteo", "", [0, 0.9], 0.6, function (c) { var a = c.pts(0), b = c.pts(1), r = []; [a, b].forEach(function (p) { if (ok(p.hip, p.kn, p.an)) r.push(dist(p.hip, p.he.v >= 0.3 ? p.he : p.an) / (dist(p.hip, p.kn) || 1)); }); return r.length ? Math.min.apply(0, r) : null; }, "El talón sube bien hacia el glúteo.", "", "Sube más el talón hacia el glúteo."),
        ck("tronco", "Tronco erguido", "°", [0, 12], 15, M_.tronco, "Mantienes el tronco erguido.", "", "Inclinas el tronco: mantén el pecho alto y la pelvis neutra."),
        ck("apoyo", "Pierna de apoyo recta", "°", [160, 185], 20, M_.rodillaMax, "La pierna de apoyo está estirada.", "Estira la rodilla de la pierna de apoyo.", "") ] },
    hombro_circ: { vista: "de frente", consejo: "Brazo recto, puño cerrado y tronco quieto: el círculo sale solo del hombro, con tensión.", din: true,
      serie: function (c) { var p = c.pts(); return ok(p.sh, p.wr) ? (p.wr.y - p.sh.y) / (dist(p.sh, p.wr) || 1) : null; },
      checks: [
        ck("codo", "Brazo extendido", "°", [160, 185], 25, M_.codo, "El brazo está recto.", "Mantén el brazo recto, sin doblar el codo.", ""),
        ck("tronco", "Tronco quieto", "°", [0, 12], 12, M_.troncoLateral, "El tronco se queda quieto.", "", "Inclinas el tronco: mantén las costillas quietas y mueve solo el hombro.") ] },
    hombro_cruz: { vista: "de frente", consejo: "Brazo estirado a través del pecho y hombro bajo, lejos de la oreja.",
      checks: [
        ck("codo", "Brazo estirado", "°", [150, 185], 30, function (c) { var a = M_.codo({ pts: function () { return c.pts(0); } }), b = M_.codo({ pts: function () { return c.pts(1); } }); var r = [a, b].filter(function (v) { return v != null; }); return r.length ? Math.max.apply(0, r) : null; }, "El brazo está estirado.", "Estira más el brazo que cruzas.", ""),
        ck("hom", "Hombros nivelados", "°", [0, 8], 10, M_.hombros, "Los hombros están nivelados.", "", "Un hombro sube: relájalo y mantenlo lejos de la oreja.") ] },
    pectoral: { vista: "de perfil", consejo: "Codo a la altura del hombro, antebrazo apoyado y paso corto hacia delante hasta notar el pecho.",
      checks: [
        ck("codo", "Codo a 90°", "°", [70, 110], 25, M_.codo, "El codo está a unos 90°.", "Flexiona más el codo hasta unos 90°.", "Abre el codo hasta unos 90°."),
        ck("alt", "Codo a la altura del hombro", "", [0, 0.25], 0.3, function (c) { var p = c.pts(), t = torsoLen(c) || dist(p.sh, p.hip); return ok(p.el, p.sh) && t ? Math.abs(p.el.y - p.sh.y) / t : null; }, "El codo está a la altura del hombro.", "", "Sube o baja el codo hasta la altura del hombro."),
        ck("tronco", "Tronco erguido", "°", [0, 15], 15, M_.tronco, "Mantienes el tronco erguido.", "", "No arquees la espalda: aprieta ligeramente el abdomen.") ] },
    triceps: { vista: "de frente", consejo: "Costillas hacia dentro para no arquear la espalda, y presiona el codo con suavidad.",
      checks: [
        ck("codo", "Codo por encima de la cabeza", "", [0, 5], 0.4, function (c) { var a = c.pts(0), b = c.pts(1), r = []; [a, b].forEach(function (p) { var t = torsoLen(c); if (ok(p.el, p.ear) && t) r.push((p.ear.y - p.el.y) / t); }); return r.length ? Math.max.apply(0, r) : null; }, "El codo está por encima de la cabeza.", "Sube más el codo, por encima de la cabeza.", ""),
        ck("hom", "Hombros nivelados", "°", [0, 10], 12, M_.hombros, "Los hombros están nivelados.", "", "Evita encoger el hombro.") ] },
    sleeper: { vista: "de frente", consejo: "Presión leve: si notas un pinchazo en el hombro, para.",
      checks: [
        ck("codo", "Codo a 90°", "°", [70, 110], 25, M_.codo, "El codo está a unos 90°.", "Flexiona el codo hasta unos 90°.", "Baja el brazo hasta que el codo quede a 90°.") ] },
    manos_espalda: { vista: "de espaldas", consejo: "Mantén la espalda erguida, respira y no tires con fuerza: la toalla ayuda a acercar las manos poco a poco.",
      checks: [
        ck("man", "Distancia entre las manos", "", [0, 0.35], 0.6, M_.manosHueco, "Las manos están cerca o juntas.", "", "Las manos están lejos: usa una toalla y ve acercándolas poco a poco."),
        ck("hom", "Hombros nivelados", "°", [0, 8], 10, M_.hombros, "Los hombros están nivelados.", "", "Un hombro se descoloca: relaja los hombros."),
        ck("tronco", "Espalda erguida", "°", [0, 10], 12, M_.troncoLateral, "La espalda está erguida.", "", "Te inclinas hacia un lado: mantén la espalda recta.") ] },
    deslizamientos: { vista: "de frente", consejo: "Espalda, glúteos y cabeza apoyados en la pared; sube sin arquear la zona lumbar.", din: true,
      serie: function (c) { var p = c.pts(); return ok(p.wr, p.sh) ? (p.sh.y - p.wr.y) / (torsoLen(c) || 1) : null; },
      checks: [ck("tronco", "Espalda pegada", "°", [0, 10], 12, M_.troncoLateral, "La espalda está recta contra la pared.", "", "Despegas el cuerpo de la pared: acércate más y baja las costillas.") ] },
    cuello_inc: { vista: "de frente", consejo: "Deja que el peso de la cabeza haga el estiramiento; no tires de ella.",
      checks: [
        ck("inc", "Inclinación de la cabeza", "°", [15, 50], 20, M_.cuello, "Inclinas bien la cabeza.", "Inclina algo más la oreja hacia el hombro.", "Inclinas demasiado: con un poco basta."),
        ck("hom", "Hombros bajos", "°", [0, 6], 8, M_.hombros, "Los hombros están bajos y nivelados.", "", "Sube el hombro: mantenlo bajo y relajado.") ] },
    cuello_circ: { vista: "de frente", consejo: "Círculo amplio y lento con la nariz, sin elevar los hombros ni forzar el final.", din: true,
      serie: function (c) { var n = c.P(0), a = c.P(11), b = c.P(12); return ok(n, a, b) ? (n.x - mid(a, b).x) / (dist(a, b) || 1) : null; },
      checks: [ck("hom", "Hombros quietos", "°", [0, 6], 8, M_.hombros, "Los hombros se mantienen quietos.", "", "Los hombros suben: relájalos mientras giras el cuello.")] },
    rot_sentado: { vista: "de frente", consejo: "La pelvis queda fija: el giro sale del tronco, un poco más en cada espiración.", din: true,
      serie: function (c) { return M_.rotacion(c); },
      checks: [ck("rot", "Giro del tronco", "", [0.2, 0.9], 0.4, M_.rotacion, "Giras el tronco con la pelvis fija.", "", "Gira un poco más el tronco, sin mover la pelvis.", { modo: "min" })] },
    flex_lat: { vista: "de frente", consejo: "Alarga el brazo hacia arriba y hacia el lado, sin girar el tronco ni inclinarte hacia delante.",
      checks: [
        ck("lat", "Inclinación lateral", "°", [12, 45], 20, M_.troncoLateral, "Inclinas bien el tronco hacia el lado.", "Inclínate algo más hacia el lado.", "Te inclinas demasiado: baja con control."),
        ck("rot", "Sin girar el tronco", "", [0.9, 3], 0.4, M_.rotacion, "El tronco no gira.", "", "") ] },
    puente: { vista: "de perfil", consejo: "Empuja con los talones, aprieta los glúteos 2 s arriba y baja vértebra a vértebra.", din: true,
      serie: function (c) { var p = c.pts(); return ok(p.sh, p.hip, p.kn) ? ang(p.sh, p.hip, p.kn) : null; },
      checks: [
        ck("alin", "Hombros, cadera y rodillas alineados", "°", [160, 185], 30, function (c) { var p = c.pts(); return ok(p.sh, p.hip, p.kn) ? ang(p.sh, p.hip, p.kn) : null; }, "Hombros, cadera y rodillas quedan alineados.", "Sube más la cadera hasta alinear hombros, cadera y rodillas.", "Subes demasiado y arqueas la lumbar: baja un poco y aprieta glúteos y abdomen.", { modo: "max" }),
        ck("rod", "Rodillas flexionadas", "°", [70, 120], 25, M_.rodilla, "Las rodillas están a un ángulo adecuado.", "Acerca los pies a los glúteos.", "Acerca los pies a los glúteos: están muy lejos.") ] },
    marcha: { vista: "de perfil", consejo: "Rodillas a la altura de la cadera y braceo amplio; sube el ritmo poco a poco.", din: true,
      serie: function (c) { return M_.rodillaAltura(c); },
      checks: [
        ck("alt", "Altura de la rodilla", "%", [-15, 200], 40, M_.rodillaAltura, "Subes las rodillas a la altura de la cadera.", "Sube más las rodillas, hasta la altura de la cadera.", "", { modo: "max" }),
        ck("tronco", "Tronco erguido", "°", [0, 12], 15, M_.tronco, "Mantienes el tronco erguido.", "", "No te inclines hacia atrás ni hacia delante: mantén el pecho alto.") ] },
    balanceo: { vista: "de perfil", consejo: "Pelvis estable y tronco erguido; aumenta la amplitud poco a poco, sin llegar al límite.", din: true,
      serie: function (c) { var a = c.pts(0), b = c.pts(1), r = [a, b].filter(function (p) { return ok(p.hip, p.kn); }).map(function (p) { return Math.atan2(p.kn.x - p.hip.x, p.kn.y - p.hip.y) * 180 / Math.PI; }); return r.length ? r.reduce(function (x, y) { return Math.abs(y) > Math.abs(x) ? y : x; }) : null; },
      checks: [
        ck("rod", "Rodilla extendida", "°", [155, 185], 25, M_.rodillaMax, "Mantienes la pierna estirada.", "Estira la rodilla de la pierna que balanceas.", ""),
        ck("tronco", "Tronco quieto", "°", [0, 12], 15, M_.tronco, "El tronco se queda erguido.", "", "El tronco se mueve con la pierna: apóyate en la pared y mantén la pelvis estable.") ] },
    balanceo_lat: { vista: "de frente", consejo: "Tronco erguido; cruza por delante del cuerpo y aumenta la amplitud poco a poco.", din: true,
      serie: function (c) { var r = [0, 1].map(function (s) { var p = c.pts(s); return ok(p.hip, p.an) ? (p.an.x - p.hip.x) / (dist(p.hip, p.an) || 1) : null; }).filter(function (v) { return v != null; }); return r.length ? r.reduce(function (x, y) { return Math.abs(y) > Math.abs(x) ? y : x; }) : null; },
      checks: [ck("tronco", "Tronco erguido", "°", [0, 10], 12, M_.troncoLateral, "El tronco se queda erguido.", "", "Te inclinas con la pierna: mantén el tronco recto.")] },
    n9090: { vista: "de perfil", consejo: "Cambia de lado girando las piernas, con el tronco erguido y sin apoyar las manos si puedes.", din: true,
      serie: function (c) { return M_.rodillaMin(c); },
      checks: [
        ck("rod", "Rodilla a 90°", "°", [70, 115], 25, M_.rodillaMin, "La rodilla queda a unos 90°.", "Flexiona más la rodilla hasta unos 90°.", "Abre algo más la rodilla hasta unos 90°."),
        ck("tronco", "Tronco erguido", "°", [0, 20], 20, M_.tronco, "Mantienes el tronco erguido.", "", "Sube el pecho y mantén el tronco erguido.") ] },
    suelo_flex: { vista: "de perfil", consejo: "Respira lento y sin prisa; la posición debe ser cómoda y estable.",
      checks: [ck("rod", "Rodillas flexionadas", "°", [65, 125], 30, M_.rodillaMin, "Las rodillas están flexionadas como pide el ejercicio.", "Flexiona algo más las rodillas.", "Acerca los pies a los glúteos.")] },
    general: { vista: "de perfil o de frente", consejo: "", checks: [] }
  };

  var MAPA = [
    [/sentadilla|malasana|cossack/, "sentadilla"], [/bisagra|flexion adelante de pie|gusano/, "bisagra"],
    [/zancada|flexor de cadera|couch/, "zancada"], [/gemelo/, "gemelo"], [/soleo/, "soleo"], [/rodilla a la pared/, "rodpared"],
    [/isquiotibiales tumbado|isometrico de isquiotibiales|isquiotibiales.*contraccion|mantenimiento activo|elevacion activa/, "isquio_supino"],
    [/isquiotibiales|sit-and-reach|straddle|apertura de piernas|flexion adelante sentado/, "sentado_flex"], [/mariposa/, "mariposa"],
    [/figura 4/, "figura4"], [/gato-vaca|cuadrupedia/, "cuadrupedia"], [/nino/, "nino"], [/seiza|sentado sobre los talones/, "seiza"],
    [/cuadriceps boca abajo|pnf de cuadriceps/, "prono_cuad"], [/esfinge/, "esfinge"], [/cuadriceps de pie/, "cuad_pie"],
    [/circulos articulares de hombro/, "hombro_circ"], [/hombro posterior/, "hombro_cruz"], [/pectoral/, "pectoral"], [/triceps/, "triceps"],
    [/sleeper/, "sleeper"], [/agarre de manos|mano a mano/, "manos_espalda"], [/deslizamientos/, "deslizamientos"],
    [/inclinacion lateral de cuello/, "cuello_inc"], [/circulos lentos de cuello/, "cuello_circ"], [/rotacion toracica sentado/, "rot_sentado"],
    [/flexion lateral de tronco/, "flex_lat"], [/puente de gluteo/, "puente"], [/marcha/, "marcha"],
    [/balanceo lateral/, "balanceo_lat"], [/balanceo de pierna/, "balanceo"], [/transiciones 90/, "n9090"], [/respiracion/, "suelo_flex"]
  ];
  function perfilDe(nombre) { var n = norm(nombre); for (var i = 0; i < MAPA.length; i++) if (MAPA[i][0].test(n)) return MAPA[i][1]; return "general"; }

  /* ---------- evaluación ---------- */
  function puntuar(ch, v) {                  // 1 si está en el rango ideal; baja linealmente fuera de él
    if (v >= ch.ideal[0] && v <= ch.ideal[1]) return 1;
    var d = v < ch.ideal[0] ? ch.ideal[0] - v : v - ch.ideal[1];
    return Math.max(0, 1 - d / (ch.tol || 1));
  }
  function mediana(a) { var b = a.slice().sort(function (x, y) { return x - y; }); return b[Math.floor((b.length - 1) / 2)]; }
  function desv(a) { var m = a.reduce(function (x, y) { return x + y; }, 0) / a.length; return Math.sqrt(a.reduce(function (x, y) { return x + Math.pow(y - m, 2); }, 0) / a.length); }
  function valorCheck(ch, vals) {            // vals: valores del check en todos los fotogramas válidos
    if (ch.modo === "max") return Math.max.apply(0, vals);
    if (ch.modo === "min") return Math.min.apply(0, vals);
    return mediana(vals);
  }

  /* ---------- suavizado sin retardo ----------
     Una vez grabado el vídeo se pueden usar fotogramas de antes y de después: media ponderada (gaussiana en el tiempo,
     más peso a los puntos que se ven bien). Así los puntos siguen el cuerpo sin temblar y sin ir por detrás. */
  function suavizar(marcos, sigma) {
    sigma = sigma || 0.07;
    var n = marcos.length, hayT = marcos.some(function (m) { return m.t != null; });
    var T = marcos.map(function (m, i) { return hayT ? (m.t == null ? 0 : m.t) : i * 0.066; });
    return marcos.map(function (m, i) {
      if (!m.lm) return m;
      var lm = m.lm.map(function (p, k) {
        var sx = 0, sy = 0, sw = 0, a = function (j) {
          var q = marcos[j].lm && marcos[j].lm[k]; if (!q) return false;
          var dt = T[i] - T[j]; if (Math.abs(dt) > 3 * sigma) return false;
          var vis = q.visibility == null ? 1 : q.visibility; if (vis < 0.15) return true;
          var w = Math.exp(-dt * dt / (2 * sigma * sigma)) * vis; sx += q.x * w; sy += q.y * w; sw += w; return true;
        };
        for (var j = i; j >= 0; j--) if (!a(j) && Math.abs(T[i] - T[j]) > 3 * sigma) break;
        for (j = i + 1; j < n; j++) if (!a(j) && Math.abs(T[i] - T[j]) > 3 * sigma) break;
        return sw > 0 ? { x: sx / sw, y: sy / sw, z: p.z, visibility: p.visibility } : p;
      });
      return Object.assign({}, m, { lm: lm });
    });
  }

  var fmt = function (ch, v) { return ch.u === "°" ? F0(v) + "°" : ch.u === "%" ? F0(v) + " %" : (Math.round(v * 100) / 100) + ""; };
  function idealTxt(ch) {
    var a = ch.ideal[0], b = ch.ideal[1], u = ch.u === "°" ? "°" : ch.u === "%" ? " %" : "", r = function (x) { return ch.u ? F0(x) : Math.round(x * 100) / 100; };
    if (a <= -90) return "hasta " + r(b) + u;
    if ((ch.u === "°" && b >= 175) || (ch.u === "%" && b >= 150) || b >= 999) return "desde " + r(a) + u;
    return r(a) + "–" + r(b) + u;
  }
  function momentoPeor(ch, vals) {            // índice del fotograma donde peor se ve el fallo
    var bi = 0, bd = -1;
    vals.forEach(function (x, i) {
      var d = ch.modo === "max" ? x : ch.modo === "min" ? -x : (x < ch.ideal[0] ? ch.ideal[0] - x : (x > ch.ideal[1] ? x - ch.ideal[1] : 0));
      if (d > bd) { bd = d; bi = i; }
    });
    return bi;
  }

  // marcos = [{lm, t?}], w, h; opciones: {perfil, descripcion, tipo, ritmo (s/rep), duracion (s), toma: {incl, luz}}
  function analizar(marcos, w, h, o) {
    var fam = FAM[o.perfil] || FAM.general, validos = 0, porCk = {}, porT = {}, serie = [], cen = [], vis = [], giros = [];
    marcos.forEach(function (m) {
      if (!m.lm) return;
      var c = mk(m.lm, w, h), t = torsoLen(c), cuerpo = [11, 12, 23, 24].filter(function (i) { return c.P(i).v >= 0.3; }).length >= 2;
      if (!cuerpo) return;
      validos++; vis.push((Math.max(c.P(11).v, c.P(12).v) + Math.max(c.P(23).v, c.P(24).v)) / 2);   // basta con ver el lado cercano
      if (t && ok(c.P(11), c.P(12))) giros.push(dist(c.P(11), c.P(12)) / t);
      fam.checks.forEach(function (ch) { var v = ch.fn(c); if (v != null && isFinite(v)) { (porCk[ch.id] = porCk[ch.id] || []).push(v); (porT[ch.id] = porT[ch.id] || []).push(m.t == null ? null : m.t); } });
      if (fam.serie) { var s = fam.serie(c); if (s != null && isFinite(s)) serie.push(s); }
      var mh = mid(c.P(23), c.P(24)); if (ok(mh) && t) cen.push({ x: mh.x / t, y: mh.y / t });
    });
    if (!validos) return { ok: false, motivo: "No te he visto bien. Colócate en el encuadre, " + fam.vista + ", y que se vea el cuerpo entero." };
    var bien = [], corregir = [], datos = [], detalle = [], suma = 0, pesos = 0;
    fam.checks.forEach(function (ch) {
      var vals = porCk[ch.id]; if (!vals || vals.length < Math.max(1, Math.floor(validos / 3))) return;
      var v = valorCheck(ch, vals), s = puntuar(ch, v); suma += s; pesos++;
      var txt = fmt(ch, v), est = s >= 0.85 ? "ok" : (s >= 0.5 ? "cerca" : "mal");
      datos.push([ch.n, txt]);
      var det = { n: ch.n, v: txt, ideal: idealTxt(ch), est: est };
      if (s >= 0.85) bien.push(ch.bien);
      else {
        var low = v < ch.ideal[0], como = low ? ch.bajo : ch.alto;
        if (como) {
          var k = momentoPeor(ch, vals), tm = porT[ch.id][k];
          det.tm = tm; corregir.push({ t: ch.n, v: txt, c: como, ideal: idealTxt(ch), est: est, s: s, tm: tm, sentido: low ? "bajo" : "alto" });
        } else { bien.push(ch.bien); det.est = "ok"; }
      }
      detalle.push(det);
    });
    var extra = [];
    // Vídeo: estabilidad, repeticiones y ritmo
    if (o.tipo === "video") {
      if (fam.din && serie.length > 6) {
        var mn = Math.min.apply(0, serie), mx = Math.max.apply(0, serie), rango = mx - mn;
        var sm = serie.map(function (_, i) { var a = serie.slice(Math.max(0, i - 1), i + 2); return a.reduce(function (x, y) { return x + y; }, 0) / a.length; });
        var umb = mn + 0.5 * rango, reps = 0, arriba = sm[0] > umb;
        sm.forEach(function (x) { if (!arriba && x > mn + 0.65 * rango) { arriba = true; reps++; } else if (arriba && x < mn + 0.35 * rango) arriba = false; });
        if (reps >= 1) {
          datos.push(["Repeticiones detectadas", String(reps)]);
          detalle.push({ n: "Repeticiones detectadas", v: String(reps), ideal: "", est: "ok" });
          if (o.ritmo && o.duracion) {
            var per = o.duracion / reps, pt = (Math.round(per * 10) / 10) + " s/rep", it = "unos " + o.ritmo + " s/rep";
            if (per < o.ritmo * 0.6) { corregir.push({ t: "Ritmo", v: pt, ideal: it, est: "mal", s: 0.4, tm: null, sentido: "alto", c: "Vas demasiado rápido: el ejercicio pide unos " + o.ritmo + " s por repetición. Baja y sube con control." }); detalle.push({ n: "Ritmo", v: pt, ideal: it, est: "mal" }); }
            else if (per > o.ritmo * 1.8) { corregir.push({ t: "Ritmo", v: pt, ideal: it, est: "mal", s: 0.4, tm: null, sentido: "bajo", c: "Vas muy lento para el ritmo indicado (unos " + o.ritmo + " s por repetición). Intenta seguir los toques del cronómetro." }); detalle.push({ n: "Ritmo", v: pt, ideal: it, est: "mal" }); }
            else { bien.push("Buen ritmo: vas acorde con el cronómetro."); detalle.push({ n: "Ritmo", v: pt, ideal: it, est: "ok" }); }
          }
        } else if (rango > 0) { extra.push("No he detectado repeticiones completas: haz el movimiento con más amplitud."); }
      } else if (!fam.din && cen.length > 6) {
        var mov = Math.max(desv(cen.map(function (p) { return p.x; })), desv(cen.map(function (p) { return p.y; }))), mt = (Math.round(mov * 100) / 100) + "";
        datos.push(["Movimiento durante la postura", mt]);
        if (mov > 0.08) { corregir.push({ t: "Estabilidad", v: "se mueve", ideal: "casi quieto", est: "mal", s: 0.4, tm: null, sentido: "alto", c: "Te mueves bastante durante la postura: mantén la posición quieta, sin rebotes, respirando lento." }); detalle.push({ n: "Movimiento durante la postura", v: mt, ideal: "menos de 0,08", est: "mal" }); }
        else { bien.push("Mantienes la postura estable, sin rebotes."); detalle.push({ n: "Movimiento durante la postura", v: mt, ideal: "menos de 0,08", est: "ok" }); }
      }
    }
    corregir.sort(function (a, b) { return a.s - b.s; });             // lo más importante primero
    var punt = pesos ? Math.round(suma / pesos * 100) : null;      // sin reglas específicas no hay puntuación
    if (punt != null && o.tipo === "video" && corregir.some(function (x) { return x.t === "Estabilidad" || x.t === "Ritmo"; })) punt = Math.max(0, punt - 10);

    /* fiabilidad de la toma: luz, visibilidad, inclinación del móvil y colocación respecto a la cámara */
    var visMin = vis.length ? mediana(vis) : 0, pen = 0, aviso = [], toma = o.toma || {}, giro = giros.length ? mediana(giros) : null;
    if (visMin < 0.5) { pen += 1; aviso.push("Te veo con poca seguridad: mejora la luz y aléjate un poco para que se vea el cuerpo entero."); }
    if (toma.luz != null && toma.luz < 45) { pen += 1; aviso.push("Había poca luz: sitúate frente a una ventana o enciende una luz."); }
    if (toma.incl != null) {
      if (toma.incl > 15) { pen += 2; aviso.push("El móvil estaba muy inclinado (" + Math.round(toma.incl) + "°): apóyalo recto, a la altura de la cadera."); }
      else if (toma.incl > 8) { pen += 1; aviso.push("El móvil estaba algo inclinado (" + Math.round(toma.incl) + "°): apóyalo más recto."); }
    }
    if (giro != null) {
      if (/perfil/.test(fam.vista) && !/frente/.test(fam.vista)) {
        if (giro > 0.65) { pen += 2; aviso.push("Estabas casi de frente a la cámara: este ejercicio se revisa de perfil."); }
        else if (giro > 0.45) { pen += 1; aviso.push("Gírate un poco más de perfil para que las medidas sean más fiables."); }
      } else if (/frente|espaldas/.test(fam.vista) && giro < 0.45) { pen += 1; aviso.push("Colócate más de frente a la cámara para medir bien este ejercicio."); }
    }
    if (marcos.length > 5 && validos / marcos.length < 0.6) { pen += 1; aviso.push("Solo me has salido bien en " + Math.round(validos / marcos.length * 100) + " % de la toma: que se te vea el cuerpo entero todo el rato."); }
    var fiab = { nivel: pen === 0 ? "Alta" : (pen <= 2 ? "Media" : "Baja"), pen: pen, avisos: aviso.slice(), incl: toma.incl };
    if (!pesos) aviso.push("Para este ejercicio la app solo comprueba que se te vea y la estabilidad. Sigue las pistas del ejercicio y compara con el vídeo de ejemplo.");
    if (fiab.nivel === "Baja" && punt != null) aviso.push("La toma es poco fiable: repítela antes de fiarte de la puntuación.");

    /* consejos */
    var consejo = fam.consejo || (o.descripcion || "").split(/(?<=\.)\s/).slice(1, 3).join(" ");
    var generales = ["Estira hasta notar tensión, nunca dolor: si algo pincha, afloja."];
    if (o.tipo === "video" && fam.din) generales.push("Sigue el ritmo del cronómetro y respira con el movimiento: espira al ir más profundo.");
    else generales.push("Mantén la posición quieta y respira lento; con cada espiración puedes ceder un poco más.");
    generales.push("Corrige un punto cada vez y repite la revisión: así ves si mejora.");
    var etiqueta = punt == null ? "Revisión general" : punt >= 85 ? "¡Muy buena técnica!" : (punt >= 65 ? "Buena, con detalles que pulir" : (punt >= 40 ? "Mejorable: revisa los puntos" : "Revisa la postura con calma"));
    return { ok: true, puntuacion: punt, etiqueta: etiqueta, bien: bien, corregir: corregir, consejo: consejo, datos: datos, detalle: detalle, avisos: aviso.concat(extra),
             fiab: fiab, generales: generales, perfil: o.perfil, vista: fam.vista, fotogramas: validos + "/" + marcos.length };
  }

  return { analizar: analizar, suavizar: suavizar, perfilDe: perfilDe, FAM: FAM, mk: mk, fotoVista: function (p) { return (FAM[p] || FAM.general).vista; } };
})();
