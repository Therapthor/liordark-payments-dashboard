// Banner «EN VIVO» de la portada: solo se muestra si el directo está activo.
(function () {
  "use strict";
  fetch("/api/live/public", { credentials: "same-origin" })
    .then(r => r.ok ? r.json() : null)
    .then(d => {
      if (!d || !d.active) return;
      const a = document.getElementById("live-banner");
      if (!a) return;
      document.getElementById("live-banner-title").textContent = d.title || "Directo de Manguitope";
      const img = document.getElementById("live-banner-img");
      if (d.bannerUrl && /^(\/[A-Za-z0-9_\-./%]+|https:\/\/[^\s"'<>]+)$/.test(d.bannerUrl)) { img.src = d.bannerUrl; img.hidden = false; }
      a.hidden = false;
    })
    .catch(() => { /* sin banner */ });
})();
