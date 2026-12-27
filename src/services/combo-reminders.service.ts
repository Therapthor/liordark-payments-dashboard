import { db } from "../db/db";
import { addDaysISOLocal, limaTodayISOLocal } from "../db/access.repository";
import { listPayLinkCandidates, PAID_REASON, RENEWING_REASON } from "../db/renewal-pay-links.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { daysLeft } from "./access.service";
import { sendEmail } from "./email.service";
import { buildComboReminderSubject, buildComboReminderHtml } from "./expiry-reminder-email-message.service";

// ─────────────────────────────────────────────────────────────
// Recordatorio de vencimiento de COMBOS: UN aviso por combo (no uno por
// producto). Correo 3 días y 1 día antes, campanita 1 día antes, igual que
// las cuentas sueltas. Nunca a quien ya pagó su renovación. La marca va por
// combo + fecha de vencimiento: al renovar cambia la fecha y vuelve a avisar.
// ─────────────────────────────────────────────────────────────

type Kind = "bell" | "reminder_3d" | "reminder_1d";
export type ComboReminder = {
  orderRef: string; phone: string; platform: string; email: string; products: string[];
  expiresAt: string; left: number;
  price: string | null; // null: antes de vencer no se puede renovar (ej. trae YouTube)
};

export function listComboReminders(days: number, phone?: string): ComboReminder[] {
  const today = limaTodayISOLocal();
  const phones = db.prepare(`
    SELECT DISTINCT p.client_phone AS phone
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE p.wholesaler_id IS NULL AND p.client_phone != '' AND p.order_ref LIKE 'combo:%'
      AND COALESCE(p.expires_override, a.expires_at) BETWEEN @today AND @limit
      ${phone ? "AND substr(p.client_phone, -9) = @last9" : ""}
  `).all({ today, limit: addDaysISOLocal(today, days), ...(phone ? { last9: phone.replace(/\D/g, "").slice(-9) } : {}) }) as { phone: string }[];

  const out = new Map<string, ComboReminder>();
  for (const row of phones) {
    for (const c of listPayLinkCandidates(row.phone, daysLeft)) {
      const left = daysLeft(c.expiresAt);
      if (c.kind !== "combo" || !c.expiresAt || left === null || left < 0 || left > days) continue;
      if (c.reason === PAID_REASON || c.reason === RENEWING_REASON) continue;
      const first = (c.parts ?? [])[0];
      if (!first) continue;
      out.set(c.key, {
        orderRef: "combo:" + c.key.slice(2), phone: row.phone, platform: first.platform,
        email: (db.prepare(`SELECT a.email FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?`).get(first.profileId) as { email: string } | undefined)?.email ?? "",
        products: (c.parts ?? []).map(p => p.label), expiresAt: c.expiresAt, left, price: c.eligible ? c.price : null,
      });
    }
  }
  return [...out.values()];
}

const wasSent = (r: ComboReminder, kind: Kind) =>
  !!db.prepare(`SELECT 1 FROM combo_reminders WHERE order_ref = ? AND expires_at = ? AND kind = ?`).get(r.orderRef, r.expiresAt, kind);
const markSent = (r: ComboReminder, kind: Kind) =>
  db.prepare(`INSERT OR IGNORE INTO combo_reminders (order_ref, expires_at, kind) VALUES (?, ?, ?)`).run(r.orderRef, r.expiresAt, kind).changes > 0;

/** Campanita: de un cliente (al pedir sus avisos) o de todos (tarea periódica). */
export function notifyExpiringCombos(days: number, phone?: string): void {
  for (const r of listComboReminders(days, phone)) {
    if (!markSent(r, "bell")) continue;
    const what = `⏰ Tu combo ${r.products.join(" + ")} vence ${r.left === 0 ? "hoy" : r.left === 1 ? "mañana" : `en ${r.left} días`}.`;
    const how = r.price ? ` Renuévalo por S/ ${r.price} y conserva tus cuentas: tócame para ir a "Mis cuentas".`
      : r.left === 0 ? ` Tócame para renovarlo en "Mis cuentas".` : ` Mañana podrás renovarlo en "Mis cuentas".`;
    createCustomerNotification(r.phone, "expiring", r.platform, r.email, what + how);
  }
}

/** Correo: 3 días y 1 día antes (la corrida diaria de recordatorios). */
export async function sendComboReminderEmails(): Promise<void> {
  for (const r of listComboReminders(3)) {
    const kind = r.left === 1 ? "reminder_1d" as const : r.left > 1 && r.price ? "reminder_3d" as const : null;
    if (!kind || wasSent(r, kind)) continue;
    const to = (db.prepare(`SELECT email FROM customers WHERE substr(phone, -9) = ? AND email != '' LIMIT 1`).get(r.phone.replace(/\D/g, "").slice(-9)) as { email: string } | undefined)?.email;
    if (!to) continue;
    const ok = await sendEmail(to, buildComboReminderSubject(r.left), buildComboReminderHtml({ products: r.products, price: r.price, daysLeft: r.left }), { kind });
    if (ok) markSent(r, kind);
  }
}
