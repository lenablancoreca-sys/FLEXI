/* FLEXI · medición con la cámara.
   Detección: MediaPipe Pose Landmarker (modelo "full": 4× más ligero que "heavy", arranca en 1-2 s; 33 puntos del cuerpo) + Hand Landmarker (21 puntos por mano).
   Todo se ejecuta en el propio móvil: las imágenes no se suben a ningún sitio. */
window.FlexiMedir = (function () {
  var CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  var MODELO_POSE = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task";
  var MODELO_MANO = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
  // Proporciones antropométricas medias (fracción de la altura) para pasar de píxeles a centímetros.
  var K = { hombros: 0.245, torso: 0.30, muslo: 0.245, tibia: 0.246, pierna: 0.49 };
  var L = { HI: 11, HD: 12, EI: 13, ED: 14, MI: 15, MD: 16, DI: 19, DD: 20, CI: 23, CD: 24 };

  /* ---------- cálculos (sin dependencias, se pueden probar con puntos inventados) ---------- */
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function ang(a, b, c) {                       // ángulo en b, en grados
    var v1 = [a.x - b.x, a.y - b.y], v2 = [c.x - b.x, c.y - b.y];
    var cos = (v1[0] * v2[0] + v1[1] * v2[1]) / ((Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1])) || 1);
    return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  }
  function inclinacion(a, b) { var g = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI); return Math.min(g, 180 - g); }
  function caja(pts) {
    var xs = pts.map(function (p) { return p.x; }), ys = pts.map(function (p) { return p.y; });
    return { x0: Math.min.apply(0, xs), x1: Math.max.apply(0, xs), y0: Math.min.apply(0, ys), y1: Math.max.apply(0, ys) };
  }
  function huecoCajas(a, b) {          // >0: distancia entre las cajas de las manos; <0: profundidad del solape
    var dx = Math.max(a.x0 - b.x1, b.x0 - a.x1), dy = Math.max(a.y0 - b.y1, b.y0 - a.y1);
    if (dx < 0 && dy < 0) return Math.max(dx, dy);
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  }
  var sgn = function (v) { return v < 0 ? -1 : 1; };

  /* ---------- suavizado temporal (filtro One Euro) ----------
     Quita el temblor de los puntos entre fotogramas sin retrasar los movimientos rápidos:
     con poco movimiento filtra mucho; al moverte, el filtro se abre. */
  function OneEuro(minc, beta) { this.minc = minc; this.beta = beta; this.x = null; this.dx = 0; this.t = null; }
  OneEuro.prototype.f = function (v, t) {
    if (this.t === null) { this.x = v; this.t = t; return v; }
    var dt = Math.max(1e-3, (t - this.t) / 1000), a = function (c) { return 1 / (1 + (1 / (2 * Math.PI * c)) / dt); };
    this.dx += a(1) * ((v - this.x) / dt - this.dx);
    this.x += a(this.minc + this.beta * Math.abs(this.dx)) * (v - this.x); this.t = t; return this.x;
  };
  function Suavizador() { this.f = {}; }
  Suavizador.prototype.uno = function (clave, v, t) { var f = this.f[clave] || (this.f[clave] = new OneEuro(1.0, 8)); return f.f(v, t); };
  Suavizador.prototype.datos = function (d, t) {         // -> copia de {pose, manos} con los puntos suavizados
    var s = this, pose = d.pose && d.pose.map(function (p, i) { return { x: s.uno("p" + i + "x", p.x, t), y: s.uno("p" + i + "y", p.y, t), z: p.z, visibility: p.visibility }; });
    var manos = (d.manos || []).slice().sort(function (a, b) { return a[0].x - b[0].x; }).map(function (mano, h) {   // identidad estable: de izquierda a derecha
      return mano.map(function (p, j) { return { x: s.uno("h" + h + "_" + j + "x", p.x, t), y: s.uno("h" + h + "_" + j + "y", p.y, t), z: p.z }; });
    });
    return { pose: pose, manos: manos };
  };

  /* ---------- inclinación del móvil (acelerómetro): la cámara debe mirar en horizontal ----------
     Si el móvil está inclinado hacia arriba o abajo, las distancias verticales salen deformadas. */
  var INCL = { v: null, activo: false };
  function activarInclinacion() {
    if (INCL.activo) return Promise.resolve(true);
    return new Promise(function (ok) {
      try {
        if (typeof DeviceMotionEvent === "undefined") return ok(false);
        var poner = function () {
          window.addEventListener("devicemotion", function (e) {
            var g = e.accelerationIncludingGravity; if (!g || g.z == null) return;
            var n = Math.hypot(g.x, g.y, g.z); if (n < 5) return;
            INCL.v = Math.abs(Math.asin(Math.max(-1, Math.min(1, g.z / n))) * 180 / Math.PI);
          });
          INCL.activo = true; ok(true);
        };
        if (DeviceMotionEvent.requestPermission) DeviceMotionEvent.requestPermission().then(function (s) { s === "granted" ? poner() : ok(false); }, function () { ok(false); });
        else poner();
      } catch (e) { ok(false); }
    });
  }
  function inclinacion_movil() { return FlexiMedir._incl ? FlexiMedir._incl() : INCL.v; }

  var F1 = function (v) { return v.toFixed(1); };

  /* Cada test define: pasos (instrucciones), req (grupos de puntos que deben verse), manos (usa detector de manos),
     gauge (rango, cortes y textos) y ev(ctx) -> {puntos, valor, texto, extras, postura}. */
  var TESTS = {
    rodillas_talones: {
      perfil: true,
      pasos: "Apoya el móvil a unos 2 m y colócate de perfil. Ponte de rodillas con los empeines apoyados y siéntate sobre los talones, sin apoyar las manos. Mantén la posición. Se mide desde el punto más bajo del glúteo hasta el punto más alto del talón.",
      req: [[23, 24], [25, 26], [27, 28]], sd: 1.5,
      gauge: { min: 0, max: 25, cortes: [2.5, 9], mejorAlto: false, textos: ["Sobre los talones", "A menos de un puño", "A más de un puño"] },
      ev: function (c) {
        var s = c.lado([23, 25, 27]), hip = c.P(23 + s), kn = c.P(25 + s), an = c.P(27 + s), he = c.P(29 + s), to = c.P(31 + s);
        var muslo = dist(hip, kn); if (muslo < c.alto * 0.04) return { ok: false, motivo: "Estás demasiado lejos. Acércate un poco al móvil." };
        var cmPx = K.muslo * c.H / muslo, flex = ang(hip, kn, an), atras = -sgn(kn.x - hip.x);
        // Las referencias no son los centros de las articulaciones: el punto del glúteo es el más bajo (≈ 24 % del muslo por debajo
        // de la cadera, algo hacia atrás) y el del talón es el más alto (≈ 6 % del muslo por encima del punto del talón).
        var glu = { x: hip.x + atras * 0.10 * muslo, y: hip.y + 0.24 * muslo }, base = he.v >= 0.3 ? he : an, tal = { x: base.x, y: base.y - 0.06 * muslo };
        var cm = Math.max(0, dist(glu, tal) * cmPx);
        return { puntos: cm <= 2.5 ? 3 : (cm <= 9 ? 2 : 1), valor: cm, texto: cm <= 2.5 ? "glúteos sobre los talones" : F1(cm) + " cm del glúteo al talón",
          postura: flex <= 110, refs: [glu, tal],
          extras: [["Glúteo (punto más bajo) – talón (punto más alto)", F1(cm) + " cm"], ["Flexión de rodilla", Math.round(flex) + "°"], ["Tobillo (empeine)", Math.round(ang(kn, an, to)) + "°"]] };
      }
    },
    lunge: {
      perfil: true,
      pasos: "Apoya el móvil a unos 2 m y colócate de perfil, con los pies a 10 cm de una pared. Lleva la rodilla hacia la pared sin levantar el talón. Mantén la mejor posición unos segundos. Se mide desde la punta del pie hasta el punto más adelantado de la rodilla.",
      req: [[23, 24], [25, 26], [27, 28]], sd: 1.0,
      gauge: { min: -5, max: 18, cortes: [4, 10], mejorAlto: true, textos: ["Lejos", "Me aproximo", "Toco la pared"] },
      ev: function (c) {
        var mejor = null;
        [0, 1].forEach(function (s) {
          var kn = c.P(25 + s), an = c.P(27 + s), to = c.P(31 + s);
          if (kn.v < 0.3 || an.v < 0.3 || to.v < 0.3) return;
          var dir = sgn(to.x - an.x), sh = dist(kn, an); if (sh < c.alto * 0.04) return;
          var cmPx = K.tibia * c.H / sh, adv = (kn.x - to.x) * dir * cmPx + 5.5;   // +5,5 cm: de la articulación al punto más adelantado de la rodilla (rótula)
          if (!mejor || adv > mejor.adv) mejor = { s: s, adv: adv, kn: kn, an: an, to: to, dir: dir, cmPx: cmPx };
        });
        if (!mejor) return { ok: false, motivo: "No veo bien tu pierna y tu pie. Colócate de perfil y que se vea el pie entero." };
        var he = c.P(29 + mejor.s), pie = dist(he, mejor.to) || 1, talonArriba = he.v >= 0.3 && (mejor.to.y - he.y) / pie > 0.25;
        var tibia = Math.atan2((mejor.kn.x - mejor.an.x) * mejor.dir, mejor.an.y - mejor.kn.y) * 180 / Math.PI;
        return { puntos: mejor.adv >= 10 ? 3 : (mejor.adv >= 4 ? 2 : 1), valor: mejor.adv, texto: F1(mejor.adv) + " cm de rodilla pasada los dedos", refs: [{ x: mejor.kn.x + mejor.dir * 5.5 / mejor.cmPx, y: mejor.kn.y }, mejor.to],
          postura: !talonArriba,
          extras: [["Rótula – punta del pie", F1(mejor.adv) + " cm"], ["Inclinación de la tibia", Math.round(tibia) + "°"], ["Talón", talonArriba ? "levantado" : "apoyado"]] };
      }
    },
    sit_reach: {
      perfil: true,
      pasos: "Apoya el móvil a unos 2 m, en horizontal, y colócate de perfil. Siéntate con las piernas extendidas y llega con las manos hacia la punta de los pies. Mantén la mejor posición unos segundos. Se mide desde la punta de tus dedos hasta la punta de tus pies.",
      req: [[11, 12], [23, 24], [25, 26], [27, 28]], sd: 0.08,
      gauge: { min: 0, max: 1.2, cortes: [0.2, 0.95], mejorAlto: true, textos: ["No paso rodillas", "Entre rodillas y pies", "Toco los pies"] },
      ev: function (c) {
        var s = c.lado([23, 25, 27]), hip = c.P(23 + s), kn = c.P(25 + s), an = c.P(27 + s), to = c.P(31 + s);
        var largo = dist(hip, an); if (largo < c.alto * 0.08) return { ok: false, motivo: "Estás demasiado lejos o no veo tus piernas enteras." };
        var dir = sgn(to.x - kn.x), den = (to.x - kn.x) * dir || 1;
        var manos = [c.punta(0), c.punta(1)].filter(function (p) { return p.v >= 0.3; });      // punta de los dedos
        if (!manos.length) return { ok: false, motivo: "No veo tus manos. Que se vean durante todo el movimiento." };
        var m = manos.reduce(function (a, b) { return (b.x * dir > a.x * dir) ? b : a; });
        var t = (m.x - kn.x) * dir / den, cmPx = K.pierna * c.H / largo, hastaPies = (m.x - to.x) * dir * cmPx, flex = ang(hip, kn, an);
        return { puntos: t >= 0.95 ? 3 : (t >= 0.2 ? 2 : 1), valor: t, texto: (hastaPies >= 0 ? "pasas los pies " : "faltan ") + F1(Math.abs(hastaPies)) + " cm",
          postura: flex >= 150, refs: [m, to],
          extras: [[hastaPies >= 0 ? "Pasas la punta de los pies" : "Hasta la punta de los pies", F1(Math.abs(hastaPies)) + " cm"], ["Extensión de rodilla", Math.round(flex) + "°"]] };
      }
    },
    ely: {
      perfil: true,
      pasos: "Apoya el móvil a unos 2 m, en horizontal, y túmbate boca abajo de perfil. Con las piernas extendidas, dobla una rodilla y lleva el talón hacia el glúteo, ayudándote con los brazos. Mantén la mejor posición unos segundos. Se mide desde el talón hasta la superficie del glúteo.",
      req: [[23, 24], [25, 26], [27, 28]], sd: 2.5,
      gauge: { min: 0, max: 45, cortes: [3, 12], mejorAlto: false, textos: ["Toco el glúteo", "Cerca", "No llego"] },
      ev: function (c) {
        var pierna = function (s) { return { hip: c.P(23 + s), kn: c.P(25 + s), an: c.P(27 + s), he: c.P(29 + s) }; };
        var a = pierna(0), b = pierna(1), ok = function (l) { return l.hip.v >= 0.3 && l.kn.v >= 0.3 && l.an.v >= 0.3; };
        var cand = [a, b].filter(ok);
        if (!cand.length) return { ok: false, motivo: "No veo bien tus piernas. Colócate de perfil y que se vean enteras." };
        var f = cand.reduce(function (x, y) { return ang(y.hip, y.kn, y.an) < ang(x.hip, x.kn, x.an) ? y : x; }), e = f === a ? b : a;
        var muslo = dist(f.hip, f.kn); if (muslo < c.alto * 0.04) return { ok: false, motivo: "Estás demasiado lejos. Acércate un poco al móvil." };
        var flex = ang(f.hip, f.kn, f.an), cmPx = K.muslo * c.H / muslo, base = f.he.v >= 0.3 ? f.he : f.an;
        // Referencia del glúteo: su superficie (≈ 18 % del muslo por encima del centro de la cadera, tumbado boca abajo); la del talón, el propio talón.
        var glu = { x: f.hip.x, y: f.hip.y - 0.18 * muslo }, cm = Math.max(0, dist(glu, base) * cmPx);
        var apoyo = e.kn.v >= 0.3 ? e.kn : f.kn, elevada = (apoyo.y - f.hip.y) / muslo > 0.4;
        return { puntos: cm <= 3 ? (elevada ? 2 : 3) : (cm <= 12 ? 2 : 1), valor: cm, texto: F1(cm) + " cm de talón a glúteo" + (elevada ? ", cadera levantada" : ""),
          postura: flex < 130, refs: [glu, base],
          extras: [["Talón–superficie del glúteo", F1(cm) + " cm"], ["Flexión de rodilla", Math.round(flex) + "°"], ["Cadera", elevada ? "levantada" : "apoyada"]] };
      }
    },
    thomas: {
      perfil: true,
      pasos: "Apoya el móvil a unos 2 m, en horizontal. Túmbate de perfil en el borde de una cama o mesa, lleva las rodillas al pecho y extiende una pierna dejando el muslo apoyado. Agarra la otra rodilla. Mantén la mejor posición unos segundos.",
      req: [[11, 12], [23, 24], [25, 26]], sd: 8,
      gauge: { min: 100, max: 190, cortes: [140, 165], mejorAlto: true, textos: ["No apoya", "Casi", "Muslo apoyado"] },
      ev: function (c) {
        var sh = [c.P(11), c.P(12)].reduce(function (a, b) { return b.v > a.v ? b : a; });
        var legs = [0, 1].map(function (s) { var hip = c.P(23 + s), kn = c.P(25 + s); return { hip: hip, kn: kn, a: ang(sh, hip, kn), v: Math.min(hip.v, kn.v) }; }).filter(function (l) { return l.v >= 0.3; });
        if (legs.length < 2) return { ok: false, motivo: "No veo las dos rodillas. Colócate de perfil y que se vean las dos piernas." };
        legs.sort(function (x, y) { return y.a - x.a; });
        var cuelga = legs[0].a, sujeta = legs[1].a, apoya = cuelga >= 165;
        return { puntos: apoya ? (sujeta <= 70 ? 3 : 2) : 1, valor: cuelga, texto: "muslo a " + Math.round(180 - cuelga) + "° de la mesa",
          postura: sujeta <= 110,
          extras: [["Muslo respecto a la mesa", Math.round(Math.max(0, 180 - cuelga)) + "°"], ["Rodilla al pecho (cadera)", Math.round(sujeta) + "°"], ["Muslo apoyado", apoya ? "sí" : "no"]] };
      }
    },
    flexion_pie: {
      perfil: true,
      pasos: "Apoya el móvil a unos 2 m y colócate de perfil, de pie. Con las manos por la parte de atrás de las piernas, baja las manos todo lo que puedas arqueando la espalda. Mantén la posición más baja unos segundos. Se mide con la punta de tus dedos respecto a la rodilla.",
      req: [[23, 24], [25, 26], [27, 28]], sd: 0.12,
      gauge: { min: -0.8, max: 1.0, cortes: [-0.15, 0.15], mejorAlto: true, textos: ["Sobre rodillas", "En rodillas", "Bajo rodillas"] },
      ev: function (c) {
        var s = c.lado([23, 25, 27]), hip = c.P(23 + s), kn = c.P(25 + s), an = c.P(27 + s);
        var sh = dist(kn, an); if (sh < c.alto * 0.04) return { ok: false, motivo: "Estás demasiado lejos. Acércate un poco al móvil." };
        var manos = [c.punta(0), c.punta(1)].filter(function (p) { return p.v >= 0.3; });      // punta de los dedos
        if (!manos.length) return { ok: false, motivo: "No veo tus manos. Que se vean durante todo el movimiento." };
        var m = manos.reduce(function (a, b) { return b.y > a.y ? b : a; });
        var t = (m.y - kn.y) / (an.y - kn.y), cm = (m.y - kn.y) * (K.tibia * c.H / sh), recta = ang(hip, kn, an);
        return { puntos: t >= 0.15 ? 3 : (t >= -0.15 ? 2 : 1), valor: t, texto: (cm >= 0 ? "manos " + F1(cm) + " cm bajo la rodilla" : "manos " + F1(-cm) + " cm sobre la rodilla"),
          postura: recta >= 160, refs: [m, kn],
          extras: [["Dedos respecto a la rodilla", (cm >= 0 ? "+" : "−") + F1(Math.abs(cm)) + " cm"], ["Extensión de rodilla", Math.round(recta) + "°"]] };
      }
    },
    manos_espalda: {
      pasos: "Apoya el móvil de pie, a unos 2 m, y colócate de espaldas. Cuando acabe la cuenta atrás, lleva un brazo por arriba y otro por abajo e intenta juntar las manos. Te iré hablando.",
      req: [[11, 12], [15, 16]], manos: true, sd: 1.5,
      gauge: { min: -8, max: 12, cortes: [-1.5, 2.5], mejorAlto: false, textos: ["Se agarran", "Rozan", "Lejos"] },
      ev: function (c) {
        var hi = c.P(11), hd = c.P(12), ci = c.P(23), cd = c.P(24), ei = c.P(13), ed = c.P(14), mi = c.P(15), md = c.P(16);
        var hs = { x: (hi.x + hd.x) / 2, y: (hi.y + hd.y) / 2 }, cm = { x: (ci.x + cd.x) / 2, y: (ci.y + cd.y) / 2 };
        var anchoH = dist(hi, hd), caderas = Math.min(ci.v, cd.v) >= 0.3 && cm.y > hs.y, torsoPx = caderas ? dist(hs, cm) : null;
        var e1 = K.hombros * c.H / anchoH, e2 = torsoPx ? K.torso * c.H / torsoPx : null, cmPx = e2 ? (e1 + e2) / 2 : e1;
        var manos = (c.datos.manos || []).filter(function (m) { return m && m.length >= 21; });
        var A, B, signed, fuente, cajas = null, pm = null;
        if (manos.length >= 2) {
          pm = manos.slice(0, 2).map(function (m) { return m.map(function (p) { return { x: p.x * c.ancho, y: p.y * c.alto }; }); });
          var up = (pm[0][0].y + pm[0][9].y) <= (pm[1][0].y + pm[1][9].y), pa = up ? pm[0] : pm[1], pb = up ? pm[1] : pm[0];
          cajas = [caja(pa), caja(pb)]; signed = huecoCajas(cajas[0], cajas[1]) * cmPx; fuente = "dedos de ambas manos"; A = pa[0]; B = pb[0];
        } else {
          var di = c.punta(0), dd = c.punta(1); A = di.v >= 0.3 ? di : mi; B = dd.v >= 0.3 ? dd : md;
          signed = dist(A, B) * cmPx; fuente = "el cuerpo (estimado)";
        }
        var altoA = A.y < B.y, arriba = altoA ? A : B, codoI = ang(hi, ei, mi), codoD = ang(hd, ed, md);
        return { puntos: signed <= -1.5 ? 3 : (signed <= 2.5 ? 2 : 1), valor: signed, estimado: !pm,
          texto: signed <= 0 ? "las manos solapan " + F1(-signed) + " cm" : "hueco de " + F1(signed) + " cm",
          postura: arriba.y <= hs.y + 0.5 * (torsoPx || anchoH * 1.25), manosPts: pm || [], cajas: cajas,
          extras: [["Entre las manos", signed <= 0 ? "solapan " + F1(-signed) + " cm" : "hueco " + F1(signed) + " cm"], ["Medido con", fuente],
                   ["Codos (arriba / abajo)", Math.round(altoA ? codoI : codoD) + "° / " + Math.round(altoA ? codoD : codoI) + "°"], ["Hombros inclinados", F1(inclinacion(hi, hd)) + "°"]] };
      }
    }
  };

  // datos = {pose: [33 puntos]|null, manos: [[21 puntos], ...]}, altura en cm
  function evaluar(tipo, datos, ancho, alto, alturaCm) {
    var T = TESTS[tipo], lm = datos && datos.pose;
    if (!T || !lm) return { ok: false, motivo: "No te he visto en la foto." };
    var P = function (i) { return { x: lm[i].x * ancho, y: lm[i].y * alto, v: lm[i].visibility == null ? 1 : lm[i].visibility }; };
    var lado = function (ids) {                  // de las dos piernas/brazos, el lado más visible (el más cercano a la cámara)
      var v = [0, 0]; ids.forEach(function (i) { v[0] += P(i).v; v[1] += P(i + 1).v; }); return v[1] > v[0] ? 1 : 0;
    };
    // Cobertura: de cada grupo de puntos necesarios debe verse al menos uno.
    var visMin = 1;
    for (var g = 0; g < T.req.length; g++) {
      var vv = Math.max(P(T.req[g][0]).v, P(T.req[g][1]).v); visMin = Math.min(visMin, vv);
      if (vv < 0.3) return { ok: false, motivo: "No veo todo lo necesario (" + ["hombros", "caderas", "rodillas", "pies", "manos"][Math.min(g, 4)] + " incluidos). Aléjate un poco, colócate en el encuadre y busca más luz." };
    }
    // Punta de los dedos: el punto «índice» de la pose cae hacia los nudillos; se prolonga en la dirección muñeca→índice.
    var punta = function (s) {
      var w = P(15 + s), ix = P(19 + s);
      if (ix.v < 0.3) return w;
      if (w.v < 0.3) return ix;
      return { x: ix.x + 0.75 * (ix.x - w.x), y: ix.y + 0.75 * (ix.y - w.y), v: Math.min(ix.v, w.v) };
    };
    var r = T.ev({ P: P, lado: lado, alto: alto, ancho: ancho, H: alturaCm, datos: datos, punta: punta });
    if (r.ok === false) return r;
    r.ok = true; r.vis = visMin; r.sd = T.sd; r.gauge = T.gauge;
    // Giro del cuerpo respecto a la cámara: en un perfil perfecto los hombros se superponen (≈0); de frente, su separación es ≈0,8 del torso.
    var h1 = P(11), h2 = P(12), c1 = P(23), c2 = P(24);
    if (T.perfil && Math.min(h1.v, h2.v, c1.v, c2.v) >= 0.3) {
      var torso = dist({ x: (h1.x + h2.x) / 2, y: (h1.y + h2.y) / 2 }, { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 });
      if (torso > 1) r.giro = dist(h1, h2) / torso;
    }
    // Coherencia: muslo y espinilla deben medir parecido en la imagen; si no, la cámara ve la pierna en escorzo.
    var sl = lado([23, 25, 27]), mu = dist(P(23 + sl), P(25 + sl)), ti = dist(P(25 + sl), P(27 + sl));
    if (Math.min(P(23 + sl).v, P(25 + sl).v, P(27 + sl).v) >= 0.4 && Math.max(mu, ti) > 1) r.coh = Math.min(mu, ti) / Math.max(mu, ti); r.manosPts = r.manosPts || []; r.pts = {};
    [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32].forEach(function (i) { if (P(i).v >= 0.3) r.pts[i] = P(i); });
    return r;
  }

  function brillo(cv) {
    var c = document.createElement("canvas"); c.width = 32; c.height = 24;
    var x = c.getContext("2d"); x.drawImage(cv, 0, 0, 32, 24);
    var d = x.getImageData(0, 0, 32, 24).data, s = 0;
    for (var i = 0; i < d.length; i += 4) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return s / (d.length / 4);
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function desviacion(v) { var m = v.reduce(function (a, b) { return a + b; }, 0) / v.length; return Math.sqrt(v.reduce(function (a, b) { return a + Math.pow(b - m, 2); }, 0) / v.length); }
  function calidad(mejor, validos, total, luz, sd, ext) {
    var base;
    if (!mejor.postura) base = "Baja";
    else if (!mejor.estimado && mejor.vis >= 0.6 && luz >= 60 && validos >= Math.ceil(total * 0.6) && sd <= mejor.sd) base = "Alta";
    else if (validos >= 2 && mejor.vis >= 0.4) base = "Media";
    else base = "Baja";
    var pen = ext && ext.pen || 0;
    if (pen >= 2) return "Baja";
    if (pen === 1 && base === "Alta") return "Media";
    return base;
  }
  // Comprobaciones de la toma: devuelve {pen, avisos[], filas[]}
  function revisarToma(r, sdVentana, incl) {
    var pen = 0, avisos = [], filas = [], g = r.gauge, span = g.max - g.min;
    if (r.giro != null) {
      var gi = r.giro;
      if (gi > 0.65) { pen += 2; avisos.push("Estás casi de frente a la cámara: colócate de perfil."); filas.push(["Posición", "girado"]); }
      else if (gi > 0.45) { pen += 1; avisos.push("Gírate un poco más de perfil: las medidas salen más fiables."); filas.push(["Posición", "algo girado"]); }
      else filas.push(["Posición", "de perfil"]);
    }
    if (r.coh != null && r.coh < 0.6) { pen += 1; avisos.push("La cámara ve tu pierna en escorzo: ponla a la altura de la cadera y de lado."); }
    if (incl != null) {
      if (incl > 15) { pen += 2; avisos.push("El móvil estaba muy inclinado (" + Math.round(incl) + "°): colócalo recto."); }
      else if (incl > 8) { pen += 1; avisos.push("El móvil estaba algo inclinado (" + Math.round(incl) + "°): colócalo recto."); }
      filas.push(["Móvil", incl <= 8 ? "recto (" + Math.round(incl) + "°)" : "inclinado " + Math.round(incl) + "°"]);
    }
    var rel = sdVentana / span;
    filas.push(["Estabilidad", rel < 0.015 ? "alta" : (rel < 0.035 ? "media" : "baja")]);
    // ¿estás justo en el límite entre dos niveles? Con el margen de error de la medida, conviene repetir.
    var cerca = g.cortes.filter(function (c) { return Math.abs(r.valor - c) <= Math.max(2 * sdVentana, span * 0.02); });
    if (cerca.length) avisos.push("Estás muy cerca del límite entre dos niveles: repite la medición para confirmar.");
    return { pen: pen, avisos: avisos, filas: filas };
  }

  var detectores = {}, PROG = {};
  function progreso(url, hecho, total) {
    PROG[url] = [hecho, total || hecho * 1.0001];
    var h = 0, tt = 0; for (var k in PROG) { h += PROG[k][0]; tt += PROG[k][1]; }
    var pc = Math.min(99, Math.round(100 * h / tt));
    var el = document.querySelector("#med .m-pc"); if (el) el.textContent = pc + " %";
    var v = document.querySelector("#med[data-estado=cuenta] .m-ahora:disabled"); if (v) document.querySelector("#med .m-viva").textContent = "Preparando el detector… " + pc + " %";
  }
  // Los modelos pesan unos 30 MB: se descargan una vez y quedan guardados en el móvil (Cache Storage).
  function modeloBytes(url) {
    if (!window.caches) return Promise.resolve(null);
    return caches.open("flexi-modelos-v1").then(function (c) {
      return c.match(url).then(function (r) {
        if (r) return r.arrayBuffer();
        return fetch(url).then(function (res) {
          if (!res.ok) throw new Error("modelo " + res.status);
          var total = +res.headers.get("content-length") || 0, hecho = 0, partes = [];
          if (!res.body || !res.body.getReader) return res.arrayBuffer();
          var rd = res.body.getReader();
          var leer1 = function () {
            return rd.read().then(function (x) {
              if (x.done) return;
              partes.push(x.value); hecho += x.value.length; progreso(url, hecho, total); return leer1();
            });
          };
          return leer1().then(function () {
            var blob = new Blob(partes);
            return c.put(url, new Response(blob)).catch(function () {}).then(function () { return blob.arrayBuffer(); });
          });
        });
      });
    }).then(function (b) { return b ? new Uint8Array(b) : null; }).catch(function () { return null; });
  }
  function cargar(conManos) {
    var clave = conManos ? "pm" : "p";
    if (!conManos && detectores.pm) clave = "pm";      // si ya están cargados pose y manos, sirve para todo
    if (!detectores[clave]) {
      detectores[clave] = import(CDN + "/vision_bundle.mjs").then(function (m) {
        return m.FilesetResolver.forVisionTasks(CDN + "/wasm").then(function (fs) {
          var crear = function (clase, modelo, extra, delegado) {
            return modeloBytes(modelo).then(function (bytes) {
              var base = bytes ? { modelAssetBuffer: bytes, delegate: delegado } : { modelAssetPath: modelo, delegate: delegado };
              return clase.createFromOptions(fs, Object.assign({ baseOptions: base, runningMode: "VIDEO" }, extra));
            });
          };
          var par = function (delegado) {
            return Promise.all([crear(m.PoseLandmarker, MODELO_POSE, { numPoses: 1 }, delegado),
                                conManos ? crear(m.HandLandmarker, MODELO_MANO, { numHands: 2 }, delegado) : null]);
          };
          return par("GPU").catch(function () { return par("CPU"); });   // si la GPU del móvil no vale, se usa la CPU
        });
      }).then(function (r) { var d = { pose: r[0], mano: r[1] }; return calentar(d).then(function () { return d; }); });
      detectores[clave].catch(function () { delete detectores[clave]; });   // permite reintentar si falló la descarga
    }
    return detectores[clave];
  }
  var ultimoTs = 0;
  // La primera inferencia compila los shaders de la GPU y tarda segundos: se hace aquí, con un fotograma vacío,
  // mientras el usuario lee la pantalla de preparación, y no al darle a «Empezar».
  function calentar(d) {
    return new Promise(function (ok) {
      try {
        var cv = document.createElement("canvas"); cv.width = 192; cv.height = 256;
        var g = cv.getContext("2d"); g.fillStyle = "#777"; g.fillRect(0, 0, 192, 256);
        for (var i = 0; i < 2; i++) {
          var ts = Math.max(performance.now(), ultimoTs + 1); ultimoTs = ts;
          d.pose.detectForVideo(cv, ts); if (d.mano) d.mano.detectForVideo(cv, ts + 0.001);
        }
      } catch (e) {}
      ok();
    });
  }
  function leer(fuente, conManos) {              // -> {pose, manos}
    if (FlexiMedir._detect) return Promise.resolve(FlexiMedir._detect(fuente));
    return cargar(conManos).then(function (d) {
      var ts = Math.max(performance.now(), ultimoTs + 1); ultimoTs = ts;
      var p = d.pose.detectForVideo(fuente, ts), mm = d.mano ? d.mano.detectForVideo(fuente, ts + 0.001) : null;
      return { pose: p.landmarks && p.landmarks[0], manos: (mm && mm.landmarks) || [] };
    });
  }

  /* ---------- voz y sonido ---------- */
  // La voz está en static/voz.js (cola: una frase no corta a la anterior). Los números de la cuenta atrás caducan si llegan tarde.
  function hablar(t) {
    var V = window.FlexiVoz; if (!V || !t) return;
    if (/^\d+$/.test(t)) V.decir(t, { grupo: "cuenta", ttl: 900, rapido: true });
    else V.decir(t, { ttl: 8000 });
  }
  function pitar(f) { try { var c = pitar.c || (pitar.c = new (window.AudioContext || window.webkitAudioContext)()), o = c.createOscillator(), g = c.createGain();
    o.frequency.value = f; g.gain.value = .15; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + .15); } catch (e) {} }

  /* ---------- cámara delantera / trasera ---------- */
  var CAM = {
    get: function () { try { return localStorage.getItem("flexi_cam") === "environment" ? "environment" : "user"; } catch (e) { return "user"; } },
    set: function (v) { try { localStorage.setItem("flexi_cam", v); } catch (e) {} },
    alternar: function () { var n = CAM.get() === "user" ? "environment" : "user"; CAM.set(n); return n; },
    abrir: function (lado) {
      var base = { width: { ideal: 1280 }, height: { ideal: 720 } };
      var pedir = function (fm) { var v = { width: base.width, height: base.height }; if (fm) v.facingMode = fm; return navigator.mediaDevices.getUserMedia({ video: v, audio: false }); };
      return pedir({ ideal: lado }).catch(function (e) { if (e && e.name === "NotAllowedError") throw e; return pedir(null); });
    },
    nombre: function () { return CAM.get() === "user" ? "delantera" : "trasera"; },
    otra: function () { return CAM.get() === "user" ? "trasera" : "delantera"; },
    etiqueta: function () { return ico("voltear") + " Cambiar a la " + CAM.otra(); }
  };

  /* ---------- pantalla ---------- */
  function iniciar(cfg) {            // cfg: {tipo, opciones:[{puntos,texto,valor}], altura, guardarAltura(cm), elegir(valor)}
    var T = TESTS[cfg.tipo], ov = document.getElementById("med"), q = function (s) { return ov.querySelector(s); };
    var video = q("video"), live = q(".m-live"), cv = q(".m-res canvas"), stream = null, original = null, timer = null, bucle = false, ultimaLectura = 0, estadoVivo = "", fase = "", REC = null;
    var alturaIn = q(".m-altura");
    function ver(estado) { ov.dataset.estado = estado; var z = q(".m-zoom"); if (z) z.hidden = true; }
    function parar() { clearInterval(timer); bucle = false; fase = ""; if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    function cerrar() { parar(); ov.hidden = true; if (window.FlexiVoz) FlexiVoz.callar(); }
    function error(msg, det) { parar(); q(".m-msg").textContent = msg; q(".m-det").textContent = det ? "Detalle técnico: " + det : ""; ver("error"); }
    q(".m-pasos").innerHTML = T.pasos.split(/(?<=\.)\s+/).filter(Boolean).map(function (s) { return "<li>" + esc(s) + "</li>"; }).join(""); var LS = "flexi_altura", gu = null; cfg._ok = !!cfg.altura; try { gu = parseInt(localStorage.getItem(LS), 10); } catch (e) {} if (gu >= 100 && gu <= 230 && gu !== cfg.altura) { cfg.altura = gu; cfg._ok = false; } if (cfg.altura) alturaIn.value = cfg.altura; ver("intro"); ov.hidden = false;
    q(".m-cerrar").onclick = cerrar;
    Array.prototype.forEach.call(ov.querySelectorAll(".m-mano"), function (b) { b.onclick = cerrar; });
    Array.prototype.forEach.call(ov.querySelectorAll(".m-repetir"), function (b) { b.onclick = empezar; });
    q(".m-empezar").onclick = empezar;
    function etiquetasCam() {
      Array.prototype.forEach.call(ov.querySelectorAll(".m-cam"), function (b) {
        b.innerHTML = b.closest(".m-res") ? ico("voltear") + " Repetir con la " + CAM.otra() : CAM.etiqueta();
      });
      Array.prototype.forEach.call(ov.querySelectorAll(".m-sel"), function (b) { b.setAttribute("aria-checked", b.dataset.cam === CAM.get() ? "true" : "false"); });
      q(".m-camhint").textContent = "Se abrirá la cámara " + CAM.nombre() + ". Podrás cambiarla en cualquier momento, incluso mientras mides.";
      q(".m-camact").innerHTML = ico("camara") + " Cámara " + CAM.nombre();
    }
    Array.prototype.forEach.call(ov.querySelectorAll(".m-sel"), function (b) { b.onclick = function () { CAM.set(b.dataset.cam); etiquetasCam(); }; });
    Array.prototype.forEach.call(ov.querySelectorAll(".m-cam"), function (b) {
      b.onclick = function () {
        CAM.alternar(); etiquetasCam();
        var e = ov.dataset.estado;
        if (e === "resultado") empezar(); else if (e === "cuenta") cambiarCamara();
      };
    });
    var cambiando = false, detListo = false;
    function aplicarStream(s) {                    // pone una cámara nueva en el vídeo
      stream = s; video.srcObject = s;
      var frontal = CAM.get() === "user"; try { var st = s.getVideoTracks()[0].getSettings(); if (st.facingMode) frontal = st.facingMode === "user"; } catch (e) {}
      q(".m-vwrap").classList.toggle("trasera", !frontal); etiquetasCam();
      return video.play().catch(function () {}).then(function () { return esperarVideo(); });
    }
    function ajustarVideo() {
      var w = video.videoWidth || 640, hh = video.videoHeight || 480;
      var caja_ = q(".m-vwrap"), maxH = window.innerHeight - 120, anchoMax = ov.clientWidth - 32;
      var ancho = Math.min(anchoMax, 420, maxH * w / hh); caja_.style.width = ancho + "px"; caja_.style.height = ancho * hh / w + "px";
      live.width = w; live.height = hh;
    }
    function cambiarCamara() {                     // cambio en caliente: cuenta atrás o grabación en curso
      if (cambiando) return; cambiando = true;
      var antes = fase, ahora = q(".m-ahora");
      fase = antes === "graba" ? "cambio" : fase; ahora.disabled = true; q(".m-viva").textContent = "Cambiando de cámara…";
      if (stream) stream.getTracks().forEach(function (x) { x.stop(); }); stream = null;     // muchos móviles solo dejan una cámara abierta
      CAM.abrir(CAM.get()).then(aplicarStream).then(function () {
        ajustarVideo(); cambiando = false; ahora.disabled = !detListo; q(".m-viva").textContent = detListo ? "" : "Preparando el detector…";
        if (antes === "graba") { fase = ""; REC = null; q(".m-prog i").style.width = "0"; arrancar(); hablar("Cámara " + CAM.nombre() + ". Empieza de nuevo."); }   // toma nueva con la otra cámara
      }).catch(function () {
        CAM.alternar(); etiquetasCam();            // no se pudo: se vuelve a la cámara anterior
        return CAM.abrir(CAM.get()).then(aplicarStream).then(function () {
          ajustarVideo(); cambiando = false; ahora.disabled = !detListo; if (antes === "graba") fase = "graba";
          q(".m-viva").textContent = "No se ha podido usar esa cámara.";
        });
      }).catch(function (e) { cambiando = false; error("No he podido abrir la cámara.", e && (e.name + ": " + e.message)); });
    }
    etiquetasCam();
    q(".m-ahora").onclick = function () { clearInterval(timer); if (fase === "graba") terminar("manual"); else { arrancar(); } };
    if (!FlexiMedir._detect) cargar(!!T.manos).catch(function () {});      // empieza a descargar los modelos ya


    // Visor de la foto: pellizco / rueda para ampliar, doble toque, arrastre para moverse
    (function () {
      var zv = q(".m-zoom"), area = q(".m-zoom-area"), img = q(".m-zoom img"), ayuda = q(".m-zoom-ayuda"), foto = q(".m-foto");
      var S = { s: 1, x: 0, y: 0 }, ptr = {}, ult = 0, d0 = 0, s0 = 1, mid0 = null, ultTap = 0;
      function limitar() {
        var W = area.clientWidth, H = area.clientHeight, iw = img.clientWidth, ih = img.clientHeight;
        var mx = Math.max(0, (iw * S.s - W) / 2), my = Math.max(0, (ih * S.s - H) / 2);
        S.x = Math.max(-mx, Math.min(mx, S.x)); S.y = Math.max(-my, Math.min(my, S.y));
        if (S.s <= 1.001) { S.s = 1; S.x = S.y = 0; }
        img.style.transform = "translate(" + S.x + "px," + S.y + "px) scale(" + S.s + ")";
      }
      function zoomEn(cx, cy, ns) {            // cx, cy: punto respecto al centro del área
        ns = Math.max(1, Math.min(6, ns));
        S.x = cx - (cx - S.x) * (ns / S.s); S.y = cy - (cy - S.y) * (ns / S.s); S.s = ns; limitar();
      }
      function centro(e) { var r = area.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; }
      function abrirVisor() { if (!img.src) return; S = { s: 1, x: 0, y: 0 }; ptr = {}; limitar(); zv.hidden = false; ayuda.classList.remove("oculta"); setTimeout(function () { ayuda.classList.add("oculta"); }, 3500); }
      function cerrarVisor() { zv.hidden = true; }
      foto.onclick = abrirVisor; foto.onkeydown = function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); abrirVisor(); } };
      q(".m-zoom-x").onclick = cerrarVisor;
      area.addEventListener("pointerdown", function (e) {
        area.setPointerCapture(e.pointerId); ptr[e.pointerId] = [e.clientX, e.clientY];
        var ids = Object.keys(ptr);
        if (ids.length === 2) { var a = ptr[ids[0]], b = ptr[ids[1]]; d0 = Math.hypot(a[0] - b[0], a[1] - b[1]); s0 = S.s; }
        else if (ids.length === 1) {
          var ahora = Date.now(); if (ahora - ultTap < 300) { var c = centro(e); if (S.s > 1.05) { S.s = 1; S.x = S.y = 0; limitar(); } else zoomEn(c[0], c[1], 2.5); ultTap = 0; } else ultTap = ahora;
        }
      });
      area.addEventListener("pointermove", function (e) {
        if (!ptr[e.pointerId]) return;
        var ant = ptr[e.pointerId]; ptr[e.pointerId] = [e.clientX, e.clientY];
        var ids = Object.keys(ptr);
        if (ids.length === 2) {
          var a = ptr[ids[0]], b = ptr[ids[1]], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (!d0) return;
          var r = area.getBoundingClientRect(), cx = (a[0] + b[0]) / 2 - r.left - r.width / 2, cy = (a[1] + b[1]) / 2 - r.top - r.height / 2;
          zoomEn(cx, cy, s0 * d / d0);
        } else if (S.s > 1) { S.x += e.clientX - ant[0]; S.y += e.clientY - ant[1]; limitar(); }
      });
      function soltar(e) { delete ptr[e.pointerId]; d0 = 0; }
      area.addEventListener("pointerup", soltar); area.addEventListener("pointercancel", soltar);
      area.addEventListener("wheel", function (e) { e.preventDefault(); var c = centro(e); zoomEn(c[0], c[1], S.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2)); }, { passive: false });
      window.addEventListener("resize", limitar);
      document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !zv.hidden) cerrarVisor(); });
    })();

    function altura() { var a = parseInt(alturaIn.value, 10); return a >= 100 && a <= 230 ? a : null; }
    function recordar() {          // guarda la altura en cuanto es válida: en la cuenta y en este móvil
      var h = altura(); if (!h || h === cfg.altura && cfg._ok) return;  // la última altura escrita manda: se guarda en este móvil y se manda a la cuenta
      cfg.altura = h; cfg._ok = true;
      try { localStorage.setItem(LS, h); } catch (e) {}
      try { cfg.guardarAltura(h); } catch (e) {}
    }
    window.addEventListener("pageshow", function (e) { if (e.persisted) { var b = q(".m-usar"); q(".m-res-botones").style.visibility = ""; b.disabled = false; b.innerHTML = ico("check") + " Usar este resultado"; cerrar(); } });
    alturaIn.addEventListener("change", recordar); alturaIn.addEventListener("blur", recordar); alturaIn.addEventListener("input", function () { if (altura()) { try { localStorage.setItem(LS, altura()); } catch (e) {} } });

    function empezar() {
      activarInclinacion();
      parar();
      var h = altura();
      if (!h) { ver("intro"); alturaIn.focus(); q(".m-alt-aviso").hidden = false; return; }
      q(".m-alt-aviso").hidden = true;
      recordar();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return error("Tu navegador no permite usar la cámara aquí. Elige la respuesta a mano.");
      ver("carga");
      var listo = FlexiMedir._listo || (FlexiMedir._detect ? Promise.resolve() : cargar(!!T.manos));
      var camara = CAM.abrir(CAM.get());                 // la cámara se abre mientras se cargan los modelos
      camara.catch(function () {});
      listo.catch(function () { camara.then(function (s) { s.getTracks().forEach(function (x) { x.stop(); }); }, function () {}); });
      camara.then(aplicarStream).then(function () {         // la cámara se ve en cuanto abre; el detector puede seguir cargando
        ajustarVideo(); ver("cuenta");
        numero(""); q(".m-rec").hidden = true; q(".m-prog i").style.width = "0"; q(".m-ahora").innerHTML = ico("play", "relleno") + " Empezar ya";
        detListo = false; q(".m-ahora").disabled = true; q(".m-viva").textContent = "Preparando el detector…";
        return listo.then(function () {                    // cuando el detector está listo empieza la cuenta atrás
          detListo = true; q(".m-ahora").disabled = cambiando; q(".m-viva").textContent = ""; vivo();
          var n = 5; numero(n); hablar("Colócate. Empiezo a contar.");
          timer = setInterval(function () {
            n--; numero(n > 0 ? n : "");
            if (n === 4) hablar(estadoVivo === "ok" ? "Te veo bien" : (estadoVivo === "manos" ? "Te veo, pero no distingo las manos" : "No te veo bien, ajusta el móvil"));
            if (n > 0 && n <= 3) { hablar(String(n)); pitar(660); }       // se cuentan en voz alta los tres últimos segundos
            if (n === 0) { clearInterval(timer); arrancar(); }
          }, 1000);
        });
      }).catch(function (e) { error("No he podido preparar la cámara o el detector. Revisa el permiso y la conexión, o elige la respuesta a mano.", e && (e.name + ": " + e.message)); });
    }
    function numero(n) { var e = q(".m-num"); e.innerHTML = n === "" ? "" : "<span>" + n + "</span>"; }
    function esperarVideo() {
      return new Promise(function (ok) { if (video.videoWidth) return ok(); video.onloadedmetadata = function () { ok(); }; setTimeout(ok, 3000); });
    }

    // Vista en directo: esqueleto sobre la imagen. Durante la grabación, además, se mide cada fotograma.
    function vivo() {
      bucle = true;
      (function paso() {
        if (!bucle) return;
        var t = performance.now();
        if (t - ultimaLectura < (fase === "graba" ? 0 : 180)) return requestAnimationFrame(paso);
        ultimaLectura = t;
        var f = fase === "graba" ? foto() : null;
        leer(video, !!T.manos).then(function (d) {
          var c = live.getContext("2d"); c.clearRect(0, 0, live.width, live.height);
          dibujarPuntos(c, d, live.width, live.height);
          var ok = !!d.pose && T.req.every(function (g) { return Math.max(d.pose[g[0]].visibility, d.pose[g[1]].visibility) >= 0.3; });
          estadoVivo = !ok ? "no" : ((T.manos && (d.manos || []).length < 2) ? "manos" : "ok");
          if (fase === "graba") procesar(d, f, t);
          else {
            q(".m-estado").innerHTML = estadoVivo === "ok" ? ico("ok") + " Te veo bien" : (estadoVivo === "manos" ? ico("ojo") + " Te veo, pero no distingo las dos manos" : ico("alerta") + " No te veo bien: aléjate o colócate en el encuadre");
            q(".m-estado").dataset.e = estadoVivo;
            var inc = inclinacion_movil();
            if (estadoVivo === "ok" && inc != null && inc > 8) { q(".m-estado").innerHTML = ico("alerta") + " Pon el móvil recto: está inclinado " + Math.round(inc) + "°"; q(".m-estado").dataset.e = "manos"; }
          }
        }).catch(function () {}).then(function () { requestAnimationFrame(paso); });
      })();
    }

    function foto() {
      var c = document.createElement("canvas"), w = video.videoWidth || 640, h = video.videoHeight || 480;
      c.width = w; c.height = h; c.getContext("2d").drawImage(video, 0, 0, w, h); return c;
    }

    /* ---- Análisis en directo ----
       Cada fotograma se mide. Se busca una «ventana estable» (≈1 s con la medida casi constante: posición mantenida)
       y se queda la mejor de toda la grabación. Termina sola cuando, tras haberte movido, llevas unos segundos
       sin mejorarla; o con el botón, o a los 25 s. */
    function arrancar() {
      clearInterval(timer); if (fase === "graba") return;
      var span = TESTS[cfg.tipo].gauge.max - TESTS[cfg.tipo].gauge.min;
      REC = { t0: performance.now(), anillo: [], valores: [], mejor: null, movimiento: false, tol: span * 0.04, eps: span * 0.01, span: span, n: 0, validos: 0, ultimoMotivo: "", sinVer: 0, aviso: false, suav: new Suavizador(), incl: [] };
      fase = "graba"; numero(""); q(".m-rec").hidden = false; q(".m-ahora").innerHTML = ico("check") + " Terminar ya";
      q(".m-estado").dataset.e = ""; hablar("Ya. Haz el ejercicio."); pitar(880);
    }
    function procesar(d, f, t) {
      var R = REC, g = TESTS[cfg.tipo].gauge, seg = (t - R.t0) / 1000;
      R.n++;
      var ic = inclinacion_movil(); if (ic != null) R.incl.push(ic);
      if (d && d.pose) d = R.suav.datos(d, t);
      var r = evaluar(cfg.tipo, d, f.width, f.height, cfg.altura);
      if (!R.av15 && seg >= 15) { R.av15 = true; hablar("Quedan diez segundos."); }
      q(".m-rec b").textContent = Math.max(0, Math.ceil(25 - seg)) + " s"; q(".m-prog i").style.width = Math.min(100, seg / 25 * 100) + "%";
      if (!r.ok) {
        R.ultimoMotivo = r.motivo; R.sinVer++;
        q(".m-estado").dataset.e = "no"; q(".m-estado").innerHTML = ico("alerta") + " No te veo bien: colócate en el encuadre"; q(".m-viva").textContent = "";
        if (R.sinVer === 40) hablar("No te veo bien, ajusta el móvil");
      } else {
        R.sinVer = 0; R.validos++;
        var e = { t: t, f: f, r: r, v: r.valor }; R.anillo.push(e); if (R.anillo.length > 24) R.anillo.shift();
        R.valores.push(r.valor);
        var mn = Math.min.apply(0, R.valores), mx = Math.max.apply(0, R.valores);
        if (!R.movimiento && R.valores.length > 5 && mx - mn >= R.span * 0.12) { R.movimiento = true; hablar("Te estoy siguiendo"); }
        // ventana estable: fotogramas válidos del último segundo
        var ven = R.anillo.filter(function (x) { return t - x.t <= 1000; });
        var estable = false;
        if (ven.length >= 4) {
          var vs = ven.map(function (x) { return x.v; }), sd = desviacion(vs), med = vs.slice().sort(function (a, b) { return a - b; })[Math.floor(vs.length / 2)];
          estable = sd <= R.tol && ven.every(function (x) { return x.r.postura !== false; });
          if (estable) {
            var punt = g.mejorAlto ? med : -med;
            if (!R.mejor || punt > R.mejor.punt + R.eps) { R.mejor = { punt: punt, t: t, seg: seg, ven: ven.slice(), valor: med }; }
          }
        }
        var vivoTxt = r.texto;
        q(".m-estado").dataset.e = "ok";
        q(".m-estado").innerHTML = estable ? ico("pausa") + " Mantén así" : (R.movimiento ? ico("ojo") + " Te estoy siguiendo" : ico("ok") + " Te veo, empieza cuando quieras");
        q(".m-viva").textContent = vivoTxt;
        // ¿terminamos?
        if (R.mejor) {
          var desde = t - R.mejor.t;
          // postura correcta y estable (sin mejorar) durante 1,6 s tras moverte, o 3,5 s si ya estabas en la postura: se para sola
          if (desde >= (R.movimiento ? 1600 : 3500)) return terminar("auto");
        }
      }
      if (seg >= 25) terminar("tiempo");
    }
    function terminar(motivo) {
      if (fase !== "graba") return;
      var R = REC; fase = "fin"; bucle = false; q(".m-rec").hidden = true; hablar(motivo === "tiempo" ? "Tiempo. Calculando el resultado." : (motivo === "auto" ? "Postura correcta, ya lo tengo. Calculando el resultado." : "Listo. Calculando el resultado."));
      var ven = R.mejor ? R.mejor.ven : R.anillo.slice(-8);
      if (!ven.length) { parar(); hablar("No he podido medir. Repite."); return error(R.ultimoMotivo || "No he conseguido medirte. Colócate de forma que se te vea el cuerpo y repite."); }
      var u = ven[Math.floor((ven.length - 1) / 2)].f;
      cv.width = u.width; cv.height = u.height; cv.getContext("2d").drawImage(u, 0, 0);
      q(".m-foto-prev").src = cv.toDataURL("image/jpeg", .7);
      var iS = R.incl.slice().sort(function (a, b) { return a - b; });
      var info = { incl: iS.length ? iS[Math.floor(iS.length / 2)] : null, mejor: !!R.mejor, motivo: motivo, seg: R.mejor ? R.mejor.seg : null, total: R.n, validos: R.validos, durac: (performance.now() - R.t0) / 1000, movimiento: R.movimiento };
      parar(); pitar(990); ver("analiza"); setTimeout(function () { resolver(ven.map(function (x) { return { f: x.f, r: x.r }; }), info); }, 50);
    }
    function resolver(res, info) {
      var buenos = res.filter(function (x) { return x.r.ok; });
      if (!buenos.length) { hablar("No he podido medir. Repite."); return error(res.length ? res[res.length - 1].r.motivo : "No he conseguido ninguna imagen."); }
      buenos.sort(function (a, b) { return a.r.valor - b.r.valor; });
      var mejor = buenos[Math.floor((buenos.length - 1) / 2)];      // fotograma mediano: robusto ante fallos puntuales
      var sd = desviacion(buenos.map(function (x) { return x.r.valor; })), luz = brillo(mejor.f);
      info = info || {};
      var tom = revisarToma(mejor.r, sd, info.incl), cal = calidad(mejor.r, buenos.length, res.length, luz, sd, tom);
      original = mejor.f;
      cv.width = mejor.f.width; cv.height = mejor.f.height; cv.getContext("2d").drawImage(mejor.f, 0, 0);
      dibujar(cv, mejor.r);
      var rs = q(".m-res"); rs.dataset.or = cv.height > cv.width ? "v" : "h"; rs.style.setProperty("--ar", cv.width + " / " + cv.height); rs.style.setProperty("--arn", cv.width / cv.height);
      q(".m-zoom img").src = cv.toDataURL("image/jpeg", 0.92);      // para el visor a pantalla completa
      mostrar(mejor.r, buenos.length, res.length, luz, cal, tom.avisos);
    }
    function mostrar(r, validos, total, luz, cal, avisos) {
      var op = cfg.opciones.filter(function (o) { return o.puntos === r.puntos; })[0], g = r.gauge;
      q(".m-resultado").textContent = op ? op.texto : "";
      q(".m-medida").textContent = r.texto;
      // solo lo esencial: las dos medidas principales y la fiabilidad (los detalles técnicos ya no se muestran)
      var filas = r.extras.slice(0, 2).concat([["Fiabilidad", cal + (luz < 45 ? " · poca luz" : "")]]);
      q(".m-datos").innerHTML = filas.map(function (f, i) { return '<div' + (i === filas.length - 1 ? ' class="m-cal-fila" data-cal="' + cal + '"' : "") + "><dt>" + f[0] + "</dt><dd>" + f[1] + "</dd></div>"; }).join("");
      var span = g.max - g.min, pc = function (v) { return Math.max(0, Math.min(100, (v - g.min) / span * 100)); };
      var col = g.mejorAlto ? ["#ff6b57", "#ffb627", "#3ccf91"] : ["#3ccf91", "#ffb627", "#ff6b57"];
      var anchos = [pc(g.cortes[0]), pc(g.cortes[1]) - pc(g.cortes[0]), 100 - pc(g.cortes[1])];
      [1, 2, 3].forEach(function (n) { var e = q(".m-g" + n); e.style.width = anchos[n - 1] + "%"; e.style.background = col[n - 1]; q(".m-l" + n).textContent = g.textos[n - 1]; });
      q(".m-g-marca").style.left = pc(r.valor) + "%";
      avisos = avisos || [];
      if (cal === "Baja" && !avisos.length) avisos = ["La medición es poco fiable, pero puedes usarla igualmente o repetirla."];
      q(".m-aviso-cal").hidden = !avisos.length; q(".m-aviso-cal span").textContent = avisos.join(" ");
      q(".m-usar").onclick = function () {
        var btn = q(".m-usar"), seguir = function () {
          if (!op) return cerrar();
          // se queda el resultado en pantalla hasta que carga la siguiente pregunta (así no se ve la misma pregunta otra vez)
          btn.disabled = true; btn.innerHTML = ico("check") + " Pasando a la siguiente…"; q(".m-res-botones").style.visibility = "hidden";
          cfg.elegir(op.valor);
          setTimeout(function () { q(".m-res-botones").style.visibility = ""; btn.disabled = false; btn.innerHTML = ico("check") + " Usar este resultado"; cerrar(); }, 8000);   // por si no llegara a cambiar de página
        };
        if (!cfg.guardar) return seguir();
        // La foto se reduce (≈40 KB) y se sube en segundo plano mientras ya se pasa a la siguiente pregunta: no se espera a la subida.
        btn.disabled = true; btn.innerHTML = ico("nube") + " Guardando…";
        var datos = { puntos: r.puntos, valor: r.valor, texto: r.texto, datos: r.extras }, src = original || cv;
        function reducida(max, cal) {
          return new Promise(function (ok) {
            var k = Math.min(1, max / Math.max(src.width, src.height)), c2 = document.createElement("canvas");
            c2.width = Math.round(src.width * k); c2.height = Math.round(src.height * k); c2.getContext("2d").drawImage(src, 0, 0, c2.width, c2.height);
            c2.toBlob(ok, "image/jpeg", cal);
          });
        }
        var vuelve = function () { btn.disabled = false; btn.innerHTML = ico("check") + " Usar este resultado"; };
        reducida(640, 0.7).then(function (b) { return b && b.size > 56000 ? reducida(480, 0.6) : b; }).then(function (b) {
          if (b && b.size <= 56000) { try { cfg.guardar(b, datos); } catch (e) {} vuelve(); return seguir(); }       // cabe en una subida en segundo plano
          var lim = setTimeout(function () { vuelve(); seguir(); }, 8000), listo = false;                              // foto grande: se espera a que suba
          var fin = function () { if (listo) return; listo = true; clearTimeout(lim); vuelve(); seguir(); };
          src.toBlob(function (g) { try { Promise.resolve(cfg.guardar(g, datos)).then(fin, fin); } catch (e) { fin(); } }, "image/jpeg", 0.85);
        });
      };
      hablar("Medido. " + (op ? op.texto + ". " : "") + (r.texto || "") + ". Puedes usar este resultado o repetir la medición."); ver("resultado");
    }
  }

  function dibujarPuntos(c, d, w, h) {           // vista en directo
    var s = Math.max(3, w / 200); c.fillStyle = "#ffb627"; c.strokeStyle = "rgba(14,124,134,.95)"; c.lineWidth = s;
    var ok = function (i) { var p = d.pose && d.pose[i]; return p && (p.visibility == null || p.visibility > 0.3); };
    if (d.pose) {
      UNIONES.forEach(function (a2) { if (ok(a2[0]) && ok(a2[1])) { c.beginPath(); c.moveTo(d.pose[a2[0]].x * w, d.pose[a2[0]].y * h); c.lineTo(d.pose[a2[1]].x * w, d.pose[a2[1]].y * h); c.stroke(); } });
      [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32].forEach(function (i) { if (ok(i)) { c.beginPath(); c.arc(d.pose[i].x * w, d.pose[i].y * h, s * 1.4, 0, 7); c.fill(); } });
    }
    c.fillStyle = "#ff6b57"; (d.manos || []).forEach(function (m) { m.forEach(function (p) { c.beginPath(); c.arc(p.x * w, p.y * h, s * .8, 0, 7); c.fill(); }); });
  }
  var UNIONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [27, 29], [28, 30]];
  function dibujar(cv, r) {                       // resultado sobre la foto
    var c = cv.getContext("2d"), s = Math.max(3, cv.width / 160), pts = r.pts;
    c.lineWidth = s; c.strokeStyle = "rgba(14,124,134,.95)"; c.fillStyle = "#ffb627";
    UNIONES.forEach(function (a) { if (pts[a[0]] && pts[a[1]]) { c.beginPath(); c.moveTo(pts[a[0]].x, pts[a[0]].y); c.lineTo(pts[a[1]].x, pts[a[1]].y); c.stroke(); } });
    Object.keys(pts).forEach(function (k) { c.beginPath(); c.arc(pts[k].x, pts[k].y, s * 1.6, 0, 7); c.fill(); });
    if (r.refs && r.refs.length === 2) {             // los dos puntos entre los que se ha medido, unidos por una línea
      c.save(); c.setLineDash([s * 2, s * 1.4]); c.strokeStyle = "#fff"; c.lineWidth = s * 0.8;
      c.beginPath(); c.moveTo(r.refs[0].x, r.refs[0].y); c.lineTo(r.refs[1].x, r.refs[1].y); c.stroke(); c.restore();
      r.refs.forEach(function (p) { c.beginPath(); c.arc(p.x, p.y, s * 2.3, 0, 7); c.fillStyle = "#fff"; c.fill(); c.beginPath(); c.arc(p.x, p.y, s * 1.3, 0, 7); c.fillStyle = "#e0342a"; c.fill(); });
    }
    c.fillStyle = "#ff6b57"; r.manosPts.forEach(function (m) { m.forEach(function (p) { c.beginPath(); c.arc(p.x, p.y, s * .9, 0, 7); c.fill(); }); });
    if (r.cajas) { c.strokeStyle = "#ff6b57"; r.cajas.forEach(function (b) { c.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); }); }
  }
  return { iniciar: iniciar, evaluar: evaluar, TESTS: TESTS,
    precargar: function (tipo) { try { return cargar(!!TESTS[tipo].manos).catch(function () {}); } catch (e) {} },
    util: { activarInclinacion: activarInclinacion, inclinacionMovil: inclinacion_movil, modeloBytes: modeloBytes, camara: CAM, Suavizador: Suavizador, revisarToma: revisarToma, calidad: calidad, evaluar: evaluar, dist: dist, ang: ang, inclinacion: inclinacion, cargar: cargar, leer: leer, hablar: hablar, pitar: pitar, brillo: brillo, dibujarPuntos: dibujarPuntos, UNIONES: UNIONES } };
})();
