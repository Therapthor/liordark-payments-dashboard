import { listClientCodesAccounts, getAccountCodeSource } from "../db/codes.repository";
import { createCodeLink, findOpenClientLink } from "../db/code-links.repository";
import { TOTP_SOURCE_ID } from "./codes-lookup.service";
import { codeWaitMinutes } from "./code-requests.service";
import { OZARK_ID, OZARK_WINDOW_SECONDS } from "./ozark.service";

// Consultas de código del CLIENTE con link propio (chat de Soporte y
// liordark.com/codigo). Sin límite por día (dic-2026): si ya hay una consulta
// abierta se reutiliza. La lista de 24 h con «Actualizar» vive en
// client-inbox.service.ts. Solo cuentas de ESE celular con fuente configurada.

export function clientCodesAccounts(phone: string) {
  const seen = new Set<number>();
  return listClientCodesAccounts(phone).filter(a => {
    if (seen.has(a.accountId)) return false;
    seen.add(a.accountId);
    return !!getAccountCodeSource(a.accountId);
  });
}

export type OpenCodeResult =
  | { ok: true; token: string; reused: boolean }
  | { ok: false; status: number; message: string };

export const OZARK_PICK_MESSAGE = "En esta cuenta tú eliges qué solicitas. Entra a liordark.com › Códigos, elige la opción en tu cuenta y toca «Actualizar».";

/** `action`: opción elegida por el cliente (solo cuentas Ozark; quien llama la valida antes con ozarkOptionValid). */
export function openClientCodeLink(phone: string, accountId: number, action = ""): OpenCodeResult {
  const account = clientCodesAccounts(phone).find(a => a.accountId === accountId);
  if (!account) return { ok: false, status: 404, message: "Esa cuenta no tiene códigos disponibles en tu perfil." };

  const open = findOpenClientLink(accountId, phone);
  if (open) return { ok: true, token: open.token, reused: true };

  const sourceId = getAccountCodeSource(accountId)!;
  const isTotp = sourceId === TOTP_SOURCE_ID;
  const isOzark = sourceId === OZARK_ID;
  if (isOzark) {
    if (!action) return { ok: false, status: 400, message: OZARK_PICK_MESSAGE };
  }
  // Ozark: el link dura lo que dura la búsqueda (~3 min 20 s) y se ve el temporizador.
  const minutes = isOzark ? OZARK_WINDOW_SECONDS / 60 : isTotp ? 2 : codeWaitMinutes(sourceId, account.platform) > 1 ? 8 : 5;
  const link = createCodeLink({
    accountId, email: account.email, sourceId, clientPhone: phone, createdBy: "client", minutes, action: isOzark ? action : "",
  });
  return { ok: true, token: link.token, reused: false };
}
