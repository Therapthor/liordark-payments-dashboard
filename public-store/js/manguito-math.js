// Manguito Pro — fórmulas matemáticas (KaTeX propio, sin internet). manguito-md.js
// deja <span class="mg-math"> con el LaTeX escapado; aquí se dibuja. La librería
// se carga recién cuando aparece la primera fórmula. Si algo no se puede dibujar,
// queda el texto tal cual.
(function () {
  "use strict";
  const BASE = "/js/vendor/katex/", done = new Map();
  let state = 0; // 0 sin cargar · 1 cargando · 2 lista · 3 falló
  function load() {
    if (state) return;
    state = 1;
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = BASE + "katex.min.css?v=0.19.4";
    const js = document.createElement("script");
    js.src = BASE + "katex.min.js?v=0.19.4";
    js.onload = () => { state = window.katex ? 2 : 3; paint(document); };
    js.onerror = () => { state = 3; setTimeout(() => { state = 0; }, 15000); };
    document.head.append(css, js);
  }
  function draw(tex, block) {
    const key = (block ? "1" : "0") + tex;
    if (!done.has(key)) {
      const box = document.createElement("span");
      let good = true;
      // trust:false = ningún enlace, imagen ni HTML dentro de la fórmula.
      try { window.katex.render(tex, box, { displayMode: block, throwOnError: true, strict: "ignore", trust: false, maxExpand: 200, maxSize: 20 }); }
      catch { good = false; }
      if (done.size > 400) done.clear();
      done.set(key, good ? box : null);
    }
    const hit = done.get(key);
    return hit ? hit.cloneNode(true) : null;
  }
  function paint(root) {
    const list = root.querySelectorAll(".mg-math:not([data-ok])");
    if (!list.length) return;
    if (state !== 2) { load(); return; }
    list.forEach(el => {
      el.dataset.ok = "1";
      const n = draw(el.textContent.trim(), el.dataset.d === "1");
      if (n) el.replaceChildren(n);
    });
  }
  const start = () => {
    paint(document);
    // Corre antes de pintar la pantalla: al escribirse la respuesta no parpadea.
    new MutationObserver(() => paint(document)).observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();
