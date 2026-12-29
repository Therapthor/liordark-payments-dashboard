import http from "http";
import { runSmsAutoReminders, smsAutoOnBoot, SMS_AUTO_HOUR_LIMA } from "./services/sms-auto-reminder.service";
import { runOneTimeFixes } from "./services/one-time-fixes.service";
import dns from "dns";
import net from "net";
import { loginRateLimit } from "./utils/rate-limit.util";
import { hasLoginPass, cleanOldLoginTraces, cleanOldIpFailures, getAdminSetting, setAdminSetting } from "./db/security.repository";
import express from "express";
import cookieParser from "cookie-parser";
import compression from "compression";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { env } from "./config/env";
import { db } from "./db/db";
import { startSync, stopSync } from "./services/sync.service";
import { requireAuth } from "./middleware/auth.middleware";
import authRoutes from "./routes/auth.routes";
import liveRoutes from "./routes/live.routes";
import { liveRouter, liveAuthHandler, publicLive } from "./routes/directos.routes";
import statsRoutes from "./routes/stats.routes";
import historyRoutes from "./routes/history.routes";
import accessRoutes from "./routes/access.routes";
import ordersRoutes from "./routes/orders.routes";
import catalogRoutes from "./routes/catalog.routes";
import paymentMethodRoutes from "./routes/payment-method.routes";
import providerRoutes from "./routes/provider.routes";
import stockRoutes from "./routes/stock.routes";
import renewalsRoutes from "./routes/renewals.routes";
import botFlowRoutes from "./routes/bot-flow.routes";
import temporadasRoutes, { storeBannerHandler } from "./routes/temporadas.routes";
import prorrateoRoutes from "./routes/prorrateo.routes";
import { settlePaidHolds } from "./db/customer-credit.repository";
import { sweepCreditReviews } from "./services/credit-review.service";
import avisosRoutes, { storeAvisoHandler, wholesaleAvisoHandler, avisoImageHandler } from "./routes/avisos.routes";
import reviewsRoutes from "./routes/reviews.routes";
import claimsAdminRoutes, { claimsPublicRoutes } from "./routes/claims.routes";
import mailConnectionsRoutes from "./routes/mail-connections.routes";
import { resendWebhookHandler } from "./routes/resend-webhook.routes";
import masivoRoutes from "./routes/masivo.routes";
import clientMessageRoutes from "./routes/client-message.routes";
import { resumeMasivoOnBoot } from "./services/masivo.service";
import { resumePromoMailOnBoot, startScheduleTicker } from "./services/promo-mail.service";
import promoUnsubRoutes from "./routes/promo-unsub.routes";
import liveReminderUnsubRoutes from "./routes/live-reminder-unsub.routes";
import { startSystemChecks } from "./services/system-alerts.service";
import backupRoutes from "./routes/backup.routes";
import { runBackup } from "./services/backup.service";
import customerAuthRoutes from "./routes/customer-auth.routes";
import { startManguitoMaintenance, publicStoreInfo } from "./services/manguito.service";
import marketingRoutes from "./routes/marketing.routes";
import metaRoutes from "./routes/meta.routes";
import { startMetaCapi } from "./services/meta-capi.service";
import manguitoAdminRoutes from "./routes/manguito-admin.routes";
import { manguitoInMaintenance } from "./services/manguito-maintenance.service";
import { mediaAdminRouter } from "./routes/manguito-media.routes";
import { supportAiAdminRoutes } from "./routes/support-ai.routes";
import telegramRoutes from "./routes/telegram.routes";
import ozarkRoutes from "./routes/ozark.routes";
import franRoutes from "./routes/fran.routes";
import { franExploreIfNeeded } from "./services/fran.service";
import { startTelegramOps } from "./services/telegram-ops.service";
import { startSupportAiMaintenance } from "./services/support-ai.service";
import storeRoutes, { generateExpiryNotificationsForAllCustomers, publicCatalog, publicReviews } from "./routes/store.routes";
import { activeDesign } from "./services/temporadas.service";
import { sitePages, siteStaticOptions } from "./services/site-pages.service";
import customersRoutes from "./routes/customers.routes";
import wholesalerAuthRoutes from "./routes/wholesaler-auth.routes";
import wholesalerRoutes, { generateExpiryNotificationsForAllWholesalers, remindMembershipsEndingSoon } from "./routes/wholesaler.routes";
import wholesalersAdminRoutes from "./routes/wholesalers-admin.routes";
import supportReportsRoutes from "./routes/support-reports.routes";
import courseRoutes from "./routes/course.routes";
import courseAdminRoutes from "./routes/course-admin.routes";
import { codeViewerAdminRoutes, codeLinkRoutes } from "./routes/code-viewer.routes";
import { codePanelRoutes, codePanelAdminRoutes } from "./routes/code-panel.routes";
import { startCodeBrain } from "./services/codes-brain.service";
import { startCodeRequests } from "./services/code-requests.service";
import { startStockWatch, stockWriteWatch } from "./services/stock-watch.service";
import { cleanOldCodeLinks } from "./db/code-links.repository";
import { pinLinkAdminRoutes, pinLinkRoutes } from "./routes/pin-link.routes";
import { saleLinksAdminRoutes, openSaleLinkPage } from "./routes/sale-links.routes";
import { cleanPinLinks } from "./db/pin-links.repository";
import { cleanThrottleAndCodes } from "./services/email-login.service";
import { cleanSmsPinData } from "./services/sms-pin-reset.service";
import { cleanOldUnlockRequests } from "./db/login-unlock-requests.repository";
import { ensureWelcomeColumn, mergeDuplicateCustomers } from "./db/customer.repository";
import { runOneTimeRepairs } from "./services/one-time-repairs.service";
import { runMonthlyToCreditsMigration } from "./services/manguito-creditos.service";
import { mediaFilePath, migrateExternalProductImages } from "./services/product-media.service";
import { localizeAvisoImages } from "./routes/avisos.routes";
import { runPinRecovery } from "./services/pin-recovery.service";
import { ensureWebAccessForAccountHolders } from "./services/web-access.service";
import { cleanPlanCatalogTitles, cleanOldPlanOrders } from "./services/plans.service";
import { applyPendingPasswordRotation } from "./services/auth.service";
import { scanPastChatMessages, runPendingFraudCleanups } from "./services/security.service";
import { removeFakePayments } from "./db/payments.repository";
import { syncSingleSlotExpiry } from "./db/access.repository";
import { syncSharedCodeConfig } from "./db/codes.repository";
import { runBrain, runBrainMigration, clearEmptyRenewDecisions } from "./services/brain.service";
import { cleanOldPendingPurchases } from "./services/course.service";
import { requireWholesalerSession } from "./services/wholesaler-auth.service";
import { seedCatalogIfEmpty } from "./db/catalog.repository";
import { seedPaymentMethodsIfEmpty } from "./db/payment-method.repository";
import { seedBotFlowConfigIfEmpty } from "./db/bot-flow.repository";
import { getPlatformCatalog } from "./services/catalog.service";
import { archiveExpiredAccounts } from "./db/access-history.repository";
import { limaTodayISO, runRenewalCutover } from "./services/access.service";
import { startStockAlertJob } from "./services/stock-alert.service";
import { runExpiryReminderEmails } from "./jobs/expiry-reminder-email.job";
import { runExpireChatMedia } from "./jobs/expiry-chat-media.job";
import { runSupportBotSweep } from "./services/support-bot.service";
import { findSuspiciousApprovedOrders } from "./db/orders.repository";

// El servidor no tiene IPv6 y Node solo esperaba 0,25 s por cada intento de
// conexión: a veces Gmail (códigos por correo) fallaba con «AggregateError».
// IPv4 primero y 2 s de margen por intento.
dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

const app = express();

// Comprime (gzip) todo lo que sale — JS/CSS/HTML/JSON pesan ~4 veces menos.
// Nunca los streams en vivo (SSE): comprimirlos los retiene en el buffer y
// dejarían de llegar al instante.
app.use(compression({
  filter: (req, res) => {
    if (String(req.headers.accept ?? "").includes("text/event-stream") || req.path.endsWith("/stream")) return false;
    return compression.filter(req, res);
  },
}));
// Sin CORS: la tienda, el mayorista y el panel llaman a su propio dominio,
// y el bot habla servidor a servidor. Antes se aceptaba CUALQUIER origen con
// cookies (auditoría M1).
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=15552000");
  next();
});
// Webhook de Resend (estado de entrega de los correos): necesita el cuerpo CRUDO
// para verificar la firma Svix, por eso va ANTES de express.json().
app.post("/api/resend/webhook", express.raw({ type: () => true, limit: "256kb" }), resendWebhookHandler);
app.use(express.json({ limit: "1mb" })); // nginx ya corta en ~1 MB; Manguito Pro manda textos largos
app.use(cookieParser());
app.use(stockWriteWatch); // la lista «Sin stock» del panel se actualiza al instante

const apiRouter = express.Router();
// Ninguna respuesta de la API se cachea en el navegador — sin esto, un GET
// (ej. /store/account/email, /store/auth/me) puede quedar servido desde
// el caché HTTP local tras un reinicio del servidor o entre pestañas,
// mostrando datos viejos (ej. "todavía no tienes correo") aunque el valor
// real en la base ya haya cambiado hace rato.
apiRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
// Límite de intentos por IP en los logins (solo POST).
apiRouter.use("/auth/login", loginRateLimit("admin", 30, 10 * 60_000));
apiRouter.use("/auth/passkey/login", loginRateLimit("admin-llave", 60, 10 * 60_000));
// Con pase del admin («Quitar bloqueo») el número entra aunque su conexión llegue al límite.
apiRouter.use("/store/auth", loginRateLimit("tienda", 60, 10 * 60_000, req => hasLoginPass("cliente", String(req.body?.phone ?? ""))));
apiRouter.use("/wholesaler/auth/login", loginRateLimit("mayorista", 30, 10 * 60_000, req => hasLoginPass("mayorista", String(req.body?.phone ?? ""))));
// Cuentas nuevas de mayorista: pocas por conexión (evita que llenen la lista).
apiRouter.use("/wholesaler/auth/register", loginRateLimit("mayorista-registro", 5, 60 * 60_000));
apiRouter.use("/auth", authRoutes);
// Avisos (ventana con imagen): la arma el admin; la leen la tienda y el mayorista.
apiRouter.use("/avisos", requireAuth, avisosRoutes);
apiRouter.use("/temporadas", requireAuth, temporadasRoutes);
apiRouter.use("/prorrateo", requireAuth, prorrateoRoutes);
apiRouter.use("/reviews", requireAuth, reviewsRoutes);
apiRouter.use("/claims", requireAuth, claimsAdminRoutes);
apiRouter.use("/mail", requireAuth, mailConnectionsRoutes);
apiRouter.use("/masivo", requireAuth, masivoRoutes);
apiRouter.use("/client-messages", requireAuth, clientMessageRoutes);
apiRouter.use("/backup", requireAuth, backupRoutes);
apiRouter.use("/marketing", requireAuth, marketingRoutes);
apiRouter.use("/meta", requireAuth, metaRoutes);
apiRouter.use("/manguito-admin/media", requireAuth, mediaAdminRouter);
apiRouter.use("/manguito-admin", requireAuth, manguitoAdminRoutes);
apiRouter.use("/support-ai", requireAuth, supportAiAdminRoutes);
apiRouter.use("/telegram", requireAuth, telegramRoutes);
apiRouter.use("/ozark", requireAuth, ozarkRoutes);
apiRouter.use("/fran", requireAuth, franRoutes);
apiRouter.get("/store/aviso", storeAvisoHandler);
apiRouter.get("/store/banner", storeBannerHandler);
apiRouter.get("/wholesaler/aviso", requireWholesalerSession, wholesaleAvisoHandler);
apiRouter.get("/aviso-img/:file", avisoImageHandler);
// Directos (OBS → MediaMTX): sus rutas fijas van primero; lo demás sigue al panel.
apiRouter.use("/live", liveRouter);
apiRouter.use("/live", requireAuth, liveRoutes);
apiRouter.use("/stats", requireAuth, statsRoutes);
apiRouter.use("/history", requireAuth, historyRoutes);
apiRouter.use("/access", requireAuth, accessRoutes);
apiRouter.use("/orders", requireAuth, ordersRoutes);
apiRouter.use("/catalog", requireAuth, catalogRoutes);
apiRouter.use("/payment-methods", requireAuth, paymentMethodRoutes);
apiRouter.use("/providers", requireAuth, providerRoutes);
apiRouter.use("/renewals", requireAuth, renewalsRoutes);
apiRouter.use("/bot-flow", requireAuth, botFlowRoutes);
// Sin requireAuth — se autentica con su propia clave compartida (x-bot-key),
// para que el bot pueda llamarla como servidor-a-servidor, sin sesión de navegador.
apiRouter.use("/stock", stockRoutes);
// ─── Tienda web (liordark.com) — clientes, no admins. Login propio,
// separado del de arriba (requireAuth es el del panel de administración). ──
apiRouter.use("/store/auth", customerAuthRoutes);
// Libro de Reclamaciones: máx. 4 hojas por hora desde la misma conexión.
// Libro de Reclamaciones retirado por el dueño (dic-2026): el formulario público ya no recibe hojas.
apiRouter.use("/store", storeRoutes);
apiRouter.use("/customers", requireAuth, pinLinkAdminRoutes);
apiRouter.use("/sale-links", requireAuth, saleLinksAdminRoutes);
apiRouter.use("/customers", requireAuth, customersRoutes);
// ─── Mayorista (mayorista.liordark.com) — login propio, separado tanto
// del de clientitos como del de admin.
apiRouter.use("/wholesaler/auth", wholesalerAuthRoutes);
apiRouter.use("/wholesaler", requireWholesalerSession, wholesalerRoutes);
// Gestión de mayoristas desde el panel admin (crear cuentas, ajustar
// saldo, asignar stock, cola de cuentas completas) — requireAuth normal.
apiRouter.use("/wholesalers", requireAuth, wholesalersAdminRoutes);
// Soportes: reportes «sin suscripción» de liordark.com (el chat ya no existe).
apiRouter.use("/support", requireAuth, supportReportsRoutes);
// Curso (liordark.com/curso) — alumno con su sesión de cliente; admin aparte.
apiRouter.use("/course", courseRoutes);
apiRouter.use("/course-admin", requireAuth, courseAdminRoutes);
// Visor de códigos: panel (admin) y link temporal del cliente (sin sesión).
apiRouter.use("/code-viewer", requireAuth, codeViewerAdminRoutes);
apiRouter.use("/code-link", codeLinkRoutes);
apiRouter.use("/code-panel", codePanelRoutes);
apiRouter.use("/code-panels", requireAuth, codePanelAdminRoutes);
apiRouter.use("/pin-link", pinLinkRoutes);
// Versión actual del panel (sin datos: solo la huella).
app.get("/api/panel-version", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ v: PANEL_BUILD });
});
// Lo mismo para la tienda: una pestaña que quedó abierta desde antes de un
// cambio se recarga sola (ver watchStoreVersion en public-store/js/app.js).
app.get("/api/store-version", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ v: STORE_BUILD });
});
// Solo MediaMTX (local) puede preguntar aquí; ver liveAuthHandler.
app.post("/internal/live-auth/:secret", liveAuthHandler);
app.use("/api", apiRouter);

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

// Frontend estático — sin build, HTML/CSS/JS planos servidos directo.
// no-cache: sin esto el navegador a veces sirve una versión vieja de un
// .js/.css cacheada aunque el archivo ya se haya reemplazado en el deploy.
//
// Un solo proceso sirve TRES sitios distintos según el dominio con el que
// entren (mismo servidor, nginx apunta los tres acá): liordark.com es la
// tienda para clientes (public-store/), mayorista.liordark.com es el panel
// de distribuidores (public-wholesale/), y cualquier otro host (panel.
// liordark.com, IP directa, localhost) sigue siendo el panel de admin
// (public/) — no cambia nada de cómo ya se accede a los dos primeros.
// HTML/JS/CSS: "no-cache" (el navegador confirma con el servidor si cambió,
// así cada deploy se ve al toque). Imágenes y fuentes casi nunca cambian:
// se guardan 7 días en el navegador y no se vuelven a pedir en cada visita.
const STORE_DIR       = path.resolve(process.cwd(), "public-store");
const WHOLESALE_DIR   = path.resolve(process.cwd(), "public-wholesale");
const storeStatic     = express.static(STORE_DIR, siteStaticOptions);
// Datos PÚBLICOS que la portada trae dentro (los mismos de /api/store/*). Se
// reutilizan 3 s para que muchas visitas juntas no repitan las consultas.
let storeBoot: { at: number; data: unknown } | null = null;
function storeBootData(): unknown {
  if (!storeBoot || Date.now() - storeBoot.at > 3000) {
    storeBoot = { at: Date.now(), data: { catalog: publicCatalog(), ai: publicStoreInfo(), banner: { d: activeDesign().design }, live: publicLive(), reviews: publicReviews() } };
  }
  return storeBoot.data;
}
const storePages      = sitePages(STORE_DIR, storeBootData);
const wholesalePages  = sitePages(WHOLESALE_DIR);
const PANEL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https:",
  "font-src 'self' https: data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self'",
  // App instalable (ícono en el celular): el manifest sale del mismo panel.
  "manifest-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");
// Tienda y mayorista: nadie más puede meterlas en un iframe (clic engañoso
// para gastar saldo) y no se cargan plugins ni <base> ajenos (auditoría M2).
const SITE_CSP = "frame-ancestors 'self'; base-uri 'self'; object-src 'none'";
// Manguito Pro (liordark.com/manguito/): lo que escriba el cliente o la IA
// nunca corre como código — solo nuestros propios scripts y estilos, nada de
// afuera, y solo habla con este mismo servidor.
const MANGUITO_CSP = [
  "default-src 'self'", "script-src 'self'",
  // data: solo en estilos: la vista previa del Visor incrusta el CSS del proyecto
  // en un iframe sandbox="" (sin scripts); un <style> en línea seguiría bloqueado.
  "style-src 'self' data:", "img-src 'self' blob: data:",
  "media-src 'self' blob:", // el video se abre solo en el navegador para sacarle cuadros
  "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'self'",
  "frame-ancestors 'self'", "form-action 'self'",
].join("; ");
// PANEL MÁS RÁPIDO: cada JS/CSS del panel se pide con «?v=<huella del
// archivo>» (se calcula al arrancar). Con esa huella el navegador lo guarda
// un año sin volver a preguntar; cuando un deploy cambia el archivo, cambia
// la huella y se baja el nuevo. El HTML sigue «no-cache». La huella reemplaza
// cualquier «?v=» escrito a mano: si no, el navegador se queda con el viejo.
const PANEL_DIR = path.resolve(process.cwd(), "public");
function buildPanelIndex(): string | null {
  try {
    const html = fs.readFileSync(path.join(PANEL_DIR, "index.html"), "utf8");
    return html.replace(/(src|href)="((?:js|css|vendor)\/[^"?#]+\.(?:js|css))(?:\?[^"]*)?"/g, (m, attr: string, rel: string) => {
      try {
        const h = crypto.createHash("sha1").update(fs.readFileSync(path.join(PANEL_DIR, rel))).digest("hex").slice(0, 10);
        return `${attr}="${rel}?v=${h}"`;
      } catch { return m; }
    });
  } catch { return null; }
}
// Huella de esta versión del panel (cambia con cada deploy que toca el
// panel): el panel abierto desde antes la compara y ofrece «🔄 Actualizar».
const PANEL_INDEX_RAW = buildPanelIndex();
const PANEL_BUILD = crypto.createHash("sha1").update(PANEL_INDEX_RAW ?? "").digest("hex").slice(0, 12);
const STORE_BUILD = (() => {
  const h = crypto.createHash("sha1");
  for (const f of ["index.html", "js/app.js"]) {
    try { h.update(fs.readFileSync(path.resolve(process.cwd(), "public-store", f))); } catch { /* sin archivo */ }
  }
  return h.digest("hex").slice(0, 12);
})();
const PANEL_INDEX = PANEL_INDEX_RAW ? PANEL_INDEX_RAW.replace("<head>", `<head>\n  <meta name="panel-build" content="${PANEL_BUILD}">`) : null;
const panelStatic      = express.static(PANEL_DIR, siteStaticOptions);
const TP_PANEL_FILES: Record<string, string> = {
  "/tp/temporadas.js": path.resolve(process.cwd(), "public-store/js/temporadas.js"),
  "/tp/temporadas.css": path.resolve(process.cwd(), "public-store/css/temporadas.css"),
  // Directos: «Probar en privado» abre la misma pantalla de la tienda dentro del panel.
  "/directo-preview": path.resolve(process.cwd(), "public-store/directo.html"),
  "/tp/directo.js": path.resolve(process.cwd(), "public-store/js/directo.js"),
  "/tp/directo.css": path.resolve(process.cwd(), "public-store/css/directo.css"),
  "/tp/hls.min.js": path.resolve(process.cwd(), "public-store/js/vendor/hls.min.js"),
};
const wholesaleStatic  = express.static(WHOLESALE_DIR, siteStaticOptions);

// liordark.com/promos/baja/<token> — «Dejar de recibir promociones» (enlace firmado del correo).
app.use("/promos/baja", promoUnsubRoutes);
app.use("/directo/recordatorio/baja", liveReminderUnsubRoutes);

// liordark.com/codigo/<token> — página del link temporal de códigos.
const CODE_LINK_PAGE = path.resolve(process.cwd(), "public-store/codigo.html");
app.get(/^\/codigo\/[A-Za-z0-9]{6,20}\/?$/, (req, res, next) => {
  const host = req.hostname;
  if (host === "mayorista.liordark.com") return next();
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(CODE_LINK_PAGE);
});

// liordark.com/mis-codigos/<token> — panel de códigos permanente (cliente de WhatsApp).
const CODE_PANEL_PAGE = path.resolve(process.cwd(), "public-store/mis-codigos.html");
app.get(/^\/mis-codigos\/[A-Za-z0-9]{22,40}\/?$/, (req, res, next) => {
  if (req.hostname === "mayorista.liordark.com") return next();
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(CODE_PANEL_PAGE);
});

// liordark.com/terminos, /privacidad y /reclamaciones — páginas legales (los PDF
// /terminos.pdf y /privacidad.pdf salen de public-store/ como archivos).
const LEGAL_PAGES: Record<string, string> = {
  terminos: "terminos.html", privacidad: "privacidad.html",
};
app.get(/^\/(terminos|privacidad)\/?$/, (req, res, next) => {
  if (req.hostname === "mayorista.liordark.com" || req.hostname === "panel.liordark.com") return next();
  const page = LEGAL_PAGES[req.path.replace(/\//g, "")];
  if (!page) return next();
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.resolve(process.cwd(), "public-store", page));
});

// liordark.com/renovar — el mismo link de renovación para todos (el cliente
// escribe su número; ver /api/store/renew-lookup).
const RENEW_PAGE = path.resolve(process.cwd(), "public-store/renovar.html");
app.get(/^\/renovar\/?$/, (req, res, next) => {
  if (req.hostname === "mayorista.liordark.com" || req.hostname === "panel.liordark.com") return next();
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(RENEW_PAGE);
});

// /media/products/<nombre> — imágenes de productos y combos guardadas en el
// servidor (ver product-media.service). En todos los dominios (tienda,
// mayoristas, panel). El nombre lleva la huella del contenido: el navegador
// la guarda 1 año sin volver a preguntar.
app.get(/^\/media\/products\/([a-z0-9-]{1,90}\.(?:webp|jpg|png))$/, (req, res) => {
  const name = String((req.params as any)[0] ?? "");
  const file = mediaFilePath(name);
  if (!file) { res.status(404).end(); return; }
  res.sendFile(file, {
    maxAge: 365 * 24 * 3600 * 1000,
    immutable: true,
    headers: { "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*" },
  }, (err: any) => { if (err && !res.headersSent) res.status(404).end(); });
});

// liordark.com/codigos y liordark.com/soporte — links cortos que el admin
// manda por WhatsApp: abren la tienda en Códigos / Soporte (si no tiene
// sesión, primero le pide entrar).
app.get(/^\/(codigos|soporte)\/?$/i, (req, res, next) => {
  if (req.hostname === "mayorista.liordark.com" || req.hostname === "panel.liordark.com") return next();
  const page = req.path.replace(/\//g, "").toLowerCase();
  res.setHeader("Cache-Control", "no-cache");
  res.redirect(302, "/#" + page);
});

// liordark.com/v/<código> — link de venta: entra a su cuenta y abre el pedido.
app.get(/^\/v\/[A-Za-z0-9]{8,20}\/?$/, (req, res, next) => {
  if (req.hostname !== "liordark.com" && req.hostname !== "www.liordark.com" && env.NODE_ENV === "production") return next();
  openSaleLinkPage(req, res);
});

// liordark.com/cambiar-pin/<token> — el cliente cambia su PIN.
const PIN_LINK_PAGE = path.resolve(process.cwd(), "public-store/cambiar-pin.html");
app.get(/^\/cambiar-pin\/[A-Za-z0-9]{6,20}\/?$/, (req, res, next) => {
  if (req.hostname === "mayorista.liordark.com") return next();
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(PIN_LINK_PAGE);
});

// liordark.com/manguito/s/<token> — chat de Manguito Pro compartido por un
// cliente (público o con contraseña). Misma política estricta del chat.
const MANGUITO_MAINT_PAGE = path.resolve(process.cwd(), "public-store/manguito-mantenimiento.html");
const MANGUITO_SHARE_PAGE = path.resolve(process.cwd(), "public-store/manguito/compartido.html");
app.get(/^\/manguito\/s\/[A-Za-z0-9_-]{22}\/?$/, (req, res, next) => {
  if (req.hostname === "mayorista.liordark.com" || req.hostname === "panel.liordark.com") return next();
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Content-Security-Policy", MANGUITO_CSP);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.sendFile(MANGUITO_SHARE_PAGE);
});

// liordark.com/directo — pantalla del directo (pide sesión dentro de la página).
const DIRECTO_PAGE = path.resolve(process.cwd(), "public-store/directo.html");
app.get(/^\/directo(\/prueba\/[A-Za-z0-9_.-]{40,120})?\/?$/, (req, res, next) => {
  if (req.hostname === "mayorista.liordark.com" || req.hostname === "panel.liordark.com") return next();
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.sendFile(DIRECTO_PAGE);
});

// Archivos de la pantalla del directo: mismos rutas en la tienda y en la vista previa del panel.
const DIRECTO_ASSETS: Record<string, string> = {
  "/tp/directo.js": TP_PANEL_FILES["/tp/directo.js"]!,
  "/tp/directo.css": TP_PANEL_FILES["/tp/directo.css"]!,
  "/tp/hls.min.js": TP_PANEL_FILES["/tp/hls.min.js"]!,
};
app.get(/^\/tp\/(directo\.js|directo\.css|hls\.min\.js)$/, (req, res, next) => {
  if (req.hostname === "mayorista.liordark.com") return next();
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(DIRECTO_ASSETS[req.path]!);
});

app.use((req, res, next) => {
  const host = req.hostname;
  if (host === "liordark.com" || host === "www.liordark.com") {
    res.setHeader("Content-Security-Policy", req.path.startsWith("/manguito") ? MANGUITO_CSP : SITE_CSP);
    if (req.path.startsWith("/manguito")) res.setHeader("X-Content-Type-Options", "nosniff");
    // Manguito Pro en mantenimiento: la página principal muestra el aviso.
    if (req.method === "GET" && /^\/manguito(\/(index\.html)?)?$/.test(req.path) && manguitoInMaintenance()) {
      res.setHeader("Cache-Control", "no-store");
      res.status(503).sendFile(MANGUITO_MAINT_PAGE);
      return;
    }
    storePages(req, res, () => storeStatic(req, res, next));
  } else if (host === "mayorista.liordark.com") {
    res.setHeader("Content-Security-Policy", SITE_CSP);
    wholesalePages(req, res, () => wholesaleStatic(req, res, next));
  } else {
    // Panel admin: el navegador solo ejecuta nuestros propios scripts — si
    // algún texto de un cliente se colara como HTML, igual no puede correr
    // código (onmouseover, <script>…) ni mandar datos a otro sitio.
    res.setHeader("Content-Security-Policy", PANEL_CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "same-origin");
    if (PANEL_INDEX && req.method === "GET" && (req.path === "/" || req.path === "/index.html")) {
      res.setHeader("Cache-Control", "no-cache");
      res.type("html").send(PANEL_INDEX);
      return;
    }
    // Motor de banners: el panel dibuja las vistas previas con el MISMO
    // archivo que usa la tienda (public-store/), así nunca se desfasan.
    const tpFile = req.method === "GET" ? TP_PANEL_FILES[req.path] : undefined;
    if (tpFile) {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(tpFile);
      return;
    }
    panelStatic(req, res, next);
  }
});

// Solo por dentro del servidor: la única entrada desde internet es nginx
// (HTTPS). Antes el panel también respondía directo en la IP pública, sin
// cifrar y sin pasar por nginx. LISTEN_HOST=0.0.0.0 lo vuelve a abrir.
const LISTEN_HOST = process.env.LISTEN_HOST || "127.0.0.1";
// nginx llama a «localhost», que puede ser IPv4 (127.0.0.1) o IPv6 (::1):
// se escucha en los dos para que ninguna llamada falle.
let serverV6: http.Server | null = null;
if (LISTEN_HOST === "127.0.0.1") {
  serverV6 = http.createServer(app);
  serverV6.on("error", (err: NodeJS.ErrnoException) => console.warn("⚠️ sin IPv6 local (::1):", err.code));
  serverV6.listen(env.PORT, "::1");
}

const server = app.listen(env.PORT, LISTEN_HOST, () => {
  console.log(`🚀 Panel corriendo en http://localhost:${env.PORT}`);
  try { mergeDuplicateCustomers(); } catch (err: any) { console.error("⚠️ fusión de clientes:", err?.message); }
  try {
    const r = removeFakePayments();
    if (r.payments || r.orders) console.log(`🧹 Pagos falsos quitados de la contabilidad: ${r.payments} pago(s), ${r.orders} pedido(s) aprobado(s)`);
  } catch (err: any) { console.error("⚠️ limpieza de pagos falsos:", err?.message); }
  try { runPendingFraudCleanups(); } catch (err: any) { console.error("⚠️ limpieza de fraude:", err?.message); }
  try {
    for (const line of runBrainMigration()) console.log("🧠 Migración del cerebro: " + line);
    const cleared = clearEmptyRenewDecisions();
    if (cleared) console.log(`🧠 Cerebro: ${cleared} cuenta(s) sin clientes ya no piden renovar`);
  } catch (err: any) { console.error("⚠️ migración del cerebro:", err?.message); }
  try {
    const n = syncSingleSlotExpiry();
    if (n) console.log(`📅 Vencimientos de reemplazos pasados a su cuenta: ${n}`);
  } catch (err: any) { console.error("⚠️ vencimientos de reemplazos:", err?.message); }
  try {
    const n = syncSharedCodeConfig();
    if (n) console.log(`🔑 Cuentas que tomaron el «Código» de su mismo correo: ${n}`);
  } catch (err: any) { console.error("⚠️ código compartido:", err?.message); }
  try {
    const bad = findSuspiciousApprovedOrders();
    console.log(bad.length
      ? `🚨 Aprobados con HTML sospechoso: ${bad.length} (ids ${bad.map(b => b.id).join(", ")}) — ya no se ejecutan en el panel`
      : "✅ Aprobados: ningún texto con código sospechoso");
  } catch (err: any) { console.error("⚠️ revisión de aprobados:", err?.message); }
  try { applyPendingPasswordRotation(); } catch (err: any) { console.error("⚠️ cambio de contraseña:", err?.message); }
  try {
    const n = scanPastChatMessages();
    if (n) console.log(`🚨 ${n} ataque(s) del chat procesados (PIN cambiado y sesiones cerradas)`);
  } catch (err: any) { console.error("⚠️ revisión de chats:", err?.message); }
  // Clientes con cuentas sin usuario web: PIN al azar (nadie más puede
  // registrarse con su número). Al arrancar y cada hora.
  const runWebAccess = () => {
    ensureWebAccessForAccountHolders()
      .then(n => { if (n) console.log(`🔐 ${n} cliente(s) con cuentas recibieron usuario web con PIN al azar`); })
      .catch((err: any) => console.error("⚠️ acceso web de clientes:", err?.message));
  };
  runWebAccess();
  setInterval(runWebAccess, ARCHIVE_INTERVAL_MS);
  // PIN de cuentas viejas sin contraseña visible (en segundo plano).
  setTimeout(() => { try { franExploreIfNeeded(); } catch { /* nada */ } }, 5_000);
  setTimeout(() => { runPinRecovery().catch(() => {}); }, 60_000);
  setInterval(() => { runPinRecovery().catch(() => {}); }, ARCHIVE_INTERVAL_MS);
  startSync();

  getPlatformCatalog()
    .then(seedCatalogIfEmpty)
    .catch((err: any) => console.error("⚠️ No se pudo sembrar el catálogo del panel:", err?.message));
  try { cleanPlanCatalogTitles(); } catch (err: any) { console.error("⚠️ títulos de planes:", err?.message); }
  // Códigos: registro de consultas, bandeja y vigilante de fuentes con lista.
  try { startCodeBrain(); } catch (err: any) { console.error("⚠️ cerebro de códigos:", err?.message); }
  try { startCodeRequests(); } catch (err: any) { console.error("⚠️ pedidos de código:", err?.message); }
  try { startStockWatch(); } catch (err: any) { console.error("⚠️ stock en vivo:", err?.message); }
  seedPaymentMethodsIfEmpty();
  seedBotFlowConfigIfEmpty();

  runArchiveExpiredAccounts();
  setInterval(runArchiveExpiredAccounts, ARCHIVE_INTERVAL_MS);
  // Saldo a favor: reservas de órdenes ya pagadas pasan a «uso» (respaldo del aviso del bot).
  setInterval(() => { sweepCreditReviews().catch((err: any) => console.error("⚠️ barrido saldo:", err?.message)); }, 5 * 60_000);
  setInterval(() => { try { settlePaidHolds(); } catch (err: any) { console.error("⚠️ saldo:", err?.message); } }, 60_000);

  // Curso: pedidos que nunca se pagaron (más de 1 día) se borran.
  const cleanCourse = () => { try { cleanOldPendingPurchases(); cleanOldCodeLinks(); cleanPinLinks(); cleanThrottleAndCodes(); cleanSmsPinData(); cleanOldUnlockRequests(); cleanOldPlanOrders(); cleanOldLoginTraces(); cleanOldIpFailures(); } catch { /* no crítico */ } };
  cleanCourse();
  setInterval(cleanCourse, ARCHIVE_INTERVAL_MS);

  // (Ya no se deshabilita a los mayoristas por 1 mes sin comprar: ahora el
  // acceso lo da la membresía, y con ella vencida igual deben poder entrar a pagarla.)

  runGenerateExpiryNotifications();
  setInterval(runGenerateExpiryNotifications, EXPIRY_NOTIFY_INTERVAL_MS);
  startStockAlertJob();

  scheduleEmailRemindersDaily();
  scheduleSmsAutoDaily();
  try { smsAutoOnBoot(); } catch (err: any) { console.error("⚠️ SMS automáticos:", err?.message); }
  try { runOneTimeFixes(); } catch (err: any) { console.error("⚠️ Arreglos únicos:", err?.message); }
  scheduleRenewalCutoverDaily();
  scheduleBackupDaily();
  startTelegramOps();
  try { startMetaCapi(); } catch (err: any) { console.error("⚠️ anuncios de Meta:", err?.message); }
  ensureWelcomeColumn(); // correo de bienvenida: quién ya la recibió
  try { resumePromoMailOnBoot(); } catch (err: any) { console.error("⚠️ aviso de promos:", err?.message); }
  try { startScheduleTicker(); } catch (err: any) { console.error("⚠️ directo programado:", err?.message); }
  try { resumeMasivoOnBoot(); } catch (err: any) { console.error("⚠️ primer masivo:", err?.message); } // sigue el envío si se reinició a medias
  try { startSystemChecks(); } catch (err: any) { console.error("⚠️ chequeos del sistema:", err?.message); } // VPS por pagar y saldo de SMS → Soportes
  // Combos armados retirados (una sola vez): ahora el cliente arma su propio combo.
  try {
    if (!getAdminSetting("combos_retired_v1")) {
      const n = db.prepare(`UPDATE catalog_combos SET active = 0 WHERE active = 1`).run().changes;
      setAdminSetting("combos_retired_v1", new Date().toISOString());
      console.log(`🧹 Combos armados retirados: ${n}`);
    }
  } catch (err: any) { console.error("⚠️ retirar combos:", err?.message); }
  runOneTimeRepairs(); // arreglos puntuales de datos (una sola vez)
  runMonthlyToCreditsMigration(); // Manguito Pro: los planes mensuales vigentes pasan a créditos (una sola vez)
  startSupportAiMaintenance(); // Soporte IA: imágenes a los 30 días, chats olvidados
  startManguitoMaintenance(); // Manguito Pro: compactar, límite de conversaciones e imágenes viejas
  // Imágenes de productos que sigan en Cloudinary → al servidor (en segundo plano).
  // (Cloudinary retirado: productos, combos, QR de pago y avisos.)
  setTimeout(() => {
    migrateExternalProductImages()
      .then(() => localizeAvisoImages())
      .catch(() => {});
  }, 5_000);

  runExpireChatMediaJob();
  setInterval(runExpireChatMediaJob, CHAT_MEDIA_EXPIRY_INTERVAL_MS);

  // Asistente del chat: cierra solo por inactividad (5 min) o al vencer el 2FA.
  setInterval(runSupportBotSweepJob, SUPPORT_BOT_SWEEP_INTERVAL_MS);

  // Códigos apagado por ahora (el reenvío de Gmail resultó más complicado
  // de lo esperado) — no se arranca el poller ni la limpieza periódica.
});

// Cuentas vencidas (Accesos) — se archivan solas a Historial y se borran de
// las tablas activas. Al arrancar y cada hora, no hace falta más seguido.
const ARCHIVE_INTERVAL_MS = 60 * 60 * 1000;

function runArchiveExpiredAccounts(): void {
  try {
    const archived = archiveExpiredAccounts(limaTodayISO());
    if (archived > 0) console.log(`🗄️  ${archived} cuenta(s) vencida(s) archivadas a Historial`);
  } catch (err: any) {
    console.error("⚠️ Error archivando cuentas vencidas:", err?.message);
  }
}


// Campanita de "cuenta por vencer" (clientes y mayoristas) — antes solo se
// generaba de forma perezosa cuando cada uno entraba a pedir sus propias
// notificaciones, así que quien no visitaba la web nunca se enteraba. Corre
// cada 30 min (y al arrancar, para ponerse al día con lo que quedó pendiente).
const EXPIRY_NOTIFY_INTERVAL_MS = 30 * 60 * 1000;

function runGenerateExpiryNotifications(): void {
  try {
    generateExpiryNotificationsForAllCustomers();
    generateExpiryNotificationsForAllWholesalers();
    remindMembershipsEndingSoon();
  } catch (err: any) {
    console.error("⚠️ Error generando notificaciones de vencimiento:", err?.message);
  }
}

// Recordatorio de vencimiento por CORREO (3 días y 1 día antes, ver
// expiry-reminder-email.job.ts) — UNA vez al día a las 6am hora de Lima
// (regla del dueño). Solo por correo: quien no tiene correo no recibe nada.
const EMAIL_REMINDER_HOUR_LIMA   = 6;
const EMAIL_REMINDER_MINUTE_LIMA = 0;
const LIMA_OFFSET_HOURS = 5; // UTC-5 fijo, sin horario de verano (mismo criterio que limaTodayISO)
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function msUntilNextLimaTime(hour: number, minute: number): number {
  const nowMs = Date.now();
  const limaNowMs = nowMs - LIMA_OFFSET_HOURS * 60 * 60 * 1000;
  const limaNow = new Date(limaNowMs);
  let targetMs = Date.UTC(limaNow.getUTCFullYear(), limaNow.getUTCMonth(), limaNow.getUTCDate(), hour, minute, 0, 0);
  if (targetMs <= limaNowMs) targetMs += ONE_DAY_MS;
  return targetMs - limaNowMs;
}

function runEmailReminders(): void {
  runExpiryReminderEmails().catch((err: any) => {
    console.error("⚠️ Error mandando recordatorios de vencimiento por correo:", err?.message);
  });
}

// SMS automáticos de vencimiento (3 días y 1 día antes) — 6am Lima, ver
// sms-auto-reminder.service.ts. Deja el resumen en Soportes › ⚙️ Sistema.
function scheduleSmsAutoDaily(): void {
  const delay = msUntilNextLimaTime(SMS_AUTO_HOUR_LIMA, 0);
  console.log(`📱 SMS automáticos de vencimiento: próxima corrida en ${Math.round(delay / 60000)} min (6am Lima)`);
  const run = () => { runSmsAutoReminders().catch((err: any) => console.error("⚠️ SMS automáticos:", err?.message)); };
  setTimeout(() => { run(); setInterval(run, ONE_DAY_MS); }, delay);
}

function scheduleEmailRemindersDaily(): void {
  const delay = msUntilNextLimaTime(EMAIL_REMINDER_HOUR_LIMA, EMAIL_REMINDER_MINUTE_LIMA);
  console.log(`📧 Recordatorios de vencimiento por correo: próxima corrida en ${Math.round(delay / 60000)} min (6am Lima)`);
  setTimeout(() => {
    runEmailReminders();
    setInterval(runEmailReminders, ONE_DAY_MS);
  }, delay);
}

// Corte automático de ciclo de renovación (ver runRenewalCutover en
// access.service.ts) — 1 vez al día, 10pm Lima. A esa hora ya se sabe
// quién marcó que renueva ese día, y deja la cuenta lista (extendida o
// con los cupos liberados) antes de que el admin tenga que ir a renovar
// con su propio proveedor a la mañana siguiente.
const RENEWAL_CUTOVER_HOUR_LIMA   = 22;
const RENEWAL_CUTOVER_MINUTE_LIMA = 0;

function runRenewalCutoverJob(): void {
  // Cerebro primero (libera vencidos, decide qué renovar, mueve clientes);
  // después el corte de siempre para las plataformas que no son del cerebro
  // y los «Pendientes de cuenta nueva».
  try {
    const plan = runBrain("auto");
    console.log(`🧠 Cerebro: ${plan.renew.length} por renovar, ${plan.drop.length} dejar vencer, ${plan.moves.length} movidos, ${plan.stock.length} pedidos de stock`);
  } catch (err: any) {
    console.error("⚠️ Error en el cerebro de cuentas:", err?.message);
  }
  try {
    const result = runRenewalCutover();
    if (result.cleaned.length > 0 || result.relocated > 0 || result.pendingNew > 0 || result.assignedPending > 0) {
      console.log(
        `🔁 Corte de renovación: ${result.cleaned.length} cuenta(s) con perfiles sin renovar liberados, ` +
        `${result.relocated} cliente(s) movidos, ${result.pendingNew} a pendientes, ${result.assignedPending} pendientes asignados`
      );
    }
  } catch (err: any) {
    console.error("⚠️ Error en el corte automático de renovación:", err?.message);
  }
}

// Copia de seguridad cifrada — 1 vez al día, 3:20am Lima (poco movimiento).
// Ver services/backup.service.ts. Sin llave pública configurada no hace nada.
const BACKUP_HOUR_LIMA = 3;
const BACKUP_MINUTE_LIMA = 20;

function runBackupJob(): void {
  runBackup("auto").then(r => { if (!r.ok) console.warn("⚠️ Copia de seguridad: " + r.message); })
    .catch((err: any) => console.error("⚠️ Error en la copia de seguridad:", err?.message));
}

function scheduleBackupDaily(): void {
  const delay = msUntilNextLimaTime(BACKUP_HOUR_LIMA, BACKUP_MINUTE_LIMA);
  console.log(`💾 Copia de seguridad: próxima corrida en ${Math.round(delay / 60000)} min (3:20am Lima)`);
  setTimeout(() => {
    runBackupJob();
    setInterval(runBackupJob, ONE_DAY_MS);
  }, delay);
}

function scheduleRenewalCutoverDaily(): void {
  const delay = msUntilNextLimaTime(RENEWAL_CUTOVER_HOUR_LIMA, RENEWAL_CUTOVER_MINUTE_LIMA);
  console.log(`🔁 Corte de renovación: próxima corrida en ${Math.round(delay / 60000)} min (10pm Lima)`);
  setTimeout(() => {
    runRenewalCutoverJob();
    setInterval(runRenewalCutoverJob, ONE_DAY_MS);
  }, delay);
}

// Fotos/videos del chat de soporte autodestruidos al día — cada 15 min
// alcanza de sobra (no hace falta borrarlos al segundo exacto).
const CHAT_MEDIA_EXPIRY_INTERVAL_MS = 15 * 60 * 1000;

const SUPPORT_BOT_SWEEP_INTERVAL_MS = 10 * 1000;

let supportBotSweepRunning = false;
function runSupportBotSweepJob(): void {
  if (supportBotSweepRunning) return;
  supportBotSweepRunning = true;
  runSupportBotSweep()
    .catch((err: any) => console.error("⚠️ Error en el barrido del asistente del chat:", err?.message))
    .finally(() => { supportBotSweepRunning = false; });
}

function runExpireChatMediaJob(): void {
  runExpireChatMedia().catch((err: any) => {
    console.error("⚠️ Error autodestruyendo medios del chat de soporte:", err?.message);
  });
}

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n🛑 ${signal} recibido — cerrando...`);

  stopSync();
  serverV6?.close();
  server.close();

  try {
    db.close();
  } catch { /* noop */ }

  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT",  () => shutdown("SIGINT"));
