import { listCatalogProducts } from "../db/catalog.repository";
import { findCustomerById, hasUsableEmail } from "../db/customer.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { platformsWithPendingAlerts, pendingAlertsFor, markStockAlertNotified } from "../db/stock-alerts.repository";
import { availabilityByPlatform, availableFor } from "../routes/store.routes";
import { mangoEmail, para, esc, infoBox, infoRows } from "./mango-email";
import { sendEmail } from "./email.service";

// «Avísame cuando haya stock»: cada 5 min revisa las plataformas con clientes
// esperando; si ya hay stock vendible, avisa a TODOS (los más antiguos primero),
// de a uno cada 2 s, por correo y por la campanita. Un solo aviso por activación.

const TEST = process.env.NODE_ENV !== "production";
export const STOCK_ALERT_INTERVAL_MS = TEST && Number(process.env.STOCK_ALERT_INTERVAL_MS) > 0 ? Number(process.env.STOCK_ALERT_INTERVAL_MS) : 5 * 60_000;
const GAP_MS = TEST && process.env.STOCK_ALERT_GAP_MS ? Number(process.env.STOCK_ALERT_GAP_MS) || 0 : 2000;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
let running = false;

export function stockAlertEmailHtml(title: string, price: string, platform: string): string {
  return mangoEmail({
    preheader: `¡Ya hay stock de ${title}! Compra antes de que se agote.`,
    kicker: "Avísame cuando haya stock",
    title: `¡Ya hay stock de ${title}!`,
    intro: "Lo que esperabas ya está disponible en la tienda.",
    tone: "mango",
    icon: "🔔",
    body: infoBox(infoRows([{ label: "Producto", value: title, strong: true }, { label: "Precio", value: "S/ " + price }]), { title: "🥭 " + title })
      + para("Te avisamos una sola vez. Si se vuelve a agotar, puedes activar el aviso otra vez desde la tienda.", { muted: true, small: true }),
    cta: { label: "Comprar ahora", url: "https://liordark.com/#comprar=" + encodeURIComponent(platform) },
    footnote: "Recibes este correo porque pediste que te avisáramos cuando haya stock.",
  });
}

export async function runStockAlerts(): Promise<number> {
  if (running) return 0;
  running = true;
  let sent = 0;
  try {
    const pending = platformsWithPendingAlerts();
    if (!pending.length) return 0;
    const stock = availabilityByPlatform();
    const products = listCatalogProducts(true);
    for (const platform of pending) {
      const product = products.find(p => p.platform.trim().toUpperCase() === platform);
      if (!product || availableFor(product.platform, stock) <= 0) continue;
      for (const a of pendingAlertsFor(platform)) {
        if (!markStockAlertNotified(a.id)) continue; // ya avisado
        const c = findCustomerById(a.customerId);
        if (!c) continue;
        try {
          createCustomerNotification(c.phone, "manguito", product.platform, "", `🔔 ¡Ya hay stock de ${product.title}! Entra a la tienda y compra ahora.`, false, { noEmail: true });
          const to = hasUsableEmail(c) ? c.email?.trim() : "";
          if (to) await sendEmail(to, `🔔 ¡Ya hay stock de ${product.title}!`, stockAlertEmailHtml(product.title, product.price, product.platform), { kind: "stock_alert" });
          sent++;
        } catch (err: any) { console.error("⚠️ aviso de stock:", err?.message); }
        await sleep(GAP_MS);
      }
    }
  } finally { running = false; }
  return sent;
}

export function startStockAlertJob(): void {
  setInterval(() => { runStockAlerts().catch(err => console.error("⚠️ avisos de stock:", err?.message)); }, STOCK_ALERT_INTERVAL_MS);
}
