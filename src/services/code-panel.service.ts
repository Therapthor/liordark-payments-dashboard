import { db } from "../db/db";
import { findCodePanel, updateCodePanelAccount, type CodePanel } from "../db/code-panels.repository";
import { clientCodesAccounts } from "./client-codes.service";
import { limaTodayISO } from "./access.service";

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

export type PanelHistoryItem = { kind: "code" | "link"; value: string | null; at: string };

/** Hallazgos de las últimas 24 h de este celular y esta cuenta (solo lee la BD). */
export function panelHistory(phone: string, accountId: number): PanelHistoryItem[] {
  const rows = db.prepare(`
    SELECT found_kind AS kind, found_value AS value, found_at AS at
    FROM code_searches
    WHERE account_id = ? AND substr(client_phone, -9) = ? AND status IN ('found', 'delivered')
      AND found_at IS NOT NULL AND found_at >= datetime('now', '-24 hours')
    ORDER BY found_at DESC LIMIT 50
  `).all(accountId, phone.replace(/\D/g, "").slice(-9)) as { kind: string; value: string; at: string }[];
  return rows.map(r => {
    const isLink = r.kind === "link";
    // Los enlaces de aprobación (Netflix) no se exponen en el historial.
    return { kind: isLink ? "link" : "code", value: isLink ? null : r.value, at: new Date(r.at.replace(" ", "T") + "Z").toISOString() };
  });
}
