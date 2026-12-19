/* FLEXI · vídeos de YouTube: carga solo el paso visible (y precarga el siguiente), repite en bucle el tramo
   indicado (inicio/fin en segundos) y destapa el vídeo en cuanto empieza a reproducirse. */
(function () {
  var marcos = [].slice.call(document.querySelectorAll("iframe.yt[data-src]"));
  if (!marcos.length) return;
  var apiLista = false, cola = [], jugadores = [];
  function visible(f) { return f.offsetParent !== null; }
  function destapar(f) { var c = f.parentNode; if (c) c.classList.add("listo"); }

  function crearJugador(f) {
    var ini = parseFloat(f.dataset.ini), fin = parseFloat(f.dataset.fin); if (isNaN(ini)) ini = 0;
    var x = { f: f, ini: ini, fin: fin, p: null };
    x.p = new YT.Player(f, { events: {
      onReady: function (e) { e.target.mute(); if (visible(f)) e.target.playVideo(); },
      onStateChange: function (e) {
                if (e.data === YT.PlayerState.ENDED) { e.target.seekTo(ini, true); e.target.playVideo(); }
        if (e.data === YT.PlayerState.PAUSED && visible(f) && !document.hidden) e.target.playVideo();   // sin pausa visible
      } } });
    jugadores.push(x);
  }

  function cargar(f) {
    if (f.src) return;
    f.src = f.dataset.src;
    f.addEventListener("load", function () { if (apiLista) crearJugador(f); else cola.push(f); }, { once: true });
    setTimeout(function () { destapar(f); }, 25000);           // último recurso si YouTube no responde
  }

  // Carga el vídeo del paso visible y el del siguiente; los demás esperan.
  function revisar() {
    var vis = marcos.filter(visible);
    vis.forEach(cargar);
    vis.forEach(function (f) {
      var paso = f.closest(".paso"), sig = paso && paso.nextElementSibling;
      var n = sig && sig.querySelector("iframe.yt[data-src]"); if (n) cargar(n);
    });
    // pausa los que no se ven y reanuda el visible
    jugadores.forEach(function (x) {
      try {
        if (!x.p || !x.p.getPlayerState) return;
        var st = x.p.getPlayerState();
        if (!visible(x.f)) { if (st === 1) x.p.pauseVideo(); }
        else if (st === 2 || st === 5 || st === -1) x.p.playVideo();
      } catch (e) {}
    });
  }
  revisar(); setInterval(revisar, 1000);
  var cont = document.getElementById("pasos");
  if (cont) new MutationObserver(revisar).observe(cont, { attributes: true, attributeFilter: ["hidden"], subtree: true });

  setInterval(function () {
    jugadores.forEach(function (x) {
      try {
        if (!x.p || !x.p.getCurrentTime || !visible(x.f)) return;
        var t = x.p.getCurrentTime();
        // Se destapa solo cuando ya hay imagen en movimiento dentro del tramo (sin botón de play ni rueda de carga).
        if (x.p.getPlayerState() === 1 && t > x.ini + 0.35 && !x.f.parentNode.classList.contains("listo")) destapar(x.f);
        if (!isNaN(x.fin) && t >= x.fin - 0.15) x.p.seekTo(x.ini, true);
        else if (t < x.ini - 0.5) x.p.seekTo(x.ini, true);
      } catch (e) {}
    });
  }, 100);

  window.onYouTubeIframeAPIReady = function () { apiLista = true; cola.splice(0).forEach(crearJugador); };
  var s = document.createElement("script"); s.src = "https://www.youtube.com/iframe_api"; s.async = true; document.head.appendChild(s);
})();
