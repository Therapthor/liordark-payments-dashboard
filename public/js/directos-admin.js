// Configuración › 🎥 Directos. Servidor: routes/directos.routes.ts (/api/live/admin/*).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  let wired = false, cfg = null, items = [], timer = null;

  async function call(method, path, body) {
    const res = await fetch("/api/live/admin" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }
  function msg(text, ok) {
    const el = $("dr-msg");
    el.hidden = !text; el.textContent = text || "";
    el.style.color = ok ? "var(--mp-ok, #1f8a4c)" : "";
  }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  const money = n => "S/ " + (Math.round(Number(n) * 100) / 100).toFixed(2).replace(/\.00$/, "");

  function paintActive() {
    $("dr-active").checked = !!cfg.active;
    $("dr-active-txt").textContent = cfg.active ? "Encendido (visible al público)" : "Apagado";
  }
  function paintBanner() {
    const img = $("dr-banner-img");
    const ok = /^(\/[A-Za-z0-9_\-./%]+|https:\/\/[^\s"'<>]+)$/.test(cfg.bannerUrl || "");
    img.hidden = !ok; if (ok) img.src = cfg.bannerUrl;
    $("dr-banner-del").hidden = !ok;
  }
  function paintItems() {
    const box = $("dr-items"); box.textContent = "";
    items.forEach((it, i) => {
      const p = cfg.catalog.find(c => c.platform === it.platform);
      const row = el("div", "dr-item");
      const name = el("div", "dr-item-name", p ? p.title : it.platform);
      name.appendChild(el("small", "", p && p.basePrice != null ? "Normal 1 mes: " + money(p.basePrice) : "Sin precio normal"));
      row.appendChild(name);
      const inp = el("input"); inp.type = "number"; inp.min = "0"; inp.step = "0.1"; inp.placeholder = "Precio directo";
      inp.value = it.price > 0 ? String(it.price) : "";
      inp.addEventListener("input", () => { it.price = parseFloat(inp.value) || 0; });
      row.appendChild(inp);
      const del = el("button", "btn-secondary btn-sm", "Quitar"); del.type = "button";
      del.addEventListener("click", () => { items.splice(i, 1); paintItems(); paintSelect(); });
      row.appendChild(del);
      box.appendChild(row);
    });
    if (!items.length) box.appendChild(el("p", "panel-hint", "Sin productos."));
  }
  function paintSelect() {
    const sel = $("dr-add-sel"); sel.textContent = "";
    cfg.catalog.filter(c => !items.some(i => i.platform === c.platform)).forEach(c => {
      const o = el("option", "", c.title + (c.basePrice != null ? " (" + money(c.basePrice) + ")" : "")); o.value = c.platform; sel.appendChild(o);
    });
  }
  function paintKey() {
    $("dr-key").textContent = cfg.key;
    $("dr-rtmp-key").textContent = "?user=obs&pass=" + cfg.key;
  }
  function render(d) {
    cfg = d; items = d.items.map(i => ({ platform: i.platform, price: i.price }));
    $("dr-title").value = d.title; $("dr-desc").value = d.description;
    paintActive(); paintBanner(); paintItems(); paintSelect(); paintKey();
  }

  async function refreshStatus() {
    if ($("config-section-directos").hidden) return;
    try {
      const s = await call("GET", "/status");
      const e = $("dr-state");
      e.textContent = "Recibiendo señal de OBS: " + (s.onAir ? "sí" : "no") + " · Espectadores: " + s.viewers;
      e.classList.toggle("on", !!s.onAir);
    } catch { /* se reintenta */ }
  }

  // ── Imagen del banner: se comprime aquí y se sube como las del catálogo ──
  async function compress(file) {
    const src = await createImageBitmap(file, { imageOrientation: "from-image" });
    const render = (maxW, type, q, white) => {
      const s = Math.min(1, maxW / src.width), w = Math.round(src.width * s), h = Math.round(src.height * s);
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const x = c.getContext("2d"); if (white) { x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); }
      x.drawImage(src, 0, 0, w, h);
      return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error("No se pudo comprimir la imagen.")), type, q));
    };
    let main = await render(720, "image/webp", 0.8), small;
    if (main.type === "image/webp") small = await render(360, "image/webp", 0.8);
    else { main = await render(720, "image/jpeg", 0.84, true); small = await render(360, "image/jpeg", 0.84, true); }
    return { main, small, jpg: await render(720, "image/jpeg", 0.8, true) };
  }
  async function uploadBanner(file) {
    const { main, small, jpg } = await compress(file);
    const fd = new FormData();
    fd.append("label", "directo-banner"); fd.append("main", main, "main"); fd.append("small", small, "small"); fd.append("jpg", jpg, "jpg");
    const res = await fetch("/api/catalog/image", { method: "POST", credentials: "include", body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo subir la imagen.");
    return data.url;
  }

  async function load() {
    wire();
    try { render(await call("GET", "/config")); msg(""); } catch (err) { msg(err.message); }
    refreshStatus();
    clearInterval(timer); timer = setInterval(refreshStatus, 5000);
  }

  function wire() {
    if (wired) return;
    wired = true;
    $("dr-active").addEventListener("change", async () => {
      const want = $("dr-active").checked;
      try { render(await call("POST", "/active", { active: want })); msg(want ? "Directo encendido: ya se ve en la tienda." : "Directo apagado.", true); }
      catch (err) { $("dr-active").checked = !want; msg(err.message); }
    });
    $("dr-add-btn").addEventListener("click", () => {
      const v = $("dr-add-sel").value; if (!v) return;
      items.push({ platform: v, price: 0 }); paintItems(); paintSelect();
    });
    $("dr-banner-btn").addEventListener("click", () => $("dr-banner-file").click());
    $("dr-banner-file").addEventListener("change", async () => {
      const f = $("dr-banner-file").files[0]; $("dr-banner-file").value = "";
      if (!f) return;
      msg("Subiendo imagen…", true);
      try { cfg.bannerUrl = await uploadBanner(f); paintBanner(); msg("Imagen lista. Toca «Guardar».", true); } catch (err) { msg(err.message); }
    });
    $("dr-banner-del").addEventListener("click", () => { cfg.bannerUrl = ""; paintBanner(); });
    $("dr-save").addEventListener("click", async () => {
      msg("");
      try {
        render(await call("PUT", "/config", { title: $("dr-title").value, description: $("dr-desc").value, bannerUrl: cfg.bannerUrl, items }));
        msg("Guardado.", true);
      } catch (err) { msg(err.message); }
    });
    $("dr-regen").addEventListener("click", async () => {
      if (!confirm("¿Regenerar la clave? La anterior dejará de funcionar y tendrás que ponerla de nuevo en OBS.")) return;
      try { render(await call("POST", "/regenerate-key")); msg("Clave nueva lista. Cópiala a OBS.", true); } catch (err) { msg(err.message); }
    });
    $("dr-preview").addEventListener("click", () => { window.open("/directo-preview", "_blank", "noopener"); });
    document.querySelectorAll("#config-section-directos [data-copy]").forEach(b => {
      b.addEventListener("click", async () => {
        const t = $(b.dataset.copy).textContent;
        try { await navigator.clipboard.writeText(t); b.textContent = "¡Copiado!"; } catch { b.textContent = "Selecciona y copia"; }
        setTimeout(() => { b.textContent = "Copiar"; }, 1500);
      });
    });
  }

  window.LiordarkDirectos = { load };
})();
