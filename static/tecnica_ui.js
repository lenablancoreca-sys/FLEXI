/* FLEXI · pantalla de «Revisar mi técnica» dentro de la sesión (foto o vídeo). */
(function () {
  var ov = document.getElementById("tec"), btn = document.getElementById("tecnica");
  if (!ov || !btn || !window.FlexiTecnica) return;
  var T = window.FlexiTecnica, M = window.FlexiMedir.util, q = function (s) { return ov.querySelector(s); };
  var video = q("video"), live = q(".t-live"), stream = null, timer = null, bucle = false, ctx = null, modo = "foto", estadoVivo = "", ultima = 0;
  var URL_GUARDAR = ov.dataset.guardar, URL_LISTA = ov.dataset.lista;

  function ver(e) { ov.dataset.estado = e; }
  function parar() { clearInterval(timer); bucle = false; if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  function cerrar() { parar(); ov.hidden = true; try { speechSynthesis.cancel(); } catch (e) {} }
  function error(msg, det) { parar(); q(".t-msg").textContent = msg; q(".t-det").textContent = det ? "Detalle técnico: " + det : ""; ver("error"); }
  function aviso(t) { var a = document.getElementById("tec-aviso"); a.textContent = t; a.hidden = false; clearTimeout(aviso.t); aviso.t = setTimeout(function () { a.hidden = true; }, 2500); }
  var hablar = M.hablar, pitar = M.pitar;

  btn.onclick = function () {
    var p = document.querySelector("#pasos .paso:not([hidden])");
    if (!p || p.classList.contains("final") || !p.dataset.nombre) return aviso("Elige un ejercicio para revisar tu técnica.");
    var b = p.querySelector(".inicio"); if (b && b.textContent.trim() === "Pausar") b.click();     // pausa el cronómetro
    ctx = { tarea: p.dataset.tarea, nombre: p.dataset.nombre, desc: p.dataset.desc || "", ritmo: p.dataset.modo === "reps" ? (+p.dataset.ritmo || 0) : 0, perfil: T.perfilDe(p.dataset.nombre) };
    q(".t-nombre").textContent = ctx.nombre;
    q(".t-coloca").textContent = "Apoya el móvil a unos 2 m, colócate " + T.fotoVista(ctx.perfil) + " y que se vea todo el cuerpo.";
    q(".t-video").disabled = typeof MediaRecorder === "undefined"; q(".t-video small").textContent = typeof MediaRecorder === "undefined" ? "no disponible en este navegador" : "5 s + graba 8 s";
    ver("intro"); ov.hidden = false;
    if (!window.FlexiMedir._detect) M.cargar(false).catch(function () {});
  };
  function etiquetasCam() { Array.prototype.forEach.call(ov.querySelectorAll(".t-cam"), function (b) { b.innerHTML = M.camara.etiqueta(); }); }
  Array.prototype.forEach.call(ov.querySelectorAll(".t-cam"), function (b) {
    b.onclick = function () { M.camara.alternar(); etiquetasCam(); if (ov.dataset.estado === "cuenta" && q(".t-rec").hidden) empezar(modo); };
  });
  etiquetasCam();
  q(".t-cerrar").onclick = cerrar; q(".t-fin").onclick = cerrar;
  q(".t-foto").onclick = function () { empezar("foto"); };
  q(".t-video").onclick = function () { empezar("video"); };
  Array.prototype.forEach.call(ov.querySelectorAll(".t-repetir"), function (b) { b.onclick = function () { ver("intro"); }; });

  function esperarVideo() { return new Promise(function (ok) { if (video.videoWidth) return ok(); video.onloadedmetadata = function () { ok(); }; setTimeout(ok, 3000); }); }
  function empezar(m) {
    parar(); modo = m; ver("carga");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return error("Tu navegador no permite usar la cámara aquí.");
    var listo = window.FlexiMedir._detect ? Promise.resolve() : M.cargar(false);
    listo.then(function () { return M.camara.abrir(M.camara.get()); })
      .then(function (s) {
        stream = s; video.srcObject = s;
        var frontal = M.camara.get() === "user"; try { var st = s.getVideoTracks()[0].getSettings(); if (st.facingMode) frontal = st.facingMode === "user"; } catch (e) {}
        q(".t-vwrap").classList.toggle("trasera", !frontal); etiquetasCam(); return video.play().catch(function () {}).then(esperarVideo); })
      .then(function () {
        var w = video.videoWidth || 640, h = video.videoHeight || 480, caja = q(".t-vwrap"), maxH = window.innerHeight - 150, aMax = Math.min(ov.clientWidth - 32, 420);
        var ancho = Math.min(aMax, maxH * w / h); caja.style.width = ancho + "px"; caja.style.height = ancho * h / w + "px";
        live.width = w; live.height = h; ver("cuenta"); q(".t-rec").hidden = true; vivo();
        var total = m === "foto" ? 10 : 5, n = total; q(".t-num").innerHTML = "<span>" + n + "</span>"; hablar("Colócate. Empiezo a contar.");
        timer = setInterval(function () {
          n--; q(".t-num").innerHTML = n > 0 ? "<span>" + n + "</span>" : "";
          if (n > 0 && n <= 3) { hablar(String(n)); pitar(660); }
          if (n === 0) { clearInterval(timer); pitar(990); m === "foto" ? capturarFoto() : grabar(); }
        }, 1000);
      }).catch(function (e) { error("No he podido abrir la cámara o cargar el detector. Revisa el permiso y la conexión.", e && (e.name + ": " + e.message)); });
  }

  function vivo() {                       // esqueleto en directo + estado de colocación
    bucle = true;
    (function paso() {
      if (!bucle) return;
      var t = performance.now(); if (t - ultima < 220) return requestAnimationFrame(paso); ultima = t;
      M.leer(video, false).then(function (d) {
        var c = live.getContext("2d"); c.clearRect(0, 0, live.width, live.height); M.dibujarPuntos(c, d, live.width, live.height);
        var vv = function (i) { return d.pose[i].visibility; }, ok = !!d.pose && Math.max(vv(11), vv(12)) >= 0.3 && Math.max(vv(23), vv(24)) >= 0.3;     // basta con el lado cercano
        estadoVivo = ok ? "ok" : "no"; var e = q(".t-estado"); e.dataset.e = estadoVivo;
        e.innerHTML = ok ? ico("ok") + " Te veo bien" : ico("alerta") + " No te veo entero: aléjate o ajusta el móvil";
      }).catch(function () {}).then(function () { requestAnimationFrame(paso); });
    })();
  }
  function foto() { var c = document.createElement("canvas"), w = video.videoWidth || 640, h = video.videoHeight || 480; c.width = w; c.height = h; c.getContext("2d").drawImage(video, 0, 0, w, h); return c; }

  function capturarFoto() {
    bucle = false; var marcos = [], fin = performance.now() + 1500, listo = false;
    (function otra() {
      var f = foto();
      M.leer(video, false).then(function (d) { marcos.push({ lm: d.pose, f: f }); })
        .catch(function (e) { if (!listo && !marcos.length) { listo = true; error("No se ha podido analizar la imagen.", e && (e.name + ": " + e.message)); } })
        .then(function () { if (listo) return; if (performance.now() < fin && marcos.length < 12) return otra(); listo = true; parar(); ver("analiza"); setTimeout(function () { resultado(marcos, "foto", null, null); }, 40); });
    })();
  }

  function grabar() {
    var tipos = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"], mime = tipos.filter(function (t) { return MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t); })[0] || "";
    var trozos = [], rec;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 1500000 } : { videoBitsPerSecond: 1500000 }); } catch (e) { return error("Este navegador no puede grabar vídeo. Prueba con la foto.", e && e.message); }
    rec.ondataavailable = function (e) { if (e.data && e.data.size) trozos.push(e.data); };
    var marcos = [], miniatura = null, ini = performance.now(), DUR = 8000, terminado = false;
    q(".t-rec").hidden = false; q(".t-num").innerHTML = ""; hablar("Grabando"); rec.start(500);
    var fin = function () {
      if (terminado) return; terminado = true; bucle = false; q(".t-rec").hidden = true;
      rec.onstop = function () {
        var blob = new Blob(trozos, { type: (rec.mimeType || mime || "video/webm").split(";")[0] });
        parar(); ver("analiza"); setTimeout(function () { resultado(marcos, "video", blob, miniatura); }, 40);
      };
      try { rec.stop(); } catch (e) { rec.onstop(); }
      pitar(990);
    };
    bucle = true;
    (function paso() {
      if (!bucle || terminado) return;
      var t = performance.now() - ini; q(".t-rec b").textContent = Math.max(0, Math.ceil((DUR - t) / 1000)) + " s";
      if (t >= DUR) return fin();
      var f = (!miniatura && t > DUR / 2) ? foto() : null; if (f) miniatura = f;
      M.leer(video, false).then(function (d) {
        marcos.push({ lm: d.pose, f: f });
        var c = live.getContext("2d"); c.clearRect(0, 0, live.width, live.height); M.dibujarPuntos(c, d, live.width, live.height);
      }).catch(function () {}).then(function () { requestAnimationFrame(paso); });
    })();
  }

  var UN = null;
  function pintar(c, lm, w, h) {          // esqueleto sobre la foto del resultado
    UN = UN || M.UNIONES; var s = Math.max(3, w / 160), g = c.getContext("2d"); if (!lm) return;
    g.lineWidth = s; g.strokeStyle = "rgba(14,124,134,.95)"; g.fillStyle = "#ffb627";
    var okp = function (i) { return lm[i] && (lm[i].visibility == null || lm[i].visibility > 0.3); };
    UN.forEach(function (a) { if (okp(a[0]) && okp(a[1])) { g.beginPath(); g.moveTo(lm[a[0]].x * w, lm[a[0]].y * h); g.lineTo(lm[a[1]].x * w, lm[a[1]].y * h); g.stroke(); } });
    [7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32].forEach(function (i) { if (okp(i)) { g.beginPath(); g.arc(lm[i].x * w, lm[i].y * h, s * 1.5, 0, 7); g.fill(); } });
  }
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };

  function resultado(marcos, tipo, blob, mini) {
    var w = (marcos.find(function (m) { return m.f; }) || { f: { width: 640 } }).f.width || 640, h = (marcos.find(function (m) { return m.f; }) || { f: { height: 480 } }).f.height || 480;
    if (!marcos.some(function (m) { return m.f; })) { w = video.videoWidth || 640; h = video.videoHeight || 480; }
    var r = T.analizar(marcos, w, h, { perfil: ctx.perfil, descripcion: ctx.desc, tipo: tipo, ritmo: ctx.ritmo, duracion: 8 });
    if (!r.ok) { hablar("No he podido analizar. Repite."); return error(r.motivo); }
    // Imagen representativa: el fotograma central con cuerpo detectado
    var con = marcos.filter(function (m) { return m.lm && m.f; }), rep = con.length ? con[Math.floor((con.length - 1) / 2)] : { lm: (marcos.filter(function (m) { return m.lm; })[0] || {}).lm, f: mini };
    var cv = q(".t-res canvas"), fr = rep.f || mini; if (fr) { cv.width = fr.width; cv.height = fr.height; cv.getContext("2d").drawImage(fr, 0, 0); pintar(cv, rep.lm, fr.width, fr.height); cv.hidden = false; } else cv.hidden = true;
    q(".t-punt").style.setProperty("--p", r.puntuacion == null ? 0 : r.puntuacion); q(".t-punt b").textContent = r.puntuacion == null ? "–" : r.puntuacion; q(".t-etq").textContent = r.etiqueta;
    var html = "";
    r.avisos.forEach(function (a) { html += '<p class="t-av">' + ico("ojo") + "<span>" + esc(a) + "</span></p>"; });
    if (r.corregir.length) { html += "<h3>A corregir</h3>"; r.corregir.forEach(function (x) { html += '<div class="t-card mal"><b>' + esc(x.t) + " · " + esc(x.v) + "</b><span>" + esc(x.c) + "</span></div>"; }); }
    if (r.bien.length) { html += "<h3>Lo haces bien</h3><ul>"; r.bien.forEach(function (x) { html += "<li>" + ico("ok") + "<span>" + esc(x) + "</span></li>"; }); html += "</ul>"; }
    if (r.consejo) html += '<div class="t-card cons"><b>' + ico("idea") + ' Consejo clave</b><span>' + esc(r.consejo) + "</span></div>";
    if (r.datos.length) { html += '<details><summary>Datos medidos</summary><dl class="t-datos">'; r.datos.forEach(function (d) { html += "<div><dt>" + esc(d[0]) + "</dt><dd>" + esc(d[1]) + "</dd></div>"; }); html += "</dl></details>"; }
    q(".t-fb").innerHTML = html; ver("resultado"); q(".t-res").scrollTop = 0;
    hablar(r.etiqueta + ". " + (r.corregir[0] ? "Lo principal: " + r.corregir[0].c : "Sigue así."));
    guardar(r, tipo, blob, fr, mini, cv);
  }

  function aJpeg(canvas) { return new Promise(function (ok) { canvas.toBlob(ok, "image/jpeg", 0.85); }); }
  function guardar(r, tipo, blob, fr, mini, cv) {
    var est = q(".t-guard"); est.innerHTML = ico("nube") + " Guardando en tu cuenta (privado)…";
    var original = fr || mini, pasos = [];
    if (tipo === "foto") pasos.push(original ? aJpeg(original) : Promise.resolve(null)); else pasos.push(Promise.resolve(blob), mini ? aJpeg(mini) : (original ? aJpeg(original) : Promise.resolve(null)));
    Promise.all(pasos).then(function (b) {
      var f = new FormData();
      f.append("tarea_id", ctx.tarea || ""); f.append("ejercicio", ctx.nombre); f.append("tipo", tipo); f.append("puntuacion", r.puntuacion == null ? "" : r.puntuacion);
      f.append("feedback", JSON.stringify({ etiqueta: r.etiqueta, bien: r.bien, corregir: r.corregir, consejo: r.consejo, avisos: r.avisos, vista: r.vista, perfil: r.perfil }));
      f.append("metricas", JSON.stringify({ datos: r.datos, fotogramas: r.fotogramas }));
      if (b[0]) f.append("archivo", new File([b[0]], tipo === "foto" ? "foto.jpg" : "video." + (/mp4/.test(b[0].type) ? "mp4" : "webm"), { type: b[0].type || (tipo === "foto" ? "image/jpeg" : "video/webm") }));
      if (tipo === "video" && b[1]) f.append("miniatura", new File([b[1]], "mini.jpg", { type: "image/jpeg" }));
      return fetch(URL_GUARDAR, { method: "POST", body: f, credentials: "same-origin" }).then(function (x) { return x.json().then(function (j) { return [x.ok, j]; }); });
    }).then(function (x) {
      if (x[0] && x[1].ok) est.innerHTML = ico('ok') + ' Guardado en privado · <a href="' + URL_LISTA + '">Ver mis ejecuciones</a>';
      else throw new Error((x[1] && x[1].error) || "Error al guardar");
    }).catch(function (e) { est.innerHTML = ico('alerta') + ' No se pudo guardar (' + esc(e.message) + '). <button type="button" class="t-reint">Reintentar</button>'; var b = est.querySelector(".t-reint"); if (b) b.onclick = function () { guardar(r, tipo, blob, fr, mini, cv); }; });
  }
})();
