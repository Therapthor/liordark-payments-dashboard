import { Router, type Request, type Response } from "express";
import { getAccountById, getProfileById, listAccountsByPlatform } from "../db/access.repository";
import { getAccountCodeSource, ADMIN_ONLY_CODE_SOURCES } from "../db/codes.repository";
import { getOrCreateCodePanel, CODE_PANEL_TOKEN_RE } from "../db/code-panels.repository";
import { countClientLinksToday, findOpenClientLink } from "../db/code-links.repository";
import { openClientCodeLink, CODES_PER_ACCOUNT_PER_DAY } from "../services/client-codes.service";
import { resolveCodePanel, panelHistory } from "../services/code-panel.service";
import { TOTP_SOURCE_ID, describeLookupError } from "../services/codes-lookup.service";
import { OZARK_ID, ozarkOptionsFor, ozarkOptionValid } from "../services/ozark.service";
import { requestClientCodesReset } from "../services/support-reports.service";
import { findOpenTicketForAccount } from "../db/support-tickets.repository";
import { emitDashboardEvent } from "../utils/live-events.util";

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

codePanelRoutes.get("/:token", (req, res) => {
  const r = load(req, res); if (!r) return;
  const { panel, account } = r;
  const phone = panel.clientPhone;
  const sourceId = getAccountCodeSource(account.accountId);
  const used = countClientLinksToday(account.accountId, phone);
  const open = findOpenClientLink(account.accountId, phone);
  res.json({
    platform: account.platform,
    email: account.email,
    profileName: account.profileName || "",
    expiresAt: account.expiresAt,
    is2fa: sourceId === TOTP_SOURCE_ID,
    needsOption: sourceId === OZARK_ID,
    used, limit: CODES_PER_ACCOUNT_PER_DAY, remaining: Math.max(0, CODES_PER_ACCOUNT_PER_DAY - used),
    openUrl: open ? "/codigo/" + open.token + "?from=panel&p=" + panel.token : null,
    resetRequested: !!findOpenTicketForAccount(phone, account.platform, account.email, "codes"),
    history: panelHistory(phone, account.accountId),
  });
});

codePanelRoutes.get("/:token/options", async (req, res) => {
  const r = load(req, res); if (!r) return;
  if (getAccountCodeSource(r.account.accountId) !== OZARK_ID) return res.json({ options: [] });
  try {
    res.json({ options: await ozarkOptionsFor(r.account.platform) });
  } catch (err) {
    console.error("⚠️ opciones Ozark (panel):", describeLookupError(err).message);
    res.status(502).json({ message: "No pudimos cargar las opciones ahora. Intenta de nuevo en un momento." });
  }
});

codePanelRoutes.post("/:token/open", async (req, res) => {
  const r = load(req, res); if (!r) return;
  const { panel, account } = r;
  const action = String(req.body?.action ?? "").slice(0, 80);
  if (getAccountCodeSource(account.accountId) === OZARK_ID && action && !(await ozarkOptionValid(account.platform, action))) {
    return res.status(400).json({ message: "Esa opción no está disponible. Elige otra de la lista." });
  }
  const o = openClientCodeLink(panel.clientPhone, account.accountId, action);
  if (!o.ok) return res.status(o.status).json({ message: o.message });
  res.json({ url: "/codigo/" + o.token + "?from=panel&p=" + panel.token, reused: o.reused, ...(o.reused ? {} : { remaining: o.remaining }) });
});

codePanelRoutes.post("/:token/reset-request", (req, res) => {
  const r = load(req, res); if (!r) return;
  const { panel, account } = r;
  const remaining = CODES_PER_ACCOUNT_PER_DAY - countClientLinksToday(account.accountId, panel.clientPhone);
  if (remaining > 0) {
    return res.status(409).json({ message: `Todavía te quedan ${remaining} ${remaining === 1 ? "intento" : "intentos"} hoy 👍.` });
  }
  const result = requestClientCodesReset(panel.clientPhone, account.accountId);
  if (!result.ok) return res.status(result.status).json({ message: result.message });
  emitDashboardEvent({ type: "support_report", id: result.ticket.id, platform: result.ticket.platform });
  res.status(201).json({ ok: true });
});

// ═════════ ADMIN ═════════

const PANEL_BASE = "https://liordark.com/mis-codigos/";

function make(phone: string, accountId: number, platform: string): { url: string | null; reason?: string } {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.length < 9) return { url: null, reason: "El perfil no tiene celular." };
  const sourceId = getAccountCodeSource(accountId);
  if (!sourceId) return { url: null, reason: "La cuenta no tiene fuente de códigos." };
  if (ADMIN_ONLY_CODE_SOURCES.includes(sourceId)) return { url: null, reason: "Los códigos de esta cuenta son solo para ti." };
  const panel = getOrCreateCodePanel(digits, platform, accountId);
  return { url: PANEL_BASE + panel.token };
}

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
