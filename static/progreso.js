/* FLEXI · gráficas de progreso (SVG sin librerías) */
(function () {
  "use strict";
  var D = window.FLEXI_DATOS || { sesiones: [], niveles: [] };
  var NS = "http://www.w3.org/2000/svg";
  var COL = { 1: "#2e9e6a", 2: "#8cc84b", 3: "#ffb627", 4: "#ff8a3d", 5: "#ff4d4d" };
  var css = getComputedStyle(document.documentElement);
  function v(n, d) { return (css.getPropertyValue(n) || d).trim() || d; }
  var TXT = v("--texto", "#0f2a3d"), SUAVE = v("--suave", "#5a7184"), BORDE = v("--borde", "#d9e5e4"), AC = v("--acento", "#0e7c86");

  function el(tag, attrs, txt, padre) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (txt != null) e.textContent = txt;
    if (padre) padre.appendChild(e);
    return e;
  }
  function vacio(cont, msg) { var d = document.createElement("div"); d.className = "vacio"; d.textContent = msg; cont.appendChild(d); }

  /* --- gráfica 1: dificultad de cada sesión --- */
  function grafSesiones(cont) {
    var s = D.sesiones.slice(-18);
    if (!s.length) return vacio(cont, "Haz tu primera sesión y verás aquí cómo evoluciona la dificultad.");
    var W = 340, H = 168, L = 24, R = 8, T = 26, B = 22, iw = W - L - R, ih = H - T - B;
    var svg = el("svg", { viewBox: "0 0 " + W + " " + H });
    for (var y = 1; y <= 5; y++) {
      var yy = T + ih - (y - 1) / 4 * ih;
      el("line", { x1: L, x2: W - R, y1: yy, y2: yy, stroke: BORDE, "stroke-width": 1 }, null, svg);
      el("text", { x: L - 6, y: yy + 4, "text-anchor": "end", "font-size": 10, fill: SUAVE }, y, svg);
    }
    var paso = iw / s.length, bw = Math.min(26, paso * 0.62), suma = 0, pts = [];
    s.forEach(function (it, i) {
      var cx = L + paso * (i + .5), h = (it.dificultad - 0.4) / 4.6 * ih, top = T + ih - h;
      var g = el("g", { "data-n": it.n, style: "cursor:pointer" }, null, svg);
      el("rect", { x: cx - bw / 2, y: top, width: bw, height: h, rx: 6, fill: COL[it.dificultad] }, null, g);
      el("text", { x: cx, y: Math.max(top - 4, 14), "text-anchor": "middle", "font-size": s.length > 12 ? 12 : 15 }, it.cara, g);
      el("text", { x: cx, y: H - 6, "text-anchor": "middle", "font-size": 10, fill: SUAVE }, it.n, g);
      el("rect", { x: cx - paso / 2, y: 0, width: paso, height: H, fill: "transparent" }, null, g);
      g.addEventListener("click", function () { resaltar(it.n, true); });
      suma += it.dificultad; pts.push([cx, T + ih - ((suma / (i + 1)) - 1) / 4 * ih]);
    });
    if (pts.length > 1)
      el("polyline", { points: pts.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" "),
        fill: "none", stroke: TXT, "stroke-width": 2, "stroke-dasharray": "4 3", opacity: .7 }, null, svg);
    el("text", { x: W - R, y: 10, "text-anchor": "end", "font-size": 10, fill: SUAVE }, "- - media acumulada · nº de sesión abajo", svg);
    cont.appendChild(svg);
  }

  /* --- gráfica 2: puntuación del test, nivel y plan en cada repetición --- */
  function grafNiveles(cont) {
    var e = D.niveles.slice(-8);
    if (!e.length) return vacio(cont, "Haz el test para empezar a ver tu evolución de nivel.");
    var W = 340, H = 168, L = 30, R = 12, T = 12, B = 40, iw = W - L - R, ih = H - T - B;
    var svg = el("svg", { viewBox: "0 0 " + W + " " + H });
    function Y(p) { return T + ih - (p - 7) / 14 * ih; }
    [["alto", 17, 21, "#d4eeee"], ["medio", 12, 17, "#fff1cf"], ["bajo", 7, 12, "#ffe0dc"]].forEach(function (b) {
      el("rect", { x: L, y: Y(b[2]), width: iw, height: Y(b[1]) - Y(b[2]), fill: b[3], opacity: .55 }, null, svg);
      el("text", { x: L + 4, y: Y(b[2]) + 12, "font-size": 10, fill: "#0f2a3d", opacity: .7 }, b[0], svg);
    });
    [7, 12, 17, 21].forEach(function (p) { el("text", { x: L - 5, y: Y(p) + 4, "text-anchor": "end", "font-size": 10, fill: SUAVE }, p, svg); });
    var paso = e.length > 1 ? iw / (e.length - 1) : 0, pts = e.map(function (it, i) {
      return [e.length > 1 ? L + paso * i : L + iw / 2, Y(it.puntos)];
    });
    if (pts.length > 1)
      el("polyline", { points: pts.map(function (p) { return p.join(","); }).join(" "), fill: "none", stroke: AC, "stroke-width": 3, "stroke-linejoin": "round" }, null, svg);
    e.forEach(function (it, i) {
      var p = pts[i], ancla = i === 0 && e.length > 1 ? "start" : (i === e.length - 1 && e.length > 1 ? "end" : "middle");
      el("circle", { cx: p[0], cy: p[1], r: 6, fill: "#fff", stroke: AC, "stroke-width": 3 }, null, svg);
      el("text", { x: p[0], y: p[1] - 10, "text-anchor": ancla, "font-size": 11, "font-weight": 700, fill: TXT }, it.puntos, svg);
      el("text", { x: p[0], y: H - 22, "text-anchor": ancla, "font-size": 10, fill: TXT, "font-weight": 600 }, it.nivel, svg);
      el("text", { x: p[0], y: H - 9, "text-anchor": ancla, "font-size": 9.5, fill: SUAVE }, it.fecha, svg);
    });
    cont.appendChild(svg);
    if (e.length === 1) { var d = document.createElement("div"); d.className = "vacio"; d.style.padding = "2px 8px 8px";
      d.textContent = "Cuando repitas el test verás aquí cómo cambia tu nivel."; cont.appendChild(d); }
  }

  /* --- gráfica y registro enlazados --- */
  function resaltar(n, desplazar) {
    var lis = document.querySelectorAll("#registro li[data-n]");
    Array.prototype.forEach.call(lis, function (li) {
      var on = +li.dataset.n === n; li.classList.toggle("sel", on);
      if (on && desplazar) li.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll("#registro li[data-n]"), function (li) {
    li.addEventListener("click", function () { resaltar(+li.dataset.n, false); });
  });

  grafSesiones(document.getElementById("g1"));
  grafNiveles(document.getElementById("g2"));

  /* --- pestañas --- */
  var tabs = document.querySelectorAll(".tabs button");
  Array.prototype.forEach.call(tabs, function (b) {
    b.addEventListener("click", function () {
      Array.prototype.forEach.call(tabs, function (o) {
        var on = o === b; o.setAttribute("aria-selected", on);
        document.getElementById(o.dataset.g).hidden = !on;
      });
    });
  });
})();
