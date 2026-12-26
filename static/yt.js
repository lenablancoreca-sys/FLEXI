/* FLEXI · vídeos de YouTube: carga solo el paso visible (y precarga el anterior y el siguiente), repite en bucle el
   tramo indicado (inicio/fin en segundos) y tapa el reproductor con la miniatura siempre que no esté reproduciendo
   (así no se ven el botón de play, la pausa, la rueda de carga ni el icono de repetir de YouTube). */
(function () {
  // Clips propios (archivo .mp4/.webm): bucle exacto del tramo, sin controles ni símbolos de ningún reproductor.
  [].forEach.call(document.querySelectorAll("video.clip"), function (v) {
    var ini = parseFloat(v.dataset.ini) || 0, fin = parseFloat(v.dataset.fin);
    v.addEventListener("timeupdate", function () { if (!isNaN(fin) && v.currentTime >= fin) v.currentTime = ini; });
    v.addEventListener("ended", function () { v.currentTime = ini; v.play(); });
    v.play().catch(function () {});
  });
  var marcos = [].slice.call(document.querySelectorAll("iframe.yt[data-src]"));
  if (!marcos.length) return;
  var apiLista = false, cola = [], jugadores = [];
  function visible(f) { return f.offsetParent !== null; }
  function tapa(f, tapar) { var c = f.parentNode; if (c) c.classList.toggle("listo", !tapar); }

  function crearJugador(f) {
    if (f.dataset.on !== "1") return;
    var ini = parseFloat(f.dataset.ini), fin = parseFloat(f.dataset.fin); if (isNaN(ini)) ini = 0;
    var x = { f: f, ini: ini, fin: fin, p: null, t0: 0, nace: Date.now() };
    x.p = new YT.Player(f, { events: {
      onReady: function (e) { e.target.mute(); e.target.playVideo(); },
      onError: function () {                       // vídeo no disponible o sin permiso de incrustación: se quita y queda la foto
        var c = f.closest(".celda"), box = f.closest(".mediabox");
        if (c) c.remove();
        if (box && !box.querySelector(".celda")) box.remove();
        jugadores = jugadores.filter(function (y) { return y.f !== f; });
      },
      onStateChange: function (e) {
        if (e.data === YT.PlayerState.ENDED) { e.target.seekTo(ini, true); e.target.playVideo(); }
        if (e.data === YT.PlayerState.PAUSED && !document.hidden) e.target.playVideo();
      } } });
    jugadores.push(x);
  }

  function cargar(f) {
    if (f.dataset.on === "1") return;
    f.dataset.on = "1"; f.src = f.dataset.src;
    f.addEventListener("load", function () { if (f.dataset.on !== "1") return; if (apiLista) crearJugador(f); else cola.push(f); }, { once: true });
  }
  function descargar(f) {                    // libera un vídeo que queda lejos del paso actual
    if (f.dataset.on !== "1") return;
    f.dataset.on = "0"; f.src = "about:blank"; tapa(f, true);
    jugadores = jugadores.filter(function (x) { return x.f !== f; });
  }

  function revisar() {
    var iv = -1; marcos.forEach(function (f, i) { if (iv < 0 && visible(f)) iv = i; });
    if (iv < 0) return;
    marcos.forEach(function (f, i) { if (Math.abs(i - iv) <= 1) cargar(f); else descargar(f); });
    jugadores.forEach(function (x) { try { if (visible(x.f) && x.p.getPlayerState && [2, 5, -1].indexOf(x.p.getPlayerState()) >= 0) x.p.playVideo(); } catch (e) {} });
  }
  revisar(); setInterval(revisar, 700);
  var cont = document.getElementById("pasos");
  if (cont) new MutationObserver(revisar).observe(cont, { attributes: true, attributeFilter: ["hidden"], subtree: true });

  setInterval(function () {
    jugadores.forEach(function (x) {
      try {
        if (!x.p || !x.p.getCurrentTime) return;
        var st = x.p.getPlayerState(), t = x.p.getCurrentTime(), d = x.p.getDuration() || 0;
        var fin = isNaN(x.fin) ? d : x.fin; if (d && fin > d - 0.45) fin = d - 0.45;       // antes de que acabe el vídeo (evita el icono de repetir)
        if (fin > 0 && t >= fin - 0.12) x.p.seekTo(x.ini, true);
        else if (t < x.ini - 0.5) x.p.seekTo(x.ini, true);
        // Destapado: el móvil dibuja un botón de pausa/play en el centro unos segundos tras arrancar o reanudar.
        // Se espera a que haya imagen en movimiento y a que ese botón se haya apagado (~3 s) antes de enseñar el vídeo.
        var ahora = Date.now();
        if (st === 1 && t >= x.ini + 0.2) { if (!x.t0) x.t0 = ahora; }
        else if (st !== 3) x.t0 = 0;
        // Se destapa al reproducir (1,2 s), o a los 5 s aunque no arranque (así se ve el reproductor y se puede pulsar play).
        tapa(x.f, !((x.t0 && ahora - x.t0 >= 1200) || ahora - x.nace >= 5000));
      } catch (e) {}
    });
  }, 100);

  window.onYouTubeIframeAPIReady = function () { apiLista = true; cola.splice(0).forEach(crearJugador); };
  var s = document.createElement("script"); s.src = "https://www.youtube.com/iframe_api"; s.async = true; document.head.appendChild(s);
})();
