/* FLEXI · medición con la cámara. La foto se analiza en el propio móvil (no se sube a ningún sitio). */
window.FlexiMedir = (function () {
  var CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  var MODELO = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
  // Umbrales (en "torsos": distancia entre manos / distancia hombros-cadera). Se ajustan con pruebas reales.
  var UMBRALES = { manos_espalda: { agarran: 0.2, rozan: 0.6 } };
  var TEXTOS = {
    manos_espalda: {
      titulo: "Medir con la cámara",
      pasos: "Apoya el móvil de pie, a 2 m, y colócate de espaldas. Cuando empiece la cuenta atrás, lleva un brazo por arriba y otro por abajo e intenta juntar las manos. Te iré contando en voz alta.",
      mantener: "Mantén la posición…"
    }
  };
  var L = { HI: 11, HD: 12, CI: 23, CD: 24, MI: 15, MD: 16, DI: 19, DD: 20 };

  function evaluar(tipo, lm, ancho, alto) {
    var u = UMBRALES[tipo]; if (!u || !lm) return { ok: false, motivo: "No te he visto en la foto." };
    var P = function (i) { return { x: lm[i].x * ancho, y: lm[i].y * alto, v: lm[i].visibility == null ? 1 : lm[i].visibility }; };
    var dist = function (a, b) { return Math.hypot(a.x - b.x, a.y - b.y); };
    var req = [L.HI, L.HD, L.CI, L.CD, L.MI, L.MD].map(P);
    if (req.some(function (p) { return p.v < 0.5; })) return { ok: false, motivo: "No se ve bien tu cuerpo entero. Aléjate un poco o busca más luz." };
    var hs = { x: (req[0].x + req[1].x) / 2, y: (req[0].y + req[1].y) / 2 };
    var cd = { x: (req[2].x + req[3].x) / 2, y: (req[2].y + req[3].y) / 2 };
    var torso = dist(hs, cd);
    if (torso < alto * 0.12) return { ok: false, motivo: "Estás demasiado lejos. Acércate un poco." };
    var a = P(L.DI), b = P(L.DD);
    var mano = function (m, d) { return d.v >= 0.4 ? d : m; };
    var A = mano(req[4], a), B = mano(req[5], b);
    var arriba = A.y < B.y ? A : B;
    if (arriba.y > hs.y + 0.45 * torso)   // con las manos juntas en la espalda, la de arriba queda al menos hasta media espalda
      return { ok: false, motivo: "No veo que lleves un brazo por arriba. Repite la foto." };
    var r = dist(A, B) / torso, puntos = r <= u.agarran ? 3 : (r <= u.rozan ? 2 : 1);
    return { ok: true, puntos: puntos, valor: r };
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
    function cerrar() { clearInterval(timer); if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; ov.hidden = true; try { speechSynthesis.cancel(); } catch (e) {} }
    function error(msg) { q(".m-msg").textContent = msg; ver("error"); }
    q(".m-pasos").textContent = T.pasos; ver("intro"); ov.hidden = false;
    q(".m-cerrar").onclick = cerrar; q(".m-mano").onclick = cerrar; q(".m-mano2").onclick = cerrar; q(".m-repetir").onclick = function () { ver("intro"); };

    q(".m-empezar").onclick = function () {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return error("Tu navegador no permite usar la cámara aquí. Elige la respuesta a mano.");
      navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }).then(function (s) {
        stream = s; video.srcObject = s; video.play(); ver("cuenta");
        if (!FlexiMedir._detect) cargarDetector().catch(function () {});   // precarga el modelo durante la cuenta atrás
        var n = 10; q(".m-num").textContent = n; hablar("Colócate. Empiezo a contar.");
        timer = setInterval(function () {
          n--; q(".m-num").textContent = n > 0 ? n : "📸";
          if (n > 0 && n <= 5) { hablar(String(n)); pitar(660); }
          if (n === 0) { clearInterval(timer); pitar(990); capturar(); }
        }, 1000);
      }).catch(function () { error("No he podido abrir la cámara. Revisa el permiso o elige la respuesta a mano."); });
    };

    function capturar() {
      var w = video.videoWidth || 640, h = video.videoHeight || 480;
      cv.width = w; cv.height = h; cv.getContext("2d").drawImage(video, 0, 0, w, h);
      stream.getTracks().forEach(function (t) { t.stop(); }); stream = null;
      ver("analiza");
      detectar(cv).then(function (lm) {
        var r = evaluar(cfg.tipo, lm, cv.width, cv.height);
        dibujar(cv, lm);
        if (!r.ok) { hablar("No he podido medir. Repite la foto."); return error(r.motivo); }
        var op = cfg.opciones.filter(function (o) { return o.puntos === r.puntos; })[0];
        q(".m-resultado").textContent = op ? op.texto : "";
        q(".m-detalle").textContent = "Distancia entre manos: " + r.valor.toFixed(2) + " × tu torso";
        q(".m-usar").onclick = function () { cerrar(); if (op) cfg.elegir(op.valor); };
        hablar("Medido. " + (op ? op.texto : ""));
        ver("resultado");
      }).catch(function () { error("No se ha podido analizar la foto (¿sin conexión?). Elige la respuesta a mano."); });
    }
  }

  function dibujar(cv, lm) {
    if (!lm) return; var c = cv.getContext("2d"); c.fillStyle = "#ffb627";
    [L.HI, L.HD, L.CI, L.CD, L.MI, L.MD, L.DI, L.DD].forEach(function (i) {
      if (lm[i]) { c.beginPath(); c.arc(lm[i].x * cv.width, lm[i].y * cv.height, Math.max(5, cv.width / 90), 0, 7); c.fill(); }
    });
  }
  return { iniciar: iniciar, evaluar: evaluar, UMBRALES: UMBRALES };
})();
