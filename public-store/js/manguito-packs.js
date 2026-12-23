// Manguito Pro — 🎨 paquetes de imágenes (solo para crear y corregir imágenes).
// Ventana «la pared»: se elige 10, 20, 50 o 100 y los cuadros se encienden.
// El pago es el mismo Yape automático de los créditos (ctx.startCheckout).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // Miniaturas de ejemplo dibujadas a mano (no son imágenes de clientes).
  const ART = [
    '<rect width="60" height="60" fill="#FFE3A3"/><path d="M0 48h60v12H0z" fill="#F5A30A"/><path d="M32 16c-11 0-17 9-15 19s11 13 19 11 13-10 11-19-8-11-15-11z" fill="#EE7A1E"/><path d="M32 17c0-6 5-9 11-9 0 7-5 11-11 9z" fill="#2F9D5B"/>',
    '<rect width="60" height="60" fill="#FF9B54"/><circle cx="40" cy="24" r="10" fill="#FFE08A"/><path d="M0 44l16-18 14 16 10-10 20 18v10H0z" fill="#7A2E3A"/><path d="M0 52l20-10 18 8 22-8v18H0z" fill="#471A2E"/>',
    '<rect width="60" height="60" fill="#D9EFE2"/><path d="M20 38h20l-3 14H23z" fill="#C2562B"/><path d="M30 38c-2-14-14-14-16-22 10 0 16 8 16 14 0-10 6-18 16-20 0 14-12 16-16 28z" fill="#2F7D53"/>',
    '<rect width="60" height="60" fill="#1B2340"/><circle cx="46" cy="13" r="5" fill="#FFE9B0"/><path d="M4 60V34h12v26zm14 0V22h11v38zm13 0V30h13v30zm15 0V26h10v34z" fill="#39487E"/><path d="M8 39h3v4H8zm14-11h3v4h-3zm0 9h3v4h-3zm14 0h3v4h-3zm13-5h3v4h-3z" fill="#FFC93C"/>',
    '<rect width="60" height="60" fill="#FFF3DA"/><path d="M14 27c0-10 7-14 16-14s16 4 16 14z" fill="#E08A2B"/><path d="M12 28h36l-4 5-5-3-5 4-5-4-5 4-5-3-4 2z" fill="#58A55C"/><path d="M13 35h34v5H13z" fill="#7A3B1E"/><path d="M14 41h32c0 5-3 7-7 7H21c-4 0-7-2-7-7z" fill="#E9A24B"/>',
    '<rect width="60" height="60" fill="#2A1D4E"/><circle cx="30" cy="30" r="13" fill="#F08A5D"/><path d="M10 36c10 5 30 0 41-12" stroke="#FFD98E" stroke-width="3.5" fill="none" stroke-linecap="round"/><circle cx="12" cy="13" r="1.6" fill="#fff"/><circle cx="48" cy="47" r="1.6" fill="#fff"/><circle cx="50" cy="11" r="1.2" fill="#fff"/>',
    '<rect width="60" height="60" fill="#F4EDE4"/><path d="M15 24h24v14c0 7-5 11-12 11s-12-4-12-11z" fill="#1D1A17"/><path d="M39 28h4a6 6 0 0 1 0 12h-4" stroke="#1D1A17" stroke-width="3.5" fill="none"/><path d="M22 18c-3-4 3-5 0-10m9 10c-3-4 3-5 0-10" stroke="#C9A77A" stroke-width="2.4" fill="none" stroke-linecap="round"/>',
    '<rect width="60" height="60" fill="#FFC93C"/><path d="M14 46V18l16 16 16-16v28" stroke="#1D1A17" stroke-width="7" fill="none" stroke-linejoin="round" stroke-linecap="round"/>',
    '<rect width="60" height="60" fill="#BFE3F2"/><circle cx="16" cy="15" r="6" fill="#FFE08A"/><path d="M0 34c8-6 14 4 22 0s14-6 22 0 10 2 16 0v26H0z" fill="#3E8FB5"/><path d="M0 44c8-5 14 4 22 0s14-5 22 0 10 2 16 0v16H0z" fill="#23658A"/>',
    '<rect width="60" height="60" fill="#F7C6C0"/><path d="M14 20l3-11 9 7h8l9-7 3 11c3 14-4 28-16 28S11 34 14 20z" fill="#3A2A26"/><circle cx="23" cy="28" r="3" fill="#FFC93C"/><circle cx="37" cy="28" r="3" fill="#FFC93C"/><path d="M28 35h4l-2 3z" fill="#F08A7D"/>'
  ];
  const ORDER = [0, 1, 6, 3, 9, 7, 2, 5, 4, 8, 3, 0, 7, 8, 1, 4, 9, 6, 5, 2, 9, 2, 0, 5, 7, 3, 8, 1, 4, 6];
  const tile = i => `<svg class="pi-t" viewBox="0 0 60 60" aria-hidden="true">${ART[ORDER[i % ORDER.length]]}</svg>`;
  const soles = n => "S/ " + (Number(n) || 0).toFixed(2);
  const corto = n => "S/ " + (Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2));
  const cuantas = n => (n === 1 ? "1 imagen" : `${n} imágenes`);

  let ctx = null;
  const info = () => (ctx && ctx.state.meter && ctx.state.meter.images) || { left: 0, bought: false, only: false };
  const packs = () => (ctx && !ctx.state.keyUser && ctx.state.store && ctx.state.store.enabled && ctx.state.store.imagePacks) || [];

  /** opts.pending: hay un pedido esperando · opts.price: lo que cuesta con créditos · opts.onCredits · opts.onPaid */
  function open(opts) {
    const o = opts || {}, list = packs(), m = info();
    if (!list.length) { ctx.toast("Los paquetes de imágenes no están a la venta ahora."); return; }
    const out = !!o.pending || (m.bought && m.left < 1); // pending: el servidor acaba de decir que no le quedan
    const title = out ? "Se te acabaron las imágenes" : m.left ? "Suma más imágenes" : "Paquetes de imágenes";
    const sub = o.pending ? "Elige cuántas quieres y seguimos con tu pedido." : m.left ? `Te quedan ${m.left}. Elige cuántas sumar.` : "Solo para crear y corregir imágenes. Elige cuántas quieres.";
    const max = Math.min(100, Math.max(...list.map(p => p.images)));
    const body = ctx.openModal(`<div class="pi-body">
      <div class="pi-wall" aria-hidden="true">${Array.from({ length: max }, (_, i) => tile(i)).join("")}</div>
      <div class="pi-side"><h2 id="mg-modal-title">${title}</h2><p class="mg-muted pi-p">${esc(sub)}</p>
        <div class="pi-num" aria-live="polite"><b data-n></b><span>imágenes</span></div>
        <div class="pi-opts" role="radiogroup" aria-label="Cantidad de imágenes">${list.map((p, i) => `<button type="button" role="radio" data-i="${i}"><b>${p.images}</b><small>${corto(p.priceSoles)}</small></button>`).join("")}</div>
        <div class="pi-tot"><span>Total</span><div class="mg-price" data-p></div><small data-u></small></div>
        <button class="mg-btn-solid pi-pay" type="button" data-pay>Pagar con Yape</button>
        <p class="pi-note">No vencen. Crear o corregir descuenta 1, solo si sale bien.</p>
        ${o.onCredits ? `<button class="pi-alt" type="button" data-credits>Usar mis créditos para esta (${soles(o.price)})</button>` : ""}
      </div></div>`);
    const card = body.closest(".mg-modal-card");
    if (card) card.classList.add("pi-card");
    const tiles = [...body.querySelectorAll(".pi-t")], btns = [...body.querySelectorAll("[data-i]")];
    tiles.forEach((t, i) => { t.style.transitionDelay = i * 3 + "ms"; });
    let cur = 0;
    const set = i => {
      cur = i; const p = list[i];
      btns.forEach((b, k) => { b.setAttribute("aria-checked", k === i ? "true" : "false"); b.tabIndex = k === i ? 0 : -1; });
      tiles.forEach((t, k) => t.classList.toggle("on", k < p.images));
      body.querySelector("[data-n]").textContent = p.images;
      body.querySelector("[data-p]").innerHTML = (p.basePrice > p.priceSoles ? `<s>${soles(p.basePrice)}</s> ` : "") + soles(p.priceSoles);
      body.querySelector("[data-u]").textContent = soles(Math.round(p.priceSoles / p.images * 100 + 1e-9) / 100) + " cada una";
    };
    btns.forEach((b, i) => {
      b.addEventListener("click", () => set(i));
      b.addEventListener("keydown", e => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (d) { e.preventDefault(); const n = (i + d + btns.length) % btns.length; set(n); btns[n].focus(); }
      });
    });
    set(Math.min(1, list.length - 1));
    body.querySelector("[data-pay]").addEventListener("click", () => {
      if (!ctx.state.authed) {
        try { sessionStorage.setItem("mg_return", "/manguito/#planes"); } catch { /* sin storage */ }
        location.assign("/#manguito");
        return;
      }
      ctx.startCheckout("images", cur, { n: list[cur].images, onPaid: o.onPaid });
    });
    const cr = body.querySelector("[data-credits]");
    if (cr) cr.addEventListener("click", () => { ctx.closeModal(); o.onCredits(); });
  }

  // ── Contador junto a la caja de escribir + modo «solo imágenes» ──
  function paint() {
    if (!ctx) return;
    const m = info(), has = packs().length > 0, only = !!m.only;
    document.body.classList.toggle("mg-img-only", only);
    $("mg-file").accept = only ? "image/*" : "";
    if (only) $("mg-input").placeholder = m.left ? "Describe la imagen o el cambio que quieres…" : "Compra más imágenes para seguir creando…";
    let chip = $("mg-img-chip");
    if (!chip) {
      const bar = document.querySelector("#mg-composer .mg-box-bar");
      if (!bar) return;
      chip = document.createElement("button");
      chip.type = "button"; chip.id = "mg-img-chip"; chip.className = "mgm-btn pi-chip";
      chip.addEventListener("click", () => open());
      bar.insertBefore(chip, $("mg-box-hint"));
    }
    chip.hidden = !has && !m.left;
    chip.disabled = !has;
    chip.innerHTML = m.bought || m.left ? `🎨 ${cuantas(m.left)}${has ? " <b>+</b>" : ""}` : "🎨 Paquetes";
    chip.title = m.bought || m.left ? "Imágenes de tu paquete" : "Paquetes solo para crear imágenes";
  }

  /** Tarjeta de la página de paquetes (debajo de los créditos). */
  function planCard() {
    const list = packs();
    if (!list.length) return "";
    return `<div class="mg-plan pi-plan"><div class="pi-strip" aria-hidden="true">${Array.from({ length: 20 }, (_, i) => tile(i)).join("")}</div>
      <h3>Solo imágenes</h3><p class="mg-plan-desc">Para quien solo quiere crear logos, afiches y fotos. Desde ${corto(Math.min(...list.map(p => p.priceSoles)))}.</p>
      <ul><li>Elige ${list.map(p => p.images).join(", ").replace(/, (\d+)$/, " o $1")} imágenes</li><li>Crea y corrige hasta agotarlas</li><li>No vencen y no gastan tus créditos</li><li>No incluye chat ni documentos</li></ul>
      <button class="mg-btn-solid" type="button" data-open-images>Ver paquetes de imágenes</button></div>`;
  }

  document.addEventListener("click", e => { if (e.target.closest("[data-open-images]") && ctx) open(); });
  window.MangoPacks = { tile, bind(c) { ctx = c; paint(); }, open, paint, planCard, info, cuantas };
})();
