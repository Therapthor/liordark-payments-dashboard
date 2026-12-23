import { findCodePanel, updateCodePanelAccount, type CodePanel } from "../db/code-panels.repository";
import { clientCodesAccounts } from "./client-codes.service";
import { limaTodayISO } from "./access.service";
import { getAccountById, getProfileById } from "../db/access.repository";
import { getAccountCodeSource, ADMIN_ONLY_CODE_SOURCES } from "../db/codes.repository";
import { getOrCreateCodePanel } from "../db/code-panels.repository";

const PANEL_BASE = "https://liordark.com/mis-codigos/";

/** Enlace del panel de códigos del cliente. Misma regla para el panel admin y las entregas del bot. */
export function makeCodePanelUrl(phone: string, accountId: number, platform: string): { url: string | null; reason?: string } {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.length < 9) return { url: null, reason: "El perfil no tiene celular." };
  const sourceId = getAccountCodeSource(accountId);
  if (!sourceId) return { url: null, reason: "La cuenta no tiene fuente de códigos." };
  if (ADMIN_ONLY_CODE_SOURCES.includes(sourceId)) return { url: null, reason: "Los códigos de esta cuenta son solo para ti." };
  const panel = getOrCreateCodePanel(digits, platform, accountId);
  return { url: PANEL_BASE + panel.token };
}

/** Para las rutas /api/stock: nunca lanza; "" si no hay enlace (mayorista, sin fuente, error). */
export function codesUrlForProfile(profileId: number | null | undefined): string {
  try {
    if (!profileId) return "";
    const profile = getProfileById(profileId);
    if (!profile || profile.wholesalerId !== null) return "";
    const account = getAccountById(profile.accountId);
    if (!account) return "";
    // Con «🔑 Código» apagado en esa cuenta el enlace abriría en «venció»: mejor no mandarlo.
    if (!clientCodesAccounts(profile.clientPhone).some(a => a.accountId === account.id)) return "";
    return makeCodePanelUrl(profile.clientPhone, account.id, account.platform).url ?? "";
  } catch { return ""; }
}

// Panel de códigos permanente: la vigencia se calcula en vivo con la fecha
// de vencimiento del CLIENTE (perfil: expires_override si existe; si no, la
// de la cuenta — ver listClientCodesAccounts). Mismo día del vencimiento = vencido.

type Account = ReturnType<typeof clientCodesAccounts>[number];

export type PanelResolution =
  | { state: "missing" }
  | { state: "expired"; panel: CodePanel }
  | { state: "active"; panel: CodePanel; account: Account };

const norm = (s: string) => s.trim().toUpperCase();

export function resolveCodePanel(token: string): PanelResolution {
  const panel = findCodePanel(token);
  if (!panel) return { state: "missing" };
  if (panel.revokedAt) return { state: "expired", panel };
  const today = limaTodayISO();
  const candidates = clientCodesAccounts(panel.clientPhone).filter(a => norm(a.platform) === norm(panel.platform));
  const vigentes = candidates.filter(a => a.expiresAt && a.expiresAt > today);
  const account = vigentes.find(a => a.accountId === panel.accountId) ?? vigentes[0];
  if (!account) return { state: "expired", panel };
  if (account.accountId !== panel.accountId) {
    updateCodePanelAccount(panel.token, account.accountId);
    panel.accountId = account.accountId;
  }
  return { state: "active", panel, account };
}
