/* FLEXI · pantalla de «Revisar mi técnica» dentro de la sesión (foto o vídeo).
   Mismas mejoras que la medición del test: cámara elegible y cambiable en caliente, detector que carga sin bloquear la cámara,
   puntos suavizados, control de inclinación y de luz (fiabilidad) y cuenta atrás hablada.
   El vídeo se puede volver a ver en bucle con el esqueleto sincronizado y ampliarlo (FlexiVisor). */
(function () {
  var ov = document.getElementById("tec"), btn = document.getElementById("tecnica");
  if (!ov || !btn || !window.FlexiTecnica) return;
  var T = window.FlexiTecnica, M = window.FlexiMedir.util, V = window.FlexiVisor, q = function (s) { return ov.querySelector(s); };
  var video = q("video"), live = q(".t-live"), stream = null, timer = null, bucle = false, ctx = null, modo = "foto", estadoVivo = "", ultima = 0;
  var grab = null, cambiando = false, detListo = false, listoProm = null, sv = null, dim = { w: 640, h: 480 }, urlVideo = null, ultimoRes = null;
  var URL_GUARDAR = ov.dataset.guardar, URL_LISTA = ov.dataset.lista;
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var hablar = M.hablar, pitar = M.pitar;

  function ver(e) { ov.dataset.estado = e; var z = document.querySelector(".vz"); if (z && e !== "resultado") z.remove(); }
  function cancelarGrab() { if (grab) { grab.cancel = true; grab.terminado = true; try { grab.rec.stop(); } catch (e) {} grab = null; } }
  function parar() { clearInterval(timer); bucle = false; cancelarGrab(); if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  function liberarVideo() { if (urlVideo) { try { URL.revokeObjectURL(urlVideo); } catch (e) {} urlVideo = null; } var v = q(".t-video-r"); if (v) { try { v.pause(); } catch (e) {} v.removeAttribute("src"); } if (ov._sinc) { ov._sinc.parar(); ov._sinc = null; } }
  function cerrar() { parar(); liberarVideo(); ov.hidden = true; if (window.FlexiVoz) FlexiVoz.callar(); var z = document.querySelector(".vz"); if (z) z.remove(); }
  function error(msg, det) { parar(); q(".t-msg").textContent = msg; q(".t-det").textContent = det ? "Detalle técnico: " + det : ""; ver("error"); }
  function aviso(t) { var a = document.getElementById("tec-aviso"); a.textContent = t; a.hidden = false; clearTimeout(aviso.t); aviso.t = setTimeout(function () { a.hidden = true; }, 2500); }
  var mediana = function (a) { if (!a.length) return null; var b = a.slice().sort(function (x, y) { return x - y; }); return b[Math.floor((b.length - 1) / 2)]; };

  document.addEventListener("click", function (e) { if (e.target.closest(".tec-grande")) btn.click(); });   // botón grande dentro de cada ejercicio
  btn.onclick = function () {
    var p = document.querySelector("#pasos .paso:not([hidden])");
    if (!p || p.classList.contains("final") || !p.dataset.nombre) return aviso("Elige un ejercicio para revisar tu técnica.");
    var b = p.querySelector(".inicio"); if (b && b.textContent.trim() === "Pausar") b.click();     // pausa el cronómetro
    ctx = { tarea: p.dataset.tarea, nombre: p.dataset.nombre, desc: p.dataset.desc || "", ritmo: p.dataset.modo === "reps" ? (+p.dataset.ritmo || 0) : 0, perfil: T.perfilDe(p.dataset.nombre) };
    q(".t-nombre").textContent = ctx.nombre;
    q(".t-coloca").textContent = "Apoya el móvil a unos 2 m, colócate " + T.fotoVista(ctx.perfil) + " y que se vea todo el cuerpo.";
    q(".t-video").disabled = typeof MediaRecorder === "undefined"; q(".t-video small").textContent = typeof MediaRecorder === "undefined" ? "no disponible en este navegador" : "5 s + graba 8 s";
    etiquetasCam(); ver("intro"); ov.hidden = false;
    if (!window.FlexiMedir._detect) M.cargar(false).catch(function () {});        // el detector empieza a descargarse ya
  };

  /* ---------- cámara: selector, insignia y cambio en caliente ---------- */
  function etiquetasCam() {
    Array.prototype.forEach.call(ov.querySelectorAll(".t-cam"), function (b) { b.innerHTML = M.camara.etiqueta(); });
    Array.prototype.forEach.call(ov.querySelectorAll(".t-sel"), function (b) { b.setAttribute("aria-checked", b.dataset.cam === M.camara.get() ? "true" : "false"); });
    q(".t-camhint").textContent = "Se abrirá la cámara " + M.camara.nombre() + ". Podrás cambiarla en cualquier momento, incluso mientras grabas.";
    q(".t-camact").innerHTML = ico("camara") + " Cámara " + M.camara.nombre();
  }
  Array.prototype.forEach.call(ov.querySelectorAll(".t-sel"), function (b) { b.onclick = function () { M.camara.set(b.dataset.cam); etiquetasCam(); }; });
  Array.prototype.forEach.call(ov.querySelectorAll(".t-cam"), function (b) {
    b.onclick = function () { M.camara.alternar(); etiquetasCam(); if (ov.dataset.estado === "cuenta") cambiarCamara(); };
  });
  q(".t-cerrar").onclick = cerrar; Array.prototype.forEach.call(ov.querySelectorAll(".t-fin"), function (b) { b.onclick = cerrar; });
  q(".t-foto").onclick = function () { empezar("foto"); };
  q(".t-video").onclick = function () { empezar("video"); };
  Array.prototype.forEach.call(ov.querySelectorAll(".t-repetir"), function (b) { b.onclick = function () { liberarVideo(); etiquetasCam(); ver("intro"); }; });

  function esperarVideo() { return new Promise(function (ok) { if (video.videoWidth) return ok(); video.onloadedmetadata = function () { ok(); }; setTimeout(ok, 3000); }); }
  function aplicarStream(s) {
    stream = s; video.srcObject = s;
    var frontal = M.camara.get() === "user"; try { var st = s.getVideoTracks()[0].getSettings(); if (st.facingMode) frontal = st.facingMode === "user"; } catch (e) {}
    q(".t-vwrap").classList.toggle("trasera", !frontal); etiquetasCam();
    return video.play().catch(function () {}).then(esperarVideo);
  }
  function ajustarVideo() {
    var w = video.videoWidth || 640, h = video.videoHeight || 480, caja = q(".t-vwrap"), maxH = window.innerHeight - 150, aMax = Math.min(ov.clientWidth - 32, 420);
    var ancho = Math.min(aMax, maxH * w / h); caja.style.width = ancho + "px"; caja.style.height = ancho * h / w + "px";
    live.width = w; live.height = h; dim = { w: w, h: h };
  }
  function cambiarCamara() {                // cuenta atrás o grabación en curso
    if (cambiando) return; cambiando = true;
    var grabando = !!grab; cancelarGrab(); bucle = false;
    q(".t-rec").hidden = true; q(".t-estado").textContent = "Cambiando de cámara…"; q(".t-estado").dataset.e = "";
    if (stream) stream.getTracks().forEach(function (x) { x.stop(); }); stream = null;        // muchos móviles solo dejan una cámara abierta
    M.camara.abrir(M.camara.get()).then(aplicarStream).catch(function () {
      M.camara.alternar(); etiquetasCam();       // no se pudo: se vuelve a la cámara anterior
      return M.camara.abrir(M.camara.get()).then(aplicarStream);
    }).then(function () {
      ajustarVideo(); cambiando = false; sv = new M.Suavizador();
      if (grabando) { vivo(); hablar("Cámara " + M.camara.nombre() + ". Empiezo a grabar de nuevo."); grabar(); } else vivo();
    }).catch(function (e) { cambiando = false; error("No he podido abrir la cámara.", e && (e.name + ": " + e.message)); });
  }

  /* ---------- flujo: cámara → detector → cuenta atrás → foto o vídeo ---------- */
  function empezar(m) {
    parar(); liberarVideo(); modo = m; ver("carga"); sv = new M.Suavizador();
    M.activarInclinacion();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return error("Tu navegador no permite usar la cámara aquí.");
    listoProm = window.FlexiMedir._listo || (window.FlexiMedir._detect ? Promise.resolve() : M.cargar(false));
    var camara = M.camara.abrir(M.camara.get()); camara.catch(function () {});           // la cámara se abre mientras se carga el detector
    listoProm.catch(function () { camara.then(function (s) { s.getTracks().forEach(function (x) { x.stop(); }); }, function () {}); });
    camara.then(aplicarStream).then(function () {
      ajustarVideo(); ver("cuenta"); q(".t-rec").hidden = true; q(".t-num").innerHTML = "";
      detListo = false; q(".t-estado").dataset.e = ""; q(".t-estado").textContent = "Preparando el detector…";
      return listoProm.then(function () {
        detListo = true; vivo();
        var total = m === "foto" ? 10 : 5, n = total; q(".t-num").innerHTML = "<span>" + n + "</span>"; hablar("Colócate. Empiezo a contar.");
        timer = setInterval(function () {
          if (cambiando) return;
          n--; q(".t-num").innerHTML = n > 0 ? "<span>" + n + "</span>" : "";
          if (n === 4) hablar(estadoVivo === "ok" ? "Te veo bien" : "No te veo entero, ajusta el móvil");
          if (n > 0 && n <= 3) { hablar(String(n)); pitar(660); }
          if (n === 0) { clearInterval(timer); pitar(990); m === "foto" ? capturarFoto() : grabar(); }
        }, 1000);
      });
    }).catch(function (e) { error("No he podido abrir la cámara o cargar el detector. Revisa el permiso y la conexión.", e && (e.name + ": " + e.message)); });
  }

  function vivo() {                       // esqueleto en directo + estado de colocación
    if (bucle) return; bucle = true;
    (function paso() {
      if (!bucle) return;
      var t = performance.now(); if (t - ultima < 120) return requestAnimationFrame(paso); ultima = t;
      M.leer(video, false).then(function (d) {
        if (!bucle || grab) return;
        var ds = d.pose ? sv.datos(d, t) : d, c = live.getContext("2d"); c.clearRect(0, 0, live.width, live.height); M.dibujarPuntos(c, ds, live.width, live.height);
        var vv = function (i) { return d.pose[i].visibility; }, ok = !!d.pose && Math.max(vv(11), vv(12)) >= 0.3 && Math.max(vv(23), vv(24)) >= 0.3;     // basta con ver el lado cercano
        estadoVivo = ok ? "ok" : "no"; var e = q(".t-estado"); e.dataset.e = estadoVivo;
        var inc = M.inclinacionMovil();
        e.innerHTML = !ok ? ico("alerta") + " No te veo entero: aléjate o ajusta el móvil" : (inc != null && inc > 8 ? ico("alerta") + " Pon el móvil recto: está inclinado " + Math.round(inc) + "°" : ico("ok") + " Te veo bien");
        if (ok && inc != null && inc > 8) e.dataset.e = "no";
      }).catch(function () {}).then(function () { requestAnimationFrame(paso); });
    })();
  }
  function foto() { var c = document.createElement("canvas"), w = video.videoWidth || 640, h = video.videoHeight || 480; c.width = w; c.height = h; c.getContext("2d").drawImage(video, 0, 0, w, h); return c; }

  function capturarFoto() {
    bucle = false; var marcos = [], fin = performance.now() + 1500, ini = performance.now(), listo = false, incl = [], luz = null;
    (function otra() {
      var f = foto(), t0 = (performance.now() - ini) / 1000, i = M.inclinacionMovil(); if (i != null) incl.push(i); if (luz == null) luz = M.brillo(f);
      M.leer(video, false).then(function (d) { marcos.push({ lm: d.pose, f: f, t: t0 }); })
        .catch(function (e) { if (!listo && !marcos.length) { listo = true; error("No se ha podido analizar la imagen.", e && (e.name + ": " + e.message)); } })
        .then(function () { if (listo) return; if (performance.now() < fin && marcos.length < 12) return otra(); listo = true; parar(); ver("analiza"); hablar("Foto hecha. Analizando tu técnica."); setTimeout(function () { resultado(marcos, "foto", null, null, { incl: mediana(incl), luz: luz }); }, 40); });
    })();
  }

  function grabar() {
    var tipos = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"], mime = tipos.filter(function (t) { return MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t); })[0] || "";
    var trozos = [], rec;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 1500000 } : { videoBitsPerSecond: 1500000 }); } catch (e) { return error("Este navegador no puede grabar vídeo. Prueba con la foto.", e && e.message); }
    var G = grab = { rec: rec, cancel: false, terminado: false };
    rec.ondataavailable = function (e) { if (e.data && e.data.size) trozos.push(e.data); };
    var marcos = [], miniatura = null, DUR = 8000, incl = [], luz = null, sg = new M.Suavizador();
    q(".t-rec").hidden = false; q(".t-num").innerHTML = ""; hablar("Grabando. Haz el ejercicio con calma."); rec.start(250);
    var ini = performance.now();
    var fin = function () {
      if (G.terminado) return; G.terminado = true; bucle = false; q(".t-rec").hidden = true; if (!G.cancel) hablar("Fin de la grabación. Analizando tu técnica.");
      rec.onstop = function () {
        if (G.cancel) return;
        var blob = new Blob(trozos, { type: (rec.mimeType || mime || "video/webm").split(";")[0] });
        grab = null; parar(); ver("analiza"); setTimeout(function () { resultado(marcos, "video", blob, miniatura, { incl: mediana(incl), luz: luz }); }, 40);
      };
      try { rec.stop(); } catch (e) { rec.onstop(); }
      pitar(990);
    };
    bucle = true;
    (function paso() {
      if (!bucle || G.terminado) return;
      var t = performance.now() - ini; q(".t-rec b").textContent = Math.max(0, Math.ceil((DUR - t) / 1000)) + " s";
      if (t >= DUR) return fin();
      var f = (!miniatura && t > DUR / 2) ? foto() : null; if (f) { miniatura = f; luz = M.brillo(f); }
      var i = M.inclinacionMovil(); if (i != null && marcos.length % 6 === 0) incl.push(i);
      M.leer(video, false).then(function (d) {
        if (G.terminado) return;
        marcos.push({ lm: d.pose, f: f, t: t / 1000 });                              // t = instante dentro del vídeo, para sincronizar los puntos
        var c = live.getContext("2d"); c.clearRect(0, 0, live.width, live.height); M.dibujarPuntos(c, d.pose ? sg.datos(d, performance.now()) : d, live.width, live.height);
      }).catch(function () {}).then(function () { requestAnimationFrame(paso); });
    })();
  }

  /* ---------- resultado ---------- */
  function pintarFoto(c, lm, w, h) { var g = c.getContext("2d"); V.dibujar(g, lm, w, h); }
  var ICO_EST = { ok: "ok", cerca: "alerta", mal: "alerta" };

  function htmlErrores(r, hayVideo) {
    var h = "";
    if (!r.corregir.length) h += '<div class="t-card ok"><b>' + ico("ok") + " Sin errores importantes</b><span>No he detectado fallos de técnica en esta toma. " + (r.fiab.nivel !== "Alta" ? "Ten en cuenta que la fiabilidad de la toma es " + r.fiab.nivel.toLowerCase() + "." : "¡Sigue así!") + "</span></div>";
    r.corregir.forEach(function (x, i) {
      h += '<div class="t-card mal"><b>' + (i === 0 && r.corregir.length > 1 ? '<em class="t-prio">Lo más importante</em>' : "") + esc(x.t) + "</b>" +
        '<div class="t-medido"><span>Medido <strong>' + esc(x.v) + "</strong></span>" + (x.ideal ? "<span>Ideal <strong>" + esc(x.ideal) + "</strong></span>" : "") + "</div>" +
        '<span class="t-como"><i>Cómo corregirlo</i>' + esc(x.c) + "</span>" +
        (hayVideo && x.tm != null ? '<button type="button" class="t-momento" data-i="' + i + '">' + ico("play", "relleno") + " Ver el momento</button>" : "") + "</div>";
    });
    if (r.bien.length) { h += '<h3 class="t-h">Lo haces bien</h3><ul class="t-bien">'; r.bien.forEach(function (x) { h += "<li>" + ico("ok") + "<span>" + esc(x) + "</span></li>"; }); h += "</ul>"; }
    return h;
  }
  function htmlDatos(r) {
    var h = '<table class="t-tabla"><thead><tr><th>Medida</th><th>Tú</th><th>Ideal</th><th></th></tr></thead><tbody>';
    r.detalle.forEach(function (d) { h += '<tr class="' + d.est + '"><td>' + esc(d.n) + "</td><td><b>" + esc(d.v) + "</b></td><td>" + esc(d.ideal || "–") + "</td><td>" + ico(ICO_EST[d.est] || "ok") + "</td></tr>"; });
    if (!r.detalle.length) h += '<tr><td colspan="4">Para este ejercicio no hay medidas con valor ideal; solo se comprueba que se te vea.</td></tr>';
    h += "</tbody></table>";
    h += '<h3 class="t-h">Calidad de la toma</h3><dl class="t-datos"><div><dt>Fiabilidad</dt><dd class="f-' + r.fiab.nivel + '">' + r.fiab.nivel + "</dd></div>" +
      "<div><dt>Fotogramas válidos</dt><dd>" + esc(r.fotogramas) + "</dd></div>" + (r.fiab.incl != null ? "<div><dt>Móvil</dt><dd>" + (r.fiab.incl <= 8 ? "recto (" + Math.round(r.fiab.incl) + "°)" : "inclinado " + Math.round(r.fiab.incl) + "°") + "</dd></div>" : "") +
      "<div><dt>Vista</dt><dd>" + esc(r.vista) + "</dd></div></dl>";
    return h;
  }
  function htmlConsejos(r) {
    var h = "";
    if (r.consejo) h += '<div class="t-card cons"><b>' + ico("idea") + " Consejo clave</b><span>" + esc(r.consejo) + "</span></div>";
    h += '<h3 class="t-h">Cómo mejorar</h3>';
    if (r.corregir.length) { h += '<ol class="t-pasos">'; r.corregir.forEach(function (x) { h += "<li><b>" + esc(x.t) + ".</b> " + esc(x.c) + "</li>"; }); h += "</ol>"; }
    else h += '<p class="t-av">' + ico("ok") + "<span>No hay nada que corregir ahora. Para progresar, mantén la técnica y aumenta la amplitud poco a poco.</span></p>";
    var tom = r.fiab.avisos.concat(r.avisos.filter(function (a) { return r.fiab.avisos.indexOf(a) < 0; }));
    if (tom.length) { h += '<h3 class="t-h">Para la próxima toma</h3>'; tom.forEach(function (a) { h += '<p class="t-av">' + ico("ojo") + "<span>" + esc(a) + "</span></p>"; }); }
    h += '<h3 class="t-h">Siempre</h3><ul class="t-bien">'; r.generales.forEach(function (x) { h += "<li>" + ico("idea") + "<span>" + esc(x) + "</span></li>"; }); h += "</ul>";
    return h;
  }

  function resultado(marcos, tipo, blob, mini, toma) {
    var sm = T.suavizar(marcos);                                       // puntos suavizados sin retardo (se usan para analizar, mostrar y guardar)
    var w = dim.w || video.videoWidth || 640, h = dim.h || video.videoHeight || 480;
    var r = T.analizar(sm, w, h, { perfil: ctx.perfil, descripcion: ctx.desc, tipo: tipo, ritmo: ctx.ritmo, duracion: 8, toma: toma });
    if (!r.ok) { hablar("No he podido analizar. Repite."); return error(r.motivo); }
    liberarVideo(); ultimoRes = { r: r, tipo: tipo, w: w, h: h, repLm: null };
    var fotoC = q(".t-foto-c"), vid = q(".t-video-r"), sk = q(".t-sk"), media = q(".t-media"), frames = [], repLm = null, repF = null;
    if (tipo === "foto") {
      var con = sm.filter(function (m) { return m.lm && m.f; }), rep = con.length ? con[Math.floor((con.length - 1) / 2)] : { lm: (sm.filter(function (m) { return m.lm; })[0] || {}).lm, f: mini };
      repF = rep.f || mini; repLm = rep.lm; ultimoRes.repLm = repLm;
      if (repF) { fotoC.width = repF.width; fotoC.height = repF.height; fotoC.getContext("2d").drawImage(repF, 0, 0); pintarFoto(fotoC, repLm, repF.width, repF.height); fotoC.hidden = false; } else fotoC.hidden = true;
      vid.hidden = true; sk.hidden = true;
    } else {
      frames = V.desdeMarcos(sm); urlVideo = URL.createObjectURL(blob);
      fotoC.hidden = true; vid.hidden = false; sk.hidden = false; vid.src = urlVideo;
      V.arreglarDuracion(vid).then(function () { ov._sinc = V.sincronizar(vid, sk, frames, {}); vid.play().catch(function () {}); });
    }
    var tr = q(".t-res"), ww = (repF && repF.width) || w, hh = (repF && repF.height) || h; tr.dataset.or = hh > ww ? "v" : "h"; tr.style.setProperty("--ar", ww + " / " + hh); tr.style.setProperty("--arn", ww / hh);
    q(".t-punt").style.setProperty("--p", r.puntuacion == null ? 0 : r.puntuacion); q(".t-punt b").textContent = r.puntuacion == null ? "–" : r.puntuacion; q(".t-etq").textContent = r.etiqueta;
    var fe = q(".t-fiab"); fe.textContent = "Fiabilidad de la toma: " + r.fiab.nivel; fe.dataset.n = r.fiab.nivel;
    var marcas = r.corregir.filter(function (x) { return x.tm != null; }).map(function (x) { return { t: x.tm, txt: x.t + " · " + x.v + " (ideal " + x.ideal + ")" }; });
    var abrirVisor = function (inicio, txt) {
      if (tipo === "foto") { if (repF) V.abrir({ tipo: "foto", src: repF.toDataURL("image/jpeg", 0.92), lm: repLm, titulo: ctx.nombre }); return; }
      V.abrir({ tipo: "video", src: urlVideo, frames: frames, marcas: marcas, titulo: ctx.nombre, inicio: inicio, inicioTxt: txt });
    };
    media.onclick = function () { abrirVisor(); }; media.onkeydown = function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); abrirVisor(); } };
    var panes = { err: htmlErrores(r, tipo === "video"), datos: htmlDatos(r), cons: htmlConsejos(r) }, fb = q(".t-fb");
    function pestana(k) {
      Array.prototype.forEach.call(ov.querySelectorAll(".t-tab"), function (b) { b.setAttribute("aria-selected", b.dataset.t === k ? "true" : "false"); });
      fb.innerHTML = panes[k]; fb.scrollTop = 0;
      Array.prototype.forEach.call(fb.querySelectorAll(".t-momento"), function (b) { b.onclick = function () { var x = r.corregir[+b.dataset.i]; abrirVisor(x.tm, x.t + " · " + x.v + " (ideal " + x.ideal + ")"); }; });
    }
    Array.prototype.forEach.call(ov.querySelectorAll(".t-tab"), function (b) {
      b.onclick = function () { pestana(b.dataset.t); };
      if (b.dataset.t === "err") b.innerHTML = "Errores" + (r.corregir.length ? ' <span class="t-n">' + r.corregir.length + "</span>" : "");
    });
    pestana(r.corregir.length ? "err" : "cons");
    ver("resultado");
    hablar("Tu puntuación es " + (r.puntuacion == null ? "no disponible" : r.puntuacion + " sobre 100") + ". " + r.etiqueta + ". " + (r.corregir[0] ? "Lo principal: " + r.corregir[0].c : "Sigue así.") + (r.fiab.nivel === "Baja" ? " La toma es poco fiable, repítela." : ""));
    guardar(r, tipo, blob, repF, mini, sm, marcas, w, h);
  }

  function aJpeg(canvas) { return new Promise(function (ok) { canvas.toBlob(ok, "image/jpeg", 0.85); }); }
  function guardar(r, tipo, blob, fr, mini, sm, marcas, w, h) {
    var est = q(".t-guard"); est.innerHTML = ico("nube") + " Guardando en tu cuenta (privado)…";
    var original = fr || mini, pasos = [];
    if (tipo === "foto") pasos.push(original ? aJpeg(original) : Promise.resolve(null)); else pasos.push(Promise.resolve(blob), mini ? aJpeg(mini) : (original ? aJpeg(original) : Promise.resolve(null)));
    // esqueleto por fotograma (≈ 20 por segundo como máximo) para poder volver a ver el vídeo con los puntos
    var ult = -1, ligero = tipo === "foto" ? [{ t: 0, lm: ultimoRes && ultimoRes.repLm }] :
      sm.filter(function (m) { if (!m.lm || m.t == null || m.t - ult < 0.05) return false; ult = m.t; return true; });
    var pose = ligero[0] && ligero[0].lm ? V.codificar(ligero, w, h) : null;
    Promise.all(pasos).then(function (b) {
      var f = new FormData();
      f.append("tarea_id", ctx.tarea || ""); f.append("ejercicio", ctx.nombre); f.append("tipo", tipo); f.append("puntuacion", r.puntuacion == null ? "" : r.puntuacion);
      f.append("feedback", JSON.stringify({ etiqueta: r.etiqueta, bien: r.bien, corregir: r.corregir.map(function (x) { return { t: x.t, v: x.v, c: x.c, ideal: x.ideal, tm: x.tm }; }), consejo: r.consejo, avisos: r.avisos, vista: r.vista, perfil: r.perfil, fiab: r.fiab.nivel }));
      f.append("metricas", JSON.stringify({ datos: r.datos, detalle: r.detalle, fotogramas: r.fotogramas, marcas: marcas, pose: pose }));
      if (b[0]) f.append("archivo", new File([b[0]], tipo === "foto" ? "foto.jpg" : "video." + (/mp4/.test(b[0].type) ? "mp4" : "webm"), { type: b[0].type || (tipo === "foto" ? "image/jpeg" : "video/webm") }));
      if (tipo === "video" && b[1]) f.append("miniatura", new File([b[1]], "mini.jpg", { type: "image/jpeg" }));
      return fetch(URL_GUARDAR, { method: "POST", body: f, credentials: "same-origin" }).then(function (x) { return x.json().then(function (j) { return [x.ok, j]; }); });
    }).then(function (x) {
      if (x[0] && x[1].ok) est.innerHTML = ico("ok") + ' Guardado en privado · <a href="' + URL_LISTA + '">Ver mis ejecuciones</a>';
      else throw new Error((x[1] && x[1].error) || "Error al guardar");
    }).catch(function (e) { est.innerHTML = ico("alerta") + ' No se pudo guardar (' + esc(e.message) + '). <button type="button" class="t-reint">Reintentar</button>'; var b = est.querySelector(".t-reint"); if (b) b.onclick = function () { guardar(r, tipo, blob, fr, mini, sm, marcas, w, h); }; });
  }
})();
