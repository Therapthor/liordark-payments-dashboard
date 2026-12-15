import { db } from "../db/db";
import { extendClientDate, limaToday } from "../db/brain-platforms";
import { getAviso, saveAviso, type AvisoTarget } from "../db/avisos.repository";
import crypto from "crypto";
import { sellProfile, addDaysISOLocal, limaTodayISOLocal } from "../db/access.repository";
import { createPendingAssignment } from "../db/pending-assignments.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { normalizePeruPhone } from "../utils/phone.util";
import fs from "fs";
import { linkFullAccountOrder } from "./full-account-link.service";
import { getFullAccountOrderById } from "../db/wholesale-full-account.repository";
import path from "path";

// ─────────────────────────────────────────────────────────────
// ARREGLOS DE DATOS DE UNA SOLA VEZ (corren al arrancar, quedan anotados)
//
// Cada arreglo revisa que los datos sigan EXACTAMENTE como se vieron al
// diagnosticar; si algo cambió, no toca nada y lo deja en el registro.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS one_time_fixes (
    name       TEXT PRIMARY KEY,
    result     TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

type Prof = { id: number; cp: string; ov: string | null; platform: string };

function prof(id: number): Prof | undefined {
  return db.prepare(`
    SELECT p.id, p.client_phone AS cp, p.expires_override AS ov, a.platform
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?
  `).get(id) as Prof | undefined;
}

// Dic-2026: dos renovaciones pagadas de Crunchyroll (01/12 y 05/12) de un
// cliente con 6 cuentas cayeron en una que vencía en enero (antes del
// arreglo de «a qué cuenta va la renovación»). Se le devuelven a las dos
// que vencían el 07/12 y se quitan los 60 días que no pagó la otra.
function fixRenewals891(): string {
  const ok = (p: Prof | undefined, ov: string) =>
    !!p && p.platform.toUpperCase().includes("CRUNCHYROLL") && String(p.cp).replace(/\D/g, "").endsWith("891") && p.ov === ov;
  const far = prof(983), a = prof(3249), b = prof(3250);
  if (!ok(far, "2027-03-03") || !ok(a, "2026-12-07") || !ok(b, "2026-12-07")) {
    return "sin cambios: los datos ya no coinciden (" + [far?.ov, a?.ov, b?.ov].join(", ") + ")";
  }
  const tx = db.transaction(() => {
    db.prepare(`UPDATE access_profiles SET expires_override = '2027-01-02', updated_at = datetime('now') WHERE id = 983`).run();
    const da = extendClientDate(3249, 30);
    const dbb = extendClientDate(3250, 30);
    return "aplicado: #983 → 2027-01-02, #3249 → " + da + ", #3250 → " + dbb;
  });
  return tx();
}


// Dic-2026: aviso «Volvimos a WhatsApp» (diseño de nieve elegido por el
// dueño) en la tienda y en mayoristas, una vez al día durante 3 días.
function avisoWhatsapp(): string {
  const src = path.resolve(process.cwd(), "assets/one-time/aviso-whatsapp-nieve.jpg");
  if (!fs.existsSync(src)) return "sin cambios: falta la imagen";
  const buf = fs.readFileSync(src);
  const dir = path.resolve(process.cwd(), "data/avisos-media");
  fs.mkdirSync(dir, { recursive: true });
  const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 16);
  const ends = new Date(Date.parse(limaToday() + "T12:00:00Z") + 2 * 864e5).toISOString().slice(0, 10);
  const out: string[] = [];
  for (const target of ["store", "wholesale"] as AvisoTarget[]) {
    const name = `${target}-${hash}.jpg`;
    fs.writeFileSync(path.join(dir, name), buf);
    const prev = getAviso(target);
    saveAviso({
      ...prev, target, active: true,
      imageUrl: "/api/aviso-img/" + name, imagePublicId: "", imageW: 1080, imageH: 1350,
      title: "Volvimos a WhatsApp", buttonType: "link", productId: null,
      linkUrl: "https://wa.me/51963081436", buttonText: "Escribir por WhatsApp",
      frequency: "daily", endsOn: ends, rev: crypto.randomBytes(6).toString("hex"),
    });
    out.push(target);
  }
  return "aplicado: aviso en " + out.join(" y ") + " hasta el " + ends;
}

// Dic-2026: las cuentas de Veguita sin fuente de códigos usan la web de
// Veguita (la misma que ya tienen sus otras cuentas).
function veguitaSources(): string {
  const r = db.prepare(`
    UPDATE access_accounts SET code_source = 'vegamig_web', codes_enabled = 1, updated_at = datetime('now')
    WHERE LOWER(TRIM(COALESCE(provider, ''))) = 'veguita' AND COALESCE(code_source, '') = ''
      AND UPPER(TRIM(platform)) IN ('HBO', 'AMAZON', 'CRUNCHYROLL')
  `).run();
  return "aplicado: " + r.changes + " cuenta(s) de Veguita con la fuente web";
}

/** Combo armado de 5 (pago Yape #3472, S/ 31.20, 10-dic): el bot lo revirtió
 *  entero porque Disney+ se quedó sin stock al confirmar el pago, y el cliente
 *  pagó sin recibir nada. Se le entregan las 4 que tienen stock y Disney+ queda
 *  en «Pendientes de cuenta nueva» (se asigna sola al subir stock). */
function combo3472(): string {
  const pay = db.prepare(`SELECT order_name AS o, amount, status FROM payments WHERE id = 3472`).get() as { o: string; amount: string; status: string } | undefined;
  if (!pay || pay.status !== "matched" || Number(pay.amount) !== 31.2 || !pay.o) return "no aplica: el pago no está como se diagnosticó";
  const cust = db.prepare(`SELECT c.phone FROM store_web_orders w JOIN customers c ON c.id = w.customer_id WHERE w.order_name = ?`).get(pay.o) as { phone: string } | undefined;
  const phone = cust ? normalizePeruPhone(cust.phone) : "";
  if (!phone || !pay.o.includes(phone.replace(/\D/g, "").slice(-9))) return "no aplica: no se encontró al cliente de la orden";
  const ref = "combo:" + pay.o;
  if (db.prepare(`SELECT 1 FROM access_profiles WHERE order_ref = ?`).get(ref)) return "no aplica: el combo ya tiene cuentas entregadas";
  const done: string[] = [], pending: string[] = [];
  const due = addDaysISOLocal(limaTodayISOLocal(), 30);
  for (const platform of ["CRUNCHYROLL", "HBO", "VIKI RAKUTEN", "NETFLIX PREMIUN", "DISNEY+ PLUS"]) {
    const sold = sellProfile(platform, phone, ref);
    if (sold) { done.push(platform); continue; }
    createPendingAssignment({ platform, clientPhone: phone, wholesalerId: null, profileName: "", expiresAt: due, fromEmail: "" });
    pending.push(platform);
  }
  if (pending.length) {
    createCustomerNotification(phone, "support_update", pending[0]!, "",
      `🎁 Ya tienes tu combo en «Mis cuentas». ${pending.join(" y ")} te llega apenas subamos stock (se asigna sola) — disculpa la demora.`);
  }
  return `entregadas: ${done.join(", ") || "ninguna"} · pendientes: ${pending.join(", ") || "ninguna"}`;
}

/** Cuentas completas «a pedido» ya entregadas → a Accesos, para que el mayorista las vea y renueve.
 *  Vence a los 30 días de la entrega; si eso ya pasó, vence hoy (no se regalan días). */
function fullAccountOrders(): string {
  const today = limaTodayISOLocal();
  const rows = db.prepare(`SELECT id, delivered_at FROM wholesale_full_account_orders WHERE status = 'delivered'`).all() as { id: number; delivered_at: string | null }[];
  const out: Record<string, number> = {};
  for (const r of rows) {
    const order = getFullAccountOrderById(r.id);
    if (!order) continue;
    const due = r.delivered_at ? addDaysISOLocal(String(r.delivered_at).slice(0, 10), 30) : today;
    const k = linkFullAccountOrder(order, due < today ? today : due);
    out[k] = (out[k] || 0) + 1;
  }
  return JSON.stringify(out);
}

/** Adobe por 4 meses registrado a mano (cuenta 1417): vence el 2027-04-08. Solo esa cuenta. */
function adobe4Meses(): string {
  const r = db.prepare(`UPDATE access_accounts SET expires_at = '2027-04-08', plan_months = 4, updated_at = datetime('now')
    WHERE id = 1417 AND UPPER(platform) LIKE '%ADOBE%' AND has_profiles = 0`).run();
  return r.changes ? "cuenta 1417 → 2027-04-08" : "no se encontró la cuenta";
}

function movistar2Perfiles(): string {
  const r = db.prepare(`UPDATE catalog_products SET profiles_per_account = 2 WHERE has_profiles = 1 AND (platform LIKE '%movistar%' OR title LIKE '%movistar%')`).run();
  return r.changes ? "Movistar → 2 perfiles por cuenta" : "no se encontró Movistar";
}

/** Vuelve la tienda al orden de siempre (por precio): borra el orden manual. */
function ordenOriginal(): string {
  const r = db.prepare(`UPDATE catalog_products SET sort_order = 0 WHERE sort_order != 0`).run();
  return "productos con orden manual borrado: " + r.changes;
}

/** 2 cuentas completas dadas con «👤 Cuenta completa» al celular del mayorista #3 quedaron como cliente de la tienda: pasan a su panel. */
function completasMayorista3(): string {
  const r = db.prepare(`UPDATE access_profiles SET wholesaler_id = 3, seen_by_wholesaler = 0, updated_at = datetime('now')
    WHERE id IN (4829, 4844) AND wholesaler_id IS NULL AND client_phone != ''
      AND substr(client_phone, -9) = (SELECT substr(replace(phone, '+', ''), -9) FROM wholesalers WHERE id = 3)`).run();
  return "perfiles pasados al mayorista 3: " + r.changes;
}

/** Directos gratuitos (pedido del dueño, dic-2026): ingreso prioritario a S/ 0. */
function directosGratis(): string {
  db.prepare(`INSERT INTO admin_settings (key, value) VALUES ('live_pass_price', '0') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  return "directos: entrada libre";
}

const FIXES: Record<string, () => string> = {
  "2026-12-combo-pago-3472": combo3472,
  "2026-12-renovaciones-891": fixRenewals891,
  "2026-12-aviso-whatsapp": avisoWhatsapp,
  "2026-12-veguita-fuente-web": veguitaSources,
  "2026-12-cuentas-completas-a-pedido": fullAccountOrders,
  "2026-12-adobe-4-meses-1417": adobe4Meses,
  "2026-12-movistar-2-perfiles": movistar2Perfiles,
  "2026-12-orden-original-tienda": ordenOriginal,
  "2026-12-completas-mayorista-3": completasMayorista3,
  "2026-12-directos-gratis": directosGratis,
};

export function runOneTimeFixes(): void {
  for (const [name, fn] of Object.entries(FIXES)) {
    const done = db.prepare(`SELECT 1 FROM one_time_fixes WHERE name = ?`).get(name);
    if (done) continue;
    let result: string;
    try { result = fn(); } catch (err: any) { result = "error: " + String(err?.message || err).slice(0, 200); }
    db.prepare(`INSERT OR IGNORE INTO one_time_fixes (name, result) VALUES (?, ?)`).run(name, result);
    console.log("🛠️ Arreglo único " + name + ": " + result);
  }
}
