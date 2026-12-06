// Vista previa de un diseño: /banner-preview.html?d=navidad-1[&m=1]  (m=1: tamaño celular)
(function () {
  window.TEMPORADAS_NO_INIT = true;
  const q = new URLSearchParams(location.search);
  const s = document.createElement("script");
  s.src = "/js/temporadas.js";
  s.onload = () => {
    const d = q.get("d") || "clasico-1";
    window.Temporadas.preview(document.getElementById("p"), window.Temporadas.valid(d) ? d : "clasico-1", { mobile: q.get("m") === "1" });
  };
  document.head.appendChild(s);
})();
