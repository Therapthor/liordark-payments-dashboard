import crypto from "crypto";
import { Router } from "express";
import { env } from "../config/env";
import { emitDashboardEvent } from "../utils/live-events.util";
import {
  createCustomer,
  findCustomerByPhone,
  findCustomerById,
  findCustomerByEmail,
  markCustomerEmailVerified,
  isCustomerSuspended,
  normalizeCustomerPhone,
  customerLockoutStatus,
  recordCustomerLoginFailure,
  recordCustomerLoginSuccess,
  rememberCustomerPlain,
  resetCustomerPin,
  setCustomerEmail,
  newPlaceholderPhone,
  type Customer,
  hasUsableEmail,
} from "../db/customer.repository";
import {
  checkPassword,
  issueCustomerSession,
  customerIdFromRequest,
  staleSessionCustomerId,
  networkOf,
  CUSTOMER_SESSION_COOKIE,
  hashPassword,
  requireCustomerSession,
  type RequestWithCustomer,
} from "../services/customer-auth.service";
import { db } from "../db/db";
import { allowSend, allowVerify, allowHits, maskEmailDots, issueCode, verifyCode, newTicket, noteEnter, liveEnterTicket, pendingRegistration, pendingMerge, RESEND_COOLDOWN_SEC, type Gate } from "../services/email-login.service";
import { mergeCustomers, mergeSummary, emailIsDead } from "../services/customer-merge.service";
import { sendEmail, maskEmail } from "../services/email.service";
import { deliveryStateForTicket } from "../services/resend-webhook.service";
import { isPhoneBlocked, isIpBlocked, countRegistrationsFromIp, logRegistration, ipLoginFailures, setIpLoginFailures, phoneHasAccounts, hasLoginPass, rememberLoginFailureIp } from "../db/security.repository";
import { checkLockout, nextCustomerLockoutState, lockoutDurationText } from "../services/login-lockout.service";
import { clientIp, isPublicIp } from "../services/security.service";
import { oneAtATime, phoneKey } from "../utils/one-at-a-time.util";
import { isSafeEmail } from "../utils/email.util";
import { isInternalPhone } from "../utils/phone.util";
import { createPinLink, PIN_EMAIL_LINK_MINUTES } from "../db/pin-links.repository";
import { allowSmsSend, issueSmsCode, verifySmsCode, consumeResetToken, peekResetToken, smsAvailable, SMS_RESEND_SEC } from "../services/sms-pin-reset.service";
import { unlockCustomerLogin } from "../services/login-unlock.service";
import { revokeCustomerSessions } from "../db/security.repository";
import { hasPendingUnlockRequest, countUnlockRequestsFromIp, createUnlockRequest, unlockIpHash } from "../db/login-unlock-requests.repository";
import { sendWelcomeEmail, pinResetEmail, emailChangedNotice } from "../services/customer-update-email.service";

const router = Router();
const pinLock = oneAtATime(phoneKey);

/** Sesión larga (180 días) ligada a este dispositivo y a su red; ver customer-auth.service.ts. */
function setSessionCookie(req: import("express").Request, res: import("express").Response, customerId: number): void {
  issueCustomerSession(req, res, customerId);
}

// ─────────────────────────────────────────────────────────────
// ENTRAR A LA TIENDA
//  · Cliente nuevo: se registra con CORREO (+ celular, que une sus cuentas)
//    y activa con un código de 4 dígitos que le llega al correo.
//  · Con correo verificado: correo → código → sesión larga (30 días).
//  · Cliente antiguo (celular + PIN): sigue entrando con su PIN hasta que
//    verifique un correo; ahí el celular + PIN se desactiva.
// ─────────────────────────────────────────────────────────────

// Número bloqueado (baneo del admin) — no entra ni se vuelve a registrar.
const HELP = "Si necesitas ayuda, escríbenos desde Soporte en la tienda.";
const BLOCKED_MESSAGE = `Este número fue bloqueado por seguridad. ${HELP}`;
// Cuentas nuevas por IP en 24 h (evita crear números en serie).
const MAX_REGISTRATIONS_PER_IP = 3;
const USE_EMAIL_MESSAGE = "Ahora entras con tu correo: te enviamos un código de 4 dígitos cada vez que entras.";
const SUSPENDED_MESSAGE = "Tu cuenta está suspendida temporalmente. Contáctanos si es un error.";
const LOGIN_GENERIC = "Si el correo está registrado, te enviamos un código. Revisa también la carpeta de spam.";
const BAD_CODE = "Código incorrecto o vencido. Usa el último que te enviamos o pide uno nuevo.";

function lockedMessage(retryAfterSeconds: number): string {
  return `Por seguridad tu acceso quedó bloqueado por ${lockoutDurationText(retryAfterSeconds)}. ${HELP}`;
}

/** IP bloqueada por un ataque o por demasiados intentos fallidos. */
function ipLockedResponse(req: import("express").Request): { status: number; message: string } | null {
  const ip = clientIp(req);
  if (!isPublicIp(ip)) return null;
  if (isIpBlocked(ip)) return { status: 403, message: `Por seguridad, el acceso desde esta conexión está bloqueado. ${HELP}` };
  const lock = checkLockout(ipLoginFailures(ip).lockedUntil);
  if (lock.locked) return { status: 429, message: lockedMessage(lock.retryAfterSeconds) };
  return null;
}

function recordIpFailure(req: import("express").Request, phone: string): void {
  const ip = clientIp(req);
  if (!isPublicIp(ip)) return;
  const { failedLoginCount, lockedUntil } = nextCustomerLockoutState(ipLoginFailures(ip).count);
  setIpLoginFailures(ip, failedLoginCount, lockedUntil);
  // Para que «Quitar bloqueo» en el panel limpie también esta conexión.
  rememberLoginFailureIp("cliente", phone, ip);
}

/** Tras un intento fallido: ¿quedó bloqueado el número o la IP? (con pase del admin, solo el número) */
function lockAfterFailure(req: import("express").Request, phone: string, pass: boolean): string | null {
  const byPhone = customerLockoutStatus(phone);
  if (byPhone.locked) return lockedMessage(byPhone.retryAfterSeconds);
  const ip = clientIp(req);
  if (!pass && isPublicIp(ip)) {
    const byIp = checkLockout(ipLoginFailures(ip).lockedUntil);
    if (byIp.locked) return lockedMessage(byIp.retryAfterSeconds);
  }
  return null;
}

function cleanNewEmail(raw: unknown): string | null {
  const email = String(raw ?? "").trim().toLowerCase();
  return email && isSafeEmail(email) ? email : null;
}

/** Celular de Perú: 9 dígitos que empiezan con 9 (con o sin 51). */
function cleanPhone(raw: unknown): string | null {
  const d = normalizeCustomerPhone(String(raw ?? ""));
  const last9 = d.slice(-9);
  if (!(d.length === 9 || (d.length === 11 && d.startsWith("51"))) || !/^9\d{8}$/.test(last9)) return null;
  return d;
}

function gateResponse(res: import("express").Response, gate: Extract<Gate, { ok: false }>): void {
  if (gate.reason === "cooldown") {
    res.status(429).json({ message: `Espera ${gate.retryAfterSec} s para pedir otro código.`, retryAfterSeconds: gate.retryAfterSec });
  } else {
    res.status(429).json({ message: "Pediste demasiados códigos. Prueba de nuevo en una hora.", retryAfterSeconds: gate.retryAfterSec });
  }
}

function registrationDenied(req: import("express").Request, phone: string): string | null {
  // Un número que ya tiene cuentas con nosotros (compró por WhatsApp) no se
  // puede "reclamar" registrándolo en la web: cualquiera podría poner el
  // número de otro cliente y ver sus cuentas. Lo activa el equipo de soporte.
  if (phoneHasAccounts(phone)) {
    return "Este celular ya tiene cuentas con nosotros. Para activar tu acceso escríbenos desde Soporte en la tienda y te ayudamos.";
  }
  const ip = clientIp(req);
  if (!isPublicIp(ip)) return null; // sin IP real del cliente no se aplica regla por IP
  if (isIpBlocked(ip)) return `No se pueden crear cuentas nuevas desde esta conexión. ${HELP}`;
  if (countRegistrationsFromIp(ip) >= MAX_REGISTRATIONS_PER_IP) return `Se crearon demasiadas cuentas desde esta conexión hoy. ${HELP}`;
  return null;
}

/** ¿Se puede registrar este correo + celular? Devuelve el motivo si no. */
function registrationConflict(email: string, phone: string): { status: number; message: string } | null {
  if (findCustomerByEmail(email)) {
    return { status: 409, message: "Ese correo ya tiene una cuenta. Toca «Entrar» y pide tu código con ese correo." };
  }
  const byPhone = findCustomerByPhone(phone);
  if (byPhone) {
    return byPhone.phoneLoginOff
      ? { status: 409, message: "Ese celular ya tiene una cuenta. Entra con el correo que usaste al crearla." }
      : { status: 409, message: "Ese celular ya tiene cuenta. Toca «Entrar» y elige «Ya compré antes (celular y PIN)»." };
  }
  return null;
}


// ═════════ INGRESAR: un solo flujo (correo o celular → código de 4 dígitos) ═════════
//
//  POST /enter {id}              id = correo o celular.
//       {phone, email}           2.º paso cuando el celular no tiene correo.
//       {again:true}             «Confirma que eres tú» (dispositivo o red nuevos).
//  → { step:"code", ticket, maskedEmail?, resendInSeconds }  o  { step:"email" }
//  POST /enter-resend {ticket}   POST /enter-verify {ticket, code}
//
//  · Correo: SIEMPRE se envía el código (exista o no la cuenta) y se responde
//    igual; la cuenta nueva se crea recién al verificar. No se delata nada.
//  · Celular con correo: el código va a ESE correo y se devuelve tapado
//    («ju•••@gmail.com»). Celular sin correo, o que no existe: responde
//    «pide correo»; al verificar se asocia el correo a ese celular si el
//    cliente existe, y si no, se crea la cuenta solo con el correo.
//  · Quien aún entraba con PIN queda en solo-correo (markCustomerEmailVerified
//    apaga phone_login_off).
// ───────────────────────────────────────────────────────────────────────────

const SMS_FAIL = "No pudimos enviar el SMS, escríbenos por WhatsApp.";
const MAX_PHONE_LOOKUPS_PER_IP_HOUR = 12; // evita recorrer números para ver sus correos tapados
const MAX_ATTACH_PER_IP_HOUR = 4;         // asociar un correo a un celular sin correo
const MAX_ATTACH_PER_PHONE_HOUR = 3;

/** Los que entran solo con correo no tienen celular: guardan uno interno que nunca coincide con uno real (empieza con 000). */
const isPlaceholderPhone = isInternalPhone;

type CodeStart = { ok: true; ticket: string; maskedEmail?: string; resendIn?: number } | { ok: false; status: number; body: Record<string, unknown> };

async function startCode(req: import("express").Request, email: string, extra: { phone?: string; customerId?: number | undefined }, masked: boolean): Promise<CodeStart> {
  const network = networkOf(clientIp(req));
  const gate = allowSend(email, clientIp(req));
  if (!gate.ok) {
    // Ya tiene un código vigente en su correo: se le lleva a escribirlo, en vez de hacerlo esperar.
    const live = liveEnterTicket(email, network, extra.customerId ?? null, extra.phone ?? "");
    if (live) return { ok: true, ticket: live, resendIn: gate.reason === "cooldown" ? gate.retryAfterSec : RESEND_COOLDOWN_SEC, ...(masked ? { maskedEmail: maskEmailDots(email) } : {}) };
    const body = gate.reason === "cooldown"
      ? { message: `Espera ${gate.retryAfterSec} s para pedir otro código.`, retryAfterSeconds: gate.retryAfterSec }
      : { message: "Pediste demasiados códigos. Prueba de nuevo en una hora.", retryAfterSeconds: gate.retryAfterSec };
    return { ok: false, status: 429, body };
  }
  const ticket = newTicket();
  const sent = await issueCode({ purpose: "register", email, phone: extra.phone ?? "", customerId: extra.customerId, ticket });
  if (!sent) return { ok: false, status: 502, body: { message: "No pudimos enviar el correo ahora. Intenta de nuevo en un momento." } };
  noteEnter(email, network);
  return { ok: true, ticket, ...(masked ? { maskedEmail: maskEmailDots(email) } : {}) };
}

router.post("/enter", async (req, res) => {
  const ipLock = ipLockedResponse(req);
  if (ipLock) return res.status(ipLock.status).json({ message: ipLock.message });
  const ip = clientIp(req);
  const reply = (r: CodeStart) => r.ok
    ? res.json({ ok: true, step: "code", ticket: r.ticket, ...(r.maskedEmail ? { maskedEmail: r.maskedEmail } : {}), resendInSeconds: r.resendIn ?? RESEND_COOLDOWN_SEC })
    : res.status(r.status).json(r.body);

  // «Confirma que eres tú»: dispositivo o red nuevos → código al correo de la cuenta.
  if (req.body?.again) {
    const id = staleSessionCustomerId(req);
    const c = id ? findCustomerById(id) : null;
    if (!c || !c.email || isCustomerSuspended(c) || isPhoneBlocked(c.phone)) {
      return res.status(401).json({ message: "Escribe tu correo o celular para ingresar.", restart: true });
    }
    return reply(await startCode(req, c.email, { customerId: c.id }, true));
  }

  const rawId = String(req.body?.id ?? "").trim().slice(0, 200);
  const rawPhone = req.body?.phone !== undefined ? cleanPhone(req.body.phone) : null;
  const rawEmail = req.body?.email !== undefined ? cleanNewEmail(req.body.email) : null;

  // 2.º paso del celular: {phone, email}
  if (req.body?.phone !== undefined && req.body?.email !== undefined) {
    if (!rawPhone) return res.status(400).json({ message: "Escribe tu celular de 9 dígitos (empieza con 9)." });
    if (!rawEmail) return res.status(400).json({ message: "Ese correo no es válido. Revísalo." });
    if (isPhoneBlocked(rawPhone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
    const existing = findCustomerByPhone(rawPhone);
    if (existing && (isCustomerSuspended(existing) || (existing.email && !emailIsDead(existing.email)))) {
      // Ese celular ya tiene un correo que funciona (o está suspendido): no se puede poner otro desde aquí.
      // Si su correo está bloqueado por Resend (no le llega nada), sí se acepta uno nuevo: queda en el MISMO registro.
      return res.status(409).json({ message: "Ese celular ya tiene un correo. Escribe tu celular de nuevo para recibir el código allí." });
    }
    if (existing) {
      // Cliente antiguo sin correo: registra su correo y entra con el código que llega ahí
      // (decisión del dueño: sin SMS). Con topes para que no se recorran celulares.
      if (!(allowHits("attach-ip", ip || "?", MAX_ATTACH_PER_IP_HOUR) && allowHits("attach-phone", rawPhone.slice(-9), MAX_ATTACH_PER_PHONE_HOUR))) {
        return res.status(429).json({ message: "Demasiados intentos. Prueba de nuevo en una hora o escríbenos en Soporte." });
      }
    }
    return reply(await startCode(req, rawEmail, { phone: existing ? existing.phone : "" }, false));
  }

  if (!rawId) return res.status(400).json({ message: "Escribe tu correo o tu celular." });

  // Correo
  if (rawId.includes("@")) {
    const email = cleanNewEmail(rawId);
    if (!email) return res.status(400).json({ message: "Ese correo no es válido. Revísalo." });
    const c = findCustomerByEmail(email);
    if (c && (isCustomerSuspended(c) || isPhoneBlocked(c.phone))) {
      // Misma respuesta que si todo fuera bien (no se delata), pero no se envía nada.
      return res.json({ ok: true, step: "code", ticket: newTicket(), resendInSeconds: RESEND_COOLDOWN_SEC });
    }
    return reply(await startCode(req, email, { customerId: c?.id }, false));
  }

  // Celular
  const phone = cleanPhone(rawId);
  if (!phone) return res.status(400).json({ message: "Escribe un correo o un celular de 9 dígitos (empieza con 9)." });
  if (!allowHits("phone-lookup-ip", ip || "?", MAX_PHONE_LOOKUPS_PER_IP_HOUR)) {
    return res.status(429).json({ message: "Demasiados intentos. Prueba de nuevo en una hora." });
  }
  if (isPhoneBlocked(phone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
  const c = findCustomerByPhone(phone);
  if (c && isCustomerSuspended(c)) return res.status(403).json({ message: SUSPENDED_MESSAGE });
  if (!c) return res.json({ ok: true, step: "email", phone: phone.slice(-9) });
  // Celular antiguo sin correo, o con un correo que Resend bloquea (el código no llegaría): se le pide
  // un correo nuevo. La respuesta es la misma en los dos casos: no se delata nada del correo guardado.
  if (!c.email || emailIsDead(c.email)) return res.json({ ok: true, step: "email", phone: phone.slice(-9) });
  return reply(await startCode(req, c.email, { customerId: c.id }, true));
});

// POST /enter-sms-verify {phone, code} → {smsToken}: el celular demostró que es suyo; ahora se pide el correo.
router.post("/enter-sms-verify", (req, res) => {
  const phone = cleanPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ message: BAD_CODE });
  if (!allowVerify("entersms:" + phone.slice(-9), clientIp(req))) {
    return res.status(429).json({ message: "Demasiados intentos. Espera un rato y vuelve a probar." });
  }
  const result = verifySmsCode(phone, String(req.body?.code ?? ""));
  if (!result.ok) {
    return res.status(400).json({
      message: result.reason === "locked" ? "Demasiados intentos con ese código. Toca «Reenviar» para recibir uno nuevo." : BAD_CODE,
      locked: result.reason === "locked",
    });
  }
  res.json({ ok: true, smsToken: result.resetToken });
});

router.post("/enter-resend", async (req, res) => {
  const ticket = String(req.body?.ticket ?? "");
  const pending = pendingRegistration(ticket);
  if (!pending) return res.status(410).json({ message: "Tu código venció. Vuelve a empezar.", expired: true });
  const gate = allowSend(pending.email, clientIp(req));
  if (!gate.ok) return gateResponse(res, gate);
  const row = db.prepare(`SELECT customer_id FROM email_codes WHERE purpose = 'register' AND ticket = ? ORDER BY id DESC LIMIT 1`).get(ticket) as { customer_id: number | null } | undefined;
  const sent = await issueCode({ purpose: "register", email: pending.email, phone: pending.phone, customerId: row?.customer_id ?? undefined, ticket });
  if (!sent) return res.status(502).json({ message: "No pudimos enviar el correo ahora. Intenta de nuevo en un momento." });
  res.json({ ok: true, resendInSeconds: RESEND_COOLDOWN_SEC });
});

// GET /enter-status?ticket=… → { state } del último correo de ESE ticket (solo el estado: sin
// direcciones ni datos). Un ticket que no existe responde igual que uno recién creado.
const statusHits = new Map<string, { n: number; since: number }>();
function allowStatusPoll(key: string, max: number): boolean {
  const now = Date.now();
  if (statusHits.size > 5000) for (const [k, v] of statusHits) if (now - v.since > 10 * 60_000) statusHits.delete(k);
  const cur = statusHits.get(key);
  if (!cur || now - cur.since > 10 * 60_000) { statusHits.set(key, { n: 1, since: now }); return true; }
  return ++cur.n <= max;
}
router.get("/enter-status", (req, res) => {
  const ticket = String(req.query.ticket ?? "");
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(ticket)) return res.json({ state: "sending" });
  if (!allowStatusPoll("t:" + ticket, 200) || !allowStatusPoll("ip:" + clientIp(req), 1500)) {
    return res.status(429).json({ message: "Muchas consultas.", retryAfterSeconds: 30 });
  }
  res.json({ state: deliveryStateForTicket(ticket) });
});

router.post("/enter-verify", async (req, res) => {
  const ticket = String(req.body?.ticket ?? "");
  if (!pendingRegistration(ticket)) return res.status(410).json({ message: "Tu código venció. Vuelve a empezar.", expired: true });
  if (!allowVerify("ticket:" + ticket, clientIp(req))) {
    return res.status(429).json({ message: "Demasiados intentos. Espera un rato y vuelve a probar." });
  }
  const result = verifyCode({ purpose: "register", ticket }, String(req.body?.code ?? ""));
  if (!result.ok) {
    return res.status(400).json({
      message: result.reason === "locked" ? "Demasiados intentos con ese código. Toca «Reenviar» para recibir uno nuevo." : BAD_CODE,
      locked: result.reason === "locked",
    });
  }
  const { email, phone, customerId } = result.row;

  // ¿Quién es? Primero la cuenta a la que se envió el código; luego el celular (si no tiene correo, o su
  // correo está bloqueado por Resend); luego la dueña de ese correo; si no hay ninguna, es cliente nuevo.
  let customer: Customer | null = customerId ? findCustomerById(customerId) : null;
  let created = false;
  if (!customer) {
    const owner = findCustomerByEmail(email);
    const byPhone = phone ? findCustomerByPhone(phone) : null;
    const phoneUsable = !!byPhone && !isInternalPhone(byPhone.phone) && (!byPhone.email || byPhone.email === email || emailIsDead(byPhone.email));
    if (byPhone && phoneUsable) {
      if (isCustomerSuspended(byPhone)) return res.status(403).json({ message: SUSPENDED_MESSAGE });
      if (isPhoneBlocked(byPhone.phone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
      if (owner && owner.id !== byPhone.id && isInternalPhone(owner.phone)) {
        // El correo nuevo ya tenía un registro «solo correo»: se une al del celular (no se crean dos).
        if (isCustomerSuspended(owner)) return res.status(403).json({ message: SUSPENDED_MESSAGE });
        const merged = mergeCustomers(byPhone.id, owner.id);
        if (!merged.ok) return res.status(merged.status).json({ message: merged.message });
        customer = merged.keep;
      } else {
        customer = owner && owner.id !== byPhone.id ? owner : byPhone; // correo de otro cliente con celular: entra a ese
      }
    } else {
      customer = owner;
    }
  }
  if (customer) {
    if (isCustomerSuspended(customer)) return res.status(403).json({ message: SUSPENDED_MESSAGE });
    if (isPhoneBlocked(customer.phone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
  } else {
    const ip = clientIp(req);
    if (isPublicIp(ip) && isIpBlocked(ip)) return res.status(403).json({ message: `No se pueden crear cuentas nuevas desde esta conexión. ${HELP}` });
    if (isPublicIp(ip) && countRegistrationsFromIp(ip) >= MAX_REGISTRATIONS_PER_IP) {
      return res.status(403).json({ message: `Se crearon demasiadas cuentas desde esta conexión hoy. ${HELP}` });
    }
    try {
      customer = createCustomer(newPlaceholderPhone(), await hashPassword(crypto.randomBytes(18).toString("base64url")), "", true);
    } catch {
      return res.status(500).json({ message: "No pudimos crear tu cuenta ahora. Intenta de nuevo." });
    }
    db.prepare(`UPDATE customers SET pin_recovery = 'not_found' WHERE id = ?`).run(customer.id); // no hay PIN que buscar
    created = true;
  }
  // El código llegó a ese correo: queda confirmado y el ingreso con celular + PIN se apaga.
  // Si el correo guardado estaba bloqueado por Resend, lo reemplaza el que acaba de confirmar.
  const mailTo = !customer.email || (customer.email !== email && emailIsDead(customer.email)) ? email : customer.email;
  if (!customer.emailVerified || !customer.phoneLoginOff || customer.email !== mailTo) {
    const owner = findCustomerByEmail(mailTo);
    if (!owner || owner.id === customer.id) customer = markCustomerEmailVerified(customer.id, mailTo) ?? customer;
  }
  if (created) {
    sendWelcomeEmail(customer);
    logRegistration(clientIp(req));
    emitDashboardEvent({ type: "customer_registered", phone: customer.phone, isGuest: true });
  }
  recordCustomerLoginSuccess(customer.phone);
  setSessionCookie(req, res, customer.id);
  res.json({ ok: true, created });
});

// ═════════ Registro con correo ═════════

// POST /register — correo + celular → se manda el código; la cuenta se crea
// recién al activar (así nadie "ocupa" un celular ajeno sin tener su correo).
router.post("/register", async (req, res) => {
  const email = cleanNewEmail(req.body?.email);
  const phone = cleanPhone(req.body?.phone);
  if (!email) return res.status(400).json({ message: "Ese correo no es válido. Revísalo." });
  if (!phone) return res.status(400).json({ message: "Escribe tu celular de 9 dígitos (empieza con 9)." });
  if (isPhoneBlocked(phone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
  const conflict = registrationConflict(email, phone);
  if (conflict) return res.status(conflict.status).json({ message: conflict.message });
  const denied = registrationDenied(req, phone);
  if (denied) return res.status(403).json({ message: denied });

  const gate = allowSend(email, clientIp(req));
  if (!gate.ok) return gateResponse(res, gate);
  const ticket = newTicket();
  const sent = await issueCode({ purpose: "register", email, phone, ticket });
  if (!sent) return res.status(502).json({ message: "No pudimos enviar el correo ahora. Intenta de nuevo en un momento." });
  res.json({ ok: true, ticket, maskedEmail: maskEmail(email), resendInSeconds: RESEND_COOLDOWN_SEC });
});

// POST /register/resend — mismo correo, código nuevo (espera de 60 s).
router.post("/register/resend", async (req, res) => {
  const ticket = String(req.body?.ticket ?? "");
  const pending = pendingRegistration(ticket);
  if (!pending) return res.status(410).json({ message: "Tu registro venció. Empieza de nuevo.", expired: true });
  const conflict = registrationConflict(pending.email, pending.phone);
  if (conflict) return res.status(conflict.status).json({ message: conflict.message });
  const gate = allowSend(pending.email, clientIp(req));
  if (!gate.ok) return gateResponse(res, gate);
  const sent = await issueCode({ purpose: "register", email: pending.email, phone: pending.phone, ticket });
  if (!sent) return res.status(502).json({ message: "No pudimos enviar el correo ahora. Intenta de nuevo en un momento." });
  res.json({ ok: true, maskedEmail: maskEmail(pending.email), resendInSeconds: RESEND_COOLDOWN_SEC });
});

// POST /register/edit — se equivocó al escribir el correo: lo corrige y se manda un código nuevo.
router.post("/register/edit", async (req, res) => {
  const ticket = String(req.body?.ticket ?? "");
  const pending = pendingRegistration(ticket);
  if (!pending) return res.status(410).json({ message: "Tu registro venció. Empieza de nuevo.", expired: true });
  const email = cleanNewEmail(req.body?.email);
  if (!email) return res.status(400).json({ message: "Ese correo no es válido. Revísalo." });
  const conflict = registrationConflict(email, pending.phone);
  if (conflict) return res.status(conflict.status).json({ message: conflict.message });
  const gate = allowSend(email, clientIp(req));
  if (!gate.ok) return gateResponse(res, gate);
  const sent = await issueCode({ purpose: "register", email, phone: pending.phone, ticket });
  if (!sent) return res.status(502).json({ message: "No pudimos enviar el correo ahora. Intenta de nuevo en un momento." });
  res.json({ ok: true, maskedEmail: maskEmail(email), resendInSeconds: RESEND_COOLDOWN_SEC });
});

// POST /register/verify — el código correcto crea la cuenta y abre la sesión.
router.post("/register/verify", async (req, res) => {
  const ticket = String(req.body?.ticket ?? "");
  const pending = pendingRegistration(ticket);
  if (!pending) return res.status(410).json({ message: "Tu registro venció. Empieza de nuevo.", expired: true });
  if (!allowVerify("ticket:" + ticket, clientIp(req))) {
    return res.status(429).json({ message: "Demasiados intentos. Espera un rato y vuelve a probar." });
  }
  const result = verifyCode({ purpose: "register", ticket }, String(req.body?.code ?? ""));
  if (!result.ok) {
    return res.status(400).json({
      message: result.reason === "locked" ? "Demasiados intentos con ese código. Toca «Reenviar código» para recibir uno nuevo." : BAD_CODE,
      locked: result.reason === "locked",
    });
  }
  const { email, phone } = result.row;
  if (isPhoneBlocked(phone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
  const conflict = registrationConflict(email, phone);
  if (conflict) return res.status(conflict.status).json({ message: conflict.message });
  const denied = registrationDenied(req, phone);
  if (denied) return res.status(403).json({ message: denied });

  // Sin PIN: la contraseña guardada es una al azar que nadie conoce.
  let customer;
  try {
    customer = createCustomer(phone, await hashPassword(crypto.randomBytes(18).toString("base64url")), "", true);
  } catch {
    return res.status(409).json({ message: "Ese celular ya tiene una cuenta." });
  }
  db.prepare(`UPDATE customers SET pin_recovery = 'not_found' WHERE id = ?`).run(customer.id); // no hay PIN que buscar
  const verified = markCustomerEmailVerified(customer.id, email) ?? customer;
  sendWelcomeEmail(verified);
  logRegistration(clientIp(req));
  emitDashboardEvent({ type: "customer_registered", phone: customer.phone, isGuest: true });
  setSessionCookie(req, res, customer.id);
  res.json({ ok: true, phone: customer.phone, created: true });
});

// ═════════ Entrar con correo + código ═════════

// POST /login-code — «Entrar»: si el correo está registrado y verificado, le
// llega un código. Responde siempre lo mismo (no delata quién es cliente).
router.post("/login-code", async (req, res) => {
  const email = cleanNewEmail(req.body?.email);
  if (!email) return res.status(400).json({ message: "Escribe un correo válido." });
  const ipLock = ipLockedResponse(req);
  if (ipLock) return res.status(ipLock.status).json({ message: ipLock.message });
  const gate = allowSend(email, clientIp(req));
  if (!gate.ok) return gateResponse(res, gate);

  const customer = findCustomerByEmail(email);
  // También a correos guardados SIN verificar (los puso Soporte, o el cliente al
  // cambiar su PIN): antes no les llegaba nada y quedaban sin poder entrar
  // (dic-2026: eran ~158). Al usar el código, el correo queda verificado.
  if (customer && customer.email && !isCustomerSuspended(customer) && !isPhoneBlocked(customer.phone)) {
    // Sin esperar el envío: la respuesta tarda igual exista la cuenta o no.
    issueCode({ purpose: "login", email, customerId: customer.id }).catch(() => { /* ya se registra el error */ });
  }
  res.json({ ok: true, message: LOGIN_GENERIC, resendInSeconds: RESEND_COOLDOWN_SEC });
});

// POST /login-verify — correo + código → sesión.
router.post("/login-verify", async (req, res) => {
  const email = cleanNewEmail(req.body?.email);
  if (!email) return res.status(400).json({ message: BAD_CODE });
  if (!allowVerify("login:" + email, clientIp(req))) {
    return res.status(429).json({ message: "Demasiados intentos. Espera un rato y vuelve a probar." });
  }
  const result = verifyCode({ purpose: "login", email }, String(req.body?.code ?? ""));
  const customer = result.ok ? findCustomerByEmail(email) : null;
  if (!result.ok || !customer) return res.status(401).json({ message: BAD_CODE });
  if (isCustomerSuspended(customer)) return res.status(403).json({ message: SUSPENDED_MESSAGE });
  if (isPhoneBlocked(customer.phone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
  // El código llegó a ese correo: queda confirmado (caso: Soporte lo mandó a un correo sin verificar).
  if (!customer.emailVerified) markCustomerEmailVerified(customer.id, email);
  recordCustomerLoginSuccess(customer.phone);
  setSessionCookie(req, res, customer.id);
  res.json({ ok: true, phone: customer.phone });
}) ;

// ═════════ Clientes antiguos: celular + PIN (hasta verificar un correo) ═════════

router.post("/login", pinLock(async (req, res) => {
  const phone    = String(req.body?.phone ?? "").trim();
  const password = String(req.body?.password ?? "");
  if (phone.includes("@")) {
    return res.status(400).json({ message: "Con tu correo entras con un código: ve a «Entrar» y escribe tu correo.", useEmail: true });
  }
  if (isPhoneBlocked(phone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
  // Pase del admin («Quitar bloqueo»): entra aunque su conexión esté bloqueada.
  const pass = hasLoginPass("cliente", phone);
  const ipLock = pass ? null : ipLockedResponse(req);
  if (ipLock) return res.status(ipLock.status).json({ message: ipLock.message, locked: ipLock.status === 429 });

  const lock = customerLockoutStatus(phone);
  if (lock.locked) {
    return res.status(429).json({ message: lockedMessage(lock.retryAfterSeconds), retryAfterSeconds: lock.retryAfterSeconds, locked: true });
  }

  const customer = findCustomerByPhone(phone);
  if (!customer || !(await checkPassword(password, customer.passwordHash))) {
    recordCustomerLoginFailure(phone);
    recordIpFailure(req, phone);
    const lockedNow = lockAfterFailure(req, phone, pass);
    if (lockedNow) return res.status(429).json({ message: lockedNow, locked: true });
    return res.status(401).json({ message: "Celular o PIN incorrectos. Te queda 1 intento antes de un bloqueo temporal." });
  }
  // Ya verificó su correo: el PIN deja de servir para entrar.
  if (customer.emailVerified || customer.phoneLoginOff) {
    return res.status(403).json({ message: USE_EMAIL_MESSAGE, useEmail: true });
  }
  if (isCustomerSuspended(customer)) return res.status(403).json({ message: SUSPENDED_MESSAGE });

  recordCustomerLoginSuccess(phone);
  rememberCustomerPlain(customer.id, password);
  setSessionCookie(req, res, customer.id);
  res.json({ ok: true, phone: customer.phone, mustVerifyEmail: true });
}));

// POST /guest — ya no existe: las cuentas nuevas se crean con correo (/register).
router.post("/guest", (_req, res) => {
  res.status(410).json({ message: "Para crear tu cuenta usa tu correo: recarga la página (↻) y toca «Crear cuenta»." });
});

// POST /quick — lo usa la página del curso (celular + PIN). Solo entra un
// cliente antiguo que aún no verificó su correo; los nuevos se registran en la tienda.
router.post("/quick", pinLock(async (req, res) => {
  const phone = String(req.body?.phone ?? "");
  const pin   = String(req.body?.password ?? "");

  if (normalizeCustomerPhone(phone).length < 9) {
    return res.status(400).json({ message: "Número de celular inválido." });
  }
  if (isPhoneBlocked(phone)) return res.status(403).json({ message: BLOCKED_MESSAGE });
  const pass = hasLoginPass("cliente", phone);
  const ipLock = pass ? null : ipLockedResponse(req);
  if (ipLock) return res.status(ipLock.status).json({ message: ipLock.message });

  const existing = findCustomerByPhone(phone);
  if (!existing) {
    return res.status(400).json({ message: "Primero crea tu cuenta en liordark.com con tu correo; luego entras aquí con la misma cuenta." });
  }
  const lock = customerLockoutStatus(phone);
  if (lock.locked) {
    return res.status(429).json({ message: lockedMessage(lock.retryAfterSeconds), retryAfterSeconds: lock.retryAfterSeconds, locked: true });
  }
  if (!(await checkPassword(pin, existing.passwordHash))) {
    recordCustomerLoginFailure(phone);
    recordIpFailure(req, phone);
    const lockedNow = lockAfterFailure(req, phone, pass);
    if (lockedNow) return res.status(429).json({ message: lockedNow, locked: true });
    return res.status(401).json({ message: "Celular o PIN incorrectos.", existing: true });
  }
  if (existing.emailVerified || existing.phoneLoginOff) {
    return res.status(403).json({ message: USE_EMAIL_MESSAGE + " Entra desde liordark.com.", useEmail: true });
  }
  if (isCustomerSuspended(existing)) return res.status(403).json({ message: SUSPENDED_MESSAGE });
  recordCustomerLoginSuccess(phone);
  rememberCustomerPlain(existing.id, pin);
  setSessionCookie(req, res, existing.id);
  res.json({ ok: true, phone: existing.phone, created: false, mustVerifyEmail: true });
}));

// POST /forgot — «¿Olvidaste tu PIN?» (solo clientes antiguos sin correo verificado):
// enlace de un solo uso al correo que tenían guardado. Responde siempre lo mismo.
const resetRequests = new Map<number, number[]>(); // por cliente: máx. 3 por hora
const RESET_GENERIC = "Si tu cuenta tiene un correo registrado, te enviamos un enlace para crear tu PIN nuevo. Revisa también la carpeta de spam.";

router.post("/forgot", async (req, res) => {
  const input = String(req.body?.login ?? "").trim().slice(0, 200);
  if (!input) return res.status(400).json({ message: "Escribe tu celular." });
  const ipLock = ipLockedResponse(req);
  if (ipLock) return res.status(ipLock.status).json({ message: ipLock.message });

  const customer = input.includes("@")
    ? findCustomerByEmail(input)
    : (normalizeCustomerPhone(input).length >= 9 ? findCustomerByPhone(input) : null);
  if (!customer || !customer.email || customer.emailVerified || customer.phoneLoginOff || isCustomerSuspended(customer) || isPhoneBlocked(customer.phone)) {
    return res.json({ ok: true, message: RESET_GENERIC });
  }
  const now = Date.now();
  const hits = (resetRequests.get(customer.id) || []).filter(t => now - t < 3600_000);
  if (hits.length >= 3) return res.json({ ok: true, message: RESET_GENERIC });
  hits.push(now);
  resetRequests.set(customer.id, hits);

  const link = createPinLink(customer.id, PIN_EMAIL_LINK_MINUTES);
  const { subject, html } = pinResetEmail("https://liordark.com/cambiar-pin/" + link.token, PIN_EMAIL_LINK_MINUTES);
  sendEmail(customer.email, subject, html).catch(() => { /* sendEmail ya registra el error */ });
  res.json({ ok: true, message: RESET_GENERIC });
});

// ═════════ «¿Olvidaste tu PIN?» por SMS (autoatención) ═════════

const SMS_GENERIC = "Si tu número está registrado, te llegará un SMS con un código de 4 dígitos.";
const SMS_DOWN = "Por ahora no podemos enviar SMS. Escríbenos en Soporte.";

/** Solo el cliente antiguo que aún entra con PIN puede recuperarlo por SMS. */
function usesPin(c: Customer | null): c is Customer {
  return !!c && !c.emailVerified && !c.phoneLoginOff && !isCustomerSuspended(c) && !isPhoneBlocked(c.phone);
}

router.post("/pin-sms/send", async (req, res) => {
  const phone = cleanPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ message: "Escribe tu celular de 9 dígitos (empieza con 9)." });
  const pass = hasLoginPass("cliente", phone);
  const ipLock = pass ? null : ipLockedResponse(req);
  if (ipLock) return res.status(ipLock.status).json({ message: ipLock.message, locked: ipLock.status === 429 });
  const lock = customerLockoutStatus(phone);
  if (lock.locked) return res.status(429).json({ message: lockedMessage(lock.retryAfterSeconds), retryAfterSeconds: lock.retryAfterSeconds, locked: true });
  if (!smsAvailable()) return res.status(503).json({ message: SMS_DOWN });

  const gate = allowSmsSend(phone, clientIp(req));
  if (!gate.ok) {
    if (gate.reason === "global") return res.status(503).json({ message: SMS_DOWN });
    if (gate.reason === "cooldown") return res.status(429).json({ message: `Espera ${gate.retryAfterSec} s para pedir otro código.`, retryAfterSeconds: gate.retryAfterSec });
    return res.status(429).json({ message: "Pediste demasiados códigos hoy. Prueba mañana o escríbenos en Soporte.", retryAfterSeconds: gate.retryAfterSec });
  }
  if (usesPin(findCustomerByPhone(phone))) {
    // Sin esperar el envío: la respuesta tarda igual exista la cuenta o no.
    issueSmsCode(phone).catch(() => { /* ya se registra el error */ });
  }
  res.json({ ok: true, message: SMS_GENERIC, resendInSeconds: SMS_RESEND_SEC });
});

router.post("/pin-sms/verify", (req, res) => {
  const phone = cleanPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ message: BAD_CODE });
  const pass = hasLoginPass("cliente", phone);
  const ipLock = pass ? null : ipLockedResponse(req);
  if (ipLock) return res.status(ipLock.status).json({ message: ipLock.message, locked: ipLock.status === 429 });
  const lock = customerLockoutStatus(phone);
  if (lock.locked) return res.status(429).json({ message: lockedMessage(lock.retryAfterSeconds), retryAfterSeconds: lock.retryAfterSeconds, locked: true });
  if (!allowVerify("pinsms:" + phone.slice(-9), clientIp(req))) {
    return res.status(429).json({ message: "Demasiados intentos. Espera un rato y vuelve a probar." });
  }
  const result = verifySmsCode(phone, String(req.body?.code ?? ""));
  if (!result.ok) {
    return res.status(400).json({
      message: result.reason === "locked" ? "Demasiados intentos con ese código. Toca «Reenviar código» para recibir uno nuevo." : BAD_CODE,
      codeLocked: result.reason === "locked",
    });
  }
  res.json({ ok: true, resetToken: result.resetToken });
});

router.post("/pin-sms/reset", async (req, res) => {
  const pin = String(req.body?.pin ?? "");
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ message: "El PIN debe ser de 4 números." });
  const rawEmail = String(req.body?.email ?? "").trim();
  const email = rawEmail ? cleanNewEmail(rawEmail) : null;
  if (rawEmail && !email) return res.status(400).json({ message: "Ese correo no es válido. Revísalo o déjalo en blanco." });

  const phone9 = consumeResetToken(String(req.body?.resetToken ?? ""));
  if (!phone9) return res.status(410).json({ message: "Tu código venció. Empieza de nuevo.", expired: true });
  const customer = findCustomerByPhone(phone9);
  if (!usesPin(customer)) return res.status(403).json({ message: "No pudimos cambiar tu PIN. Escríbenos en Soporte." });

  resetCustomerPin(customer.id, await hashPassword(pin), pin);
  unlockCustomerLogin(customer.phone);
  revokeCustomerSessions(customer.id); // cualquier sesión anterior se cierra
  // Correo (opcional): se guarda SIN verificar; la tienda le pide confirmarlo al entrar.
  const owner = email ? findCustomerByEmail(email) : null;
  if (email && (!owner || owner.id === customer.id)) setCustomerEmail(customer.id, email);
  recordCustomerLoginSuccess(customer.phone);
  setSessionCookie(req, res, customer.id);
  res.json({ ok: true, phone: customer.phone, mustVerifyEmail: true });
});

// ═════════ Pedir desbloqueo (lo aprueba el dueño a mano desde el panel) ═════════

const MAX_UNLOCK_REQUESTS_PER_IP_DAY = 3;

router.post("/unlock-request", (req, res) => {
  const phone = cleanPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ message: "Escribe tu celular de 9 dígitos (empieza con 9)." });
  const note = String(req.body?.note ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  const ih = unlockIpHash(clientIp(req));
  if (countUnlockRequestsFromIp(ih) >= MAX_UNLOCK_REQUESTS_PER_IP_DAY) {
    return res.status(429).json({ message: "Ya enviaste varios pedidos hoy. Escríbenos en Soporte." });
  }
  if (!hasPendingUnlockRequest(phone)) {
    const id = createUnlockRequest(phone, note, ih);
    emitDashboardEvent({ type: "unlock_request", id });
  }
  res.json({ ok: true, message: "Listo. Revisaremos tu pedido y te avisaremos." });
});

// ═════════ Con sesión: verificar o cambiar el correo ═════════

// POST /email/send {email} — manda el código al correo NUEVO (o al que ya tenía,
// si nunca lo verificó). El correo solo cambia cuando se confirma el código.
router.post("/email/send", requireCustomerSession, async (req, res) => {
  const customer = findCustomerById((req as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Necesitas iniciar sesión." });
  const email = cleanNewEmail(req.body?.email);
  if (!email) return res.status(400).json({ message: "Ese correo no es válido. Revísalo." });
  if (customer.emailVerified && customer.email === email) {
    return res.status(400).json({ message: "Ese ya es tu correo actual." });
  }
  const owner = findCustomerByEmail(email);
  if (owner && owner.id !== customer.id) {
    return res.status(409).json({ message: "Ese correo ya está en otra cuenta. Usa otro correo." });
  }
  const gate = allowSend(email, clientIp(req));
  if (!gate.ok) return gateResponse(res, gate);
  const sent = await issueCode({ purpose: "verify", email, customerId: customer.id });
  if (!sent) return res.status(502).json({ message: "No pudimos enviar el correo ahora. Intenta de nuevo en un momento." });
  res.json({ ok: true, maskedEmail: maskEmail(email), resendInSeconds: RESEND_COOLDOWN_SEC });
});

router.post("/email/verify", requireCustomerSession, (req, res) => {
  const customerId = (req as RequestWithCustomer).customerId;
  const customer = findCustomerById(customerId);
  if (!customer) return res.status(401).json({ message: "Necesitas iniciar sesión." });
  if (!allowVerify("verify:" + customerId, clientIp(req))) {
    return res.status(429).json({ message: "Demasiados intentos. Espera un rato y vuelve a probar." });
  }
  const result = verifyCode({ purpose: "verify", customerId }, String(req.body?.code ?? ""));
  if (!result.ok) {
    return res.status(400).json({
      message: result.reason === "locked" ? "Demasiados intentos con ese código. Toca «Reenviar código» para recibir uno nuevo." : BAD_CODE,
      locked: result.reason === "locked",
    });
  }
  const email = result.row.email;
  const owner = findCustomerByEmail(email);
  if (owner && owner.id !== customerId) return res.status(409).json({ message: "Ese correo ya está en otra cuenta. Usa otro correo." });
  const previous = customer.emailVerified ? customer.email : "";
  const updated = markCustomerEmailVerified(customerId, email);
  if (previous && previous !== email) {
    const { subject, html } = emailChangedNotice(maskEmail(email));
    sendEmail(previous, subject, html).catch(() => { /* ya se registra */ });
  }
  res.json({ ok: true, email: updated?.email ?? email, firstVerification: !customer.emailVerified });
});

// ═════════ Unir con mi celular («solo correo» → registro de siempre) ═════════
//
//  Quien entró con un correo NUEVO y no ve sus cuentas de siempre (están ligadas a su celular) escribe
//  su celular y se une al registro de ese celular:
//   · celular sin correo, o con un correo que Resend bloquea → se une directo (misma política que
//     «Ingresar» con celulares sin correo), con tope por conexión y por celular;
//   · celular con otro correo que funciona → código de 4 dígitos a ESE correo (se muestra tapado);
//   · celular sin compras o que no existe → «No encontramos compras con ese celular».
//  Nunca se devuelve el correo completo del otro registro ni nada más de lo necesario.
// ─────────────────────────────────────────────────────────────────────────────

const MAX_LINK_PER_IP_HOUR = 8;
const MAX_LINK_PER_PHONE_HOUR = 4;
const LINK_NOT_FOUND = "No encontramos compras con ese celular. Revisa que esté bien escrito.";
const LINK_HELP = `No pudimos unir ese celular desde aquí. ${HELP}`;

function soloEmailCustomer(req: import("express").Request): Customer | null {
  const me = findCustomerById((req as RequestWithCustomer).customerId);
  return me && isInternalPhone(me.phone) ? me : null;
}

/** Une el registro «solo correo» de la sesión con el registro del celular y deja la sesión en este último. */
function finishLink(req: import("express").Request, res: import("express").Response, me: Customer, target: Customer) {
  const merged = mergeCustomers(target.id, me.id);
  if (!merged.ok) return res.status(merged.status).json({ message: merged.message });
  recordCustomerLoginSuccess(merged.keep.phone);
  setSessionCookie(req, res, merged.keep.id);
  return res.json({ ok: true, merged: true });
}

router.post("/link-phone", requireCustomerSession, async (req, res) => {
  const me = soloEmailCustomer(req);
  if (!me) return res.status(400).json({ message: "Tu registro ya está unido a un celular." });
  const phone = cleanPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ message: "Escribe tu celular de 9 dígitos (empieza con 9)." });
  const ip = clientIp(req);
  if (!(allowHits("link-ip", ip || "?", MAX_LINK_PER_IP_HOUR) && allowHits("link-phone", phone.slice(-9), MAX_LINK_PER_PHONE_HOUR))) {
    return res.status(429).json({ message: "Demasiados intentos. Prueba de nuevo en una hora o escríbenos en Soporte." });
  }
  const target = findCustomerByPhone(phone);
  // Sin registro, o sin compras que unir: misma respuesta (no se delata si el celular existe).
  if (!target || isInternalPhone(target.phone) || mergeSummary(target.id).total === 0) return res.status(404).json({ message: LINK_NOT_FOUND });
  if (isPhoneBlocked(target.phone) || isCustomerSuspended(target)) return res.status(403).json({ message: LINK_HELP });

  if (!target.email || emailIsDead(target.email)) return finishLink(req, res, me, target);

  // Tiene un correo que funciona: el código va a ESE correo.
  const gate = allowSend(target.email, ip);
  if (!gate.ok) return gateResponse(res, gate);
  const ticket = newTicket();
  const sent = await issueCode({ purpose: "merge", email: target.email, phone: target.phone, customerId: me.id, ticket });
  if (!sent) return res.status(502).json({ message: "No pudimos enviar el correo ahora. Intenta de nuevo en un momento." });
  res.json({ ok: true, step: "code", ticket, maskedEmail: maskEmailDots(target.email), resendInSeconds: RESEND_COOLDOWN_SEC });
});

router.post("/link-phone-resend", requireCustomerSession, async (req, res) => {
  const me = soloEmailCustomer(req);
  const ticket = String(req.body?.ticket ?? "");
  const pending = me ? pendingMerge(ticket, me.id) : null;
  if (!me || !pending) return res.status(410).json({ message: "Tu código venció. Vuelve a empezar.", expired: true });
  const gate = allowSend(pending.email, clientIp(req));
  if (!gate.ok) return gateResponse(res, gate);
  const sent = await issueCode({ purpose: "merge", email: pending.email, phone: pending.phone, customerId: me.id, ticket });
  if (!sent) return res.status(502).json({ message: "No pudimos enviar el correo ahora. Intenta de nuevo en un momento." });
  res.json({ ok: true, resendInSeconds: RESEND_COOLDOWN_SEC });
});

router.post("/link-phone-verify", requireCustomerSession, (req, res) => {
  const me = soloEmailCustomer(req);
  const ticket = String(req.body?.ticket ?? "");
  if (!me || !pendingMerge(ticket, me.id)) return res.status(410).json({ message: "Tu código venció. Vuelve a empezar.", expired: true });
  if (!allowVerify("merge:" + ticket, clientIp(req))) {
    return res.status(429).json({ message: "Demasiados intentos. Espera un rato y vuelve a probar." });
  }
  const result = verifyCode({ purpose: "merge", ticket }, String(req.body?.code ?? ""));
  if (!result.ok) {
    return res.status(400).json({
      message: result.reason === "locked" ? "Demasiados intentos con ese código. Toca «Reenviar» para recibir uno nuevo." : BAD_CODE,
      locked: result.reason === "locked",
    });
  }
  const target = findCustomerByPhone(result.row.phone);
  // El código se mandó al correo que tenía ese celular: si cambió o el celular ya no está, no se une.
  if (!target || isInternalPhone(target.phone) || (target.email && target.email !== result.row.email)) {
    return res.status(409).json({ message: LINK_HELP });
  }
  if (isPhoneBlocked(target.phone) || isCustomerSuspended(target)) return res.status(403).json({ message: LINK_HELP });
  return finishLink(req, res, me, target);
});

router.post("/logout", (_req, res) => {
  res.clearCookie(CUSTOMER_SESSION_COOKIE);
  res.json({ ok: true });
});

router.get("/me", (req, res) => {
  const customerId = customerIdFromRequest(req);
  const customer   = customerId ? findCustomerById(customerId) : null;

  if (!customer) {
    // Sesión de otro dispositivo o de otra red: se pide el código otra vez («Confirma que eres tú»).
    const stale = staleSessionCustomerId(req);
    const who = stale ? findCustomerById(stale) : null;
    if (who && who.email && !isCustomerSuspended(who) && !isPhoneBlocked(who.phone)) {
      return res.json({ authenticated: false, confirm: true, maskedEmail: maskEmailDots(who.email) });
    }
    return res.json({ authenticated: false });
  }
  // hasEmail = correo que sirve para comprar (ver hasUsableEmail); emailVerified = confirmado con código.
  res.json({
    authenticated: true,
    // Quien entra solo con correo no tiene celular real: no se muestra el interno.
    phone: isPlaceholderPhone(customer.phone) ? "" : customer.phone,
    hasEmail: hasUsableEmail(customer),
    // «Solo correo»: sin celular real. La tienda le ofrece unirse a su registro de celular («Mis cuentas»).
    soloEmail: isPlaceholderPhone(customer.phone),
    hasAccounts: phoneHasAccounts(customer.phone),
    emailVerified: customer.emailVerified,
    storedEmail: customer.email && !customer.emailVerified ? customer.email : "",
    // El dueño reinició su correo (estaba mal escrito): la tienda lo pide de nuevo con un mensaje claro.
    emailReset: !!customer.emailResetAt && !customer.emailVerified,
  });
});

export default router;
