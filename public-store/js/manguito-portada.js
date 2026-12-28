// Portada y recarga de Manguito Pro (#mg-plans): presentación con demostración,
// elegir saldo y paquetes de imágenes. La compra la hace manguito.js (data-buy).
//   MangoPortada.render(el, { store, authed, allowed, lapsed, soles, usd })
(() => {
  const DEMOS = [
    { ia: "Claude", hace: "escribe, analiza y programa", pide: "Escribe un anuncio para mi pollería",
      sale: `<p><b>Sábado de pollo a la brasa</b></p><p>Hoy la familia no cocina. Lleva 1 pollo entero con papas y ensalada, y la gaseosa va por nuestra cuenta.</p><p>Pide por WhatsApp hasta las 10 p. m.</p>` },
    { ia: "ChatGPT", hace: "crea tus imágenes", pide: "Dibuja una hamburguesa para mi carta", arte: 8,
      sale: `<div class="pt-arte"></div><p>Lista. ¿Le cambio el fondo o le pongo el nombre de tu local?</p>` },
    { ia: "Gemini", hace: "lee documentos y hace videos", pide: "Resume este contrato", adjunto: "contrato.pdf",
      sale: `<ul><li>Alquiler por 12 meses, pago el día 5.</li><li>Garantía de dos meses.</li><li>Ojo: si te vas antes, pierdes la garantía.</li></ul>` },
  ];
  let reloj = null, quieto = null;
  const esc = t => String(t).replace(/[&<>"']/g, m => `&#${m.charCodeAt(0)};`);

  function demo(el) {
    clearInterval(reloj);
    const caja = el.querySelector(".pt-demo");
    if (!caja) return;
    const hilo = caja.querySelector(".pt-hilo"), tabs = [...caja.querySelectorAll(".pt-ia button")];
    let i = 0;
    const pinta = n => {
      i = n;
      const d = DEMOS[n];
      tabs.forEach((b, k) => b.setAttribute("aria-pressed", String(k === n)));
      caja.querySelector(".pt-hace").textContent = d.ia + " " + d.hace + ".";
      hilo.innerHTML = `<div class="pt-yo">${d.adjunto ? `<span class="pt-doc">${d.adjunto}</span>` : ""}${d.pide}</div><div class="pt-el">${d.sale}</div>`;
      const arte = hilo.querySelector(".pt-arte");
      if (arte && window.MangoPacks) arte.innerHTML = window.MangoPacks.tile(d.arte);
    };
    const anda = () => { clearInterval(reloj); if (!matchMedia("(prefers-reduced-motion: reduce)").matches) reloj = setInterval(() => { if (!document.hidden && caja.isConnected && caja.offsetParent) pinta((i + 1) % DEMOS.length); }, 5200); };
    tabs.forEach((b, k) => b.addEventListener("click", () => { pinta(k); clearInterval(reloj); clearTimeout(quieto); quieto = setTimeout(anda, 9000); }));
    pinta(0); anda();
  }

  function render(el, c) {
    const s = c.store, hay = s && s.enabled;
    if (!hay) { clearInterval(reloj); el.innerHTML = `<p class="pt-nada">Por ahora no hay créditos a la venta. Vuelve pronto.</p>`; return; }
    const packs = s.packs || [], imgs = window.MangoPacks ? window.MangoPacks.planCard() : "";
    const otro = s.forOtherUrl ? String(s.forOtherUrl).replace(/[^\w:/?=&%.~+-]/g, "") : "";
    const debe = !c.allowed && c.lapsed;
    el.innerHTML = (c.allowed ? "" : `
      <div class="pt-luz" aria-hidden="true"><i></i><i></i></div>
      <nav class="pt-nav"><a class="pt-marca" href="/manguito/"><img src="/assets/manguito-pro.svg" alt="" width="40" height="40"><span>Manguito Pro</span></a>
        <div><a href="/">Tienda</a>${c.authed ? "" : `<button type="button" class="pt-entrar" data-login>Entrar</button>`}</div></nav>
      ${debe ? `<p class="pt-aviso">Se acabó tu saldo. ${c.lapsed.conversations ? `${c.lapsed.conversations === 1 ? "Tu conversación sigue guardada" : `Tus ${c.lapsed.conversations} conversaciones siguen guardadas`}: recarga` : "Recarga"} y continúas donde lo dejaste.</p>` : ""}
      ${c.sinSaldo ? `<div class="pt-aviso"><p>Aún no tienes saldo de Manguito Pro con <b>${esc(c.sinSaldo)}</b>. Elige un paquete para empezar.</p><button type="button" data-otro>¿Lo compraste con otro correo? <u>Cambiar correo</u></button></div>` : ""}
      <header class="pt-hero"><div>
          <h2>Lo mejor de 3 IA en un solo lugar</h2>
          <p>Escribe lo que necesitas y Manguito elige la IA ideal. Pagas en soles y solo lo que usas.</p>
          <button type="button" class="pt-btn" data-baja>Elegir mi saldo</button></div>
        <div class="pt-demo"><div class="pt-ia" role="group" aria-label="Ver un ejemplo de cada IA">${DEMOS.map(d => `<button type="button">${d.ia}</button>`).join("")}</div>
          <div class="pt-hilo"></div><p class="pt-hace"></p></div>
      </header>`) + `
      ${s.discount > 0 ? `<p class="pt-aviso verde">Eres mayorista: tienes ${s.discount} % de descuento en cada paquete.</p>` : ""}
      <div class="pt-compra">
        ${packs.length ? `<section class="pt-saldo" id="pt-saldo"><h3>${c.allowed ? "Recarga tu saldo" : "Elige tu saldo"}</h3>
          <div class="pt-monto"><output aria-live="polite"></output><small></small></div>
          <div class="pt-montos${packs.length > 5 || packs.some(p => p.priceSoles % 1) ? " decimales" : ""}" role="radiogroup" aria-label="Saldo">${packs.map((p, i) => ({ p, i })).sort((a, b) => a.p.priceSoles - b.p.priceSoles).map(({ p, i }) => `<label><input type="radio" name="mg-pack" value="${i}"${i ? "" : " checked"}><span>${c.soles(p.priceSoles)}</span></label>`).join("")}</div>
          <button type="button" class="pt-btn" data-buy="credits"></button>
          <ul class="pt-puntos"><li>No vence ni tiene plan mensual</li><li>Ves cuánto te queda y a qué ritmo gastas</li><li>Tus chats son privados</li></ul>
          <p class="pt-nota">El saldo es solo para tu cuenta.${otro ? ` ¿Es para otra persona? <a href="${otro}" target="_blank" rel="noopener">Escríbenos</a>.` : ""}</p></section>` : ""}
        ${imgs}
      </div>
      ${c.allowed ? "" : `<footer class="pt-pie"><a href="/terminos">Términos</a><a href="/privacidad">Privacidad</a><a href="/">Volver a la tienda</a></footer>`}`;

    const elige = () => {
      const r = el.querySelector('input[name="mg-pack"]:checked'), p = r && packs[Number(r.value)];
      if (!p) return;
      const o = el.querySelector(".pt-monto output"), antes = p.basePrice > p.priceSoles ? `<s>${c.soles(p.basePrice)}</s> ` : "";
      o.innerHTML = antes + c.soles(p.priceSoles);
      o.classList.remove("cambia"); void o.offsetWidth; o.classList.add("cambia");
      el.querySelector(".pt-monto small").textContent = "Recibes " + c.usd(p.usd) + " de saldo";
      el.querySelector('[data-buy="credits"]').textContent = "Pagar " + c.soles(p.priceSoles) + " con Yape";
    };
    el.querySelectorAll('input[name="mg-pack"]').forEach(r => r.addEventListener("change", elige));
    elige();
    const baja = el.querySelector("[data-baja]");
    if (baja) baja.addEventListener("click", () => { const d = el.querySelector(".pt-compra"); d.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); });
    demo(el);
  }
  window.MangoPortada = { render };
})();
