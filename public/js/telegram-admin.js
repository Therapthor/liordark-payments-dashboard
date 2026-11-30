// Configuración › 📲 Telegram (Liordark Ops). Servidor: routes/telegram.routes.ts (/api/telegram).
// La clave del bot nunca vuelve al navegador: solo sus últimos 4 caracteres.
// No pide nada hasta que se abre la sección (load), para no recargar la página antes de iniciar sesión.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let state = null;
  let wired = false;
  let codeTimer = null;

  async function call(method, path, body) {
    const res = await fetch("/api/telegram" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }
  function msg(id, text, ok) {
    const el = $(id);
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
    el.style.color = ok ? "var(--mp-ok, #1f8a4c)" : "";
  }
  const KIND = { private: "chat privado", group: "grupo", supergroup: "grupo", channel: "canal" };

  function render() {
    const d = state;
    let head;
    if (!d.configured) head = `<p class="bk-state warn">⚠️ Falta el bot: sigue el paso 1.</p>`;
    else if (d.error) head = `<p class="bk-state warn">⚠️ ${esc(d.error)}</p>`;
    else if (!d.chat) head = `<p class="bk-state warn">Bot listo${d.bot ? ` (@${esc(d.bot.username)})` : ""}. Falta vincular tu chat: paso 2.</p>`;
    else head = `<p class="bk-state ok">✅ Conectado${d.bot ? ` con @${esc(d.bot.username)}` : ""} · avisos a: <b>${esc(d.chat.title)}</b> (${esc(KIND[d.chat.type] || d.chat.type)})</p>`;
    $("tg-status").innerHTML = head;

    $("tg-token-del").hidden = !d.configured;
    $("tg-token").placeholder = d.configured ? `Guardada (…${d.tokenTail}). Pega otra para cambiar` : "Clave del bot (123456:ABC…)";
    $("tg-code").disabled = !d.configured || !!d.error;
    $("tg-test").disabled = !d.chat;
    $("tg-unlink").disabled = !d.chat && !d.users.length;

    $("tg-users").innerHTML = d.users.length
      ? `<p class="bk-text"><b>Personas autorizadas:</b></p><ul class="bk-runs">${d.users.map(u =>
          `<li class="bk-run"><span class="bk-run-when">${esc(u.name)}</span><button type="button" class="btn-secondary btn-sm" data-tg-rm="${Number(u.id)}">Quitar</button></li>`).join("")}</ul>`
      : "";
    document.querySelectorAll("[data-tg-notify]").forEach(cb => { cb.checked = d.notify[cb.dataset.tgNotify] !== false; });
    showCode(d.linkExpiresAt ? null : false);
  }

  // El código solo se ve al generarlo (el servidor no lo vuelve a dar).
  function showCode(code, expiresAt) {
    const el = $("tg-code-show");
    clearTimeout(codeTimer);
    if (!code) { if (code === false) el.hidden = true; return; }
    el.hidden = false;
    el.textContent = `/vincular ${code}`;
    const left = new Date(expiresAt).getTime() - Date.now();
    codeTimer = setTimeout(() => { el.hidden = true; }, Math.max(1000, left));
  }

  async function load() {
    wire();
    try { state = await call("GET", ""); render(); }
    catch (err) { $("tg-status").innerHTML = `<p class="bk-state warn">⚠️ ${esc(err.message)}</p>`; }
  }

  function wire() {
    if (wired) return;
    wired = true;
    $("tg-token-save").addEventListener("click", async () => {
      const token = $("tg-token").value.trim();
      if (!token) return msg("tg-token-msg", "Pega la clave del bot.");
      msg("tg-token-msg", "Comprobando…", true);
      try { state = await call("POST", "/token", { token }); $("tg-token").value = ""; msg("tg-token-msg", "✅ Bot guardado.", true); render(); }
      catch (err) { msg("tg-token-msg", err.message); }
    });
    $("tg-token-del").addEventListener("click", async () => {
      if (!confirm("¿Quitar el bot? Se borra la clave y también el chat y las personas vinculadas.")) return;
      try { state = await call("DELETE", "/token"); msg("tg-token-msg", ""); render(); } catch (err) { msg("tg-token-msg", err.message); }
    });
    $("tg-code").addEventListener("click", async () => {
      try { const r = await call("POST", "/link-code"); showCode(r.code, r.expiresAt); msg("tg-test-msg", ""); }
      catch (err) { msg("tg-test-msg", err.message); }
    });
    $("tg-test").addEventListener("click", async () => {
      try { await call("POST", "/test"); msg("tg-test-msg", "✅ Mensaje enviado: míralo en Telegram.", true); }
      catch (err) { msg("tg-test-msg", err.message); }
    });
    $("tg-unlink").addEventListener("click", async () => {
      if (!confirm("¿Desvincular? Se olvida el chat y todas las personas autorizadas.")) return;
      try { state = await call("POST", "/unlink"); showCode(false); render(); } catch (err) { msg("tg-test-msg", err.message); }
    });
    $("tg-users").addEventListener("click", async e => {
      const b = e.target.closest("[data-tg-rm]");
      if (!b) return;
      try { state = await call("DELETE", "/users/" + b.dataset.tgRm); render(); } catch (err) { msg("tg-test-msg", err.message); }
    });
    document.querySelectorAll("[data-tg-notify]").forEach(cb => cb.addEventListener("change", async () => {
      try { state = await call("PUT", "/notify", { [cb.dataset.tgNotify]: cb.checked }); render(); }
      catch (err) { msg("tg-test-msg", err.message); cb.checked = !cb.checked; }
    }));
  }

  window.LiordarkTelegram = { load };
})();
