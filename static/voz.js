/* FLEXI · voz única para toda la app (sesión, test y revisión de técnica).
   Problema que resuelve: antes cada frase nueva cancelaba la anterior y el móvil se la comía o la solapaba con la siguiente.
   Ahora hay una cola: una frase no empieza hasta que acaba la anterior (con un respiro), las cuentas atrás y los números se
   descartan si llegan tarde (así no se dicen «tres, dos, uno» fuera de tiempo) y solo se corta lo que se está diciendo
   cuando el usuario pausa o cierra. */
(function () {
  "use strict";
  var TTS = ("speechSynthesis" in window) && !!window.SpeechSynthesisUtterance;
  var vozEs = null, cola = [], actual = null, activa = true, ids = 0, reloj = null;
  try { if (localStorage.getItem("flexi_voz") === "0") activa = false; } catch (e) {}

  function elegirVoz() {
    if (!TTS) return;
    try {
      var vs = speechSynthesis.getVoices() || [];
      vozEs = vs.filter(function (v) { return /^es[-_]ES/i.test(v.lang); })[0] || vs.filter(function (v) { return /^es/i.test(v.lang); })[0] || null;
    } catch (e) {}
  }
  if (TTS) { elegirVoz(); try { speechSynthesis.onvoiceschanged = elegirVoz; } catch (e) {} }

  var VEL = 1.02, VEL_RAPIDA = 1.25;
  /* segundos que tarda en decirse un texto (≈ 2,6 palabras por segundo a velocidad normal) */
  function estimar(texto, rapido) {
    var pal = String(texto || "").trim().split(/\s+/).filter(Boolean).length, pausas = (String(texto).match(/[.,:;]/g) || []).length;
    return pal / (2.6 * (rapido ? VEL_RAPIDA : VEL)) + pausas * 0.22 + 0.25;
  }

  function seguir(espera) {
    clearTimeout(reloj);
    reloj = setTimeout(siguiente, espera == null ? 90 : espera);
  }
  function siguiente() {
    if (actual || !activa || !TTS) return;
    var ahora = Date.now(), it;
    while (cola.length) {
      it = cola.shift();
      if (it.ttl && ahora - it.t0 > it.ttl) continue;              // llegó tarde: ya no tiene sentido decirla
      return hablar(it);
    }
  }
  function hablar(it) {
    var id = ++ids, u;
    try {
      u = new SpeechSynthesisUtterance(it.texto);
      u.lang = "es-ES"; if (vozEs) u.voice = vozEs; u.rate = it.rapido ? VEL_RAPIDA : VEL; u.volume = 1;
    } catch (e) { return; }
    actual = { id: id, it: it };
    var fin = function () {
      if (!actual || actual.id !== id) return;
      clearTimeout(actual.vigilante); actual = null; seguir(it.pausa == null ? 90 : it.pausa);
    };
    u.onend = fin; u.onerror = fin;
    // si el navegador no avisa del final (pasa con frases largas en algunos móviles), se sigue pasado el tiempo previsto
    actual.vigilante = setTimeout(function () { try { speechSynthesis.cancel(); } catch (e) {} setTimeout(fin, 150); }, estimar(it.texto, it.rapido) * 1000 * 1.8 + 2000);
    try { if (speechSynthesis.paused) speechSynthesis.resume(); speechSynthesis.speak(u); } catch (e) { fin(); }
  }

  /* opciones: grupo (una nueva frase del mismo grupo sustituye a la pendiente), ttl (ms máximos de espera en la cola),
     rapido (velocidad alta, para contar), urgente (pasa delante de lo pendiente, sin cortar lo que suena),
     interrumpe (corta lo que suena y vacía la cola: solo para pausas y cierres) */
  function decir(texto, o) {
    if (!TTS || !activa || !texto) return;
    o = o || {};
    var it = { texto: String(texto).replace(/ · /g, ", ").replace(/\s+/g, " ").trim(), grupo: o.grupo || null, ttl: o.ttl || 0, rapido: !!o.rapido, t0: Date.now(), pausa: o.pausa };
    if (o.interrumpe) { cola = []; cortar(); }
    if (it.grupo) cola = cola.filter(function (x) { return x.grupo !== it.grupo; });
    if (o.urgente) cola.unshift(it); else cola.push(it);
    if (!actual) seguir(o.interrumpe ? 160 : 0);
  }
  function cortar() {
    if (actual) { clearTimeout(actual.vigilante); actual = null; }
    try { speechSynthesis.cancel(); } catch (e) {}
  }
  function callar() { cola = []; cortar(); clearTimeout(reloj); }
  function activar(si) {
    activa = !!si; try { localStorage.setItem("flexi_voz", activa ? "1" : "0"); } catch (e) {}
    if (!activa) callar();
  }
  /* iOS y Chrome solo dejan hablar tras un toque del usuario: se «desbloquea» con una frase vacía en el primer toque */
  var desbloqueada = false;
  function desbloquear() {
    if (desbloqueada || !TTS) return; desbloqueada = true;
    if (actual || cola.length) return;                 // si ya está hablando, ya está desbloqueada
    try { var u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch (e) {}
  }
  document.addEventListener("pointerdown", desbloquear, { once: true, passive: true });
  document.addEventListener("visibilitychange", function () { if (document.hidden) callar(); });
  window.addEventListener("pagehide", callar);

  window.FlexiVoz = { decir: decir, callar: callar, activar: activar, activa: function () { return activa; }, disponible: TTS, estimar: estimar, desbloquear: desbloquear,
    ocupada: function () { return !!actual || cola.length > 0; } };
})();
