import { Router, type Request, type Response } from "express";
import { getAccountById, getProfileById, listAccountsByPlatform } from "../db/access.repository";
import { getAccountCodeSource, ADMIN_ONLY_CODE_SOURCES } from "../db/codes.repository";
import { getOrCreateCodePanel, CODE_PANEL_TOKEN_RE } from "../db/code-panels.repository";
import { clientInboxMail, clientInboxState, refreshClientInbox, type InboxAccount } from "../services/client-inbox.service";
import { resolveCodePanel, panelClientsOf, makeCodePanelUrl as make } from "../services/code-panel.service";
import { TOTP_SOURCE_ID, describeLookupError } from "../services/codes-lookup.service";
import { accountInMaintenance, OZARK_MAINT_MESSAGE } from "../services/ozark-maintenance.service";
import { OZARK_ID, ozarkOptionsFor, ozarkOptionValid } from "../services/ozark.service";

// ─────────────────────────────────────────────────────────────
// Panel de códigos permanente (liordark.com/mis-codigos/<token>), sin sesión.
//  · Público: /api/code-panel/<token>...   · Admin: POST /api/code-panels
// Nunca devuelve contraseña, PIN ni celular.
// ─────────────────────────────────────────────────────────────

export const codePanelRoutes = Router();
export const codePanelAdminRoutes = Router();

function load(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  const token = String(req.params.token ?? "");
  if (!CODE_PANEL_TOKEN_RE.test(token)) { res.status(404).json({ message: "Este link no existe." }); return null; }
  const r = resolveCodePanel(token);
  if (r.state === "missing") { res.status(404).json({ message: "Este link no existe." }); return null; }
  if (r.state === "expired") { res.status(410).json({ expired: true, platform: r.panel.platform }); return null; }
  return r;
}

// ── Lo común con tienda › Códigos (mismas respuestas, otra forma de entrar) ──

/** Ozark: opciones que el cliente puede pedir en esa cuenta (nunca «Restablecer contraseña»). */
export async function sendCodeOptions(account: InboxAccount, res: Response): Promise<void> {
  if (getAccountCodeSource(account.accountId) !== OZARK_ID) { res.json({ options: [] }); return; }
  if (accountInMaintenance(account.accountId)) { res.status(503).json({ message: OZARK_MAINT_MESSAGE }); return; }
  try {
    res.json({ options: await ozarkOptionsFor(account.platform) });
  } catch (err) {
    console.error("⚠️ opciones Ozark:", describeLookupError(err).message);
    res.status(502).json({ message: "No pudimos cargar las opciones ahora. Intenta de nuevo en un momento." });
  }
}

/** «Actualizar»: lanza la búsqueda y responde al toque; la página va leyendo la lista. */
export async function refreshAndSend(account: InboxAccount, req: Request, res: Response): Promise<void> {
  if (accountInMaintenance(account.accountId)) { res.status(503).json({ message: OZARK_MAINT_MESSAGE }); return; }
  const action = String(req.body?.action ?? "").slice(0, 80);
  if (getAccountCodeSource(account.accountId) === OZARK_ID) {
    const valid = !!action && await ozarkOptionValid(account.platform, action).catch(() => false);
    if (!valid) { res.status(400).json({ message: action ? "Esa opción no está disponible ahora. Elige otra." : "Elige primero qué necesitas." }); return; }
  }
  refreshClientInbox(account, action);
  res.json(clientInboxState(account));
}

export function sendInboxMail(account: InboxAccount, req: Request, res: Response): void {
  const html = clientInboxMail(account, Number(req.params.mailId));
  if (html === null) { res.status(404).json({ message: "Ese correo ya no está disponible." }); return; }
  res.json({ html });
}

// ═════════ CLIENTE (enlace permanente) ═════════

codePanelRoutes.get("/:token", (req, res) => {
  const r = load(req, res); if (!r) return;
  const a = r.account;
  const sourceId = getAccountCodeSource(a.accountId);
  res.json({
    platform: a.platform, email: a.email, profileName: a.profileName || "", expiresAt: a.expiresAt,
    is2fa: sourceId === TOTP_SOURCE_ID, needsOption: sourceId === OZARK_ID,
    maintenance: accountInMaintenance(a.accountId),
  });
});
codePanelRoutes.get("/:token/options", async (req, res) => {
  const r = load(req, res); if (r) await sendCodeOptions(r.account, res);
});
codePanelRoutes.get("/:token/inbox", (req, res) => {
  const r = load(req, res); if (r) res.json(clientInboxState(r.account));
});
codePanelRoutes.post("/:token/refresh", async (req, res) => {
  const r = load(req, res); if (r) await refreshAndSend(r.account, req, res);
});
codePanelRoutes.get("/:token/mail/:mailId", (req, res) => {
  const r = load(req, res); if (r) sendInboxMail(r.account, req, res);
});

// ═════════ ADMIN ═════════

// Bandeja de códigos por toda la suscripción (Accesos y Códigos › Link):
// GET los clientes de la cuenta; POST {phone} el enlace de uno de ellos.
codePanelAdminRoutes.get("/account/:id", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = Number(req.params.id);
  // Ozark: el cliente elige qué pide, así que no hay link de minutos (ver code-viewer).
  res.json({ ...panelClientsOf(id), onlyPermanent: getAccountCodeSource(id) === OZARK_ID, maintenance: accountInMaintenance(id) });
});
codePanelAdminRoutes.post("/account/:id", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const account = getAccountById(Number(req.params.id));
  const digits = String(req.body?.phone ?? "").replace(/\D/g, "").slice(-9);
  const client = account && digits.length === 9 ? panelClientsOf(account.id).clients.find(c => c.phone.replace(/\D/g, "").endsWith(digits)) : undefined;
  if (!account || !client) return res.status(404).json({ message: "Ese número no tiene un perfil vigente en esta cuenta." });
  const made = make(client.phone, account.id, account.platform);
  if (!made.url) return res.status(409).json({ message: made.reason });
  res.json({ url: made.url, ...client });
});

// POST /api/code-panels  {profileId} | {accountId, clientPhone}
codePanelAdminRoutes.post("/", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const profileId = Number(req.body?.profileId);
  if (Number.isInteger(profileId) && profileId > 0) {
    const profile = getProfileById(profileId);
    if (!profile) return res.status(404).json({ url: null, reason: "Perfil no encontrado." });
    if (profile.wholesalerId !== null) return res.json({ url: null, reason: "Es un perfil de mayorista." });
    const account = getAccountById(profile.accountId);
    if (!account) return res.status(404).json({ url: null, reason: "Cuenta no encontrada." });
    return res.json(make(profile.clientPhone, account.id, account.platform));
  }
  // Reemplazo manual (override): se busca la cuenta real por plataforma + correo.
  const platform = String(req.body?.platform ?? "").trim();
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const account = platform && email
    ? listAccountsByPlatform(platform).filter(a => a.email.trim().toLowerCase() === email).find(a => !!getAccountCodeSource(a.id))
    : null;
  if (!account) return res.json({ url: null, reason: "No hay una cuenta con códigos para ese reemplazo." });
  res.json(make(String(req.body?.clientPhone ?? ""), account.id, account.platform));
});
