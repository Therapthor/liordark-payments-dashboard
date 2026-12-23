// liordark.com/mis-codigos/<token>: la lista de códigos de UNA cuenta, sin iniciar sesión.
(() => {
  const token = location.pathname.split("/").filter(Boolean)[1] || "";
  const $ = id => document.getElementById(id);
  const show = id => ["s-loading", "s-panel", "s-expired"].forEach(s => { $(s).hidden = s !== id; });
  function expired() {
    if (window.LiordarkCat) window.LiordarkCat.set($("x-cat"), "sad");
    show("s-expired");
  }

  async function call(path, method, body) {
    const r = await fetch("/api/code-panel/" + encodeURIComponent(token) + path, {
      method: method || "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok) return data;
    // El enlace venció (o ya no existe); un correo que ya no está no cierra la página.
    if (r.status === 410 || (r.status === 404 && !path.startsWith("/mail/"))) expired();
    throw new Error(data.message || "Intenta de nuevo en un momento.");
  }

  function start() {
    call("").then(acc => {
      const chip = document.createElement("span");
      chip.className = "plat plat-sm";
      chip.textContent = acc.platform.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase();
      show("s-panel");
      window.CodigosLista.mount($("p-list"), acc, { chip: chip.outerHTML, call });
    }).catch(() => { if ($("s-expired").hidden) setTimeout(start, 4000); });
  }
  start();
})();
