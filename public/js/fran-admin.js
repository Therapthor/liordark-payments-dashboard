// Configuración › 🔑 FranKorosu (Netflix Pin Panel). Servidor: routes/fran.routes.ts (/api/fran).
// El usuario y la contraseña nunca vuelven al navegador.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  let wired = false;

  async function call(method, path, body) {
    const res = await fetch("/api/fran" + path, {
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
    const el = $("fr-msg");
    el.hidden = !text; el.textContent = text || "";
    el.style.color = ok ? "var(--mp-ok, #1f8a4c)" : "";
  }
  function render(d) {
    const p = document.createElement("p");
    p.className = "bk-state " + (d.configured ? "ok" : "warn");
    p.textContent = d.configured ? `✅ Usuario y contraseña guardados (el usuario termina en ${d.userTail})` : "⚠️ Falta el usuario y la contraseña de FranKorosu.";
    $("fr-status").replaceChildren(p);
    $("fr-del").hidden = $("fr-probe").hidden = !d.configured;
    $("fr-user").placeholder = d.configured ? "Usuario guardado ✓" : "Usuario";
    $("fr-pass").placeholder = d.configured ? "Contraseña guardada ✓" : "Contraseña";
    $("fr-pin").placeholder = d.hasPin ? "PIN guardado ✓" : "PIN (solo si te dieron uno)";
  }
  async function test() {
    const btn = $("fr-test");
    btn.disabled = true; msg("Entrando a FranKorosu…", true);
    try {
      const r = await call("POST", "/test", { email: $("fr-email").value.trim() });
      const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
      msg("✅ El usuario y la contraseña funcionan. " + (r.total === null ? "Escribe un correo de prueba para ver si llegan sus códigos."
        : !r.total ? "Pero su página dice que ese correo no tiene mensajes ahora" + (r.hasPin ? "." : " (no hay ningún PIN guardado).") + " Los correos viejos se borran solos de su página: pide un código nuevo y toca «Probar» en ese momento."
        : `Llegan ${n(r.total, "correo", "correos")}: ${n(r.codes, "con código", "con código")} y ${n(r.links, "con enlace", "con enlace")}` + (r.other ? `; ${n(r.other, "no trae ninguno", "no traen ninguno")}.` : ".")), true);
    } catch (err) { msg(err.message); }
    btn.disabled = false;
  }
  function wire() {
    if (wired) return;
    wired = true;
    $("fr-form").addEventListener("submit", async e => {
      e.preventDefault(); msg("");
      try {
        render(await call("POST", "/credentials", { user: $("fr-user").value, password: $("fr-pass").value, pin: $("fr-pin").value }));
        $("fr-user").value = $("fr-pass").value = $("fr-pin").value = "";
        msg("Guardado. Ahora escribe un correo de prueba y toca «Probar».", true);
      } catch (err) { msg(err.message); }
    });
    $("fr-test").addEventListener("click", test);
    $("fr-del").addEventListener("click", async () => {
      if (!confirm("¿Quitar el usuario y la contraseña de FranKorosu?")) return;
      try { render(await call("DELETE", "/credentials")); msg("Quitados.", true); } catch (err) { msg(err.message); }
    });
  }
  window.LiordarkFran = { load: async () => { wire(); try { render(await call("GET", "")); } catch (err) { msg(err.message); } } };
})();
