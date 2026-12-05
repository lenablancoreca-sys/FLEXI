/* FLEXI · sesión guiada: cronómetro, contador con sonido y registro de dificultad */
(function () {
  "use strict";
  var pasos = Array.prototype.slice.call(document.querySelectorAll("#pasos .paso"));
  var n = pasos.length, i = 0;
  var ant = document.getElementById("ant"), sig = document.getElementById("sig"),
      cont = document.getElementById("contador"), barra = document.getElementById("barra");
  var ctx = null, wake = null, activo = null;

  /* ---------- sonido ---------- */
  function audio() {
    if (!ctx) { var AC = window.AudioContext || window.webkitAudioContext; if (AC) ctx = new AC(); }
    if (ctx && ctx.state === "suspended") ctx.resume();
    return ctx;
  }
  function pitido(freq, dur, vol) {
    var a = audio(); if (!a) return;
    var o = a.createOscillator(), g = a.createGain(), t = a.currentTime;
    o.type = "sine"; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol || 0.35, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  var sonido = {
    tic: function () { pitido(660, 0.09, 0.3); },
    acento: function () { pitido(880, 0.14, 0.45); },
    cuenta: function () { pitido(520, 0.1, 0.3); },
    cambio: function () { pitido(740, 0.18, 0.4); },
    fin: function () { pitido(660, 0.15, 0.4); setTimeout(function () { pitido(880, 0.15, 0.4); }, 160);
                       setTimeout(function () { pitido(1175, 0.3, 0.4); }, 320); }
  };
  function vibrar(ms) { if (navigator.vibrate) try { navigator.vibrate(ms); } catch (e) {} }
  function pantallaEncendida(on) {
    try {
      if (on && navigator.wakeLock) navigator.wakeLock.request("screen").then(function (w) { wake = w; }, function () {});
      else if (!on && wake) { wake.release(); wake = null; }
    } catch (e) {}
  }

  /* ---------- fases de un ejercicio ---------- */
  var LADOS = ["lado derecho", "lado izquierdo"];
  function construirFases(p) {
    var modo = p.dataset.modo, series = +p.dataset.series || 1, valor = +p.dataset.valor || 0,
        lado = p.dataset.lado === "1", ritmo = +p.dataset.ritmo || 3, f = [];
    var unidades = [];
    for (var s = 1; s <= series; s++) for (var l = 0; l < (lado ? 2 : 1); l++)
      unidades.push({ serie: s, lado: lado ? LADOS[l] : null });
    f.push({ tipo: "prep", nombre: "Prepárate", dur: 3, sub: "Colócate en la postura" });
    unidades.forEach(function (u, k) {
      var et = "Serie " + u.serie + " de " + series + (u.lado ? " · " + u.lado : "");
      if (modo === "tiempo") f.push({ tipo: "trabajo", nombre: "¡Mantén!", dur: valor, sub: et });
      else if (modo === "pnf") {
        var prof = Math.max(valor - 15, 5);
        f.push({ tipo: "trabajo", nombre: "Estira", dur: 10, sub: et });
        f.push({ tipo: "contraccion", nombre: "Contrae suave", dur: 5, sub: et });
        f.push({ tipo: "trabajo", nombre: "Profundiza", dur: prof, sub: et });
      } else if (modo === "reps") f.push({ tipo: "trabajo", nombre: "Sigue el ritmo", dur: valor * ritmo, reps: valor, ritmo: ritmo, sub: et });
      if (k < unidades.length - 1) {
        var cambia = u.serie === unidades[k + 1].serie;
        f.push({ tipo: "descanso", nombre: cambia ? "Cambia de lado" : "Descansa", dur: cambia ? 5 : 8, sub: "Siguiente: " + (function () { var q = unidades[k + 1]; return "serie " + q.serie + (q.lado ? " · " + q.lado : ""); })() });
      }
    });
    return f;
  }

  /* ---------- cronómetro ---------- */
  function Crono(p) {
    var self = this;
    this.p = p; this.fases = construirFases(p); this.k = 0; this.estado = "parado";
    this.ini = 0; this.acum = 0; this.ult = -1; this.timer = null;
    this.btn = p.querySelector(".inicio"); this.num = p.querySelector(".num");
    this.fase = p.querySelector(".fase"); this.sub = p.querySelector(".sub");
    this.aro = p.querySelector(".anillo .valor");
    this.total = this.fases.reduce(function (a, x) { return a + x.dur; }, 0);
    if (this.btn) this.btn.onclick = function () { self.alternar(); };
  }
  Crono.prototype.alternar = function () {
    if (this.estado === "parado" || this.estado === "hecho") {
      audio(); pantallaEncendida(true);
      if (this.estado === "hecho") { this.k = 0; }
      this.acum = 0; this.ult = -1; this.arrancar(); sonido.cambio();
    } else if (this.estado === "corre") {
      this.acum += (performance.now() - this.ini) / 1000; this.estado = "pausa";
      clearInterval(this.timer); this.btn.textContent = "Continuar"; this.p.classList.remove("trabajo");
    } else { audio(); this.arrancar(); }
  };
  Crono.prototype.arrancar = function () {
    var self = this; this.estado = "corre"; this.ini = performance.now();
    this.btn.textContent = "Pausar"; this.pintarFase();
    clearInterval(this.timer); this.timer = setInterval(function () { self.tic(); }, 100);
  };
  Crono.prototype.pintarFase = function () {
    var f = this.fases[this.k]; if (!f) return;
    this.p.classList.remove("prep", "trabajo", "descanso", "contraccion", "hecho");
    this.p.classList.add(f.tipo);
    this.fase.textContent = f.nombre; this.sub.textContent = f.sub;
  };
  Crono.prototype.tic = function () {
    var f = this.fases[this.k], t = this.acum + (performance.now() - this.ini) / 1000;
    if (t >= f.dur) {
      this.k++; this.acum = 0; this.ini = performance.now(); this.ult = -1;
      if (this.k >= this.fases.length) return this.terminar();
      f = this.fases[this.k]; this.pintarFase();
      if (f.tipo === "trabajo" || f.tipo === "contraccion") { sonido.cambio(); vibrar(60); } else sonido.cuenta();
      t = 0;
    }
    var restante = Math.ceil(f.dur - t);
    if (f.reps) {
      var hechas = Math.min(f.reps, Math.floor(t / f.ritmo) + 1), pulso = Math.floor(t / f.ritmo);
      this.num.textContent = hechas + "/" + f.reps;
      if (pulso !== this.ult) { this.ult = pulso; (pulso === 0 ? sonido.acento : sonido.tic)(); }
    } else {
      this.num.textContent = restante;
      if (restante !== this.ult) {
        this.ult = restante;
        if (restante > 0 && restante <= 3) sonido.cuenta();
      }
    }
    var fr = f.reps ? (t % f.ritmo) / f.ritmo : t / f.dur;
    this.aro.style.strokeDashoffset = (276.5 * (f.reps ? 1 - fr : fr)).toFixed(1);
  };
  Crono.prototype.terminar = function () {
    clearInterval(this.timer); this.estado = "hecho"; pantallaEncendida(false);
    this.p.classList.remove("prep", "trabajo", "descanso", "contraccion"); this.p.classList.add("hecho");
    this.fase.textContent = "¡Ejercicio completado! ✓"; this.sub.textContent = "Pulsa Siguiente para continuar";
    this.num.textContent = "✓"; this.aro.style.strokeDashoffset = "0";
    this.btn.textContent = "Repetir"; sonido.fin(); vibrar([120, 60, 120]);
  };
  Crono.prototype.parar = function () {
    clearInterval(this.timer);
    if (this.estado !== "parado") pantallaEncendida(false);
    this.estado = "parado"; this.k = 0; this.acum = 0;
    this.p.classList.remove("prep", "trabajo", "descanso", "contraccion", "hecho");
    this.aro.style.strokeDashoffset = "0";
    var p = this.p, modo = p.dataset.modo;
    this.num.textContent = modo === "reps" ? "0" : p.dataset.valor;
    if (this.btn) this.btn.textContent = "Iniciar";
  };
  var cronos = pasos.map(function (p) { return p.dataset.modo && p.dataset.modo !== "libre" ? new Crono(p) : null; });
  // guardar el texto inicial para restaurarlo al volver a un ejercicio parado
  var textos = pasos.map(function (p) { var f = p.querySelector(".fase"), s = p.querySelector(".sub");
    return f ? [f.textContent, s ? s.textContent : ""] : null; });

  /* ---------- navegación ---------- */
  function mostrar() {
    for (var k = 0; k < n; k++) pasos[k].hidden = k !== i;
    var ultimo = i === n - 1;
    cont.textContent = ultimo ? "Final de la sesión" : "Ejercicio " + (i + 1) + " de " + (n - 1);
    barra.style.width = Math.round((i + 1) / n * 100) + "%";
    ant.disabled = i === 0; sig.hidden = ultimo; ant.style.flex = ultimo ? "1" : "";
  }
  function ir(d) {
    var c = cronos[i]; if (c) { c.parar(); if (textos[i]) { c.fase.textContent = textos[i][0]; c.sub.textContent = textos[i][1]; } }
    i = Math.max(0, Math.min(n - 1, i + d)); mostrar();
  }
  ant.onclick = function () { ir(-1); };
  sig.onclick = function () { ir(1); };
  if (n) mostrar();
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && cronos[i] && cronos[i].estado === "corre") pantallaEncendida(true);
  });

  /* ---------- registro de dificultad ---------- */
  var form = document.getElementById("registro");
  if (form) {
    var btn = document.getElementById("terminar"), txt = document.getElementById("eleccion");
    form.addEventListener("change", function (e) {
      if (e.target.name !== "dificultad") return;
      btn.disabled = false;
      txt.textContent = e.target.parentNode.querySelector(".txt").textContent + " · ¡anotado!";
    });
  }
})();
