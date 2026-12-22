// Configuración › 📈 Publicidad — Meta (routes/meta.routes.ts) e ID del píxel de TikTok.
// Ver routes/marketing.routes.ts; la tienda lo usa en public-store/js/app.js.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);

  function setStatus(id) {
    $("mkt-tiktok-status").textContent = id
      ? "✅ Activo en la tienda: " + id
      : "Apagado: la tienda no manda nada a TikTok.";
  }

  // ── Meta (anuncios). El token nunca vuelve: solo sus últimos 4 caracteres. ──
  async function metaCall(method, path, body) {
    const res = await fetch("/api/meta" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }
  function metaShow(d) {
    $("mkt-meta-on").checked = d.enabled;
    $("mkt-meta-pixel").value = d.pixelId || "";
    $("mkt-meta-test-code").value = d.testCode || "";
    $("mkt-meta-token").value = "";
    $("mkt-meta-token").placeholder = d.hasToken ? "Guardado (••••" + d.tokenTail + "). Pega otro para cambiar" : "Token de la API de Conversiones";
    $("mkt-meta-token-del").hidden = !d.hasToken;
    metaStatusText(!d.enabled ? "Apagado: la tienda no manda nada a Meta."
      : d.hasToken ? "✅ Activo: píxel y API de Conversiones." : "⚠️ Activo solo con el píxel: falta el token para confirmar las ventas desde el servidor.");
  }
  const metaStatusText = t => { $("mkt-meta-status").textContent = t; };
  async function metaRun(fn) {
    try { await fn(); } catch (err) { metaStatusText("⚠️ " + (err.message || "Sin conexión con el panel.")); }
  }
  const metaSave = extra => metaCall("POST", "", Object.assign({
    enabled: $("mkt-meta-on").checked, pixelId: $("mkt-meta-pixel").value,
    token: $("mkt-meta-token").value, testCode: $("mkt-meta-test-code").value,
  }, extra));
  function initMeta() {
    if (!$("mkt-meta-form")) return;
    $("mkt-meta-form").addEventListener("submit", e => {
      e.preventDefault();
      metaStatusText("Guardando…");
      metaRun(async () => metaShow(await metaSave()));
    });
    $("mkt-meta-token-del").addEventListener("click", () => {
      if (confirm("¿Quitar el token de Meta?")) metaRun(async () => metaShow(await metaSave({ token: "", removeToken: true })));
    });
    $("mkt-meta-test").addEventListener("click", () => {
      metaStatusText("Enviando…");
      metaRun(async () => { await metaCall("POST", "/test"); metaStatusText("✅ Evento enviado: míralo en «Probar eventos»."); });
    });
  }

  async function load() {
    metaRun(async () => metaShow(await metaCall("GET", "")));
    try {
      const res = await fetch("/api/marketing/tiktok-pixel", { credentials: "include" });
      if (!res.ok) return;
      const { pixelId } = await res.json();
      $("mkt-tiktok-id").value = pixelId || "";
      setStatus(pixelId);
    } catch { /* sin red */ }
  }

  function init() {
    const form = $("mkt-tiktok-form");
    if (!form) return;
    form.addEventListener("submit", async e => {
      e.preventDefault();
      $("mkt-tiktok-status").textContent = "Guardando…";
      try {
        const res = await fetch("/api/marketing/tiktok-pixel", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pixelId: $("mkt-tiktok-id").value }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { $("mkt-tiktok-status").textContent = "⚠️ " + (data.message || "No se pudo guardar."); return; }
        $("mkt-tiktok-id").value = data.pixelId || "";
        setStatus(data.pixelId);
      } catch {
        $("mkt-tiktok-status").textContent = "⚠️ Sin conexión con el panel.";
      }
    });
  }

  window.LiordarkMarketing = { load };
  document.addEventListener("DOMContentLoaded", init);
  document.addEventListener("DOMContentLoaded", initMeta);
})();
