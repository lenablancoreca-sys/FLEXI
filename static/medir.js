/* FLEXI · medición con la cámara. La foto se analiza en el propio móvil (no se sube a ningún sitio). */
window.FlexiMedir = (function () {
  var CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  var MODELO = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task";
  // Umbrales (en "torsos": distancia entre manos / distancia hombros-cadera). Se ajustan con pruebas reales.
  var UMBRALES = { manos_espalda: { agarran: 0.2, rozan: 0.6 } };
  var TEXTOS = {
    manos_espalda: {
      titulo: "Medir con la cámara",
      pasos: "Apoya el móvil de pie, a 2 m, y colócate de espaldas. Cuando empiece la cuenta atrás, lleva un brazo por arriba y otro por abajo e intenta juntar las manos. Te iré contando en voz alta.",
      mantener: "Mantén la posición…"
    }
  };
  var L = { HI: 11, HD: 12, EI: 13, ED: 14, MI: 15, MD: 16, DI: 19, DD: 20, CI: 23, CD: 24 };
  var NFOTOS = 5, GAP = 250;   // se hacen 5 fotos en un segundo y se elige el mejor intento

  function evaluar(tipo, lm, ancho, alto) {
    var u = UMBRALES[tipo]; if (!u || !lm) return { ok: false, motivo: "No te he visto en la foto." };
    var P = function (i) { return { x: lm[i].x * ancho, y: lm[i].y * alto, v: lm[i].visibility == null ? 1 : lm[i].visibility }; };
    var dist = function (a, b) { return Math.hypot(a.x - b.x, a.y - b.y); };
    var ang = function (a, b, c) {      // ángulo en b entre a-b y c-b, en grados
      var v1 = [a.x - b.x, a.y - b.y], v2 = [c.x - b.x, c.y - b.y];
      var cos = (v1[0] * v2[0] + v1[1] * v2[1]) / ((Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1])) || 1);
      return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
    };
    var recta = function (a, b) { var g = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI; g = Math.abs(g); return Math.min(g, 180 - g); };
    var hi = P(L.HI), hd = P(L.HD), ci = P(L.CI), cd = P(L.CD), ei = P(L.EI), ed = P(L.ED), mi = P(L.MI), md = P(L.MD);
    // Solo hacen falta hombros y manos; las caderas son opcionales (si no se ven, la escala sale del ancho de hombros).
    var vis = Math.min(hi.v, hd.v, mi.v, md.v);
    var ancho_h = dist(hi, hd);
    if (ancho_h < ancho * 0.03) return { ok: false, motivo: "No distingo bien tus hombros. Acércate un poco al móvil." };
    var hs = { x: (hi.x + hd.x) / 2, y: (hi.y + hd.y) / 2 }, cm = { x: (ci.x + cd.x) / 2, y: (ci.y + cd.y) / 2 };
    var caderas = Math.min(ci.v, cd.v) >= 0.3 && cm.y > hs.y;
    var torso = caderas ? dist(hs, cm) : ancho_h * 1.25;     // el torso mide ~1,25 veces el ancho de hombros
    var di = P(L.DI), dd = P(L.DD), A = di.v >= 0.3 ? di : mi, B = dd.v >= 0.3 ? dd : md;
    var altoA = A.y < B.y;                     // A es la mano de arriba
    var arriba = altoA ? A : B;
    var postura = arriba.y <= hs.y + 0.45 * torso;   // con las manos juntas en la espalda, la de arriba queda al menos hasta media espalda
    var r = dist(A, B) / torso, puntos = r <= u.agarran ? 3 : (r <= u.rozan ? 2 : 1);
    var codoI = ang(hi, ei, mi), codoD = ang(hd, ed, md);
    return { ok: true, puntos: puntos, valor: r, vis: vis, torso: torso, postura: postura, caderas: caderas,
      codoArriba: Math.round(altoA ? codoI : codoD), codoAbajo: Math.round(altoA ? codoD : codoI),
      incHombros: recta(hi, hd), incCaderas: recta(ci, cd), manos: [A, B],
      pts: { HI: hi, HD: hd, EI: ei, ED: ed, MI: mi, MD: md, CI: ci, CD: cd } };
  }

  function brillo(cv) {                         // luminosidad media 0-255 de la foto
    var c = document.createElement("canvas"); c.width = 32; c.height = 24;
    var x = c.getContext("2d"); x.drawImage(cv, 0, 0, 32, 24);
    var d = x.getImageData(0, 0, 32, 24).data, s = 0, n = d.length / 4;
    for (var i = 0; i < d.length; i += 4) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return s / n;
  }
  function calidad(mejor, validos, total, luz) {
    if (!mejor.postura) return "Baja";
    if (mejor.vis >= 0.7 && luz >= 60 && validos >= 3) return "Alta";
    if (mejor.vis >= 0.4 && validos >= 2) return "Media";
    return "Baja";
  }

  var detector = null;
  function cargarDetector() {
    if (!detector) detector = import(CDN + "/vision_bundle.mjs").then(function (m) {
      return m.FilesetResolver.forVisionTasks(CDN + "/wasm").then(function (fs) {
        return m.PoseLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: MODELO }, runningMode: "IMAGE", numPoses: 1 });
      });
    });
    return detector;
  }
  function detectar(canvas) {
    if (FlexiMedir._detect) return FlexiMedir._detect(canvas);   // gancho para pruebas
    return cargarDetector().then(function (d) { var r = d.detect(canvas); return r.landmarks && r.landmarks[0]; });
  }

  function hablar(t) { try { var u = new SpeechSynthesisUtterance(t); u.lang = "es-ES"; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {} }
  function pitar(f) { try { var c = pitar.c || (pitar.c = new (window.AudioContext || window.webkitAudioContext)()), o = c.createOscillator(), g = c.createGain();
    o.frequency.value = f; g.gain.value = .15; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + .15); } catch (e) {} }

  function iniciar(cfg) {            // cfg: {tipo, opciones:[{puntos,texto,valor}], elegir(valor)}
    var T = TEXTOS[cfg.tipo], ov = document.getElementById("med"), q = function (s) { return ov.querySelector(s); };
    var video = q("video"), cv = q("canvas"), stream = null, timer = null;
    function ver(estado) { ov.dataset.estado = estado; }
    function parar() { clearInterval(timer); if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    function cerrar() { parar(); ov.hidden = true; try { speechSynthesis.cancel(); } catch (e) {} }
    function error(msg, det) { parar(); q(".m-msg").textContent = msg; q(".m-det").textContent = det ? "Detalle técnico: " + det : ""; ver("error"); }
    q(".m-pasos").textContent = T.pasos; ver("intro"); ov.hidden = false;
    q(".m-cerrar").onclick = cerrar;
    Array.prototype.forEach.call(ov.querySelectorAll(".m-mano"), function (b) { b.onclick = cerrar; });
    Array.prototype.forEach.call(ov.querySelectorAll(".m-repetir"), function (b) { b.onclick = empezar; });   // vuelve a empezar la cuenta atrás
    q(".m-empezar").onclick = empezar;

    function empezar() {
      parar();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return error("Tu navegador no permite usar la cámara aquí. Elige la respuesta a mano.");
      navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }).then(function (s) {
        stream = s; video.srcObject = s; video.play(); ver("cuenta");
        if (!FlexiMedir._detect) cargarDetector().catch(function () {});   // precarga el modelo durante la cuenta atrás
        var n = 10; q(".m-num").textContent = n; hablar("Colócate. Empiezo a contar.");
        timer = setInterval(function () {
          n--; q(".m-num").textContent = n > 0 ? n : "📸";
          if (n > 0 && n <= 5) { hablar(String(n)); pitar(660); }
          if (n === 0) disparar();
        }, 1000);
      }).catch(function (e) { error("No he podido abrir la cámara. Revisa el permiso o elige la respuesta a mano.", e && (e.name + " " + e.message)); });
    }

    function disparar() {
      clearInterval(timer);
      try { pitar(990); capturar(); } catch (e) { error("No se ha podido hacer la foto.", e && (e.name + ": " + e.message)); }
    }
    q(".m-ahora").onclick = disparar;
    function foto() {
      var c = document.createElement("canvas"), w = video.videoWidth || 640, h = video.videoHeight || 480;
      c.width = w; c.height = h; c.getContext("2d").drawImage(video, 0, 0, w, h); return c;
    }
    function capturar() {
      var fotos = [], i = 0;
      (function otra() {
        fotos.push(foto()); i++;
        if (i < NFOTOS) return setTimeout(otra, GAP);
        parar(); var u = fotos[Math.floor(NFOTOS / 2)];
        cv.width = u.width; cv.height = u.height; cv.getContext("2d").drawImage(u, 0, 0);
        q(".m-foto-prev").src = cv.toDataURL("image/jpeg", .7); ver("analiza"); analizar(fotos);
      })();
    }
    function analizar(fotos) {
      var res = [], seq = Promise.resolve();
      fotos.forEach(function (f) {
        seq = seq.then(function () { return detectar(f); }).then(function (lm) { res.push({ f: f, lm: lm, r: evaluar(cfg.tipo, lm, f.width, f.height) }); });
      });
      seq.then(function () {
        var buenos = res.filter(function (x) { return x.r.ok; });
        if (!buenos.length) { hablar("No he podido medir. Repite la foto."); return error(res[res.length - 1].r.motivo); }
        buenos.sort(function (a, b) { return a.r.valor - b.r.valor; });
        var mejor = buenos[Math.floor((buenos.length - 1) / 2)];   // la foto "mediana": evita quedarse con un fallo puntual del detector
        var luz = brillo(mejor.f), cal = calidad(mejor.r, buenos.length, res.length, luz);
        cv.width = mejor.f.width; cv.height = mejor.f.height; cv.getContext("2d").drawImage(mejor.f, 0, 0);
        dibujar(cv, mejor.r, cfg.tipo);
        mostrar(mejor.r, buenos.length, res.length, luz, cal);
      }).catch(function (e) { error("No se ha podido analizar la foto (¿sin conexión?). Elige la respuesta a mano.", e && (e.name + ": " + e.message)); });
    }
    function mostrar(r, validos, total, luz, cal) {
      var op = cfg.opciones.filter(function (o) { return o.puntos === r.puntos; })[0], u = UMBRALES[cfg.tipo];
      q(".m-resultado").textContent = op ? op.texto : "";
      var set = function (k, v) { q(".m-" + k).textContent = v; };
      set("d-manos", r.valor.toFixed(2) + " × torso");
      set("d-arriba", r.codoArriba + "°"); set("d-abajo", r.codoAbajo + "°");
      set("d-hombros", r.incHombros.toFixed(1) + "°");
      set("d-cal", cal + " · " + validos + "/" + total + " fotos" + (luz < 45 ? " · poca luz" : ""));
      q(".m-cal-fila").dataset.cal = cal;
      var max = 1.2, pos = Math.min(r.valor, max) / max * 100;
      q(".m-g-verde").style.width = u.agarran / max * 100 + "%";
      q(".m-g-ambar").style.width = (u.rozan - u.agarran) / max * 100 + "%";
      q(".m-g-marca").style.left = pos + "%";
      q(".m-aviso-cal").hidden = cal !== "Baja";
      q(".m-usar").onclick = function () { cerrar(); if (op) cfg.elegir(op.valor); };
      hablar("Medido. " + (op ? op.texto : ""));
      ver("resultado");
    }
  }

  function dibujar(cv, r, tipo) {      // puntos clave, tronco y la línea entre las manos
    var c = cv.getContext("2d"), s = Math.max(3, cv.width / 160);
    var pts = r.pts;
    c.lineWidth = s; c.strokeStyle = "rgba(14,124,134,.95)"; c.fillStyle = "#ffb627";
    if (pts) {
      [["HI","HD"],["HI","CI"],["HD","CD"],["CI","CD"],["HI","EI"],["EI","MI"],["HD","ED"],["ED","MD"]].forEach(function (s2) {
        c.beginPath(); c.moveTo(pts[s2[0]].x, pts[s2[0]].y); c.lineTo(pts[s2[1]].x, pts[s2[1]].y); c.stroke();
      });
      Object.keys(pts).forEach(function (k) { c.beginPath(); c.arc(pts[k].x, pts[k].y, s * 1.6, 0, 7); c.fill(); });
    }
    var a = r.manos[0], b = r.manos[1]; c.strokeStyle = "#ff6b57"; c.setLineDash([s * 2, s * 1.5]); c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke(); c.setLineDash([]);
  }
  return { iniciar: iniciar, evaluar: evaluar, UMBRALES: UMBRALES };
})();
