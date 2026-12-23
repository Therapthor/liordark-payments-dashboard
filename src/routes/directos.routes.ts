import { liveMailStatus, startLiveMail, livePreviewHtml, sendLiveTest, onLiveStartedNotify } from "../services/promo-mail.service";
import { getSchedule, publicSchedule, saveSchedule, cancelSchedule, addReminder, removeReminder, hasReminder, reminderCount, reminderUnsubUrl, limaLocalInput, limaLabel } from "../services/live-schedule.service";
import { buildSchedEmail } from "../services/live-schedule-email.service";
import { sendEmail } from "../services/email.service";
import { db } from "../db/db";
import { Router, type Request, type Response } from "express";
import http from "http";
import { requireAuth } from "../middleware/auth.middleware";
import { customerIdFromRequest, sameDeviceCustomerId, requireCustomerSession, requireCustomerSameDevice, type RequestWithCustomer } from "../services/customer-auth.service";
import { findCustomerById, hasUsableEmail } from "../db/customer.repository";
import { clientIp } from "../services/security.service";
import { liveActive, monthlyBasePrice } from "../services/promos.service";
import { listCatalogProducts } from "../db/catalog.repository";
import {
  getLiveConfig, saveLiveConfig, setLiveMode, createLink, linkState, revokeAllLinks, openLink, issueGuestToken, openBlocked, recordOpenFail, type LiveMode, streamKey, regenerateKey, keyMatches, publishBlocked, recordPublishFail,
  issueViewerToken, verifyViewerToken, claimSlot, releaseSlot, slotsFull, viewersNow, maxViewers, setMaxViewers, mediaStatus, addReaction, reactionsSince, liveProductsView, REACTIONS,
  decideAuth, authSecretOk, liveMode, isLoopback, LIVE_PATH,
  hasLivePass, livePassPrice, startLivePass, livePassOrderStatus,
} from "../services/directos.service";

// ─────────────────────────────────────────────────────────────
// DIRECTOS. Se monta en /api/live ANTES del router del panel (que usa
// /api/live/initial, /search, /stream…): lo que no es de aquí pasa de largo.
//  · Proxy a MediaMTX: SOLO 127.0.0.1 y rutas fijas (nada viene del usuario).
//  · Público: /public (banner). Cliente con sesión: /token, /info, /state, /react.
//  · Admin (panel): /admin/*.
// ─────────────────────────────────────────────────────────────

export const liveRouter = Router();

const MTX_HOST = "127.0.0.1";
const BODY_MAX = 64 * 1024;
const SESSION_RE = /^[A-Za-z0-9-]{8,64}$/;
const FILE_RE = /^[A-Za-z0-9_.-]{1,80}$/;

function bearer(req: Request): string {
  const h = String(req.headers.authorization ?? "");
  const m = /^Bearer\s+([\x21-\x7e]{1,300})$/i.exec(h);
  return m ? m[1]! : "";
}

function readBody(req: Request, res: Response): Promise<Buffer | null> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []; let size = 0; let over = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > BODY_MAX) { over = true; return; }
      chunks.push(c);
    });
    req.on("end", () => { if (over) { res.status(413).end(); resolve(null); } else resolve(Buffer.concat(chunks)); });
    req.on("error", () => resolve(null));
  });
}

/** Reenvía a MediaMTX con lo mínimo necesario. `cred` va como Basic (MediaMTX lo lee como usuario/clave). */
function forward(req: Request, res: Response, opts: { method: string; port: number; path: string; body?: Buffer | null; cred: string; kind: "whip" | "whep" | "hls" }): void {
  const headers: Record<string, string> = {
    Authorization: "Basic " + Buffer.from("v:" + opts.cred).toString("base64"),
    "X-Forwarded-For": clientIp(req),
  };
  for (const h of ["content-type", "if-match", "accept"]) {
    const v = req.headers[h];
    if (typeof v === "string" && v.length < 200) headers[h] = v;
  }
  if (opts.body) headers["content-length"] = String(opts.body.length);
  const up = http.request({ host: MTX_HOST, port: opts.port, method: opts.method, path: opts.path, headers, timeout: 30_000 }, ur => {
    const out: Record<string, string | string[]> = {};
    for (const h of ["content-type", "etag", "link", "accept-patch", "cache-control", "content-length", "content-range", "accept-ranges"]) {
      const v = ur.headers[h];
      if (v !== undefined) out[h] = v;
    }
    const loc = ur.headers.location;
    if (loc && opts.kind !== "hls") {
      const id = String(loc).split("?")[0]!.split("/").filter(Boolean).pop() ?? "";
      if (SESSION_RE.test(id)) out["location"] = `/api/live/${opts.kind}/${id}`;
    }
    if (opts.kind === "hls") out["cache-control"] = "no-store";
    res.writeHead(ur.statusCode ?? 502, out);
    ur.pipe(res);
  });
  up.on("timeout", () => up.destroy());
  up.on("error", () => { if (!res.headersSent) res.status(502).json({ message: "El servidor de video no responde." }); else res.end(); });
  req.on("close", () => up.destroy());
  up.end(opts.body ?? undefined);
}

// ── WHIP (OBS → servidor): Bearer = clave de transmisión ──

liveRouter.post("/whip", async (req, res) => {
  const ip = clientIp(req);
  if (publishBlocked(ip)) { res.status(429).json({ message: "Demasiados intentos. Espera unos minutos." }); return; }
  const key = bearer(req);
  if (!keyMatches(key)) { recordPublishFail(ip); res.status(401).end(); return; }
  const body = await readBody(req, res); if (!body) return;
  forward(req, res, { method: "POST", port: 8889, path: `/${LIVE_PATH}/whip`, body, cred: key, kind: "whip" });
});

liveRouter.all("/whip/:id", async (req, res) => {
  if (!["PATCH", "DELETE", "OPTIONS"].includes(req.method) || !SESSION_RE.test(req.params.id)) { res.status(404).end(); return; }
  const ip = clientIp(req);
  if (publishBlocked(ip)) { res.status(429).end(); return; }
  const key = bearer(req);
  if (!keyMatches(key)) { recordPublishFail(ip); res.status(401).end(); return; }
  const body = req.method === "PATCH" ? await readBody(req, res) : Buffer.alloc(0); if (!body) return;
  forward(req, res, { method: req.method, port: 8889, path: `/${LIVE_PATH}/whip/${req.params.id}`, body, cred: key, kind: "whip" });
});

// ── WHEP (espectador): Bearer = token firmado ──

liveRouter.post("/whep", async (req, res) => {
  const tok = bearer(req);
  if (!verifyViewerToken(tok)) { res.status(401).end(); return; }
  const body = await readBody(req, res); if (!body) return;
  forward(req, res, { method: "POST", port: 8889, path: `/${LIVE_PATH}/whep`, body, cred: tok, kind: "whep" });
});

liveRouter.all("/whep/:id", async (req, res) => {
  if (!["PATCH", "DELETE", "OPTIONS"].includes(req.method) || !SESSION_RE.test(req.params.id)) { res.status(404).end(); return; }
  const tok = bearer(req);
  // El token vive 5 min; la sesión ya abierta puede cerrarse o recibir candidatos ICE aunque venza: basta que la firma sea nuestra.
  if (!verifyViewerToken(tok, 0) && !verifyViewerToken(tok)) { res.status(401).end(); return; }
  const body = req.method === "PATCH" ? await readBody(req, res) : Buffer.alloc(0); if (!body) return;
  forward(req, res, { method: req.method, port: 8889, path: `/${LIVE_PATH}/whep/${req.params.id}`, body, cred: tok, kind: "whep" });
});

// ── HLS de respaldo. Token en el encabezado Authorization o como primer tramo de la ruta (Safari nativo) ──

liveRouter.get(/^\/hls\/(.+)$/, (req, res) => {
  const parts = String((req.params as any)[0] ?? "").split("/");
  let tok = bearer(req);
  if (parts[0]?.startsWith("v1.")) tok = parts.shift()!;
  if (parts.length !== 1 || !FILE_RE.test(parts[0]!) || !verifyViewerToken(tok)) { res.status(401).end(); return; }
  const q = new URLSearchParams();
  for (const k of ["_HLS_msn", "_HLS_part", "_HLS_skip"]) {
    const v = typeof req.query[k] === "string" ? (req.query[k] as string) : "";
    if (/^[0-9]{1,9}$|^YES$/.test(v)) q.set(k, v);
  }
  const qs = q.toString();
  forward(req, res, { method: "GET", port: 8888, path: `/${LIVE_PATH}/${parts[0]}${qs ? "?" + qs : ""}`, cred: tok, kind: "hls" });
});

// ── Público: lo que muestra el banner de la tienda (nada si está apagado) ──

export function publicLive() {
  if (!liveActive()) {
    const sc = publicSchedule();
    return { active: false, ...(sc ? { scheduled: { title: sc.title, description: sc.description, bannerUrl: sc.bannerUrl, startsAt: sc.startsAt, label: sc.label, now: Date.now() } } : {}) };
  }
  const c = getLiveConfig();
  return { active: true, title: c.title, description: c.description, bannerUrl: c.bannerUrl };
}
liveRouter.get("/public", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(publicLive());
});

// ── «🔔 Recordarme» del directo programado (cliente con sesión y correo verificado) ──

function reminderState(customerId: number, emailVerified: boolean) {
  const sc = publicSchedule();
  return { scheduled: !!sc, subscribed: !!sc && hasReminder(customerId, sc.id), hasEmail: emailVerified };
}
liveRouter.get("/reminder", requireCustomerSession, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const c = findCustomerById((req as RequestWithCustomer).customerId);
  if (!c) { res.status(401).json({ message: "Sesión inválida." }); return; }
  res.json(reminderState(c.id, !!c.emailVerified));
});
liveRouter.post("/reminder", requireCustomerSession, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const c = findCustomerById((req as RequestWithCustomer).customerId);
  if (!c) { res.status(401).json({ message: "Sesión inválida." }); return; }
  if (!hasUsableEmail(c)) { res.status(409).json({ message: "Confirma tu correo para recibir el aviso.", needEmail: true }); return; }
  const sc = publicSchedule();
  if (!sc) { res.status(409).json({ message: "Ya no hay un directo programado." }); return; }
  const was = hasReminder(c.id, sc.id);
  addReminder(c.id);
  if (!was && c.email) {
    const mail = buildSchedEmail("confirm", sc, reminderUnsubUrl(c.id, sc.id));
    void sendEmail(c.email, mail.subject, mail.html, { kind: "live_reminder", text: mail.text }).catch(() => {});
  }
  res.json(reminderState(c.id, true));
});
liveRouter.delete("/reminder", requireCustomerSession, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const c = findCustomerById((req as RequestWithCustomer).customerId);
  if (!c) { res.status(401).json({ message: "Sesión inválida." }); return; }
  removeReminder(c.id);
  res.json(reminderState(c.id, !!c.emailVerified));
});

// ── Cliente con sesión ──

/** Sin ingreso prioritario no hay video, ni ofertas, ni estado: 402 con lo que la pantalla de pago necesita. */
function requirePass(req: Request, res: Response, next: () => void): void {
  if (livePassPrice() === 0 || hasLivePass((req as RequestWithCustomer).customerId)) { next(); return; }
  res.setHeader("Cache-Control", "no-store");
  const c = getLiveConfig();
  res.status(402).json({ needsPass: true, price: livePassPrice(), title: c.title, description: c.description, bannerUrl: c.bannerUrl });
}

liveRouter.post("/token", requireCustomerSameDevice, requirePass, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!liveActive()) { res.status(409).json({ message: "El directo no está activo." }); return; }
  const cid = (req as RequestWithCustomer).customerId;
  // Quien ya está mirando (trae su token anterior) renueva siempre; solo uno NUEVO puede toparse con el tope.
  const old = bearer(req); const prev = old ? verifyViewerToken(old, 0) : null;
  const inside = !!prev && prev.kind === "u" && prev.customerId === cid;
  if (!claimSlot("u:" + cid, inside)) { res.status(429).json({ full: true, max: maxViewers(), message: "Directo lleno" }); return; }
  const { token, expiresAt } = issueViewerToken("u", cid);
  res.json({ token, expiresAt });
});

function infoPayload() {
  const c = getLiveConfig();
  return { title: c.title, description: c.description, products: liveProductsView(), reactions: REACTIONS };
}
liveRouter.get("/info", requireCustomerSameDevice, (req, res, next) => {
  // Con el directo activo y sin pase: pantalla de pago (402). El orden importa: apagado manda 409.
  res.setHeader("Cache-Control", "no-store");
  if (!liveActive()) { res.status(409).json({ message: "El directo no está activo." }); return; }
  requirePass(req, res, () => res.json(infoPayload()));
});

async function statePayload(since: number) {
  const m = await mediaStatus();
  return { onAir: m.onAir, viewers: m.viewers, ...reactionsSince(since) };
}
liveRouter.get("/state", requireCustomerSameDevice, requirePass, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!liveActive()) { res.status(409).json({ message: "El directo no está activo." }); return; }
  res.json(await statePayload(Math.max(0, parseInt(String(req.query.since ?? "0"), 10) || 0)));
});

liveRouter.post("/react", requireCustomerSameDevice, requirePass, (req, res) => {
  if (!liveActive()) { res.status(409).json({ message: "El directo no está activo." }); return; }
  const r = addReaction((req as RequestWithCustomer).customerId, String(req.body?.emoji ?? ""));
  if (r === "limit") { res.status(429).json({ message: "Más despacio." }); return; }
  if (!r) { res.status(400).json({ message: "Reacción no válida." }); return; }
  res.json({ ok: true });
});

// Pago del ingreso prioritario (mismo pedido web de Yape que el curso y Manguito Pro).
liveRouter.post("/pass/buy", requireCustomerSession, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const c = findCustomerById((req as RequestWithCustomer).customerId);
  if (!c) { res.status(401).json({ message: "Sesión inválida." }); return; }
  const r = await startLivePass(c);
  if (!r.ok) { res.status(r.status).json({ message: r.message, owned: r.status === 409 && hasLivePass(c.id) }); return; }
  res.json({ orderName: r.orderName, amount: r.amount });
});
liveRouter.get("/pass/buy/:orderName", requireCustomerSession, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = (req as RequestWithCustomer).customerId;
  const st = livePassOrderStatus(id, String(req.params.orderName));
  res.json({ paid: st.paid || livePassPrice() === 0 || hasLivePass(id) });
});

// ── Invitado con link de prueba (sin cuenta) ──

liveRouter.post("/guest/open", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const ip = clientIp(req);
  if (openBlocked(ip)) { res.status(429).json({ message: "Demasiados intentos." }); return; }
  if (slotsFull()) { res.status(429).json({ full: true, max: maxViewers(), message: "Directo lleno" }); return; }   // el link no se gasta
  const id = openLink(String(req.body?.link ?? ""));
  const t = id ? issueGuestToken(id) : null;
  if (id && t) claimSlot("g:" + id, true);
  if (!t) { recordOpenFail(ip); res.status(410).json({ message: "Link vencido" }); return; }
  res.json(t);
});

function requireGuest(req: Request, res: Response, next: () => void): void {
  const v = verifyViewerToken(bearer(req));
  if (!v || v.kind !== "g") { res.status(401).json({ message: "Link vencido" }); return; }
  (req as any).linkId = v.customerId;
  next();
}
liveRouter.post("/guest/token", requireGuest, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const t = issueGuestToken((req as any).linkId);
  if (!t) { res.status(401).json({ message: "Link vencido" }); return; }
  claimSlot("g:" + (req as any).linkId, true);   // ya está dentro: siempre renueva
  res.json(t);
});
liveRouter.get("/guest/info", requireGuest, (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(infoPayload()); });
liveRouter.get("/guest/state", requireGuest, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await statePayload(Math.max(0, parseInt(String(req.query.since ?? "0"), 10) || 0)));
});

// Al cerrar la pestaña (sendBeacon) se libera su lugar al instante; si no llega, se libera a los 4 min.
liveRouter.post("/release", (req, res) => {
  const v = verifyViewerToken(String(req.body?.token ?? ""), 0);
  if (v && v.kind === "g") releaseSlot("g:" + v.customerId);
  else { const cid = sameDeviceCustomerId(req); if (cid) releaseSlot("u:" + cid); }
  res.status(204).end();
});

// ── Admin (panel) ──

function adminView() {
  const c = getLiveConfig();
  const catalog = listCatalogProducts(true).map(p => ({ platform: p.platform, title: p.title, basePrice: monthlyBasePrice(p.platform) }));
  return { ...c, key: streamKey(), catalog };
}
liveRouter.get("/admin/config", requireAuth, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(adminView());
});
liveRouter.put("/admin/config", requireAuth, (req, res) => {
  const r = saveLiveConfig(req.body);
  if (!r.ok) { res.status(400).json({ message: r.message }); return; }
  res.json(adminView());
});
liveRouter.get("/admin/mail", requireAuth, (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(liveMailStatus()); });
liveRouter.post("/admin/mail/start", requireAuth, (req, res) => {
  const r = startLiveMail(!!req.body?.resend);
  if (!r.ok) { res.status(r.status).json({ message: r.message, ...(r.alreadySent ? { alreadySent: r.alreadySent } : {}) }); return; }
  res.json({ ok: true, total: r.total });
});
liveRouter.get("/admin/mail/preview", requireAuth, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.type("html").send(livePreviewHtml());
});
liveRouter.post("/admin/mail/test", requireAuth, async (req, res) => {
  const r = await sendLiveTest(req.body?.to);
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json({ ok: true });
});
// Programar directo: un solo directo a la vez (el próximo).
function scheduleAdminView() {
  const s = getSchedule();
  if (!s) return { schedule: null };
  const run = (k: string) => {
    const r = db.prepare(`SELECT total, sent, failed, status FROM promo_mail_runs WHERE campaign_key = ? ORDER BY id DESC LIMIT 1`).get(k) as { total: number; sent: number; failed: number; status: string } | undefined;
    return r ?? null;
  };
  return { schedule: {
    title: s.title, description: s.description, bannerUrl: s.bannerUrl, startsAt: s.startsAt, startsAtLocal: limaLocalInput(s.startsAt), label: limaLabel(s.startsAt),
    started: !!s.startedAt, past: !s.startedAt && Date.now() > s.startsAt, reminders: reminderCount(s.id),
    hourRun: run("rem:" + s.id), startRun: run("ini:" + s.id),
  } };
}
liveRouter.get("/admin/schedule", requireAuth, (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(scheduleAdminView()); });
liveRouter.put("/admin/schedule", requireAuth, (req, res) => {
  const r = saveSchedule(req.body);
  if (!r.ok) { res.status(400).json({ message: r.message }); return; }
  res.json(scheduleAdminView());
});
liveRouter.delete("/admin/schedule", requireAuth, (_req, res) => { cancelSchedule(); res.json(scheduleAdminView()); });

liveRouter.post("/admin/mode", requireAuth, (req, res) => {
  const m = String(req.body?.mode ?? "");
  if (m !== "off" && m !== "test" && m !== "all") { res.status(400).json({ message: "Modo no válido." }); return; }
  setLiveMode(m as LiveMode);
  if (m === "all") onLiveStartedNotify();   // avisa a los suscritos del directo programado (una sola vez)
  res.json(adminView());
});

// Links de prueba (ver sin cuenta). El token se muestra una sola vez; en la base solo queda su hash.
liveRouter.post("/admin/links", requireAuth, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (liveMode() === "off") { res.status(409).json({ message: "Pasa a «Modo test» o «Transmitir para todos» para generar un link." }); return; }
  const r = createLink();
  if (!r.ok) { res.status(429).json({ message: r.message }); return; }
  res.json({ id: r.id, url: `https://liordark.com/directo/prueba/${r.token}`, expiresAt: r.expiresAt });
});
liveRouter.get("/admin/links/:id", requireAuth, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const st = linkState(parseInt(String(req.params.id), 10) || 0);
  if (!st) { res.status(404).json({ message: "No existe." }); return; }
  res.json(st);
});
liveRouter.post("/admin/links/revoke", requireAuth, (_req, res) => {
  revokeAllLinks();
  res.json({ ok: true });
});
liveRouter.post("/admin/max", requireAuth, (req, res) => {
  if (!setMaxViewers(Number(req.body?.max))) { res.status(400).json({ message: "Pon un número entre 1 y 1000." }); return; }
  res.json({ ok: true, max: maxViewers() });
});
liveRouter.post("/admin/regenerate-key", requireAuth, (_req, res) => {
  regenerateKey();
  res.json(adminView());
});
liveRouter.get("/admin/status", requireAuth, async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const m = await mediaStatus();
  res.json({ onAir: m.onAir, viewers: m.viewers, slots: viewersNow(), max: maxViewers() });
});
// Vista previa: el admin entra aunque el directo esté apagado.
liveRouter.post("/admin/token", requireAuth, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const { token, expiresAt } = issueViewerToken("a", 0);
  res.json({ token, expiresAt });
});
liveRouter.get("/admin/info", requireAuth, (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(infoPayload()); });
liveRouter.get("/admin/state", requireAuth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await statePayload(Math.max(0, parseInt(String(req.query.since ?? "0"), 10) || 0)));
});

// ── Enlace interno: MediaMTX pregunta si puede publicar/leer ──
// nginx también llega desde 127.0.0.1, por eso además se exige: sin cabeceras de
// proxy, «Host» local y un secreto que solo existe en el servidor.

export function liveAuthHandler(req: Request, res: Response): void {
  const sock = String(req.socket.remoteAddress ?? "");
  const proxied = !!(req.headers["x-forwarded-for"] || req.headers["x-real-ip"] || req.headers["x-forwarded-host"]);
  const hostOk = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(req.headers.host ?? ""));
  if (!isLoopback(sock) || proxied || !hostOk || !authSecretOk(String(req.params.secret ?? ""))) { res.status(404).end(); return; }
  res.status(decideAuth(req.body) ? 200 : 401).end();
}
