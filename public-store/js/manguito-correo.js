// Manguito Pro — comprar sin sesión: solo se pide el correo (mismo paso que la tienda).
(function () {
  "use strict";
  const C = window.Correos;

  /** o: { openModal, onClose, esc, label, price, email, error, onEmail(correo), onLogin() } */
  function open(o) {
    const usados = C.used();
    const body = o.openModal(`<div id="checkout-guest" class="mg-correo">
      <p class="es-line"><img src="/assets/manguito-pro.svg" alt=""><span>${o.esc(o.label)}</span><b>${o.esc(o.price)}</b></p>
      <h2 id="mg-modal-title"><label for="mc-email">¿Cuál es tu correo?</label></h2>
      <form novalidate><div class="es-field"><input type="email" id="mc-email" placeholder="tucorreo@gmail.com" autocomplete="email" inputmode="email" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="160"></div>
        <div class="es-zona">
          <div class="guest-usados" hidden>${usados.map(e => `<div><button type="button" data-usar="${o.esc(e)}"><span><small>Usado antes</small>${o.esc(e)}</span><i>Usar</i></button></div>`).join("")}</div>
          <p class="guest-help">Con este correo entrarás a usarlo.</p>
          <div class="guest-doms" hidden><button type="button">@gmail.com</button><button type="button">@hotmail.com</button><button type="button">@outlook.com</button></div>
          <button type="button" class="guest-fix" hidden></button></div>
        <p class="mg-err" role="alert" hidden></p>
        <button type="submit" class="btn-primary">Pagar ${o.esc(o.price)}</button>
        <p class="legal-accept">Al continuar aceptas los <a href="/terminos" target="_blank" rel="noopener">Términos y condiciones</a></p></form>
      <button type="button" class="btn-link-small" data-ya>Ya tengo cuenta</button></div>`, o.onClose);
    const q = s => body.querySelector(s), input = q("input"), doms = q(".guest-doms"), fix = q(".guest-fix"), prev = q(".guest-usados"), help = q(".guest-help"), err = q(".mg-err");
    let avisado = false;
    const limpio = () => input.value.trim().replace(/\s+/g, "");
    const falla = t => { err.textContent = t || ""; err.hidden = !t; };
    const pinta = () => {
      const v = limpio(), ok = C.valid(v), f = ok ? C.fix(v) : "";
      doms.hidden = !(!ok && !!v && (!v.includes("@") || v.endsWith("@")));
      fix.hidden = !f; prev.hidden = !!v || !usados.length;
      help.hidden = !doms.hidden || !!f || !prev.hidden;
      if (f) { fix.dataset.fix = f; fix.innerHTML = `<span>¿Es <b>${o.esc(f)}</b>?</span><i>Corregir</i>`; }
      avisado = false;
    };
    const sigue = correo => { C.remember(correo); o.onEmail(correo); };
    input.value = o.email || "";
    pinta(); falla(o.error);
    input.addEventListener("input", () => { pinta(); falla(""); });
    prev.addEventListener("click", e => { const b = e.target.closest("[data-usar]"); if (b) sigue(b.dataset.usar); });
    doms.addEventListener("click", e => { const b = e.target.closest("button"); if (b) { input.value = limpio().replace(/@$/, "") + b.textContent; pinta(); input.focus(); } });
    fix.addEventListener("click", () => { input.value = fix.dataset.fix; pinta(); falla(""); });
    q("[data-ya]").addEventListener("click", o.onLogin);
    q("form").addEventListener("submit", e => {
      e.preventDefault();
      const v = limpio();
      if (!C.valid(v)) { falla("Escribe tu correo: con él entrarás a usarlo."); input.focus(); return; }
      if (C.fix(v) && !avisado) { avisado = true; falla("Toca «Corregir». Si está bien escrito, toca «Pagar» otra vez."); return; }
      sigue(v);
    });
    if (prev.hidden) setTimeout(() => input.focus(), 80);
  }
  window.MangoCorreo = { open };
})();
