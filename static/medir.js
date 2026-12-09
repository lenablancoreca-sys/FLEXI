/* FLEXI · medición con la cámara.
   Detección: MediaPipe Pose Landmarker (modelo "heavy", 33 puntos del cuerpo) + Hand Landmarker (21 puntos por mano).
   Todo se ejecuta en el propio móvil: las imágenes no se suben a ningún sitio. */
window.FlexiMedir = (function () {
  var CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  var MODELO_POSE = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task";
  var MODELO_MANO = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
  // Umbrales en centímetros: hueco entre las manos (negativo = las manos se solapan). Se ajustan con pruebas reales.
  var UMBRALES = { manos_espalda: { agarran: -1.5, rozan: 2.5 } };
  // Proporciones antropométricas medias (fracción de la altura) para pasar de píxeles a centímetros.
  var K = { hombros: 0.245, torso: 0.30 };
  var TEXTOS = {
    manos_espalda: {
      pasos: "Apoya el móvil de pie, a unos 2 m, y colócate de espaldas. Cuando empiece la cuenta atrás, lleva un brazo por arriba y otro por abajo e intenta juntar las manos. Te iré hablando.",
      gauge: { min: -8, max: 12 }
    }
  };
  var L = { HI: 11, HD: 12, EI: 13, ED: 14, MI: 15, MD: 16, DI: 19, DD: 20, CI: 23, CD: 24 };
  var PUNTAS = [4, 8, 12, 16, 20];

  /* ---------- cálculos (sin dependencias, se pueden probar con puntos inventados) ---------- */
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function ang(a, b, c) {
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
    if (dx < 0 && dy < 0) return Math.max(dx, dy);        // solapadas: el menor solape (valor negativo)
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  }

  // datos = {pose: [33 puntos]|null, manos: [[21 puntos], ...]}, altura en cm
  function evaluar(tipo, datos, ancho, alto, alturaCm) {
    var u = UMBRALES[tipo], lm = datos && datos.pose;
    if (!u || !lm) return { ok: false, motivo: "No te he visto en la foto." };
    var P = function (i) { return { x: lm[i].x * ancho, y: lm[i].y * alto, v: lm[i].visibility == null ? 1 : lm[i].visibility }; };
    var hi = P(L.HI), hd = P(L.HD), ci = P(L.CI), cd = P(L.CD), ei = P(L.EI), ed = P(L.ED), mi = P(L.MI), md = P(L.MD);
    var anchoH = dist(hi, hd);
    if (Math.min(hi.v, hd.v) < 0.3 || anchoH < ancho * 0.03) return { ok: false, motivo: "No distingo bien tus hombros. Acércate un poco al móvil." };
    var hs = { x: (hi.x + hd.x) / 2, y: (hi.y + hd.y) / 2 }, cm = { x: (ci.x + cd.x) / 2, y: (ci.y + cd.y) / 2 };
    var caderas = Math.min(ci.v, cd.v) >= 0.3 && cm.y > hs.y, torsoPx = caderas ? dist(hs, cm) : null;
    // Escala px -> cm a partir de la altura: media de la estimación por hombros y, si se ven, por torso.
    var e1 = K.hombros * alturaCm / anchoH, e2 = torsoPx ? K.torso * alturaCm / torsoPx : null;
    var cmPx = e2 ? (e1 + e2) / 2 : e1;

    var manos = (datos.manos || []).filter(function (m) { return m && m.length >= 21; });
    var A, B, signed, fuente, cajas = null;
    var di = P(L.DI), dd = P(L.DD);
    if (manos.length >= 2) {
      var pm = manos.slice(0, 2).map(function (m) { return m.map(function (p) { return { x: p.x * ancho, y: p.y * alto }; }); });
      var arribaPrimero = (pm[0][0].y + pm[0][9].y) <= (pm[1][0].y + pm[1][9].y);
      var pa = arribaPrimero ? pm[0] : pm[1], pb = arribaPrimero ? pm[1] : pm[0];
      cajas = [caja(pa), caja(pb)];
      signed = huecoCajas(cajas[0], cajas[1]) * cmPx; fuente = "manos";
      A = pa[0]; B = pb[0];
    } else {                                     // sin manos detectadas: se estima con los dedos índice del cuerpo
      A = di.v >= 0.3 ? di : mi; B = dd.v >= 0.3 ? dd : md;
      signed = dist(A, B) * cmPx - 6; fuente = "cuerpo";   // -6 cm: tamaño medio de una mano
    }
    var arriba = A.y < B.y ? A : B, altoA = A.y < B.y;
    var postura = arriba.y <= hs.y + 0.5 * (torsoPx || anchoH * 1.25);
    var puntos = signed <= u.agarran ? 3 : (signed <= u.rozan ? 2 : 1);
    var codoI = ang(hi, ei, mi), codoD = ang(hd, ed, md);
    return { ok: true, puntos: puntos, cm: signed, fuente: fuente, postura: postura, caderas: caderas,
      vis: Math.min(hi.v, hd.v, mi.v, md.v), escalaPx: cmPx,
      codoArriba: Math.round(altoA ? codoI : codoD), codoAbajo: Math.round(altoA ? codoD : codoI),
      incHombros: inclinacion(hi, hd), manosPts: manos, cajas: cajas,
      pts: { HI: hi, HD: hd, EI: ei, ED: ed, MI: mi, MD: md, CI: ci, CD: cd } };
  }

  function brillo(cv) {
    var c = document.createElement("canvas"); c.width = 32; c.height = 24;
    var x = c.getContext("2d"); x.drawImage(cv, 0, 0, 32, 24);
    var d = x.getImageData(0, 0, 32, 24).data, s = 0;
    for (var i = 0; i < d.length; i += 4) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return s / (d.length / 4);
  }
  function desviacion(v) { var m = v.reduce(function (a, b) { return a + b; }, 0) / v.length; return Math.sqrt(v.reduce(function (a, b) { return a + Math.pow(b - m, 2); }, 0) / v.length); }
  function calidad(mejor, validos, total, luz, sd) {
    if (!mejor.postura) return "Baja";
    if (mejor.fuente === "manos" && mejor.vis >= 0.6 && luz >= 60 && validos >= Math.ceil(total * 0.6) && sd <= 1.5) return "Alta";
    if (validos >= 2 && (mejor.fuente === "manos" || mejor.vis >= 0.4)) return "Media";
    return "Baja";
  }

  /* ---------- detectores MediaPipe ---------- */
  var detectores = null;
  function cargar() {
    if (!detectores) detectores = import(CDN + "/vision_bundle.mjs").then(function (m) {
      return m.FilesetResolver.forVisionTasks(CDN + "/wasm").then(function (fs) {
        var crear = function (clase, modelo, extra, delegado) {
          var o = Object.assign({ baseOptions: { modelAssetPath: modelo, delegate: delegado }, runningMode: "VIDEO" }, extra);
          return clase.createFromOptions(fs, o);
        };
        var par = function (delegado) {
          return Promise.all([crear(m.PoseLandmarker, MODELO_POSE, { numPoses: 1 }, delegado), crear(m.HandLandmarker, MODELO_MANO, { numHands: 2 }, delegado)]);
        };
        return par("GPU").catch(function () { return par("CPU"); });   // si la GPU del móvil no vale, se usa la CPU
      });
    }).then(function (r) { return { pose: r[0], mano: r[1] }; });
    detectores.catch(function () { detectores = null; });             // permite reintentar si falló la descarga
    return detectores;
  }
  var ultimoTs = 0;
  function leer(fuente) {                       // -> {pose, manos}
    if (FlexiMedir._detect) return Promise.resolve(FlexiMedir._detect(fuente));
    return cargar().then(function (d) {
      var ts = Math.max(performance.now(), ultimoTs + 1); ultimoTs = ts;
      var p = d.pose.detectForVideo(fuente, ts), mm = d.mano.detectForVideo(fuente, ts + 0.001);
      return { pose: p.landmarks && p.landmarks[0], manos: mm.landmarks || [] };
    });
  }

  /* ---------- voz y sonido ---------- */
  function hablar(t) { try { var u = new SpeechSynthesisUtterance(t); u.lang = "es-ES"; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {} }
  function pitar(f) { try { var c = pitar.c || (pitar.c = new (window.AudioContext || window.webkitAudioContext)()), o = c.createOscillator(), g = c.createGain();
    o.frequency.value = f; g.gain.value = .15; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + .15); } catch (e) {} }

  /* ---------- pantalla ---------- */
  function iniciar(cfg) {            // cfg: {tipo, opciones:[{puntos,texto,valor}], altura, guardarAltura(cm), elegir(valor)}
    var T = TEXTOS[cfg.tipo], ov = document.getElementById("med"), q = function (s) { return ov.querySelector(s); };
    var video = q("video"), live = q(".m-live"), cv = q(".m-res canvas"), stream = null, timer = null, bucle = false, ultimaLectura = 0, estadoVivo = "";
    var alturaIn = q(".m-altura");
    function ver(estado) { ov.dataset.estado = estado; }
    function parar() { clearInterval(timer); bucle = false; if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    function cerrar() { parar(); ov.hidden = true; try { speechSynthesis.cancel(); } catch (e) {} }
    function error(msg, det) { parar(); q(".m-msg").textContent = msg; q(".m-det").textContent = det ? "Detalle técnico: " + det : ""; ver("error"); }
    q(".m-pasos").textContent = T.pasos; if (cfg.altura) alturaIn.value = cfg.altura; ver("intro"); ov.hidden = false;
    q(".m-cerrar").onclick = cerrar;
    Array.prototype.forEach.call(ov.querySelectorAll(".m-mano"), function (b) { b.onclick = cerrar; });
    Array.prototype.forEach.call(ov.querySelectorAll(".m-repetir"), function (b) { b.onclick = empezar; });
    q(".m-empezar").onclick = empezar;
    q(".m-ahora").onclick = function () { clearInterval(timer); capturar(); };
    if (!FlexiMedir._detect) cargar().catch(function () {});      // empieza a descargar los modelos ya

    function altura() { var a = parseInt(alturaIn.value, 10); return a >= 100 && a <= 230 ? a : null; }

    function empezar() {
      parar();
      var h = altura();
      if (!h) { ver("intro"); alturaIn.focus(); q(".m-alt-aviso").hidden = false; return; }
      q(".m-alt-aviso").hidden = true;
      if (h !== cfg.altura) { cfg.altura = h; try { cfg.guardarAltura(h); } catch (e) {} }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return error("Tu navegador no permite usar la cámara aquí. Elige la respuesta a mano.");
      ver("carga");
      var listo = FlexiMedir._detect ? Promise.resolve() : cargar();
      listo.then(function () {
        return navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      }).then(function (s) {
        stream = s; video.srcObject = s;
        return video.play().catch(function () {}).then(function () { return esperarVideo(); });
      }).then(function () {
        var w = video.videoWidth || 640, hh = video.videoHeight || 480;
        var caja_ = q(".m-vwrap"), maxH = window.innerHeight - 120, anchoMax = ov.clientWidth - 32;
        var ancho = Math.min(anchoMax, 420, maxH * w / hh); caja_.style.width = ancho + "px"; caja_.style.height = ancho * hh / w + "px";
        live.width = w; live.height = hh; ver("cuenta"); vivo();
        var n = 10; q(".m-num").textContent = n; hablar("Colócate. Empiezo a contar.");
        timer = setInterval(function () {
          n--; q(".m-num").textContent = n > 0 ? n : "📸";
          if (n === 6) hablar(estadoVivo === "ok" ? "Te veo bien" : (estadoVivo === "manos" ? "Te veo, pero no distingo las manos" : "No te veo bien, ajusta el móvil"));
          if (n > 0 && n <= 5) { hablar(String(n)); pitar(660); }
          if (n === 0) { clearInterval(timer); pitar(990); capturar(); }
        }, 1000);
      }).catch(function (e) { error("No he podido preparar la cámara o el detector. Revisa el permiso y la conexión, o elige la respuesta a mano.", e && (e.name + ": " + e.message)); });
    }
    function esperarVideo() {
      return new Promise(function (ok) { if (video.videoWidth) return ok(); video.onloadedmetadata = function () { ok(); }; setTimeout(ok, 3000); });
    }

    // Vista en directo: esqueleto sobre la imagen y estado de la colocación.
    function vivo() {
      bucle = true;
      (function paso() {
        if (!bucle) return;
        var t = performance.now();
        if (t - ultimaLectura < 180) return requestAnimationFrame(paso);
        ultimaLectura = t;
        leer(video).then(function (d) {
          var c = live.getContext("2d"); c.clearRect(0, 0, live.width, live.height);
          dibujarPuntos(c, d, live.width, live.height);
          var ok = d.pose && Math.min(d.pose[L.HI].visibility, d.pose[L.HD].visibility) >= 0.3;
          estadoVivo = !ok ? "no" : ((d.manos || []).length >= 2 ? "ok" : "manos");
          q(".m-estado").textContent = estadoVivo === "ok" ? "✅ Te veo bien" : (estadoVivo === "manos" ? "👀 Te veo, pero no distingo las dos manos" : "⚠️ No te veo: colócate en el encuadre");
          q(".m-estado").dataset.e = estadoVivo;
        }).catch(function () {}).then(function () { requestAnimationFrame(paso); });
      })();
    }

    function foto() {
      var c = document.createElement("canvas"), w = video.videoWidth || 640, h = video.videoHeight || 480;
      c.width = w; c.height = h; c.getContext("2d").drawImage(video, 0, 0, w, h); return c;
    }
    function capturar() {                 // ventana de 1,5 s: se analizan los fotogramas que dé tiempo
      bucle = false; q(".m-estado").dataset.e = "";
      var res = [], fin = performance.now() + 1500, hecho = false;
      (function otra() {
        var f = foto();
        leer(video).then(function (d) { res.push({ f: f, d: d, r: evaluar(cfg.tipo, d, f.width, f.height, cfg.altura) }); })
          .catch(function (e) { if (!res.length && !hecho) { hecho = true; error("No se ha podido analizar la foto.", e && (e.name + ": " + e.message)); } })
          .then(function () {
            if (hecho) return;
            if (performance.now() < fin && res.length < 12) return otra();
            hecho = true; var u = res.length ? res[Math.floor(res.length / 2)].f : f;
            parar(); cv.width = u.width; cv.height = u.height; cv.getContext("2d").drawImage(u, 0, 0);
            q(".m-foto-prev").src = cv.toDataURL("image/jpeg", .7); ver("analiza"); setTimeout(function () { resolver(res); }, 50);
          });
      })();
    }
    function resolver(res) {
      var buenos = res.filter(function (x) { return x.r.ok; });
      if (!buenos.length) { hablar("No he podido medir. Repite la foto."); return error(res.length ? res[res.length - 1].r.motivo : "No he conseguido ninguna imagen."); }
      buenos.sort(function (a, b) { return a.r.cm - b.r.cm; });
      var mejor = buenos[Math.floor((buenos.length - 1) / 2)];      // fotograma mediano: robusto ante fallos puntuales
      var sd = desviacion(buenos.map(function (x) { return x.r.cm; })), luz = brillo(mejor.f), cal = calidad(mejor.r, buenos.length, res.length, luz, sd);
      cv.width = mejor.f.width; cv.height = mejor.f.height; cv.getContext("2d").drawImage(mejor.f, 0, 0);
      dibujar(cv, mejor.r);
      mostrar(mejor.r, buenos.length, res.length, luz, cal, sd);
    }
    function mostrar(r, validos, total, luz, cal, sd) {
      var op = cfg.opciones.filter(function (o) { return o.puntos === r.puntos; })[0], u = UMBRALES[cfg.tipo], g = T.gauge;
      var set = function (k, v) { q(".m-" + k).textContent = v; };
      q(".m-resultado").textContent = op ? op.texto : "";
      set("d-manos", (r.cm <= 0 ? "solapan " + Math.abs(r.cm).toFixed(1) : "hueco " + r.cm.toFixed(1)) + " cm");
      set("d-arriba", r.codoArriba + "°"); set("d-abajo", r.codoAbajo + "°"); set("d-hombros", r.incHombros.toFixed(1) + "°");
      set("d-fuente", r.fuente === "manos" ? "dedos de ambas manos" : "el cuerpo (estimado)");
      set("d-cal", cal + " · " + validos + "/" + total + " fotogramas" + (luz < 45 ? " · poca luz" : ""));
      q(".m-cal-fila").dataset.cal = cal;
      var pc = function (v) { return Math.max(0, Math.min(100, (v - g.min) / (g.max - g.min) * 100)); };
      q(".m-g-verde").style.width = pc(u.agarran) + "%"; q(".m-g-ambar").style.width = (pc(u.rozan) - pc(u.agarran)) + "%";
      q(".m-g-marca").style.left = pc(r.cm) + "%";
      q(".m-aviso-cal").hidden = cal !== "Baja";
      q(".m-usar").onclick = function () { cerrar(); if (op) cfg.elegir(op.valor); };
      hablar("Medido. " + (op ? op.texto : "")); ver("resultado");
    }
  }

  function dibujarPuntos(c, d, w, h) {           // vista en directo
    var s = Math.max(3, w / 200); c.fillStyle = "#ffb627"; c.strokeStyle = "rgba(14,124,134,.95)"; c.lineWidth = s;
    if (d.pose) { [L.HI, L.HD, L.EI, L.ED, L.MI, L.MD, L.CI, L.CD].forEach(function (i) { var p = d.pose[i]; if (p && (p.visibility == null || p.visibility > 0.3)) { c.beginPath(); c.arc(p.x * w, p.y * h, s * 1.4, 0, 7); c.fill(); } });
      [[L.HI, L.HD], [L.HI, L.EI], [L.EI, L.MI], [L.HD, L.ED], [L.ED, L.MD]].forEach(function (a) { var p = d.pose[a[0]], q2 = d.pose[a[1]]; if (p && q2) { c.beginPath(); c.moveTo(p.x * w, p.y * h); c.lineTo(q2.x * w, q2.y * h); c.stroke(); } }); }
    c.fillStyle = "#ff6b57"; (d.manos || []).forEach(function (m) { m.forEach(function (p) { c.beginPath(); c.arc(p.x * w, p.y * h, s * .8, 0, 7); c.fill(); }); });
  }
  function dibujar(cv, r) {                       // resultado sobre la foto
    var c = cv.getContext("2d"), s = Math.max(3, cv.width / 160), pts = r.pts;
    c.lineWidth = s; c.strokeStyle = "rgba(14,124,134,.95)"; c.fillStyle = "#ffb627";
    [["HI","HD"],["HI","CI"],["HD","CD"],["CI","CD"],["HI","EI"],["EI","MI"],["HD","ED"],["ED","MD"]].forEach(function (a) {
      c.beginPath(); c.moveTo(pts[a[0]].x, pts[a[0]].y); c.lineTo(pts[a[1]].x, pts[a[1]].y); c.stroke(); });
    Object.keys(pts).forEach(function (k) { c.beginPath(); c.arc(pts[k].x, pts[k].y, s * 1.6, 0, 7); c.fill(); });
    c.fillStyle = "#ff6b57"; r.manosPts.forEach(function (m) { m.forEach(function (p) { c.beginPath(); c.arc(p.x * cv.width, p.y * cv.height, s * .9, 0, 7); c.fill(); }); });
    if (r.cajas) { c.strokeStyle = "#ff6b57"; r.cajas.forEach(function (b) { c.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); }); }
  }
  return { iniciar: iniciar, evaluar: evaluar, UMBRALES: UMBRALES };
})();
