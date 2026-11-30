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
  let pollTick = 0, tab = "reports", filter = "active", openId = null, lastMsgId = 0, listTimer = null, detailTimer = null, detailBusy = false;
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

  // Quién escribe: mayorista (si el chat es de uno), celular o «sin sesión».
  function whoOf(c) {
    const wn = c.kind === "wholesaler" ? (c.wholesalerName || c.wholesaler || "") : (c.wholesaler || "");
    return wn || c.kind === "wholesaler" ? `🏪 Mayorista ${esc(wn)}` : c.loggedIn && c.phone ? `📱 ${esc(c.phone)}` : "👤 Sin sesión";
  }

  function rowHtml(c) {
    const [label, cls] = STATUS[c.status] || STATUS.active;
    const who = whoOf(c);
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
    const imgs = (m.images || []).map(i => i.url
      ? `<img class="sca-img" src="${esc(i.url)}" data-full="${esc(i.url)}" alt="${m.role === "customer" ? "Captura del cliente" : "Imagen enviada"}" loading="lazy" tabindex="0" role="button" title="Ver en grande">`
      : `<em>(imagen eliminada tras 30 días)</em>`).join("");
    const t = fmtDT(m.at);
    if (m.role === "action") return `<div class="sca-m action">🛠 ${esc(m.text)} <small>${esc(t)}</small></div>`;
    if (m.role === "system") return `<div class="sca-m sys">${esc(m.text)} <small>${esc(t)}</small></div>`;
    const who = m.role === "customer" ? "Cliente" : m.role === "admin" ? "Equipo" : "🤖 IA" + (m.model ? ` (${esc(m.model)})` : "");
    const pol = m.polished ? `<details class="sca-orig"><summary>✨ corregido · ver original</summary><p>${esc(m.original).replace(/\n/g, "<br>")}</p></details>` : "";
    return `<div class="sca-m ${m.role}"><span class="sca-who">${who} · ${esc(t)}</span>${imgs}${m.text ? `<p>${esc(m.text).replace(/\n/g, "<br>")}</p>` : ""}${pol}</div>`;
  }
  function renderDetail(d, keepScroll) {
    const box = $("chat-msgs");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.innerHTML = d.messages.map(msgHtml).join("");
    lastMsgId = d.messages.length ? d.messages[d.messages.length - 1].id : 0;
    if (!keepScroll || atBottom) box.scrollTop = box.scrollHeight;
    const [label] = STATUS[d.status] || STATUS.active;
    $("chat-info").innerHTML = `<b>#${d.id} · ${esc(TOPICS[d.topic] || "General")}</b> · ${label}<br><small>${whoOf(d)} · ${d.msgCount} mensajes · ${d.imageCount} imágenes · ${usd(d.costUsd)}${d.status === "closed" ? " · Motivo: " + esc(d.closeReason || "—") : d.handoffReason ? " · Pide persona: " + esc(d.handoffReason) : ""}</small>`;
    const closed = d.status === "closed";
    chatData = d;
    setToolsState(d);
    $("chat-reply").hidden = closed;
    $("chat-close").hidden = closed;
    $("chat-note").textContent = closed ? "Chat cerrado: no se puede responder." : d.status === "active" ? "La IA está atendiendo. Si escribes, la IA deja de responder y sigues tú." : "";
  }
  async function openChat(id) {
    openId = id;
    accountsOpen = false; $("chat-accounts").hidden = true; $("chat-quick-edit").hidden = true; pickKind = ""; $("chat-pick").hidden = true;
    clearPending(); $("chat-text").value = ""; hideSlash();
    $("chat-tickets").hidden = true; $("chat-tickets").innerHTML = ""; ticketList = [];
    $("chat-detail").hidden = false;
    document.querySelector(".sca-grid").classList.add("detail-open");
    $("chat-msgs").innerHTML = `<p class="feed-empty">Cargando…</p>`;
    try { renderDetail(await call("GET", "/chats/" + id)); } catch (err) { $("chat-msgs").innerHTML = `<p class="feed-empty">${esc(err.message)}</p>`; }
    document.querySelectorAll(".sca-row").forEach(r => r.classList.toggle("on", Number(r.dataset.chat) === id));
    loadTickets();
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
      if (++pollTick % 5 === 0) loadTickets();
    } catch { /* reintenta */ } finally { detailBusy = false; }
  }
  function closeDetail() {
    openId = null; clearInterval(detailTimer);
    $("chat-detail").hidden = true;
    document.querySelector(".sca-grid").classList.remove("detail-open");
    loadList();
  }
  let sending = false;
  async function sendReply(e) {
    if (e) e.preventDefault();
    const t = $("chat-text"), text = t.value.trim();
    if ((!text && !pending.length) || !openId || sending) return;
    sending = true; $("chat-send").disabled = true;
    const id = openId, polish = $("chat-polish").checked;
    try {
      const ids = [];
      for (let i = 0; i < pending.length; i++) {
        $("chat-note").textContent = `Subiendo imagen ${i + 1} de ${pending.length}…`;
        ids.push((await uploadImage(id, pending[i].blob)).id);
      }
      $("chat-note").textContent = polish && text ? "✨ Corrigiendo con IA…" : "Enviando…";
      const d = await call("POST", `/chats/${id}/reply`, { text, images: ids, polish });
      if (id !== openId) return;
      t.value = ""; clearPending(); hideSlash();
      renderDetail(d);
      if (d.polished) $("chat-note").textContent = "✨ Corregido con IA (pasa el cursor o toca «ver original» en tu mensaje).";
      loadList();
    } catch (err) { $("chat-note").textContent = "⚠️ " + err.message; }
    sending = false; $("chat-send").disabled = false;
    t.focus();
  }
  async function uploadImage(chatId, blob) {
    const fd = new FormData();
    fd.append("image", blob, "imagen");
    const res = await fetch(`/api/support-ai/chats/${chatId}/upload`, { method: "POST", credentials: "include", body: fd });
    if (res.status === 401) { location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo subir la imagen.");
    return data;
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
  const NO_WHOLESALER = "Este chat es de un mayorista: ese comando no aplica (puedes responder, enviar imágenes y cerrar).";
  const isWholesaler = d => !!d && (d.kind === "wholesaler" || !!d.wholesaler);

  function setToolsState(d) {
    const can = !!d.canTools && !isWholesaler(d) && d.status !== "closed";
    document.querySelectorAll('#chat-quick [data-q="code"], #chat-quick [data-q="account"], #chat-quick [data-q="renew"]').forEach(b => {
      b.disabled = !can;
      b.title = isWholesaler(d) ? NO_WHOLESALER : !d.canTools ? NO_LOGIN : d.status === "closed" ? "Chat cerrado" : "";
    });
    const buy = document.querySelector('#chat-quick [data-q="buy"]');
    if (buy) { buy.disabled = d.status === "closed" || isWholesaler(d); buy.title = isWholesaler(d) ? NO_WHOLESALER : ""; }
    if (d.status === "closed") { pickKind = ""; $("chat-pick").hidden = true; }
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
    } else if (kind === "renew" || kind === "buy") {
      await togglePick(kind);
    } else if (kind === "bye") {
      if (!quick.bye) await loadQuick();
      if (!confirm("¿Enviar la despedida y cerrar este chat?")) return;
      try {
        const text = ta.value.trim() || quick.bye;
        await call("POST", `/chats/${openId}/reply`, { text, polish: false });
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


  // ───────────── Imágenes: adjuntar, pegar, arrastrar, visor ─────────────
  const MAX_IMG = 6, MAX_BYTES = 700 * 1024 - 2048, MAX_SIDE = 1600;
  const OK_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  let pending = [];   // { blob, url, name }
  const NOT_IMG = "Solo se aceptan imágenes JPG, PNG, WebP o GIF.";

  function loadBitmap(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(NOT_IMG)); };
      img.src = url;
    });
  }
  const toBlob = (canvas, type, q) => new Promise(r => canvas.toBlob(r, type, q));

  // Reduce a ~1600 px y a menos de 700 KB (nginx deja pasar ~1 MB por petición).
  async function prepareImage(file) {
    if (!OK_TYPES.includes(file.type)) throw new Error(NOT_IMG);
    if (file.type === "image/gif") {
      if (file.size > MAX_BYTES) throw new Error("El GIF pesa más de 700 KB: usa una imagen más pequeña.");
      return file;
    }
    const img = await loadBitmap(file);
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) throw new Error(NOT_IMG);
    if (file.size <= MAX_BYTES && Math.max(w, h) <= MAX_SIDE) return file;
    let scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    for (let round = 0; round < 6; round++) {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      for (const q of [0.86, 0.72, 0.58]) {
        const b = await toBlob(c, "image/jpeg", q);
        if (b && b.size <= MAX_BYTES) return b;
      }
      scale *= 0.75;
    }
    throw new Error("No se pudo reducir esa imagen. Prueba con otra.");
  }

  function renderPreviews() {
    const box = $("chat-previews");
    box.hidden = !pending.length;
    box.innerHTML = pending.map((p, i) => `<span class="sca-prev"><img src="${esc(p.url)}" alt="Vista previa"><button type="button" data-rm="${i}" aria-label="Quitar imagen" title="Quitar">✕</button></span>`).join("");
  }
  function clearPending() {
    pending.forEach(p => URL.revokeObjectURL(p.url));
    pending = []; renderPreviews();
  }
  async function addFiles(files) {
    if (!openId || !chatData || chatData.status === "closed") return;
    const list = Array.from(files || []);
    if (!list.length) return;
    const bad = list.filter(f => !OK_TYPES.includes(f.type));
    const good = list.filter(f => OK_TYPES.includes(f.type));
    let note = bad.length ? `⚠️ ${bad.length === 1 ? "Ese archivo no es una imagen" : "Algunos archivos no son imágenes"}. ${NOT_IMG}` : "";
    for (const f of good) {
      if (pending.length >= MAX_IMG) { note = `⚠️ Máximo ${MAX_IMG} imágenes por mensaje.`; break; }
      try {
        $("chat-note").textContent = "Preparando imagen…";
        const blob = await prepareImage(f);
        pending.push({ blob, url: URL.createObjectURL(blob) });
        renderPreviews();
      } catch (err) { note = "⚠️ " + err.message; }
    }
    $("chat-note").textContent = note;
  }
  function imageFilesOf(dt) {
    if (!dt) return [];
    const out = [];
    if (dt.files && dt.files.length) for (const f of dt.files) out.push(f);
    else if (dt.items) for (const it of dt.items) { if (it.kind === "file") { const f = it.getAsFile(); if (f) out.push(f); } }
    return out;
  }

  // Visor dentro de la página
  let viewerList = [], viewerAt = 0;
  function showViewer() {
    const src = viewerList[viewerAt];
    $("sca-v-img").src = src;
    $("sca-v-count").textContent = viewerList.length > 1 ? `${viewerAt + 1} / ${viewerList.length}` : "";
    $("sca-v-prev").hidden = $("sca-v-next").hidden = viewerList.length < 2;
  }
  function openViewer(src) {
    viewerList = Array.from($("chat-msgs").querySelectorAll("img[data-full]")).map(i => i.dataset.full);
    viewerAt = Math.max(0, viewerList.indexOf(src));
    $("sca-viewer").hidden = false; showViewer(); $("sca-v-close").focus();
  }
  function closeViewer() { $("sca-viewer").hidden = true; $("sca-v-img").removeAttribute("src"); }
  function stepViewer(d) { if (viewerList.length > 1) { viewerAt = (viewerAt + d + viewerList.length) % viewerList.length; showViewer(); } }

  // ───────────── Comandos «/» ─────────────
  const COMMANDS = [
    { cmd: "codigo", q: "code", label: "🔑 Códigos de las cuentas del cliente" },
    { cmd: "cuenta", q: "account", label: "📋 Ver las cuentas del cliente" },
    { cmd: "bienvenida", q: "welcome", label: "👋 Texto de bienvenida" },
    { cmd: "despedida", q: "bye", label: "🙏 Despedida y cerrar el chat" },
    { cmd: "renovar", q: "renew", label: "🔄 Cuadro «Renovar» para el cliente" },
    { cmd: "comprar", q: "buy", label: "🛒 Cuadro «Comprar» de un servicio" },
  ];
  let slashItems = [], slashAt = 0;
  const strip = x => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  function slashQuery() { const m = /^\/([a-záéíóúñ]*)$/i.exec($("chat-text").value); return m ? strip(m[1]) : null; }
  function hideSlash() { $("chat-slash").hidden = true; slashItems = []; }
  function updateSlash() {
    const q = slashQuery();
    if (q === null) { hideSlash(); return; }
    slashItems = COMMANDS.filter(c => c.cmd.startsWith(q));
    if (!slashItems.length) { hideSlash(); return; }
    slashAt = Math.min(slashAt, slashItems.length - 1);
    const box = $("chat-slash");
    box.hidden = false;
    box.innerHTML = slashItems.map((c, i) => `<button type="button" role="option" class="sca-slash-item${i === slashAt ? " on" : ""}" data-cmd="${c.cmd}"><b>/${c.cmd}</b><span>${esc(c.label)}</span></button>`).join("");
  }
  function runCommand(cmd) {
    const c = COMMANDS.find(x => x.cmd === cmd); if (!c) return;
    $("chat-text").value = ""; hideSlash();
    const btn = document.querySelector(`#chat-quick [data-q="${c.q}"]`);
    if (btn && btn.disabled) { $("chat-note").textContent = btn.title || "No disponible en este chat."; return; }
    quickAction(c.q);
  }

  // ───────────── Cuadros «Comprar» / «Renovar» ─────────────
  let pickKind = "";
  async function togglePick(kind) {
    const box = $("chat-pick");
    if (pickKind === kind) { pickKind = ""; box.hidden = true; return; }
    pickKind = kind; box.hidden = false;
    box.innerHTML = `<p class="feed-empty">Cargando…</p>`;
    const id = openId;
    try {
      let rows = "";
      if (kind === "buy") {
        const d = await call("GET", "/catalog");
        rows = d.products.map(p => `<div class="sp-acc-row"><div class="sp-acc-main"><b>${esc(p.title)}</b><small>S/ ${esc(p.price)}</small></div><button type="button" class="sp-btn-ink sp-btn-sm" data-card="buy" data-platform="${esc(p.platform)}">🛒 Enviar cuadro</button></div>`).join("");
      } else {
        if (!chatData || !chatData.canTools) { box.hidden = true; pickKind = ""; $("chat-note").textContent = NO_LOGIN; return; }
        const d = await call("GET", `/chats/${id}/accounts`);
        rows = d.active.map(a => `<div class="sp-acc-row"><div class="sp-acc-main"><b>${esc(a.platformTag || a.platform)}</b><span>${esc(a.email)}</span><small>Vence ${esc(fmtDay(a.expiresAt))}</small></div><button type="button" class="sp-btn-ink sp-btn-sm" data-card="renew" data-platform="${esc(a.platform)}" data-email="${esc(a.email)}">🔄 Enviar cuadro</button></div>`).join("");
      }
      if (id !== openId || pickKind !== kind) return;
      box.innerHTML = `<div class="sp-acc-head"><b>${kind === "buy" ? "Elige el servicio que verá el cliente para comprar" : "Elige la cuenta que verá el cliente para renovar"}</b><button type="button" class="sp-link" data-pick-close>Cerrar ✕</button></div>
        ${rows || `<p class="sp-acc-none">No hay nada que mostrar.</p>`}<p class="sp-acc-msg" id="chat-pick-msg"></p>`;
    } catch (err) { box.innerHTML = `<p class="feed-empty">${esc(err.message)}</p>`; }
  }
  async function sendCard(btn) {
    if (!openId) return;
    btn.disabled = true;
    const msgEl = $("chat-pick-msg");
    try {
      const d = await call("POST", `/chats/${openId}/card`, { card: btn.dataset.card, platform: btn.dataset.platform, email: btn.dataset.email });
      renderDetail(d, true);
      if (msgEl) msgEl.textContent = "✅ Cuadro enviado al chat del cliente.";
      loadList();
    } catch (err) { if (msgEl) msgEl.textContent = "⚠️ " + err.message; }
    btn.disabled = false;
  }

  // ───────────── Reportes abiertos del cliente, dentro del chat ─────────────
  let ticketList = [];
  const apiSupport = async (method, path, body) => {
    const res = await fetch("/api/support" + path, { method, credentials: "include", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 401) { location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  };
  const TK_CONFIRM = {
    solved: "¿Avisarle que su problema ya está solucionado y cerrar el reporte?",
    "reset-codes": "¿Restablecer las consultas de códigos de hoy de esta cuenta? Podrá volver a pedir su código.",
  };
  function ticketHtml(t) {
    const codes = t.kind === "codes";
    const pill = t.status === "pending" ? `<span class="sp-pill is-new">Nuevo</span>` : `<span class="sp-pill is-review">En revisión</span>`;
    const replies = (t.replies || []).slice(-2).map(r => `<div class="sca-tk-r">Tú: ${esc(r.text)}</div>`).join("");
    return `<article class="sca-tk" data-tk="${t.id}">
      <div class="sca-tk-top"><b>${codes ? "🔑" : "📺"} ${esc(t.platformTag)}</b>${pill}<span class="sca-tk-prob">${esc(t.problem || "Sin suscripción")}</span></div>
      <small class="sca-tk-mail">${esc(t.accountEmail)}</small>
      ${replies}
      <div class="sca-tk-actions">
        ${t.status === "pending" ? `<button type="button" class="btn-secondary btn-sm" data-tk-act="review">🔎 En revisión</button>` : ""}
        ${codes ? `<button type="button" class="btn-secondary btn-sm" data-tk-act="reset-codes">🔑 Restablecer códigos</button>` : `<button type="button" class="btn-secondary btn-sm" data-tk-act="replace">🔁 Reemplazar</button>`}
        <button type="button" class="btn-secondary btn-sm" data-tk-act="solved">🎉 Listo</button>
        <button type="button" class="btn-secondary btn-sm" data-tk-act="reply">💬 Responder</button>
      </div>
      <form class="sca-tk-form" data-tk-form hidden><textarea rows="2" maxlength="600" placeholder="Mensaje sobre este reporte…"></textarea>
        <span><button type="button" class="btn-secondary btn-sm" data-tk-act="reply-cancel">Cancelar</button> <button type="submit" class="sp-btn-ink sp-btn-sm">Enviar</button></span></form>
    </article>`;
  }
  function renderTickets() {
    const box = $("chat-tickets");
    // No pisar lo que se está escribiendo.
    if (box.querySelector("textarea:focus")) return;
    const drafts = new Map();
    box.querySelectorAll("[data-tk]").forEach(a => { const f = a.querySelector("[data-tk-form]"); if (f && !f.hidden) drafts.set(a.dataset.tk, f.querySelector("textarea").value); });
    box.hidden = !ticketList.length;
    box.innerHTML = ticketList.length ? `<div class="sca-tk-head"><b>⚠️ Reportes abiertos de este cliente (${ticketList.length})</b></div>` + ticketList.map(ticketHtml).join("") : "";
    drafts.forEach((v, id) => { const f = box.querySelector(`[data-tk="${id}"] [data-tk-form]`); if (f) { f.hidden = false; f.querySelector("textarea").value = v; } });
  }
  async function loadTickets() {
    const id = openId;
    if (!id) return;
    try {
      const d = await call("GET", `/chats/${id}/tickets`, undefined, true);
      if (id !== openId) return;
      ticketList = d.tickets || [];
      renderTickets();
    } catch { /* sin red: se reintenta */ }
  }
  function refreshReports() { loadTickets(); if (window.LiordarkSoportes && window.LiordarkSoportes.load) window.LiordarkSoportes.load(); }
  async function ticketAction(t, act, article) {
    const form = article.querySelector("[data-tk-form]");
    if (act === "reply") { form.hidden = !form.hidden; if (!form.hidden) form.querySelector("textarea").focus(); return; }
    if (act === "reply-cancel") { form.querySelector("textarea").value = ""; form.hidden = true; return; }
    if (act === "replace") {
      if (!window.LiordarkReplace) return;
      window.LiordarkReplace.open({
        info: `${t.platformTag} · ${t.accountEmail} · cliente`, phone: t.clientPhone,
        optionsUrl: `/api/support/tickets/${t.id}/replace-options`, replaceUrl: `/api/support/tickets/${t.id}/replace`,
        after: refreshReports, ticket: t,
      });
      return;
    }
    if (TK_CONFIRM[act] && !confirm(TK_CONFIRM[act])) return;
    try {
      await apiSupport("POST", `/tickets/${t.id}/${act}`);
      $("chat-note").textContent = act === "review" ? "🔎 Le avisamos que su cuenta está en revisión." : act === "solved" ? "🎉 Le avisamos que su problema está solucionado." : "🔑 Límite de códigos restablecido.";
    } catch (err) { $("chat-note").textContent = "⚠️ " + err.message; }
    refreshReports();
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
    // Enter envía (Shift+Enter = salto de línea). En celular Enter es salto de línea y se usa el botón Enviar.
    const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    $("chat-text").addEventListener("keydown", e => {
      if (!$("chat-slash").hidden && slashItems.length) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); slashAt = (slashAt + (e.key === "ArrowDown" ? 1 : -1) + slashItems.length) % slashItems.length; updateSlash(); return; }
        if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); runCommand(slashItems[slashAt].cmd); return; }
        if (e.key === "Escape") { e.preventDefault(); hideSlash(); return; }
      }
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !coarse) { e.preventDefault(); sendReply(); }
    });
    $("chat-text").addEventListener("input", () => { slashAt = 0; updateSlash(); });
    $("chat-slash").addEventListener("mousedown", e => e.preventDefault());
    $("chat-slash").addEventListener("click", e => { const b = e.target.closest("[data-cmd]"); if (b) runCommand(b.dataset.cmd); });
    // Interruptor «Corregir con IA» (se recuerda en este navegador).
    try { $("chat-polish").checked = localStorage.getItem("sia_polish") !== "0"; } catch { /* sin almacenamiento */ }
    $("chat-polish").addEventListener("change", () => { try { localStorage.setItem("sia_polish", $("chat-polish").checked ? "1" : "0"); } catch { /* sin almacenamiento */ } });
    // Imágenes: 📎, pegar y arrastrar.
    $("chat-attach").addEventListener("click", () => $("chat-file").click());
    $("chat-file").addEventListener("change", e => { addFiles(e.target.files); e.target.value = ""; });
    $("chat-previews").addEventListener("click", e => {
      const b = e.target.closest("[data-rm]"); if (!b) return;
      const [p] = pending.splice(Number(b.dataset.rm), 1); if (p) URL.revokeObjectURL(p.url);
      renderPreviews();
    });
    const detail = $("chat-detail");
    detail.addEventListener("paste", e => {
      const files = imageFilesOf(e.clipboardData).filter(f => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault(); addFiles(files);
    });
    let dragDepth = 0;
    const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    detail.addEventListener("dragenter", e => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; detail.classList.add("drag"); } });
    detail.addEventListener("dragover", e => { if (hasFiles(e)) e.preventDefault(); });
    detail.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) detail.classList.remove("drag"); });
    detail.addEventListener("drop", e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth = 0; detail.classList.remove("drag");
      addFiles(imageFilesOf(e.dataTransfer));
    });
    // Visor (se pasa al final de la página para que quede por encima del menú lateral)
    document.body.appendChild($("sca-viewer"));
    $("chat-msgs").addEventListener("click", e => { const im = e.target.closest("img[data-full]"); if (im) openViewer(im.dataset.full); });
    $("chat-msgs").addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("img[data-full]")) { e.preventDefault(); openViewer(e.target.dataset.full); } });
    $("sca-v-close").addEventListener("click", closeViewer);
    $("sca-v-prev").addEventListener("click", () => stepViewer(-1));
    $("sca-v-next").addEventListener("click", () => stepViewer(1));
    $("sca-viewer").addEventListener("click", e => { if (e.target === $("sca-viewer") || e.target.id === "sca-v-count") closeViewer(); });
    document.addEventListener("keydown", e => {
      if ($("sca-viewer").hidden) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeViewer(); }
      else if (e.key === "ArrowLeft") stepViewer(-1);
      else if (e.key === "ArrowRight") stepViewer(1);
    }, true);
    // Cuadros comprar/renovar y reportes
    $("chat-pick").addEventListener("click", e => {
      if (e.target.closest("[data-pick-close]")) { pickKind = ""; $("chat-pick").hidden = true; return; }
      const b = e.target.closest("[data-card]"); if (b) sendCard(b);
    });
    $("chat-tickets").addEventListener("click", e => {
      const b = e.target.closest("[data-tk-act]"); if (!b) return;
      const art = b.closest("[data-tk]"), t = ticketList.find(x => String(x.id) === art.dataset.tk);
      if (t) ticketAction(t, b.dataset.tkAct, art);
    });
    $("chat-tickets").addEventListener("submit", async e => {
      const f = e.target.closest("[data-tk-form]"); if (!f) return;
      e.preventDefault();
      const art = f.closest("[data-tk]"), ta = f.querySelector("textarea"), text = ta.value.trim();
      if (!text) return;
      const send = f.querySelector('button[type="submit"]'); send.disabled = true;
      try {
        await apiSupport("POST", `/tickets/${art.dataset.tk}/reply`, { text });
        ta.value = ""; f.hidden = true; $("chat-note").textContent = "💬 Respuesta enviada a su campanita y correo.";
        refreshReports();
      } catch (err) { $("chat-note").textContent = "⚠️ " + err.message; }
      send.disabled = false;
    });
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
