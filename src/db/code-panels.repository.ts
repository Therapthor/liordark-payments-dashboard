import crypto from "crypto";
import { db } from "./db";

// Paneles de códigos permanentes (liordark.com/mis-codigos/<token>).
// Uno por celular + plataforma. No guarda vigencia: se calcula en vivo.

export type CodePanel = { token: string; clientPhone: string; platform: string; accountId: number; createdAt: string; revokedAt: string | null };

const TOKEN_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
export const CODE_PANEL_TOKEN_RE = /^[A-Za-z0-9]{22,40}$/;

function toPanel(r: any): CodePanel {
  return { token: r.token, clientPhone: r.client_phone, platform: r.platform, accountId: r.account_id, createdAt: r.created_at, revokedAt: r.revoked_at ?? null };
}

export function findCodePanel(token: string): CodePanel | null {
  if (!CODE_PANEL_TOKEN_RE.test(token)) return null;
  const r = db.prepare(`SELECT * FROM code_panels WHERE token = ?`).get(token);
  return r ? toPanel(r) : null;
}

/** Devuelve el panel de ese celular + plataforma (lo crea si no existe o estaba revocado). */
export function getOrCreateCodePanel(clientPhone: string, platform: string, accountId: number): CodePanel {
  const phone = clientPhone.replace(/\D/g, "").slice(-9);
  const plat = platform.trim().toUpperCase();
  const existing = db.prepare(
    `SELECT * FROM code_panels WHERE client_phone = ? AND platform = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`
  ).get(phone, plat);
  if (existing) {
    const p = toPanel(existing);
    if (p.accountId !== accountId) updateCodePanelAccount(p.token, accountId);
    return { ...p, accountId };
  }
  let token = "";
  for (let i = 0; i < 24; i++) token += TOKEN_CHARS[crypto.randomInt(TOKEN_CHARS.length)];
  db.prepare(`INSERT INTO code_panels (token, client_phone, platform, account_id) VALUES (?, ?, ?, ?)`).run(token, phone, plat, accountId);
  return findCodePanel(token) as CodePanel;
}

export function updateCodePanelAccount(token: string, accountId: number): void {
  db.prepare(`UPDATE code_panels SET account_id = ? WHERE token = ?`).run(accountId, token);
}
