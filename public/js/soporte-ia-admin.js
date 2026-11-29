// Configuración › 🎧 Soporte IA  y  Soportes › 💬 Chats  (chats de liordark.com atendidos por IA).
// Servidor: routes/support-ai.routes.ts (/api/support-ai). Las claves nunca vuelven al navegador:
// solo sus últimos 4 caracteres. El cliente ve las respuestas de la persona en vivo (consulta cada ~3 s).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const usd = n => "US$ " + (Number(n) || 0).toFixed(Number(n) < 1 ? 4 : 2);
  const ago = ms => {
    if (!ms) return "";
    const m = Math.round((Date.now() - ms) / 60000);
    return m < 1 ? "recién" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
  };
  const fmtDT = sql => {
    if (!sql) return "";
    try { return new Date(String(sql).replace(" ", "T") + "Z").toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", hour: "numeric", minute: "2-digit" }); } catch { return sql; }
  };
  async function call(method, path, body, quiet) {
    const res = await fetch("/api/support-ai" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    // En consultas de fondo (contador) no se recarga la página: antes de iniciar sesión daría un bucle.
    if (res.status === 401) { if (!quiet) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }
  const msg = (text, id) => { const el = $(id || "sia-msg"); if (el) el.textContent = text || ""; };

  // ───────────── Configuración ─────────────
  function keyRow(k, i, n) {
    const chip = k.state === "ok" ? `<span class="mgp-chip ok">✅ Activa</span>`
      : k.state === "paused" ? `<span class="mgp-chip warn">⏸️ En pausa: ${esc(k.reason)}${k.failedAt ? " · " + ago(k.failedAt) : ""}</span>`
      : `<span class="mgp-chip off">Desactivada</span>`;
    return `<li data-id="${esc(k.id)}">
      <div class="mgp-key-main">
        <b>${i + 1}. ${esc(k.label)}</b>
        <small>${k.kind === "authToken" ? "Token" : "Clave"} ••••${esc(k.tail)}${k.baseUrl ? " · " + esc(k.baseUrl) : ""} · este mes ${usd(k.monthUsd)}${k.lastOkAt ? " · respondió " + ago(k.lastOkAt) : ""}</small>
        ${chip}
      </div>
      <div class="mgp-key-btns">
        <button type="button" class="btn-secondary btn-sm" data-act="up" ${i === 0 ? "disabled" : ""} title="Usar antes">↑</button>
        <button type="button" class="btn-secondary btn-sm" data-act="down" ${i === n - 1 ? "disabled" : ""} title="Usar después">↓</button>
        <button type="button" class="btn-secondary btn-sm" data-act="test">Probar</button>
        ${k.state === "paused" ? `<button type="button" class="btn-secondary btn-sm" data-act="reset">Quitar pausa</button>` : ""}
        <button type="button" class="btn-secondary btn-sm" data-act="toggle">${k.enabled ? "Desactivar" : "Activar"}</button>
        <button type="button" class="btn-secondary btn-sm" data-act="delete">Borrar</button>
      </div>
    </li>`;
  }
  function renderConfig(v) {
    const keys = v.credentials || [];
    const active = keys.filter(k => k.state === "ok").length;
    const av = v.available || {};
    $("sia-status").textContent = (!keys.length ? "Sin claves: agrega la primera abajo." : `${keys.length} clave${keys.length > 1 ? "s" : ""} · ${active} lista${active === 1 ? "" : "s"}`) +
      (av.ok ? " · IA respondiendo" : ` · IA no disponible (${av.why})`);
    $("sia-keys").innerHTML = keys.map((k, i) => keyRow(k, i, keys.length)).join("");
    $("sia-enabled").checked = !!v.enabled;
    $("sia-model").innerHTML = (v.models || []).map(m => `<option value="${esc(m.id)}"${m.id === v.model ? " selected" : ""}>${esc(m.label)}</option>`).join("");
    $("sia-cap").value = v.dailyCap;
    if (document.activeElement !== $("sia-extra")) $("sia-extra").value = v.extra || "";
    if ($("sia-knowledge") && document.activeElement !== $("sia-knowledge")) $("sia-knowledge").value = v.knowledge || "";
    const u = v.usage || { today: {}, month: {}, tokens: {} };
    const c = v.counts || {};
    $("sia-usage").innerHTML =
      `<div class="mgp-stats"><div><b>${usd(u.today.usd)}</b><span>Hoy · ${u.today.calls || 0} respuestas · ${u.today.chats || 0} chats</span></div>` +
      `<div><b>${usd(u.month.usd)}</b><span>Este mes · ${u.month.calls || 0} respuestas · ${u.month.chats || 0} chats</span></div>` +
      `<div><b>${Number(u.tokens.input || 0).toLocaleString("es-PE")} / ${Number(u.tokens.output || 0).toLocaleString("es-PE")}</b><span>Tokens del mes (entrada / salida)</span></div>` +
      `<div><b>${c.waiting || 0}</b><span>Chats esperando persona · ${c.active || 0} activos</span></div></div>`;
  }
  async function loadConfig() {
    try { renderConfig(await call("GET", "/config")); } catch (err) { $("sia-status").textContent = "⚠️ " + err.message; }
  }
  function showTest(r) {
    if (r.view) renderConfig(r.view);
    msg(r.ok ? `✅ Funciona: «${r.label}» respondió con ${r.model} en ${(r.ms / 1000).toFixed(1)} s.` : "⚠️ " + r.message);
  }
  function initConfig() {
    if (!$("sia-add")) return;
    $("sia-form").addEventListener("submit", async e => {
      e.preventDefault(); msg("Guardando…", "sia-msg2");
      try {
        renderConfig(await call("POST", "/config", { enabled: $("sia-enabled").checked, model: $("sia-model").value, dailyCap: $("sia-cap").value, extra: $("sia-extra").value, knowledge: $("sia-knowledge") ? $("sia-knowledge").value : undefined }));
        msg("✅ Guardado.", "sia-msg2");
      } catch (err) { msg("⚠️ " + err.message, "sia-msg2"); }
    });
    $("sia-add").addEventListener("submit", async e => {
      e.preventDefault();
      const body = { label: $("sia-label").value, baseUrl: $("sia-base").value };
      if ($("sia-key").value.trim()) body.apiKey = $("sia-key").value.trim();
      else if ($("sia-token").value.trim()) body.authToken = $("sia-token").value.trim();
      else { msg("⚠️ Pega la clave de la API (o el token)."); return; }
      msg("Guardando…");
      try {
        renderConfig(await call("POST", "/keys", body));
        ["sia-label", "sia-key", "sia-token", "sia-base"].forEach(id => { $(id).value = ""; });
        msg("✅ Clave agregada. Tócale «Probar» para confirmar que tiene saldo.");
      } catch (err) { msg("⚠️ " + err.message); }
    });
    $("sia-test").addEventListener("click", async () => { msg("Probando…"); try { showTest(await call("POST", "/test")); } catch (err) { msg("⚠️ " + err.message); } });
    $("sia-keys").addEventListener("click", async e => {
      const btn = e.target.closest("[data-act]"); if (!btn) return;
      const id = btn.closest("li").dataset.id, act = btn.dataset.act;
      try {
        if (act === "test") { msg("Probando…"); showTest(await call("POST", `/keys/${id}/test`)); return; }
        if (act === "delete") { if (!confirm("¿Borrar esta clave de la lista?")) return; renderConfig(await call("DELETE", `/keys/${id}`)); msg("Clave borrada."); return; }
        const body = act === "up" || act === "down" ? { move: act } : act === "reset" ? { reset: true } : { enabled: btn.textContent.trim() === "Activar" };
        renderConfig(await call("PATCH", `/keys/${id}`, body)); msg("");
      } catch (err) { msg("⚠️ " + err.message); }
    });
  }

  // ───────────── Soportes › 💬 Chats ─────────────
  let tab = "reports", filter = "active", openId = null, lastMsgId = 0, listTimer = null, detailTimer = null, detailBusy = false;
  const STATUS = {
    waiting: ["🙋 Esperando persona", "soporte-badge-new"], human: ["👤 Con una persona", "soporte-badge-review"],
    active: ["🤖 Con la IA", "soporte-badge-review"], closed: ["Cerrado", "soporte-badge-done"],
  };
  const TOPICS = { general: "General", nosub: "Sin suscripción", login: "Entrar a streaming", tienda: "Entrar a la tienda", codigos: "Códigos", pago: "Pago", monto: "Monto distinto" };

  function setWaiting(n) {
    window.LiordarkChatsWaiting = n;
    const b = $("chats-badge"); if (b) { b.textContent = String(n); b.hidden = !n; }
    const c = $("chats-waiting-count"); if (c) c.textContent = n ? `(${n})` : "";
    if (window.LiordarkSoportes && window.LiordarkSoportes.refreshBadge) window.LiordarkSoportes.refreshBadge();
  }

  function rowHtml(c) {
    const [label, cls] = STATUS[c.status] || STATUS.active;
    const who = c.loggedIn && c.phone ? `📱 ${esc(c.phone)}` : "👤 Sin sesión";
    return `<button type="button" class="sca-row${c.unread ? " unread" : ""}${c.id === openId ? " on" : ""}" data-chat="${c.id}">
      <div class="sca-row-top"><b>#${c.id} · ${esc(TOPICS[c.topic] || "General")}</b><span class="soporte-badge ${cls}">${label}</span></div>
      <div class="sca-row-sub">${who} · ${esc(fmtDT(c.createdAt))} · ${c.msgCount} msj</div>
      ${c.status === "closed" ? `<div class="sca-row-sub">Motivo: ${esc(c.closeReason || "—")}${c.abuse ? " · ⛔ abuso" : ""}</div>` : c.handoffReason ? `<div class="sca-row-sub">Pide persona: ${esc(c.handoffReason)}</div>` : ""}
      <div class="sca-row-last">${c.last ? esc((c.lastRole === "customer" ? "Cliente: " : c.lastRole === "admin" ? "Tú: " : "IA: ") + c.last) : ""}</div>
    </button>`;
  }
  async function loadList() {
    try {
      const d = await call("GET", "/chats?filter=" + filter);
      setWaiting(d.counts.waiting);
      const box = $("chats-list");
      box.innerHTML = d.chats.length ? d.chats.map(rowHtml).join("") : `<p class="feed-empty">${filter === "waiting" ? "Nadie espera una persona 🎉" : "No hay chats aquí todavía."}</p>`;
    } catch (err) { $("chats-list").innerHTML = `<p class="feed-empty">${esc(err.message)}</p>`; }
  }
  async function refreshCounts() {
    try { const d = await call("GET", "/chats?filter=waiting", undefined, true); setWaiting(d.counts.waiting); } catch { /* sin red */ }
  }

  function msgHtml(m) {
    const imgs = (m.images || []).map(i => i.url ? `<a href="${esc(i.url)}" target="_blank" rel="noopener"><img src="${esc(i.url)}" alt="Captura del cliente" loading="lazy"></a>` : `<em>(imagen eliminada tras 30 días)</em>`).join("");
    const t = fmtDT(m.at);
    if (m.role === "action") return `<div class="sca-m action">🛠 ${esc(m.text)} <small>${esc(t)}</small></div>`;
    if (m.role === "system") return `<div class="sca-m sys">${esc(m.text)} <small>${esc(t)}</small></div>`;
    const who = m.role === "customer" ? "Cliente" : m.role === "admin" ? "Equipo" : "🤖 IA" + (m.model ? ` (${esc(m.model)})` : "");
    return `<div class="sca-m ${m.role}"><span class="sca-who">${who} · ${esc(t)}</span>${imgs}${m.text ? `<p>${esc(m.text).replace(/\n/g, "<br>")}</p>` : ""}</div>`;
  }
  function renderDetail(d, keepScroll) {
    const box = $("chat-msgs");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.innerHTML = d.messages.map(msgHtml).join("");
    lastMsgId = d.messages.length ? d.messages[d.messages.length - 1].id : 0;
    if (!keepScroll || atBottom) box.scrollTop = box.scrollHeight;
    const [label] = STATUS[d.status] || STATUS.active;
    $("chat-info").innerHTML = `<b>#${d.id} · ${esc(TOPICS[d.topic] || "General")}</b> · ${label}<br><small>${d.loggedIn && d.phone ? "📱 " + esc(d.phone) : "👤 Sin sesión"} · ${d.msgCount} mensajes · ${d.imageCount} imágenes · ${usd(d.costUsd)}${d.status === "closed" ? " · Motivo: " + esc(d.closeReason || "—") : d.handoffReason ? " · Pide persona: " + esc(d.handoffReason) : ""}</small>`;
    const closed = d.status === "closed";
    chatData = d;
    setToolsState(d);
    $("chat-reply").hidden = closed;
    $("chat-close").hidden = closed;
    $("chat-note").textContent = closed ? "Chat cerrado: no se puede responder." : d.status === "active" ? "La IA está atendiendo. Si escribes, la IA deja de responder y sigues tú." : "";
  }
  async function openChat(id) {
    openId = id;
    accountsOpen = false; $("chat-accounts").hidden = true; $("chat-quick-edit").hidden = true;
    $("chat-detail").hidden = false;
    document.querySelector(".sca-grid").classList.add("detail-open");
    $("chat-msgs").innerHTML = `<p class="feed-empty">Cargando…</p>`;
    try { renderDetail(await call("GET", "/chats/" + id)); } catch (err) { $("chat-msgs").innerHTML = `<p class="feed-empty">${esc(err.message)}</p>`; }
    document.querySelectorAll(".sca-row").forEach(r => r.classList.toggle("on", Number(r.dataset.chat) === id));
    clearInterval(detailTimer);
    detailTimer = setInterval(pollDetail, 3000);
    $("chat-text").focus();
  }
  async function pollDetail() {
    if (!openId || detailBusy || tab !== "chats") return;
    detailBusy = true;
    try {
      const d = await call("GET", "/chats/" + openId);
      const last = d.messages.length ? d.messages[d.messages.length - 1].id : 0;
      if (last !== lastMsgId || !$("chat-info").innerHTML.includes(STATUS[d.status][0])) renderDetail(d, true);
    } catch { /* reintenta */ } finally { detailBusy = false; }
  }
  function closeDetail() {
    openId = null; clearInterval(detailTimer);
    $("chat-detail").hidden = true;
    document.querySelector(".sca-grid").classList.remove("detail-open");
    loadList();
  }
  async function sendReply(e) {
    e.preventDefault();
    const t = $("chat-text"), text = t.value.trim();
    if (!text || !openId) return;
    $("chat-send").disabled = true;
    try { renderDetail(await call("POST", `/chats/${openId}/reply`, { text })); t.value = ""; loadList(); }
    catch (err) { $("chat-note").textContent = "⚠️ " + err.message; }
    $("chat-send").disabled = false;
  }
  async function closeCurrent() {
    if (!openId || !confirm("¿Cerrar este chat? El cliente ya no podrá escribir en él.")) return;
    try { renderDetail(await call("POST", `/chats/${openId}/close`, {})); loadList(); } catch (err) { $("chat-note").textContent = "⚠️ " + err.message; }
  }

  function setTab(t) {
    tab = t;
    document.querySelectorAll("[data-soportes-tab]").forEach(b => {
      const on = b.dataset.soportesTab === t;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    ["reports", "chats", "unlocks"].forEach(name => { const el = $("soportes-" + name); if (el) el.hidden = t !== name; });
    clearInterval(listTimer);
    if (t === "chats") { loadList(); listTimer = setInterval(() => { if (!document.hidden) loadList(); }, 10000); }
    else { clearInterval(detailTimer); }
    if (window.LiordarkSoportes && window.LiordarkSoportes.onTab) window.LiordarkSoportes.onTab(t);
  }

  // ───────────── Respuestas rápidas y herramientas del chat ─────────────
  let chatData = null, accountsOpen = false, quick = {};
  const NO_LOGIN = "El cliente no inició sesión en este chat: no se pueden ver sus cuentas.";

  function setToolsState(d) {
    const can = !!d.canTools && d.status !== "closed";
    document.querySelectorAll('#chat-quick [data-q="code"], #chat-quick [data-q="account"]').forEach(b => {
      b.disabled = !can;
      b.title = !d.canTools ? NO_LOGIN : d.status === "closed" ? "Chat cerrado" : "";
    });
    const bye = document.querySelector('#chat-quick [data-q="bye"]');
    if (bye) bye.disabled = d.status === "closed";
    const welcome = document.querySelector('#chat-quick [data-q="welcome"]');
    if (welcome) welcome.disabled = d.status === "closed";
    if (!can && accountsOpen) { accountsOpen = false; $("chat-accounts").hidden = true; }
  }

  async function loadQuick() {
    try { const r = await call("GET", "/quick-replies", undefined, true); quick = {}; (r.replies || []).forEach(x => { quick[x.id] = x.text; }); } catch { /* sin red */ }
  }

  async function toggleAccounts(force) {
    const box = $("chat-accounts");
    if (!openId || !chatData || !chatData.canTools) { $("chat-note").textContent = NO_LOGIN; return; }
    accountsOpen = force === undefined ? !accountsOpen : force;
    box.hidden = !accountsOpen;
    if (!accountsOpen) return;
    box.innerHTML = `<p class="feed-empty">Cargando cuentas…</p>`;
    const id = openId;
    try {
      const d = await call("GET", `/chats/${id}/accounts`);
      if (id !== openId) return;
      const act = d.active.map(a => `<div class="sp-acc-row" data-codes="${a.codesAccountId || ""}">
          <div class="sp-acc-main"><b>${esc(a.platformTag || a.platform)}</b><span>${esc(a.email)}</span><small>${a.profileName ? esc(a.profileName) + " · " : ""}Vence ${esc(fmtDay(a.expiresAt))}</small></div>
          ${a.codesAccountId ? `<button type="button" class="sp-btn-ink sp-btn-sm" data-sendcode="${a.codesAccountId}">🔑 Enviar código al chat</button>` : `<span class="sp-pill is-review">Sin códigos</span>`}
        </div>`).join("");
      const exp = d.expired.map(a => `<div class="sp-acc-row is-old"><div class="sp-acc-main"><b>${esc(a.platform)}</b><span>${esc(a.email)}</span><small>${a.profileName ? esc(a.profileName) + " · " : ""}Venció ${esc(fmtDay(a.expiresAt))}</small></div></div>`).join("");
      box.innerHTML = `<div class="sp-acc-head"><b>Cuentas del cliente</b><button type="button" class="sp-link" data-acc-close>Cerrar ✕</button></div>
        ${act || `<p class="sp-acc-none">No tiene cuentas vigentes.</p>`}
        ${exp ? `<details class="sp-acc-old"><summary>Vencidas (${d.expired.length})</summary>${exp}</details>` : ""}
        <p class="sp-acc-msg" id="chat-acc-msg"></p>`;
    } catch (err) { box.innerHTML = `<p class="feed-empty">${esc(err.message)}</p>`; }
  }
  function fmtDay(iso) { if (!iso) return "—"; const [y, m, d] = String(iso).slice(0, 10).split("-"); return d && m && y ? `${d}/${m}/${y}` : iso; }

  async function sendCode(accountId, btn) {
    if (!openId) return;
    const msgEl = $("chat-acc-msg");
    btn.disabled = true;
    try {
      const d = await call("POST", `/chats/${openId}/send-code`, { accountId });
      renderDetail(d);
      if (quick.code && !$("chat-text").value.trim()) $("chat-text").value = quick.code;
      if (msgEl) msgEl.textContent = `✅ Código enviado al chat. Le quedan ${d.remaining} consulta${d.remaining === 1 ? "" : "s"} hoy en esa cuenta.`;
      loadList();
    } catch (err) { if (msgEl) msgEl.textContent = "⚠️ " + err.message; }
    btn.disabled = false;
  }

  async function quickAction(kind) {
    if (!openId || !chatData) return;
    const ta = $("chat-text");
    if (kind === "welcome") {
      if (!quick.welcome) await loadQuick();
      ta.value = (ta.value.trim() ? ta.value.trim() + "\n" : "") + (quick.welcome || "");
      ta.focus();
    } else if (kind === "account") {
      await toggleAccounts();
    } else if (kind === "code") {
      await toggleAccounts(true);
    } else if (kind === "bye") {
      if (!quick.bye) await loadQuick();
      if (!confirm("¿Enviar la despedida y cerrar este chat?")) return;
      try {
        const text = ta.value.trim() || quick.bye;
        await call("POST", `/chats/${openId}/reply`, { text });
        ta.value = "";
        renderDetail(await call("POST", `/chats/${openId}/close`, {}));
        loadList();
      } catch (err) { $("chat-note").textContent = "⚠️ " + err.message; }
    } else if (kind === "edit") {
      const f = $("chat-quick-edit");
      f.hidden = !f.hidden;
      if (!f.hidden) { await loadQuick(); f.querySelectorAll("[data-qe]").forEach(t => { t.value = quick[t.dataset.qe] || ""; }); }
    }
  }

  function initChats() {
    if (!$("soportes-chats")) return;
    document.querySelectorAll("[data-soportes-tab]").forEach(b => b.addEventListener("click", () => setTab(b.dataset.soportesTab)));
    document.querySelectorAll("[data-chats-filter]").forEach(b => b.addEventListener("click", () => {
      filter = b.dataset.chatsFilter;
      document.querySelectorAll("[data-chats-filter]").forEach(x => x.classList.toggle("active", x === b));
      closeDetail();
    }));
    $("chats-list").addEventListener("click", e => { const r = e.target.closest("[data-chat]"); if (r) openChat(Number(r.dataset.chat)); });
    $("chat-back").addEventListener("click", closeDetail);
    $("chat-reply").addEventListener("submit", sendReply);
    $("chat-text").addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) sendReply(e); });
    $("chat-close").addEventListener("click", closeCurrent);
    $("chat-quick").addEventListener("click", e => { const b = e.target.closest("[data-q]"); if (b && !b.disabled) quickAction(b.dataset.q); });
    $("chat-accounts").addEventListener("click", e => {
      if (e.target.closest("[data-acc-close]")) { toggleAccounts(false); return; }
      const b = e.target.closest("[data-sendcode]"); if (b) sendCode(Number(b.dataset.sendcode), b);
    });
    $("chat-quick-edit").addEventListener("submit", async e => {
      e.preventDefault();
      const replies = Array.from($("chat-quick-edit").querySelectorAll("[data-qe]")).map(t => ({ id: t.dataset.qe, text: t.value }));
      try {
        const r = await call("POST", "/quick-replies", { replies });
        quick = {}; r.replies.forEach(x => { quick[x.id] = x.text; });
        $("chat-quick-edit").hidden = true; $("chat-note").textContent = "✅ Textos guardados.";
      } catch (err) { $("chat-note").textContent = "⚠️ " + err.message; }
    });
    $("chat-quick-reset").addEventListener("click", async () => {
      try {
        const r = await call("POST", "/quick-replies", { reset: true });
        quick = {}; r.replies.forEach(x => { quick[x.id] = x.text; });
        $("chat-quick-edit").querySelectorAll("[data-qe]").forEach(t => { t.value = quick[t.dataset.qe] || ""; });
      } catch (err) { $("chat-note").textContent = "⚠️ " + err.message; }
    });
  }
  // Se llama desde boot() del panel, solo con la sesión iniciada.
  let started = false;
  function start() {
    if (started || !$("soportes-chats")) return;
    started = true;
    loadQuick();
    refreshCounts();
    setInterval(() => { if (!document.hidden) refreshCounts(); }, 60000);
  }

  // Aviso en vivo del servidor (support_chat): esperando persona / mensaje nuevo / cerrado.
  function onLive(evt) {
    refreshCounts();
    if (tab === "chats" && !$("soportes-chats").hidden) {
      loadList();
      if (openId && evt.id === openId) pollDetail();
    }
  }
  function onShow() { refreshCounts(); }

  window.LiordarkSoporteIA = { loadConfig, onLive, onShow, setTab, start };
  document.addEventListener("DOMContentLoaded", () => { initConfig(); initChats(); });
})();
