// Manguito Pro — entrada: correo → código de 4 dígitos (la misma cuenta de la tienda).
// La key queda como opción para quien la compró antes.
//   MangoEntrar.show(mensaje, conKey)
(function () {
  "use strict";
  const $ = id => document.getElementById(id), C = window.Correos;
  const mail = $("mg-mail-form"), code = $("mg-code-form"), key = $("mg-key-form"), otra = $("mg-cover-otra");
  const correo = $("mg-mail-input"), digitos = $("mg-code-input"), fix = $("mg-mail-fix"), resend = $("mg-code-resend");
  let ticket = "", celular = "", reloj = null, seguro = "", espia = null;

  async function post(path, body) {
    const res = await fetch("/api/store/auth" + path, { method: "POST", credentials: "include", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.message || "Algo falló. Intenta de nuevo."), { data });
    return data;
  }
  const recuerda = v => { try { v ? localStorage.setItem("mg_entra", "key") : localStorage.removeItem("mg_entra"); } catch { /* sin storage */ } };
  const usaKey = () => { try { return localStorage.getItem("mg_entra") === "key"; } catch { return false; } };
  const foco = el => { if (!matchMedia("(pointer: coarse)").matches) setTimeout(() => el.focus(), 60); };
  function aviso(form, text) {
    const p = form.querySelector(".mg-key-error");
    p.textContent = text || ""; p.hidden = !text;
    form.classList.remove("shake");
    if (text) { void form.offsetWidth; form.classList.add("shake"); }
  }
  function ver(form) {
    for (const f of [mail, code, key]) f.hidden = f !== form;
    if (form !== code) { clearTimeout(espia); ticket = ""; }
    otra.innerHTML = form === key ? "Entrar con mi <b>correo</b>" : "¿Tienes una key? <b>Úsala aquí</b>";
  }
  const pideCelular = tel => { celular = tel || ""; $("mg-mail-label").textContent = celular ? "Ahora escribe tu correo" : "Tu correo"; };

  function show(message, conKey) {
    const pend = conKey || location.hash === "#key" ? null : C.codigo.ver();
    if (pend) { escribe(pend.ticket, pend.shown, pend.seg); aviso(code, message); return; } // volvió de ver su correo
    const k = conKey || location.hash === "#key" || usaKey();
    ver(k ? key : mail);
    pideCelular("");
    let otro = false; // «Cambiar correo»: se deja vacío para escribir el otro
    try { otro = sessionStorage.getItem("mg_otro") === "1"; sessionStorage.removeItem("mg_otro"); } catch { /* sin storage */ }
    if (!correo.value && !otro) correo.value = C.used()[0] || "";
    aviso(k ? key : mail, message);
    foco(k ? $("mg-key-input") : correo);
  }

  // ── Paso 1: correo (o el celular de una cuenta antigua) ──
  correo.addEventListener("input", () => { aviso(mail, ""); fix.hidden = true; });
  fix.addEventListener("click", () => { correo.value = fix.dataset.v; fix.hidden = true; aviso(mail, ""); mail.requestSubmit(); });
  mail.addEventListener("submit", async e => {
    e.preventDefault();
    const btn = mail.querySelector(".mg-key-btn");
    if (btn.disabled) return;
    const v = correo.value.trim().toLowerCase().replace(/\s+/g, ""), esCelular = !celular && /^(\+?51)?9\d{8}$/.test(v.replace(/-/g, ""));
    if (!esCelular && !C.valid(v)) { aviso(mail, "Escribe tu correo completo."); correo.focus(); return; }
    const bien = esCelular ? "" : C.fix(v);
    if (bien && seguro !== v) { // si está bien como lo escribió, basta tocar otra vez
      seguro = v; fix.dataset.v = bien; fix.querySelector("b").textContent = bien; fix.hidden = false; return;
    }
    aviso(mail, ""); btn.disabled = true; btn.classList.add("loading");
    try {
      const r = await post("/enter", celular ? { phone: celular, email: v } : { id: v });
      if (r.step === "email") { pideCelular(r.phone); correo.value = ""; correo.focus(); return; } // ese celular aún no tiene correo
      C.codigo.nuevo({ ticket: r.ticket, shown: r.maskedEmail || v }, r.resendInSeconds);
      escribe(r.ticket, r.maskedEmail || v, r.resendInSeconds || 60);
    } catch (err) { aviso(mail, err.message); }
    finally { btn.disabled = false; btn.classList.remove("loading"); }
  });

  // ── Paso 2: código ──
  function escribe(t, para, seg) {
    ticket = t;
    $("mg-code-para").textContent = para;
    digitos.value = ""; aviso(code, ""); ver(code); espera(seg); vigila(ticket);
    setTimeout(() => digitos.focus(), 60);
  }
  function espera(seg) {
    clearInterval(reloj);
    const hasta = Date.now() + seg * 1000;
    const pinta = () => {
      const q = Math.ceil((hasta - Date.now()) / 1000);
      resend.disabled = q > 0; resend.textContent = q > 0 ? `Reenviar en ${q} s` : "Reenviar código";
      if (q <= 0) clearInterval(reloj);
    };
    pinta(); reloj = setInterval(pinta, 1000);
  }
  /** Si el correo rebota (no existe), se le dice en vez de dejarlo esperando. */
  function vigila(t, n = 0) {
    clearTimeout(espia);
    espia = setTimeout(async () => {
      let s = "";
      try { s = (await (await fetch("/api/store/auth/enter-status?ticket=" + encodeURIComponent(t), { cache: "no-store" })).json()).state; } catch { /* sin red */ }
      if (t !== ticket) return;
      if (s === "bounced") aviso(code, "Ese correo no existe o rebotó. Toca «Cambiar correo» y revísalo.");
      else if (s !== "delivered" && n < 5) vigila(t, n + 1);
    }, 6000);
  }
  digitos.addEventListener("input", () => {
    digitos.value = digitos.value.replace(/\D/g, "").slice(0, 4);
    if (digitos.value.length) aviso(code, "");
    if (digitos.value.length === 4) code.requestSubmit();
  });
  code.addEventListener("submit", async e => {
    e.preventDefault();
    const btn = code.querySelector(".mg-key-btn");
    if (btn.disabled) return;
    if (digitos.value.length !== 4) { aviso(code, "Escribe los 4 dígitos."); digitos.focus(); return; }
    btn.disabled = true; btn.classList.add("loading");
    try {
      await post("/enter-verify", { ticket, code: digitos.value });
      C.codigo.borra(); C.remember(correo.value); recuerda(false);
      clearTimeout(espia); clearInterval(reloj);
      window.MangoEntrar.done();
    } catch (err) {
      digitos.value = "";
      if (err.data && err.data.expired) { C.codigo.borra(); ver(mail); aviso(mail, err.message); }
      else { aviso(code, err.message); digitos.focus(); }
    } finally { btn.disabled = false; btn.classList.remove("loading"); }
  });
  resend.addEventListener("click", async () => {
    resend.disabled = true;
    try { const r = await post("/enter-resend", { ticket }); C.codigo.nuevo({ ticket, shown: $("mg-code-para").textContent }, r.resendInSeconds); aviso(code, ""); digitos.value = ""; digitos.focus(); espera(r.resendInSeconds || 60); vigila(ticket); }
    catch (err) {
      if (err.data && err.data.expired) { C.codigo.borra(); ver(mail); aviso(mail, err.message); return; }
      aviso(code, err.message); espera((err.data && err.data.retryAfterSeconds) || 30);
    }
  });
  $("mg-code-back").addEventListener("click", () => { C.codigo.borra(); ver(mail); pideCelular(""); foco(correo); });
  otra.addEventListener("click", () => {
    const aKey = key.hidden;
    if (location.hash === "#key") history.replaceState(null, "", location.pathname);
    if (!aKey) recuerda(false);
    ver(aKey ? key : mail); aviso(aKey ? key : mail, ""); foco(aKey ? $("mg-key-input") : correo);
  });

  window.MangoEntrar = { show, conKey: () => recuerda(true), done: () => {} };
})();
