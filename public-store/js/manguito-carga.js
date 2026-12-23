/* Carga de Manguito Pro: el mango se dibuja, se llena y brota la hoja. Sale al
   entrar (no al recargar) y se va cuando la página ya está lista. */
(function () {
  var root = document.documentElement, nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
  if ((nav && nav.type !== "navigate") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  root.classList.add("mg-cargando");
  var t0 = performance.now(), fuera = false;
  function salir() {
    if (fuera) return; fuera = true;
    root.classList.add("mg-carga-sale");
    setTimeout(function () { root.classList.remove("mg-cargando", "mg-carga-sale"); }, 900);
  }
  (function mira() {
    var t = performance.now() - t0;
    if ((t > 1350 && root.classList.contains("mg-listo")) || t > 4500) salir(); else setTimeout(mira, 60);
  })();
  document.addEventListener("pointerdown", function () { if (root.classList.contains("mg-listo")) salir(); }, { once: true });
})();
