/* FLEXI · visor de fotos y vídeos de la técnica: esqueleto sincronizado con el vídeo, bucle, velocidad, zoom y momentos de error.
   Se usa en el resultado de «Revisar mi técnica» y en «Mis ejecuciones». */
window.FlexiVisor = (function () {
  "use strict";
  // puntos que se guardan por fotograma (cara, brazos, tronco, piernas y pies) y uniones del esqueleto
  var JOINTS = [0, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
  var UNIONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [27, 29], [28, 30]];
  var PUNTOS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];

  /* ---------- datos: formato compacto para guardar en la cuenta ---------- */
  function codificar(marcos, w, h) {          // marcos: [{t (s), lm}] -> {w,h,j,t:[ms],d:[x*1000,y*1000,v*100 ...]}
    var t = [], d = [];
    marcos.forEach(function (m) {
      if (!m.lm || m.t == null) return;
      t.push(Math.round(m.t * 1000));
      JOINTS.forEach(function (k) {
        var p = m.lm[k] || { x: 0, y: 0, visibility: 0 };
        d.push(Math.round(p.x * 1000), Math.round(p.y * 1000), Math.round((p.visibility == null ? 1 : p.visibility) * 100));
      });
    });
    return { w: w, h: h, j: JOINTS, t: t, d: d };
  }
  function decodificar(pose) {                // -> [{t (s), lm:[33 puntos, dispersos]}]
    if (!pose || !pose.t || !pose.d) return [];
    var J = pose.j || JOINTS, n = J.length;
    return pose.t.map(function (ms, i) {
      var lm = new Array(33);
      J.forEach(function (k, a) { var o = (i * n + a) * 3; lm[k] = { x: pose.d[o] / 1000, y: pose.d[o + 1] / 1000, visibility: pose.d[o + 2] / 100 }; });
      return { t: ms / 1000, lm: lm };
    });
  }
  function desdeMarcos(marcos) {              // marcos en vivo -> frames del mismo formato
    return marcos.filter(function (m) { return m.lm && m.t != null; }).map(function (m) { return { t: m.t, lm: m.lm }; });
  }
  function muestrear(frames, t) {             // esqueleto en el instante t, interpolando entre los dos fotogramas más cercanos
    var n = frames.length; if (!n) return null;
    if (n === 1) return frames[0].lm;
    var lo = 0, hi = n - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (frames[mid].t <= t) lo = mid; else hi = mid; }
    var a = frames[lo], b = frames[hi];
    if (t <= a.t) return a.t - t < 0.25 ? a.lm : null;
    if (t >= b.t) return t - b.t < 0.25 ? b.lm : null;
    if (b.t - a.t > 0.5) return t - a.t < b.t - t ? a.lm : b.lm;          // hueco largo: no se inventa
    var f = (t - a.t) / (b.t - a.t), out = new Array(33);
    for (var k = 0; k < 33; k++) {
      var p = a.lm[k], q = b.lm[k]; if (!p || !q) { out[k] = p || q; continue; }
      out[k] = { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f, visibility: Math.min(p.visibility == null ? 1 : p.visibility, q.visibility == null ? 1 : q.visibility) };
    }
    return out;
  }
  function dibujar(c, lm, w, h, o) {          // esqueleto sobre un canvas de w×h píxeles
    c.clearRect(0, 0, w, h); if (!lm) return;
    o = o || {}; var s = Math.max(3, Math.min(w, h) / 120);
    var okp = function (i) { return lm[i] && (lm[i].visibility == null || lm[i].visibility > 0.3); };
    c.lineCap = "round"; c.lineJoin = "round";
    [[s + 3, "rgba(8,32,42,.55)"], [s, "rgba(80,220,230,.95)"]].forEach(function (e) {      // contorno oscuro + trazo claro: se ve sobre cualquier fondo
      c.lineWidth = e[0]; c.strokeStyle = e[1];
      UNIONES.forEach(function (a) { if (okp(a[0]) && okp(a[1])) { c.beginPath(); c.moveTo(lm[a[0]].x * w, lm[a[0]].y * h); c.lineTo(lm[a[1]].x * w, lm[a[1]].y * h); c.stroke(); } });
    });
    PUNTOS.forEach(function (i) {
      if (!okp(i)) return; var malo = o.resaltar && o.resaltar.indexOf(i) >= 0;
      c.beginPath(); c.arc(lm[i].x * w, lm[i].y * h, s * 1.7, 0, 7); c.fillStyle = "rgba(8,32,42,.6)"; c.fill();
      c.beginPath(); c.arc(lm[i].x * w, lm[i].y * h, s * 1.25, 0, 7); c.fillStyle = malo ? "#ff6b57" : "#ffb627"; c.fill();
    });
  }

  /* ---------- sincronización vídeo ↔ esqueleto ---------- */
  // Dibuja en `canvas` el esqueleto del instante que muestra `video`, fotograma a fotograma. Devuelve {parar, redibujar}.
  function sincronizar(video, canvas, frames, o) {
    o = o || {}; var activo = true, visible = o.visible !== false, desfase = o.desfase == null ? 0 : o.desfase, id = 0;
    function ajustar() { var w = video.videoWidth || 640, h = video.videoHeight || 480; if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } return [w, h]; }
    function pintar(t) { var wh = ajustar(); dibujar(canvas.getContext("2d"), visible ? muestrear(frames, (t == null ? video.currentTime : t) + desfase) : null, wh[0], wh[1], o); }
    function paso(now, meta) {
      if (!activo) return;
      pintar(meta && meta.mediaTime != null ? meta.mediaTime : null);
      if (video.requestVideoFrameCallback) id = video.requestVideoFrameCallback(paso); else id = requestAnimationFrame(function () { paso(); });
    }
    paso();
    ["seeked", "timeupdate", "loadeddata"].forEach(function (e) { video.addEventListener(e, function () { pintar(); }); });
    return { parar: function () { activo = false; try { video.cancelVideoFrameCallback && video.cancelVideoFrameCallback(id); } catch (e) {} cancelAnimationFrame(id); },
             redibujar: pintar, ver: function (v) { visible = v; pintar(); } };
  }
  // los vídeos grabados en el navegador (webm) no traen la duración: se fuerza a calcularla para poder usar la barra de tiempo
  function arreglarDuracion(video) {
    return new Promise(function (ok) {
      var listo = function () { if (isFinite(video.duration)) return ok(video.duration); video.currentTime = 1e7; video.addEventListener("timeupdate", function f() { video.removeEventListener("timeupdate", f); video.currentTime = 0; ok(isFinite(video.duration) ? video.duration : 0); }); };
      if (video.readyState >= 1) listo(); else video.addEventListener("loadedmetadata", listo, { once: true });
    });
  }

  /* ---------- visor a pantalla completa ---------- */
  var ico = function (n) { return window.ico ? window.ico(n) : ""; };
  var fmt = function (s) { s = Math.max(0, s || 0); return Math.floor(s / 60) + ":" + ("0" + Math.floor(s % 60)).slice(-2); };

  // o: {tipo: "video"|"foto", src (url o dataURL), frames:[...] (vídeo), lm (foto), marcas:[{t, txt}], titulo}
  function abrir(o) {
    var el = document.createElement("div"); el.className = "vz" + (o.tipo === "video" ? "" : " foto"); el.setAttribute("role", "dialog"); el.setAttribute("aria-label", o.titulo || "Visor");
    var esVideo = o.tipo === "video";
    el.innerHTML = '<div class="vz-area"><div class="vz-capa">' + (esVideo ? '<video playsinline muted loop></video>' : '<img alt="" draggable="false">') +
      '<canvas class="vz-sk"></canvas></div></div>' +
      '<button type="button" class="vz-x" aria-label="Cerrar">' + ico("cerrar") + '</button>' +
      (o.titulo ? '<p class="vz-tit"></p>' : '') + '<p class="vz-cap" hidden></p>' +
      '<div class="vz-ctrl">' +
        (esVideo ? '<div class="vz-barra"><button type="button" class="vz-play" aria-label="Pausar">' + ico("pausa") + '</button>' +
          '<div class="vz-linea"><input type="range" min="0" max="1000" value="0" aria-label="Posición del vídeo"><div class="vz-marcas"></div></div><span class="vz-t">0:00</span></div>' : '') +
        '<div class="vz-fila">' + (esVideo ? '<button type="button" class="vz-vel">1×</button><button type="button" class="vz-paso" aria-label="Fotograma anterior">‹</button><button type="button" class="vz-paso vz-sig" aria-label="Fotograma siguiente">›</button>' : '') +
        '<button type="button" class="vz-esq" aria-pressed="true">' + ico("cuerpo") + ' Puntos</button></div></div>' +
      '<p class="vz-ayuda">Pellizca o toca dos veces para ampliar · arrastra para moverte</p>';
    document.body.appendChild(el);
    var q = function (s) { return el.querySelector(s); };
    if (o.titulo) q(".vz-tit").textContent = o.titulo;
    var capa = q(".vz-capa"), area = q(".vz-area"), med = q(esVideo ? "video" : "img"), sk = q(".vz-sk"), cap = q(".vz-cap");
    var frames = esVideo ? (o.frames || []) : [{ t: 0, lm: o.lm }], verPuntos = true, sinc = null, S = { s: 1, x: 0, y: 0 }, W = 640, H = 480;
    var previo = document.body.style.overflow; document.body.style.overflow = "hidden";

    function ajustarCapa() {                  // la capa ocupa el máximo posible respetando la proporción
      var aw = area.clientWidth, ah = area.clientHeight - (esVideo ? 0 : 0), r = W / H, w = Math.min(aw, ah * r), h = w / r;
      capa.style.width = w + "px"; capa.style.height = h + "px"; limitar();
    }
    function limitar() {
      var aw = area.clientWidth, ah = area.clientHeight, cw = capa.clientWidth, ch = capa.clientHeight;
      var mx = Math.max(0, (cw * S.s - aw) / 2), my = Math.max(0, (ch * S.s - ah) / 2);
      S.x = Math.max(-mx, Math.min(mx, S.x)); S.y = Math.max(-my, Math.min(my, S.y));
      if (S.s <= 1.001) { S.s = 1; S.x = S.y = 0; }
      capa.style.transform = "translate(" + S.x + "px," + S.y + "px) scale(" + S.s + ")";
    }
    function zoomEn(cx, cy, ns) { ns = Math.max(1, Math.min(6, ns)); S.x = cx - (cx - S.x) * (ns / S.s); S.y = cy - (cy - S.y) * (ns / S.s); S.s = ns; limitar(); }
    function centro(e) { var r = area.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; }
    function cerrar() {
      if (sinc) sinc.parar(); if (esVideo) { try { med.pause(); } catch (e) {} med.removeAttribute("src"); med.load(); }
      document.removeEventListener("keydown", tecla); window.removeEventListener("resize", ajustarCapa); document.body.style.overflow = previo; el.remove();
    }
    function tecla(e) { if (e.key === "Escape") cerrar(); }
    document.addEventListener("keydown", tecla); window.addEventListener("resize", ajustarCapa);
    q(".vz-x").onclick = cerrar;
    q(".vz-esq").onclick = function () { verPuntos = !verPuntos; this.setAttribute("aria-pressed", verPuntos); this.classList.toggle("apagado", !verPuntos); if (sinc) sinc.ver(verPuntos); else pintarFoto(); };

    // gestos: pellizco, doble toque, arrastre, rueda
    var ptr = {}, d0 = 0, s0 = 1, ultTap = 0, movido = false;
    area.addEventListener("pointerdown", function (e) {
      area.setPointerCapture(e.pointerId); ptr[e.pointerId] = [e.clientX, e.clientY]; movido = false;
      var ids = Object.keys(ptr);
      if (ids.length === 2) { var a = ptr[ids[0]], b = ptr[ids[1]]; d0 = Math.hypot(a[0] - b[0], a[1] - b[1]); s0 = S.s; }
      else { var ahora = Date.now(); if (ahora - ultTap < 300) { var c = centro(e); if (S.s > 1.05) { S.s = 1; S.x = S.y = 0; limitar(); } else zoomEn(c[0], c[1], 2.5); ultTap = 0; } else ultTap = ahora; }
    });
    area.addEventListener("pointermove", function (e) {
      if (!ptr[e.pointerId]) return; var ant = ptr[e.pointerId]; ptr[e.pointerId] = [e.clientX, e.clientY]; var ids = Object.keys(ptr);
      if (ids.length === 2) {
        var a = ptr[ids[0]], b = ptr[ids[1]], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (!d0) return;
        var r = area.getBoundingClientRect(); zoomEn((a[0] + b[0]) / 2 - r.left - r.width / 2, (a[1] + b[1]) / 2 - r.top - r.height / 2, s0 * d / d0);
      } else if (S.s > 1) { S.x += e.clientX - ant[0]; S.y += e.clientY - ant[1]; limitar(); }
    });
    var soltar = function (e) { delete ptr[e.pointerId]; d0 = 0; };
    area.addEventListener("pointerup", soltar); area.addEventListener("pointercancel", soltar);
    area.addEventListener("wheel", function (e) { e.preventDefault(); var c = centro(e); zoomEn(c[0], c[1], S.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2)); }, { passive: false });
    setTimeout(function () { var a = q(".vz-ayuda"); if (a) a.classList.add("oculta"); }, 3500);

    function pintarFoto() {
      sk.width = W; sk.height = H; dibujar(sk.getContext("2d"), verPuntos ? o.lm : null, W, H, o);
    }

    if (!esVideo) {
      med.onload = function () { W = med.naturalWidth || 640; H = med.naturalHeight || 480; ajustarCapa(); pintarFoto(); };
      med.src = o.src; if (med.complete && med.naturalWidth) med.onload();
      return { cerrar: cerrar };
    }

    /* ---- vídeo ---- */
    var rango = q(".vz-linea input"), play = q(".vz-play"), tt = q(".vz-t"), dur = 0, arrastrando = false, vel = 1, VELS = [1, 0.5, 0.25];
    med.src = o.src;
    arreglarDuracion(med).then(function (d) {
      dur = d || (frames.length ? frames[frames.length - 1].t : 0);
      W = med.videoWidth || 640; H = med.videoHeight || 480; ajustarCapa();
      sinc = sincronizar(med, sk, frames, { desfase: o.desfase, resaltar: null }); sinc.ver(verPuntos);
      marcas();
      if (o.inicio != null) { med.pause(); med.currentTime = Math.max(0, o.inicio - 0.05); mostrarCap(o.inicioTxt); } else med.play().catch(function () {});
    });
    function marcas() {
      var cont = q(".vz-marcas"); cont.innerHTML = "";
      (o.marcas || []).forEach(function (m) {
        if (m.t == null || !dur) return;
        var b = document.createElement("button"); b.type = "button"; b.className = "vz-marca"; b.style.left = Math.min(100, m.t / dur * 100) + "%"; b.setAttribute("aria-label", m.txt || "Error");
        b.onclick = function (e) { e.stopPropagation(); med.pause(); med.currentTime = Math.max(0, m.t - 0.05); mostrarCap(m.txt); };
        cont.appendChild(b);
      });
    }
    function mostrarCap(t) { if (t) { cap.textContent = t; cap.hidden = false; } else cap.hidden = true; }
    med.addEventListener("timeupdate", function () {
      if (!dur) return; var t = med.currentTime;
      if (!arrastrando) rango.value = Math.round(t / dur * 1000); tt.textContent = fmt(t) + " / " + fmt(dur);
      var cerca = (o.marcas || []).filter(function (m) { return m.t != null && Math.abs(m.t - t) < 0.45; })[0]; mostrarCap(cerca ? cerca.txt : "");
    });
    med.addEventListener("ended", function () { med.currentTime = 0; med.play().catch(function () {}); });         // repetición continua
    med.addEventListener("play", function () { play.innerHTML = ico("pausa"); play.setAttribute("aria-label", "Pausar"); });
    med.addEventListener("pause", function () { play.innerHTML = ico("play", "relleno"); play.setAttribute("aria-label", "Reproducir"); });
    play.onclick = function () { if (med.paused) med.play().catch(function () {}); else med.pause(); };
    rango.addEventListener("input", function () { arrastrando = true; med.pause(); med.currentTime = rango.value / 1000 * dur; });
    rango.addEventListener("change", function () { arrastrando = false; });
    q(".vz-vel").onclick = function () { vel = VELS[(VELS.indexOf(vel) + 1) % VELS.length]; med.playbackRate = vel; this.textContent = (vel === 1 ? "1" : vel === 0.5 ? "0,5" : "0,25") + "×"; };
    Array.prototype.forEach.call(el.querySelectorAll(".vz-paso"), function (b) {
      b.onclick = function () { med.pause(); med.currentTime = Math.max(0, Math.min(dur, med.currentTime + (b.classList.contains("vz-sig") ? 1 : -1) / 15)); };
    });
    return { cerrar: cerrar };
  }

  return { abrir: abrir, sincronizar: sincronizar, arreglarDuracion: arreglarDuracion, dibujar: dibujar, muestrear: muestrear, codificar: codificar, decodificar: decodificar, desdeMarcos: desdeMarcos };
})();
