import { listClientCodesAccounts, getAccountCodeSource } from "../db/codes.repository";
import { createCodeLink, countClientLinksToday, findOpenClientLink } from "../db/code-links.repository";
import { TOTP_SOURCE_ID } from "./codes-lookup.service";
import { codeWaitMinutes } from "./code-requests.service";

// Consultas de código del CLIENTE (tienda › Códigos y chat de Soporte):
// mismas reglas en los dos lados. Máximo CODES_PER_ACCOUNT_PER_DAY por
// cuenta al día; si ya hay una consulta abierta se reutiliza (no gasta otra).
// Solo cuentas de ESE celular con fuente de códigos configurada.

export const CODES_PER_ACCOUNT_PER_DAY = 3;

export function clientCodesAccounts(phone: string) {
  const seen = new Set<number>();
  return listClientCodesAccounts(phone).filter(a => {
    if (seen.has(a.accountId)) return false;
    seen.add(a.accountId);
    return !!getAccountCodeSource(a.accountId);
  });
}

export type OpenCodeResult =
  | { ok: true; token: string; reused: boolean; remaining: number }
  | { ok: false; status: number; message: string };

export function openClientCodeLink(phone: string, accountId: number): OpenCodeResult {
  const account = clientCodesAccounts(phone).find(a => a.accountId === accountId);
  if (!account) return { ok: false, status: 404, message: "Esa cuenta no tiene códigos disponibles en tu perfil." };

  const used = countClientLinksToday(accountId, phone);
  const open = findOpenClientLink(accountId, phone);
  if (open) return { ok: true, token: open.token, reused: true, remaining: Math.max(0, CODES_PER_ACCOUNT_PER_DAY - used) };

  if (used >= CODES_PER_ACCOUNT_PER_DAY) {
    return {
      ok: false, status: 429,
      message: `Ya usaste tus ${CODES_PER_ACCOUNT_PER_DAY} consultas de hoy para esta cuenta. Mañana se renuevan; si es urgente, toca «Pedir más intentos hoy».`,
    };
  }

  const sourceId = getAccountCodeSource(accountId)!;
  const isTotp = sourceId === TOTP_SOURCE_ID;
  const minutes = isTotp ? 2 : codeWaitMinutes(sourceId, account.platform) > 1 ? 8 : 5;
  const link = createCodeLink({
    accountId, email: account.email, sourceId, clientPhone: phone, createdBy: "client", minutes,
  });
  return { ok: true, token: link.token, reused: false, remaining: CODES_PER_ACCOUNT_PER_DAY - used - 1 };
}
