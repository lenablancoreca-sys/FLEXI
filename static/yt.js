/* FLEXI · repite en bucle solo el tramo indicado de cada vídeo de YouTube (inicio/fin en segundos). */
(function () {
  // Si la API tarda, se destapa el vídeo igualmente pasados unos segundos.
  setTimeout(function () { [].forEach.call(document.querySelectorAll(".video"), function (c) { c.classList.add("listo"); }); }, 6000);
  var marcos = [].slice.call(document.querySelectorAll("iframe.yt"));
  if (!marcos.length) return;
  var players = [];
  function crear() {
    marcos.forEach(function (f) {
      var ini = parseFloat(f.dataset.ini), fin = parseFloat(f.dataset.fin);
      if (isNaN(ini)) ini = 0;
      var P = new YT.Player(f, { events: { onReady: function (e) { e.target.mute(); e.target.playVideo(); },
        onStateChange: function (e) {
          if (e.data === YT.PlayerState.PLAYING) { var c = f.parentNode; setTimeout(function () { c.classList.add("listo"); }, 250); }
          if (e.data === YT.PlayerState.ENDED) { e.target.seekTo(ini, true); e.target.playVideo(); }
          if (e.data === YT.PlayerState.PAUSED && !document.hidden) e.target.playVideo();   // sin barra ni botón de pausa
        } } });
      players.push({ p: P, ini: ini, fin: fin });
    });
    setInterval(function () {
      players.forEach(function (x) {
        try {
          if (!x.p.getCurrentTime) return;
          var t = x.p.getCurrentTime();
          if (!isNaN(x.fin) && t >= x.fin - 0.15) x.p.seekTo(x.ini, true);
          else if (t < x.ini - 0.5) x.p.seekTo(x.ini, true);
        } catch (e) {}
      });
    }, 120);
  }
  window.onYouTubeIframeAPIReady = crear;
  var s = document.createElement("script"); s.src = "https://www.youtube.com/iframe_api"; document.head.appendChild(s);
})();
