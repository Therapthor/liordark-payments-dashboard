import { db } from "../db/db";
import { findCustomerById } from "../db/customer.repository";
import { sendEmail } from "./email.service";
import { MANGO, esc, infoBox, infoRows, mangoEmail, note } from "./mango-email";
import { unsubUrl } from "./promo-mail.service";
import { isSafeEmail } from "../utils/email.util";

// ─────────────────────────────────────────────────────────────
// MANGUITO PRO — «ya lo compraste, pruébalo»
// Un solo correo, al día siguiente, a quien compró saldo en la tienda y todavía no
// escribió nada. Trae 3 ideas listas: cada una abre el chat con el texto puesto
// (ids de public-store/js/manguito-ideas.js). Nunca a clientes de un mayorista (a
// ellos les vende su proveedor), ni a quien se dio de baja, ni de madrugada.
// ─────────────────────────────────────────────────────────────

db.exec(`CREATE TABLE IF NOT EXISTS ai_first_use_mail (customer_id INTEGER PRIMARY KEY, sent_at TEXT NOT NULL DEFAULT (datetime('now')))`);

const URL = "https://liordark.com/manguito/";
export const FIRST_IDEAS = [
  { id: "resumen", icon: "🎓", title: "Resume un tema", text: "Para estudiar en 5 minutos" },
  { id: "cv", icon: "💼", title: "Arma mi CV", text: "Te lo entrega en Word" },
  { id: "vender", icon: "🏪", title: "Ideas para vender más", text: "Para tu negocio" },
];

/** Compró hace entre 20 horas y 7 días, tiene saldo y no lo ha usado ni una vez. */
export function firstUseCandidates(): number[] {
  return (db.prepare(`
    SELECT DISTINCT p.customer_id AS id FROM ai_purchases p JOIN ai_wallets w ON w.customer_id = p.customer_id
    WHERE p.status = 'paid' AND p.kind = 'credits' AND CAST(p.amount_soles AS REAL) > 0
      AND p.paid_at BETWEEN datetime('now', '-7 days') AND datetime('now', '-20 hours') AND w.credits_usd > 0.5
      AND NOT EXISTS (SELECT 1 FROM ai_usage u WHERE u.customer_id = p.customer_id AND u.kind IN ('chat', 'media', 'read'))
      AND NOT EXISTS (SELECT 1 FROM ai_first_use_mail f WHERE f.customer_id = p.customer_id)
      AND NOT EXISTS (SELECT 1 FROM promo_unsub s WHERE s.customer_id = p.customer_id)
      AND NOT EXISTS (SELECT 1 FROM ai_keys k WHERE k.customer_id = p.customer_id)
    LIMIT 20
  `).all() as { id: number }[]).map(r => r.id);
}

export function firstUseEmail(credits: number, unsub: string): { subject: string; html: string; text: string } {
  const ideas = FIRST_IDEAS.map(i => `<a href="${URL}?idea=${i.id}" style="display: block; margin: 0 0 10px; padding: 14px 16px; border: 1px solid ${MANGO.line}; border-radius: 14px; text-decoration: none; color: ${MANGO.ink}; font-family: Arial, Helvetica, sans-serif; font-size: 15px;">`
    + `<b>${i.icon} ${esc(i.title)}</b><br><span style="color: ${MANGO.muted}; font-size: 13px;">${esc(i.text)} →</span></a>`).join("");
  return {
    subject: "🥭 Tu Manguito Pro te espera: 3 ideas para empezar",
    html: mangoEmail({
      tone: "mango", icon: "🥭",
      preheader: "Toca una idea y se abre lista para completar.",
      kicker: "Manguito Pro",
      title: "¿Por dónde empiezo?",
      intro: "Ya tienes tu saldo listo y todavía no lo estrenas. Toca una de estas ideas: se abre el chat con el mensaje escrito, lo completas y lo envías.",
      body: ideas + infoBox(infoRows([{ label: "Tu saldo", value: `S/ ${credits.toFixed(2)}`, strong: true }]))
        + note("También puedes <b>hablarle</b>: toca el micrófono, o usa «Manos libres» para conversar con la voz."),
      cta: { label: "Abrir Manguito Pro", url: URL },
      footnote: `<a href="${esc(unsub)}" style="color: ${MANGO.muted}; text-decoration: underline;">No recibir más correos como este</a>`,
    }),
    text: ["Ya tienes tu saldo listo en Manguito Pro. Prueba con una de estas ideas:", "", ...FIRST_IDEAS.map(i => `${i.title}: ${URL}?idea=${i.id}`), "", `No recibir más correos como este: ${unsub}`].join("\n"),
  };
}

let running = false;
export async function sendFirstUseEmails(now = new Date()): Promise<number> {
  const hour = new Date(now.getTime() - 5 * 3600e3).getUTCHours(); // hora de Lima
  if (running || hour < 9 || hour >= 20) return 0;
  running = true;
  let sent = 0;
  try {
    for (const id of firstUseCandidates()) {
      const to = findCustomerById(id)?.email?.trim() || "";
      // Se anota antes de mandar: si algo falla, no se le repite.
      db.prepare(`INSERT OR IGNORE INTO ai_first_use_mail (customer_id) VALUES (?)`).run(id);
      if (!isSafeEmail(to)) continue;
      const credits = (db.prepare(`SELECT credits_usd AS n FROM ai_wallets WHERE customer_id = ?`).get(id) as { n: number }).n;
      const url = unsubUrl(id), m = firstUseEmail(credits, url);
      if (await sendEmail(to, m.subject, m.html, { kind: "manguito", text: m.text, headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } })) sent++;
    }
  } finally { running = false; }
  return sent;
}
