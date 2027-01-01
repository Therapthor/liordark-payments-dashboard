// Correos al comprar sin sesión: errores de tipeo y los ya usados en este celular. Tienda y Manguito Pro.
(function () {
  "use strict";
  const FIXES = {
    "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gmai.com": "gmail.com", "gmal.com": "gmail.com", "gnail.com": "gmail.com",
    "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gmail.cm": "gmail.com", "gmail.om": "gmail.com", "gmail.es": "gmail.com", "gmail.com.pe": "gmail.com",
    "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmail.con": "hotmail.com", "hotmail.co": "hotmail.com",
    "outlok.com": "outlook.com", "outlook.con": "outlook.com", "yahoo.con": "yahoo.com", "yaho.com": "yahoo.com", "icloud.con": "icloud.com",
  };
  // Lo obvio: «.con», «.cm», «.co»… en los correos más usados y sus nombres mal tecleados (mismo diccionario que usa el panel de Soportes).
  (function extendEmailFixes() {
    const bad = { gmail: ["gmial", "gamil", "gmai", "gmal", "gnail", "gmaill", "gmeil", "gmil"], hotmail: ["hotmial", "hotmal", "hotmai", "hotmaill", "hormail", "hotmil", "hotnail"],
      outlook: ["outlok", "outllok", "outlock", "outook"], yahoo: ["yaho", "yahooo", "yahho", "yaoo", "yhoo"], icloud: ["iclod", "iclould", "icolud"] };
    const tlds = ["con", "cm", "co", "om", "vom", "xom", "comm", "copm", "cim", "c0m", "ocm", "cpm"];
    for (const base of Object.keys(bad)) {
      for (const t of tlds) FIXES[`${base}.${t}`] = `${base}.com`;
      FIXES[`${base}com`] = `${base}.com`;
      for (const b of bad[base]) { FIXES[`${b}.com`] = `${base}.com`; for (const t of tlds) FIXES[`${b}.${t}`] = `${base}.com`; }
    }
    FIXES["gmail.pe"] = "gmail.com"; FIXES["hotmail.com.pe"] = "hotmail.com"; FIXES["yahoo.com.pe"] = "yahoo.com";
  })();

  // Nombres mal tecleados («alejadro» → «alejandro»): a un nombre común le falta una letra o tiene dos cambiadas.
  // Misma lista que src/utils/email-names.util.ts. Es solo una sugerencia.
  const NAMES = ("alejandro alejandra fernando fernanda rodriguez rodrigues hernandez fernandez gonzales gonzalez gutierrez martinez ramirez " +
  "sebastian cristian christian cristina christina valentina guillermo francisco francisca alexander alexandra alexandro alexandre leonardo santiago mauricio " +
  "patricia veronica gabriela gabriel estefania stefania stephanie jonathan jhonatan jonatan jennifer jenifer katherine catherine " +
  "margarita alessandro alessandra leandro leandra alesandro alesandra katerine caterine fernandes hernandes cristiano orlando armando arnaldo").split(" ");
  const VARIANTS = (() => {
    const m = new Map(), known = v => NAMES.some(n => n.includes(v));
    for (const n of NAMES) for (let i = 1; n.length > 6 && i < n.length - 1; i++) {
      const out = [n.slice(0, i) + n.slice(i + 1)];
      if (i < n.length - 2) out.push(n.slice(0, i) + n[i + 1] + n[i] + n.slice(i + 2));
      for (const v of out) if (v !== n && !known(v) && !m.has(v)) m.set(v, n);
    }
    return [...m].sort((a, b) => b[0].length - a[0].length);
  })();
  function fixName(user) {
    for (const [bad, good] of VARIANTS) { const i = user.indexOf(bad); if (i >= 0) return user.slice(0, i) + good + user.slice(i + bad.length); }
    return "";
  }

  const valid = email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  // Correos con los que ya se compró o se entró en ESTE celular (máx. 3): un toque y va directo a pagar.
  const GUEST_EMAILS_KEY = "lq_guest_emails";
  function usedEmails() {
    try {
      const l = JSON.parse(localStorage.getItem(GUEST_EMAILS_KEY) || "null");
      const old = localStorage.getItem("lq_guest_email"); // versión anterior: guardaba uno solo
      return (Array.isArray(l) ? l : old ? [old] : []).filter(e => typeof e === "string" && valid(e)).slice(0, 3);
    } catch { return []; }
  }
  function saveUsedEmails(list) {
    try { localStorage.setItem(GUEST_EMAILS_KEY, JSON.stringify(list.slice(0, 3))); localStorage.removeItem("lq_guest_email"); } catch { /* sin almacenamiento */ }
  }
  function rememberEmail(email) {
    const e = String(email || "").trim().toLowerCase();
    if (valid(e)) saveUsedEmails([e, ...usedEmails().filter(x => x !== e)]);
  }
  function fix(email) {
    const v = String(email || "").trim().toLowerCase().replace(/\s+/g, "");
    const at = v.lastIndexOf("@");
    if (at <= 0) return "";
    const user = v.slice(0, at), host = v.slice(at + 1);
    const goodUser = fixName(user), goodHost = FIXES[host];
    return goodUser || goodHost ? (goodUser || user) + "@" + (goodHost || host) : "";
  }
  // Código pedido y aún sin escribir. Al salir a ver el correo, el celular puede cerrar la página: al volver
  // se sigue en «Escribe tu código» en vez de empezar de cero. No guarda el código. Vale 10 min, como en el servidor.
  function espera(key) {
    const leer = () => {
      try { const f = JSON.parse(localStorage.getItem(key) || "null"); return f && f.hasta > Date.now() && f.hasta < Date.now() + 11 * 60e3 ? f : null; } catch { return null; }
    };
    const guarda = f => { try { localStorage.setItem(key, JSON.stringify(f)); } catch { /* sin almacenamiento */ } };
    return {
      /** Lo pendiente (o null) con `seg` = segundos que faltan para poder reenviar. */
      ver() { const f = leer(); return f ? { ...f, seg: Math.max(0, Math.ceil((f.reenvio - Date.now()) / 1000)) } : null; },
      nuevo(datos, seg) { guarda({ ...datos, hasta: Date.now() + 10 * 60e3, reenvio: Date.now() + (seg || 60) * 1000 }); },
      cambia(datos) { const f = leer(); if (f) guarda({ ...f, ...datos }); },
      borra() { try { localStorage.removeItem(key); } catch { /* sin almacenamiento */ } },
    };
  }
  window.Correos = { codigo: espera("lq_codigo"), confirmar: espera("lq_confirmar"), FIXES, valid, fix, used: usedEmails, remember: rememberEmail, forget: e => saveUsedEmails(usedEmails().filter(x => x !== e)) };
})();
