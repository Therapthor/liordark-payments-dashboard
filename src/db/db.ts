import Database, { type Database as DatabaseType } from "better-sqlite3";
import path from "path";
import fs from "fs";

const DB_PATH     = path.resolve(process.cwd(), "data/payments.db");
const SCHEMA_PATH = path.resolve(process.cwd(), "data/tables.sql");
const dataDir     = path.dirname(DB_PATH);

if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

export const db: DatabaseType = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

try {
  const ddl = fs.readFileSync(SCHEMA_PATH, "utf-8");
  db.exec(ddl);
  console.log("🗄️  Esquema cargado desde: " + SCHEMA_PATH);
} catch (err: any) {
  console.error("❌ Error cargando esquema SQL:", err?.message);
  throw err;
}

// ─────────────────────────────────────────────────────────────
// MIGRACIONES — columnas agregadas después del primer despliegue.
// CREATE TABLE IF NOT EXISTS no las suma solo; para una instancia
// que ya tenía la tabla, se agregan acá si todavía faltan.
// ─────────────────────────────────────────────────────────────

export function ensureColumn(table: string, column: string, columnDdl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDdl}`);
    console.log(`🗄️  Migración: ${table}.${column} agregada`);
  }
}

ensureColumn("access_accounts", "provider",     "provider TEXT NOT NULL DEFAULT ''");
ensureColumn("access_accounts", "has_profiles", "has_profiles INTEGER NOT NULL DEFAULT 1");
ensureColumn("access_accounts", "expires_at",   "expires_at TEXT");
ensureColumn("access_accounts", "plan_months",  "plan_months INTEGER"); // planes por meses (GEMINI)
ensureColumn("access_accounts", "link",         "link TEXT NOT NULL DEFAULT ''");
ensureColumn("access_profiles", "renewal_status", "renewal_status TEXT NOT NULL DEFAULT ''");
ensureColumn("catalog_products", "active", "active INTEGER NOT NULL DEFAULT 1");
ensureColumn("payment_methods", "image_url", "image_url TEXT NOT NULL DEFAULT ''");
ensureColumn("catalog_products", "keywords", "keywords TEXT NOT NULL DEFAULT ''");
ensureColumn("access_profiles", "order_ref", "order_ref TEXT NOT NULL DEFAULT ''");

// Miembros de cada combo (order_ref «combo:<orden>»): sobreviven al vencimiento
// y archivo de cada cuenta (el archivo no guarda order_ref y las liberaciones lo
// borran), así el combo siempre muestra y renueva TODOS sus productos. Se
// escribe con triggers para cubrir todos los caminos de asignación (venta,
// pendientes, combos, arreglos, reemplazos, cerebro).
db.exec(`
  CREATE TABLE IF NOT EXISTS combo_members (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    order_ref   TEXT NOT NULL,
    phone_last9 TEXT NOT NULL,
    platform    TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (order_ref, platform)
  );
  -- Recordatorios de combos ya mandados (uno por combo, fecha y tipo).
  CREATE TABLE IF NOT EXISTS combo_reminders (
    order_ref  TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    kind       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (order_ref, expires_at, kind)
  );
  -- Combo que el cliente cambió al renovar: lo que cuesta desde entonces.
  CREATE TABLE IF NOT EXISTS combo_prices (
    order_ref  TEXT PRIMARY KEY,
    price      TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_combo_members_phone ON combo_members(phone_last9);
  CREATE TRIGGER IF NOT EXISTS trg_combo_members_ins AFTER INSERT ON access_profiles
  WHEN NEW.order_ref LIKE 'combo:%' AND NEW.client_phone != ''
  BEGIN
    INSERT OR IGNORE INTO combo_members (order_ref, phone_last9, platform)
    SELECT NEW.order_ref, substr(NEW.client_phone, -9), UPPER(TRIM(a.platform))
    FROM access_accounts a WHERE a.id = NEW.account_id;
  END;
  CREATE TRIGGER IF NOT EXISTS trg_combo_members_upd AFTER UPDATE OF order_ref, client_phone, account_id ON access_profiles
  WHEN NEW.order_ref LIKE 'combo:%' AND NEW.client_phone != ''
  BEGIN
    INSERT OR IGNORE INTO combo_members (order_ref, phone_last9, platform)
    SELECT NEW.order_ref, substr(NEW.client_phone, -9), UPPER(TRIM(a.platform))
    FROM access_accounts a WHERE a.id = NEW.account_id;
  END;
  -- Relleno al arrancar (idempotente) desde los perfiles activos de combos.
  INSERT OR IGNORE INTO combo_members (order_ref, phone_last9, platform)
  SELECT p.order_ref, substr(p.client_phone, -9), UPPER(TRIM(a.platform))
  FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
  WHERE p.order_ref LIKE 'combo:%' AND p.client_phone != '';
`);
ensureColumn("access_profiles", "reminder_sent_at", "reminder_sent_at TEXT");
ensureColumn("access_profiles", "sms_reminder_sent_at", "sms_reminder_sent_at TEXT"); // recordatorio SMS (ClickLab) — separado del de WhatsApp
ensureColumn("access_accounts", "provider_renewal_enabled",   "provider_renewal_enabled INTEGER NOT NULL DEFAULT 0");
ensureColumn("access_accounts", "provider_renewal_cost",      "provider_renewal_cost TEXT NOT NULL DEFAULT ''");
ensureColumn("access_accounts", "provider_renewal_currency",  "provider_renewal_currency TEXT NOT NULL DEFAULT 'USDT'");
ensureColumn("access_accounts", "provider_renewal_next_date", "provider_renewal_next_date TEXT");

// canva_orders_log ahora también registra GEMINI AI PRO y cualquier otra
// plataforma de activación manual — filas viejas se asumen CANVA (todo lo
// que esa tabla registraba antes de que existiera otra plataforma igual).
ensureColumn("canva_orders_log", "platform", "platform TEXT NOT NULL DEFAULT 'CANVA ANUAL'");

// Renovación manual (Accesos > Renovar) en dos pasos: al presionar "Renovar"
// se marca esta fecha (pendiente de pago), y recién al confirmar el pago se
// suman los 30 días de verdad — antes "➕30 días" extendía al toque, sin
// dejar registro de si el cliente ya había pagado o no.
ensureColumn("access_accounts", "renewal_pending_at", "renewal_pending_at TEXT");

// La tabla de suscripciones propias como lista aparte se reemplazó por el
// campo "renovación con proveedor" en cada cuenta de Accesos.
db.exec(`DROP TABLE IF EXISTS provider_subscriptions`);

// catalog_combos era "un combo = una plataforma con cantidad" (ej. Netflix
// x2). Cambió a "un combo = varias plataformas juntas" (ej. 1 Netflix + 1
// Spotify + 1 Crunchyroll), moviendo platform/quantity a la nueva tabla
// catalog_combo_items. Si la tabla vieja todavía tiene esas columnas, se
// migra cada combo existente a un item (conserva lo que ya se hubiera
// creado, en vez de perderlo).
{
  const comboCols = db.prepare(`PRAGMA table_info(catalog_combos)`).all() as { name: string }[];
  if (comboCols.some(c => c.name === "platform")) {
    const oldCombos = db.prepare(`SELECT * FROM catalog_combos`).all() as any[];

    db.exec(`DROP TABLE catalog_combos`);
    db.exec(`
      CREATE TABLE catalog_combos (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT    NOT NULL,
        price        TEXT    NOT NULL DEFAULT '0',
        description  TEXT    NOT NULL DEFAULT '',
        image_url    TEXT    NOT NULL DEFAULT '',
        active       INTEGER NOT NULL DEFAULT 1,
        created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
        updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS catalog_combo_items (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        combo_id  INTEGER NOT NULL,
        platform  TEXT    NOT NULL,
        quantity  INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_combo_items_combo ON catalog_combo_items(combo_id);
    `);

    const insertCombo = db.prepare(`
      INSERT INTO catalog_combos (id, name, price, description, image_url, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertItem = db.prepare(`
      INSERT INTO catalog_combo_items (combo_id, platform, quantity) VALUES (?, ?, ?)
    `);
    const migrate = db.transaction((rows: any[]) => {
      for (const r of rows) {
        insertCombo.run(r.id, r.name, r.price, r.description, r.image_url, r.active, r.created_at, r.updated_at);
        if (r.platform) insertItem.run(r.id, r.platform, r.quantity || 1);
      }
    });
    migrate(oldCombos);

    console.log(`🗄️  Migración: ${oldCombos.length} combo(s) pasados al nuevo formato (varias plataformas por combo)`);
  }
}

// orders_log guardaba created_at con datetime('now') (UTC, sin "Z"). El
// navegador interpretaba ese texto como hora local y mostraba la orden
// 5 horas más tarde (offset de Lima). Se corrigen las filas viejas una
// sola vez agregando la "Z" que les falta.
{
  const fixed = db.prepare(`
    UPDATE orders_log
    SET created_at = REPLACE(created_at, ' ', 'T') || 'Z'
    WHERE created_at NOT LIKE '%Z'
  `).run();
  if (fixed.changes > 0) {
    console.log(`🗄️  Migración: ${fixed.changes} horas corregidas en orders_log`);
  }
}

// customers: dejó de usarse el correo como identificador (login/registro
// es solo con celular) — migración de una sola vez, de cuando la tabla
// todavía tenía "email" como columna ÚNICA/identificador viejo. YA SE
// EJECUTÓ en su momento y quedó retirada del todo: el guard de abajo
// comparaba "¿existe una columna llamada email?" para decidir si corría,
// pero como el correo de aviso de vencimiento (feature nueva, sin
// relación con el login viejo) también se llama "email" y vive en esta
// misma tabla, el guard volvía a dar true en CADA reinicio del servidor
// y volvía a *reconstruir* la tabla entera desde cero — borrando correo,
// contraseña en texto plano, is_guest, suspensión y bloqueo por intentos
// fallidos de TODOS los clientes, cada vez que pm2 reiniciaba el proceso.
// Si ves este comentario y estás por reactivar algo parecido: nunca
// reutilices el nombre de una columna futura como condición de una
// migración de una sola vez ya completada.
ensureColumn("customers", "is_guest", "is_guest INTEGER NOT NULL DEFAULT 0");
ensureColumn("customers", "suspended_until", "suspended_until TEXT");

// generated_password (solo cuentas "Comprar sin cuenta") → password_plain
// (todas las cuentas), para poder reenviar accesos por WhatsApp sin
// importar si el cliente puso su propia contraseña o se la generamos.
{
  const cols = db.prepare(`PRAGMA table_info(customers)`).all() as { name: string }[];
  if (cols.some(c => c.name === "generated_password") && !cols.some(c => c.name === "password_plain")) {
    db.exec(`ALTER TABLE customers RENAME COLUMN generated_password TO password_plain`);
    console.log("🗄️  Migración: customers.generated_password → password_plain");
  }
}
ensureColumn("customers", "password_plain", "password_plain TEXT NOT NULL DEFAULT ''");

// ─────────────────────────────────────────────────────────────
// CÓDIGOS — cuentas marcadas para recibir código (Netflix/ChatGPT/etc.),
// los códigos que van llegando (Gmail por ahora, después scraping externo)
// y cuántas veces pidió código cada cliente por cuenta (límite fijo).
// En prueba: solo habilitado para el celular de test (ver codes.service.ts).
// ─────────────────────────────────────────────────────────────
ensureColumn("access_accounts", "codes_enabled", "codes_enabled INTEGER NOT NULL DEFAULT 0");
// «Mayorista ve todos los códigos» de esta cuenta: sin los filtros de
// inicio de sesión (decisión del dueño, por cuenta). Solo el panel mayorista.
ensureColumn("access_accounts", "codes_unfiltered", "codes_unfiltered INTEGER NOT NULL DEFAULT 0");

// Qué página externa consultar para sacarle el código a esta cuenta en
// particular — cada correo/proveedor puede tener su propio mecanismo (ver
// services/codes-lookup.service.ts). NULL = todavía sin configurar.
ensureColumn("access_accounts", "code_source", "code_source TEXT");

// Clave secreta de 2FA (TOTP, RFC 6238) — cuando está puesta, el código
// se calcula al vuelo (ver utils/totp.util.ts), sin consultar ninguna
// página externa. NULL = esta cuenta no usa 2FA por TOTP.
ensureColumn("access_accounts", "totp_secret", "totp_secret TEXT");
// Link privado de la bandeja del proveedor (ej. Juanpa: mibalu.fun/buzon/…)
// de donde se sacan los códigos. Solo el admin lo ve — nunca el cliente.
ensureColumn("access_accounts", "code_inbox_url", "code_inbox_url TEXT NOT NULL DEFAULT ''");
// Clave que da el proveedor para consultar su página por cuenta (Tío J — code.xrecm.es). Nunca sale del servidor.
ensureColumn("access_accounts", "code_source_secret", "code_source_secret TEXT NOT NULL DEFAULT ''");

// El tipo de código se elige al agregar las cuentas (Accesos › + Agregar
// cuentas). Antes, al arrancar, toda cuenta de Prime Video/Crunchyroll sin
// fuente quedaba con Vegamig sola — aunque se le hubiera quitado a mano. Ya
// no: si no se marca nada, la cuenta queda sin código. Las que ya tenían
// Vegamig lo conservan.

// Activación manual (CANVA, GEMINI AI PRO, YOUTUBE PREMIUM) — queda en 1
// al crear/renovar la cuenta, hasta que el admin confirme que ya hizo la
// activación real en la plataforma (invitar el correo, loguearse, etc.).
// Antes esto no quedaba registrado en ningún lado — "Pedidos pendientes"
// no mostraba nada y era fácil olvidar activarla.
ensureColumn("access_accounts", "activation_pending", "activation_pending INTEGER NOT NULL DEFAULT 0");
// Cómo estaba la cuenta antes de una renovación de activación manual: «🗑️ Borrar» la deja así.
ensureColumn("access_accounts", "activation_prev", "activation_prev TEXT");
// Renovación pagada de Spotify en «Pedidos pendientes»: el perfil del cliente al
// que se le suman los días cuando el dueño la marca «✅ Renovada» con el proveedor.
ensureColumn("access_accounts", "renewal_profile_id", "renewal_profile_id INTEGER");

// Renovación automática por ciclo (ver access.service.ts runRenewalCutover):
// renewal_cleanup_due_at = fecha en que toca borrar los perfiles que no
// renovaron (se fija al extender la cuenta, 1 día antes de vencer, para no
// depender de expires_at que ya se movió 30 días para adelante en ese
// momento). password_change_pending = aviso para el admin de que hay que
// cambiarle la contraseña a la cuenta (clientes borrados que no deben
// poder volver a entrar con la contraseña vieja).
ensureColumn("access_accounts", "renewal_cleanup_due_at", "renewal_cleanup_due_at TEXT");
ensureColumn("access_accounts", "password_change_pending", "password_change_pending INTEGER NOT NULL DEFAULT 0");

// PENDIENTES DE CUENTA NUEVA — clientes que pagaron su renovación en una
// cuenta que no convenía renovar (la mitad o menos pagó) y no había cupo
// libre en otra cuenta que les durara hasta su fecha. El admin consigue
// cuentas nuevas, las carga en Accesos y "Asignar pendientes" los acomoda
// (ver pending-assignments.repository.ts). expires_at = fecha que pagó.
db.exec(`
  CREATE TABLE IF NOT EXISTS pending_account_assignments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    platform      TEXT    NOT NULL,
    client_phone  TEXT    NOT NULL,
    wholesaler_id INTEGER,
    profile_name  TEXT    NOT NULL DEFAULT '',
    expires_at    TEXT    NOT NULL,
    from_email    TEXT    NOT NULL DEFAULT '',
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    assigned_at   TEXT,
    assigned_account_id INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_pending_assignments_open ON pending_account_assignments(assigned_at);
`);
ensureColumn("pending_account_assignments", "plan_months", "plan_months INTEGER");
ensureColumn("pending_account_assignments", "order_ref",   "order_ref TEXT NOT NULL DEFAULT ''");

// LINK DE PAGO DE RENOVACIÓN (Reno-manual) — varias cuentas del mismo
// cliente en un solo pago Yape. Vale hasta la medianoche del día en que
// se creó; cada monto reservado dura 5 min y se regenera solo (cada
// orden del bot queda en renewal_pay_link_orders para reconocer el pago
// aunque llegue con el monto de una ventana anterior).
db.exec(`
  CREATE TABLE IF NOT EXISTS renewal_pay_links (
    code          TEXT PRIMARY KEY,
    client_phone  TEXT NOT NULL,
    items_json    TEXT NOT NULL,
    total         TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    current_order TEXT,
    current_amount TEXT,
    current_order_at TEXT,
    paid_at       TEXT,
    paid_order    TEXT
  );
  CREATE TABLE IF NOT EXISTS renewal_pay_link_orders (
    order_name TEXT PRIMARY KEY,
    code       TEXT NOT NULL,
    amount     TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
// Selección del cliente en el link (qué ítems paga en cada orden).
ensureColumn("renewal_pay_links", "current_keys", "current_keys TEXT");
ensureColumn("renewal_pay_links", "origin", "origin TEXT NOT NULL DEFAULT 'admin'");
ensureColumn("renewal_pay_link_orders", "keys_json", "keys_json TEXT");
ensureColumn("renewal_pay_link_orders", "paid_at", "paid_at TEXT");

db.exec(`
  CREATE TABLE IF NOT EXISTS account_codes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    code       TEXT    NOT NULL,
    snippet    TEXT    NOT NULL DEFAULT '',
    source     TEXT    NOT NULL DEFAULT 'gmail',
    received_at TEXT   NOT NULL DEFAULT (datetime('now')),
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_account_codes_account ON account_codes(account_id);

  CREATE TABLE IF NOT EXISTS code_requests (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    client_phone   TEXT    NOT NULL,
    account_id     INTEGER NOT NULL,
    request_count  INTEGER NOT NULL DEFAULT 0,
    last_requested_at TEXT,
    UNIQUE(client_phone, account_id)
  );
`);

// ─────────────────────────────────────────────────────────────
// MAYORISTA — columnas nuevas en tablas que ya existían en producción
// (las tablas nuevas — wholesalers, wholesaler_credit_ledger,
// wholesale_full_account_orders — ya se crean solas desde tables.sql).
// ─────────────────────────────────────────────────────────────
ensureColumn("access_profiles", "wholesaler_id", "wholesaler_id INTEGER"); // NULL = stock normal de clientitos
ensureColumn("access_profiles", "seen_by_wholesaler", "seen_by_wholesaler INTEGER NOT NULL DEFAULT 1");
db.exec(`CREATE INDEX IF NOT EXISTS idx_access_profiles_wholesaler ON access_profiles(wholesaler_id)`);

ensureColumn("customers", "failed_login_count", "failed_login_count INTEGER NOT NULL DEFAULT 0");
ensureColumn("customers", "locked_until", "locked_until TEXT");
// Recuperar PIN de cuentas viejas sin password_plain: '' = sin intentar, 'not_found' = no es de 4 números.
ensureColumn("customers", "pin_recovery", "pin_recovery TEXT NOT NULL DEFAULT ''");

ensureColumn("catalog_products", "wholesale_price", "wholesale_price TEXT NOT NULL DEFAULT '0'");
ensureColumn("catalog_products", "wholesale_full_price", "wholesale_full_price TEXT NOT NULL DEFAULT '0'");
// Precio de los planes largos puesto a mano en el Catálogo: {"3":33}. Vacío = automático (plans.service.ts).
ensureColumn("catalog_products", "plan_prices", "plan_prices TEXT NOT NULL DEFAULT ''");

// Correo de la cuenta que originó la notificación — para que, al tocarla
// en liordark.com, se pueda resaltar la tarjeta exacta en "Mis cuentas"
// (mismo criterio platform+email que ya usa accountKey() en el front).
ensureColumn("customer_notifications", "account_email", "account_email TEXT NOT NULL DEFAULT ''");

// Para no repetirle al mayorista la campanita de "cliente por vencer" cada
// vez que hace polling — se marca una vez avisado y se limpia solo al
// renovar la cuenta (ver resetRenewalMarkers).
ensureColumn("access_profiles", "expiry_notified_at", "expiry_notified_at TEXT");

// Mensaje que el admin le deja al cliente al marcar un reporte de soporte
// como atendido — se ve en la notificación de la campanita al hacer clic.
ensureColumn("support_tickets", "resolution_message", "resolution_message TEXT NOT NULL DEFAULT ''");

// Fecha de vencimiento "congelada" de un cliente cuando Soporte le
// reemplaza la cuenta — prevalece sobre access_accounts.expires_at para
// ESE cliente hasta que se limpia (ver resetRenewalMarkers). Así conserva
// su fecha original sin importar si la cuenta nueva está llena o es fresca.
ensureColumn("access_profiles", "expires_override", "expires_override TEXT");

// NULL = reporte de un cliente de liordark.com; si no, lo reportó ESE
// mayorista a nombre de uno de sus propios clientes (ver wholesaler.routes.ts).
ensureColumn("support_tickets", "wholesaler_id", "wholesaler_id INTEGER");
// Incidencias automáticas del sistema (kind = 'system', ej. Manguito Pro sin
// saldo en la API): qué pasó, en texto (nunca datos de clientes ni claves).
ensureColumn("support_tickets", "details", "details TEXT NOT NULL DEFAULT ''");
db.exec(`CREATE INDEX IF NOT EXISTS idx_support_tickets_wholesaler ON support_tickets(wholesaler_id)`);

// Se marca cuando el admin usa "Reemplazar" (pool o manual) sobre este
// reporte — al "Marcar atendido" cambia el mensaje por defecto de la
// notificación (avisa primero que se reemplazó la cuenta).
ensureColumn("support_tickets", "replaced_at", "replaced_at TEXT");

// Soportes (reportes «sin suscripción» desde liordark.com): cómo se cerró
// ('active' = sí tenía suscripción, 'replaced' = se le cambió la cuenta) y
// el perfil reportado.
ensureColumn("support_tickets", "resolution", "resolution TEXT NOT NULL DEFAULT ''");
ensureColumn("support_tickets", "profile_name", "profile_name TEXT NOT NULL DEFAULT ''");
ensureColumn("support_tickets", "reviewed_at", "reviewed_at TEXT");
// Reportes del panel mayorista: qué venta (perfil) y de qué tipo
// ('account' = problema con la cuenta, 'codes' = restablecer el límite de
// consultas de códigos del día).
ensureColumn("support_tickets", "profile_id", "profile_id INTEGER");
ensureColumn("support_tickets", "kind", "kind TEXT NOT NULL DEFAULT ''");
db.exec(`CREATE INDEX IF NOT EXISTS idx_support_tickets_created ON support_tickets(created_at)`); // bandeja de Soportes (últimos 60 días)

// Correo del cliente retail — opcional, solo para el aviso de vencimiento
// por correo (Resend). Vacío = no quiso o no lo puso todavía; en ese caso
// no se le manda nada y liordark.com le sigue mostrando el banner para pedirlo.
ensureColumn("customers", "email", "email TEXT NOT NULL DEFAULT ''");

// Acceso por correo con código de 4 dígitos (ver email-login.service.ts):
// email_verified_at = el cliente demostró que el correo es suyo; con eso el
// celular + PIN deja de servir para entrar (phone_login_off queda fijo aunque
// después el admin cambie el correo).
ensureColumn("customers", "email_verified_at", "email_verified_at TEXT");
ensureColumn("customers", "phone_login_off", "phone_login_off INTEGER NOT NULL DEFAULT 0");
// email_reset_at = el dueño reinició su correo (estaba mal escrito): al entrar con celular + PIN
// la tienda le pide escribirlo de nuevo con un mensaje claro. Se borra al verificar el correo nuevo.
ensureColumn("customers", "email_reset_at", "email_reset_at TEXT");
db.exec(`
  CREATE TABLE IF NOT EXISTS email_codes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    purpose     TEXT    NOT NULL,            -- 'register' | 'login' | 'verify'
    email       TEXT    NOT NULL,
    customer_id INTEGER,                      -- login / verify
    phone       TEXT    NOT NULL DEFAULT '',  -- register: celular que se guardará al activar
    ticket      TEXT    NOT NULL DEFAULT '',  -- register: identifica el registro pendiente en el navegador
    code_hash   TEXT    NOT NULL,             -- HMAC del código: nunca el código en claro
    attempts    INTEGER NOT NULL DEFAULT 0,
    expires_at  INTEGER NOT NULL,             -- ms
    created_at  INTEGER NOT NULL,             -- ms
    used_at     INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_email_codes_email  ON email_codes(email, purpose);
  CREATE INDEX IF NOT EXISTS idx_email_codes_ticket ON email_codes(ticket);
  CREATE TABLE IF NOT EXISTS auth_throttle (
    bucket TEXT    NOT NULL,                  -- p. ej. 'send-email:<hash>' (nunca correos ni IP en claro)
    ts     INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_auth_throttle ON auth_throttle(bucket, ts);
`);
// Cuándo se ACERTÓ el código (used_at también se llena al anularlo): lo usa Clientes › Bloqueados.
ensureColumn("email_codes", "ok_at", "ok_at INTEGER");

// Recordatorio de vencimiento por CORREO — separado del de la campanita
// (expiry_notified_at) y del SMS/WhatsApp: una cuenta puede avisar por
// varios canales a la vez. Se manda a los 3 días y al 1 día antes de
// vencer; cada marca es independiente para no repetir ninguno de los dos.
ensureColumn("access_profiles", "email_reminder_3d_sent_at", "email_reminder_3d_sent_at TEXT");
ensureColumn("access_profiles", "email_reminder_1d_sent_at", "email_reminder_1d_sent_at TEXT");

// ─────────────────────────────────────────────────────────────
// CHAT DE SOPORTE EN VIVO — liordark.com <-> panel admin (de prueba, solo
// para un celular — ver SUPPORT_CHAT_TEST_PHONE en store.routes.ts).
// Un solo chat "open" a la vez por celular; al cerrarlo desde el panel se
// borra TODO (mensajes y medios de Cloudinary), a propósito, para no ir
// acumulando espacio con conversaciones ya resueltas.
// ─────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS support_chats (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    client_phone       TEXT    NOT NULL,
    admin_typing_at    TEXT,
    customer_typing_at TEXT,
    admin_seen_at      TEXT,
    customer_seen_at   TEXT,
    created_at         TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at         TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_support_chats_phone ON support_chats(client_phone)`);

// Etiqueta manual del admin para ordenar el inbox ("pendiente" = por
// atender, "cerrado" = ya resuelto pero sin borrar la conversación —
// distinto del botón "Cerrar chat", que sí borra todo).
ensureColumn("support_chats", "tag", "tag TEXT NOT NULL DEFAULT 'pendiente'");

// Asistente automático del chat (ver services/support-bot.service.ts):
// bot_state = en qué paso va la conversación (NULL = sin asistente,
// "human" = ya lo atiende una persona); bot_context = JSON con lo que el
// asistente necesita recordar entre mensajes (ej. cuándo vence el 2FA).
ensureColumn("support_chats", "bot_state", "bot_state TEXT");
ensureColumn("support_chats", "bot_context", "bot_context TEXT NOT NULL DEFAULT '{}'");

// type: "text" | "image" | "video". media_url/media_public_id quedan vacíos
// una vez que el archivo se autodestruye (1 día, ver expiry-chat-media.job.ts)
// — el mensaje se queda como marcador de que hubo una foto/video ahí.
db.exec(`
  CREATE TABLE IF NOT EXISTS support_chat_messages (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id          INTEGER NOT NULL,
    sender           TEXT    NOT NULL,
    type             TEXT    NOT NULL DEFAULT 'text',
    text             TEXT    NOT NULL DEFAULT '',
    media_url        TEXT    NOT NULL DEFAULT '',
    media_public_id  TEXT    NOT NULL DEFAULT '',
    media_resource_type TEXT NOT NULL DEFAULT '',
    media_expires_at TEXT,
    media_expired     INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_support_chat_messages_chat ON support_chat_messages(chat_id)`);

// ─────────────────────────────────────────────────────────────
// CURSO (liordark.com/curso) — compras, progreso por alumno y recursos.
// Ver services/course.service.ts. Los videos y el Excel viven en disco
// (data/course-media/), no en la base.
// ─────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS course_purchases (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id   TEXT    NOT NULL,
    customer_id INTEGER NOT NULL,
    phone       TEXT    NOT NULL,
    order_name  TEXT    NOT NULL UNIQUE,
    amount      TEXT    NOT NULL DEFAULT '0',
    status      TEXT    NOT NULL DEFAULT 'pending', -- 'pending' | 'paid' | 'revoked'
    source      TEXT    NOT NULL DEFAULT 'yape',    -- 'yape' | 'admin'
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    paid_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_course_purchases_customer ON course_purchases(customer_id, course_id);

  CREATE TABLE IF NOT EXISTS course_progress (
    customer_id  INTEGER NOT NULL,
    course_id    TEXT    NOT NULL,
    episode      INTEGER NOT NULL,
    last_second  REAL    NOT NULL DEFAULT 0,
    max_second   REAL    NOT NULL DEFAULT 0,
    duration     REAL    NOT NULL DEFAULT 0,
    completed_at TEXT,
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (customer_id, course_id, episode)
  );

  CREATE TABLE IF NOT EXISTS course_unlocks (
    customer_id INTEGER NOT NULL,
    course_id   TEXT    NOT NULL,
    cue_id      TEXT    NOT NULL,
    unlocked_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (customer_id, course_id, cue_id)
  );

  CREATE TABLE IF NOT EXISTS course_downloads (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    course_id   TEXT    NOT NULL,
    resource    TEXT    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS course_coupons (
    customer_id INTEGER NOT NULL,
    course_id   TEXT    NOT NULL,
    code        TEXT    NOT NULL UNIQUE,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (customer_id, course_id)
  );

  -- 1 acceso mayorista por compra (purchase_id UNIQUE).
  CREATE TABLE IF NOT EXISTS course_wholesale_claims (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_id   INTEGER NOT NULL UNIQUE,
    customer_id   INTEGER NOT NULL,
    phone         TEXT    NOT NULL,
    panel_name    TEXT    NOT NULL,
    wholesaler_id INTEGER NOT NULL,
    created_new   INTEGER NOT NULL DEFAULT 1,
    gift_cents    INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS course_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Visor de códigos: links temporales para que el cliente vea el código de
// SU cuenta (liordark.com/codigo/<token>). Ver code-viewer.routes.ts.
db.exec(`
  CREATE TABLE IF NOT EXISTS code_links (
    token        TEXT PRIMARY KEY,
    account_id   INTEGER NOT NULL,
    email        TEXT    NOT NULL,
    source_id    TEXT    NOT NULL,
    client_phone TEXT    NOT NULL DEFAULT '',
    created_by   TEXT    NOT NULL DEFAULT 'admin', -- 'admin' | 'bot'
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    expires_at   TEXT    NOT NULL,
    opened_at    TEXT,
    closed_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_code_links_phone ON code_links(client_phone, created_at);
`);
// Panel de códigos permanente (liordark.com/mis-codigos/<token>): un link por
// celular + plataforma; la vigencia se calcula en vivo (ver code-panel.service.ts).
db.exec(`
  CREATE TABLE IF NOT EXISTS code_panels (
    token        TEXT PRIMARY KEY,
    client_phone TEXT    NOT NULL,
    platform     TEXT    NOT NULL,
    account_id   INTEGER NOT NULL,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    revoked_at   TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_code_panels_phone ON code_panels(client_phone, platform);
`);
// Consultas de «Códigos» del panel mayorista: se cuentan por perfil (cada
// venta tiene su propio límite diario).
ensureColumn("code_links", "profile_id", "profile_id INTEGER");
// 1 = Soporte le restableció el límite del día: esta consulta ya no cuenta.
ensureColumn("code_links", "quota_reset", "quota_reset INTEGER NOT NULL DEFAULT 0");
// Opción que el cliente eligió al pedir el código (hoy solo Ozark; vacío = la normal de la fuente).
ensureColumn("code_links", "action", "action TEXT NOT NULL DEFAULT ''");

// Links para que el cliente cambie su PIN (liordark.com/cambiar-pin/<token>).
// Valen 10 min y se usan una sola vez.
db.exec(`
  CREATE TABLE IF NOT EXISTS pin_links (
    token       TEXT PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    expires_at  TEXT    NOT NULL,
    opened_at   TEXT,
    used_at     TEXT
  );
`);

// ── CEREBRO DE CUENTAS (ver services/brain.service.ts) ──
// Cada cliente tiene su propia fecha (access_profiles.expires_override) y la
// cuenta guarda hasta cuándo está pagada al proveedor (access_accounts.expires_at).
// PIN por perfil (opcional por cuenta): al cambiar de dueño hay que poner uno
// nuevo (pin_reset_pending) antes de volver a venderlo.
ensureColumn("access_profiles", "pin",               "pin TEXT NOT NULL DEFAULT ''");
ensureColumn("access_profiles", "pin_reset_pending", "pin_reset_pending INTEGER NOT NULL DEFAULT 0");
ensureColumn("access_profiles", "plan_months",       "plan_months INTEGER");
ensureColumn("access_profiles", "moved_at",          "moved_at TEXT");
// 🔄 Reemplazo: de qué cuenta viene el cliente de este perfil (lo ve el panel).
ensureColumn("access_profiles", "replaced_from",     "replaced_from TEXT");
ensureColumn("access_profiles", "replaced_at",       "replaced_at TEXT");
ensureColumn("access_profiles", "replaced_by",       "replaced_by TEXT");
ensureColumn("manual_account_overrides", "replaced_from", "replaced_from TEXT");
// Perfil que queda libre (por donde sea): sin marca de reemplazo.
db.exec(`
  CREATE TRIGGER IF NOT EXISTS trg_profile_freed_clear_replaced
  AFTER UPDATE OF client_phone ON access_profiles
  WHEN NEW.client_phone = '' AND OLD.client_phone != ''
  BEGIN
    UPDATE access_profiles SET replaced_from = NULL, replaced_at = NULL, replaced_by = NULL WHERE id = NEW.id;
  END;
`);
// 🔗 Perfil COMPARTIDO (cerebro, dic-2026): a un cliente con pocos días no se le da
// un perfil de cuenta nueva; comparte el perfil de otro cliente (anfitrión) en una
// cuenta usada. shared_of = id del perfil anfitrión. Al liberarse, la fila se BORRA
// (nunca vuelve al stock): cubre cerebro, panel y limpiezas.
ensureColumn("access_profiles", "shared_of", "shared_of INTEGER");
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_access_profiles_shared ON access_profiles(shared_of);
  CREATE TRIGGER IF NOT EXISTS trg_shared_profile_freed
  AFTER UPDATE ON access_profiles
  WHEN NEW.shared_of IS NOT NULL AND NEW.client_phone = '' AND NEW.wholesaler_id IS NULL
  BEGIN
    DELETE FROM access_profiles WHERE id = NEW.id;
  END;
`);
ensureColumn("access_accounts", "pin_mode",          "pin_mode INTEGER NOT NULL DEFAULT 0");
// ⏸ Venta en pausa: la cuenta tiene problemas — no se ofrece (tienda, bot,
// mayoristas, combos, cerebro); sus clientes actuales siguen igual.
ensureColumn("access_accounts", "sale_paused",       "sale_paused INTEGER NOT NULL DEFAULT 0");
// ✕ Perfiles quitados: la cuenta es de menor categoría y no permite tantos. La fila sale
// de access_profiles (así nadie la vende ni cuenta como lugar) y su copia queda aquí por si se devuelve.
ensureColumn("access_accounts", "removed_profiles",  "removed_profiles TEXT NOT NULL DEFAULT '[]'");
// 📥 Fecha de ingreso (para pedir soporte al proveedor). NULL = la de creación de la fila; las duplicadas copian
// la de su original. Cambiar el correo NO la mueve: es un reemplazo del proveedor y corre la misma garantía.
ensureColumn("access_accounts", "entered_at",        "entered_at TEXT");
// Decisión del cerebro para el vencimiento actual con el proveedor:
// 'renew' (hay que renovarla) | 'drop' (dejarla vencer) | '' (sin decidir).
ensureColumn("access_accounts", "brain_action",      "brain_action TEXT NOT NULL DEFAULT ''");
ensureColumn("access_accounts", "brain_action_for",  "brain_action_for TEXT");
// «🚫 No renovar» (Pagos › Renovaciones): el dueño decidió no pagarla para ESTE vencimiento.
ensureColumn("access_accounts", "no_renew_for",      "no_renew_for TEXT");
// Costo de UNA cuenta al mes con el proveedor (USDT) — para la lista de renovaciones.
ensureColumn("catalog_products", "profiles_per_account", "profiles_per_account INTEGER NOT NULL DEFAULT 5");
ensureColumn("catalog_products", "exclusive", "exclusive INTEGER NOT NULL DEFAULT 0");
ensureColumn("catalog_products", "sort_order", "sort_order INTEGER NOT NULL DEFAULT 0");
ensureColumn("catalog_products", "provider_cost",    "provider_cost TEXT NOT NULL DEFAULT ''");
db.exec(`
  CREATE TABLE IF NOT EXISTS brain_runs (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ran_at    TEXT NOT NULL DEFAULT (datetime('now')),
    origin    TEXT NOT NULL DEFAULT 'auto',
    plan_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE TABLE IF NOT EXISTS brain_sales (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL,
    at       TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_brain_sales_platform ON brain_sales(platform, at);
  -- Días de regalo para alinear la fecha de un cliente con el ciclo de su cuenta
  -- (renovación o mudanza; máximo 3 días, nunca se quitan días).
  CREATE TABLE IF NOT EXISTS brain_gifts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    at         TEXT NOT NULL DEFAULT (datetime('now')),
    kind       TEXT NOT NULL DEFAULT 'renovacion',
    platform   TEXT NOT NULL DEFAULT '',
    account_id INTEGER,
    profile_id INTEGER,
    from_date  TEXT NOT NULL DEFAULT '',
    to_date    TEXT NOT NULL DEFAULT '',
    gift_days  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_brain_gifts_at ON brain_gifts(at);
  -- Promociones de la tienda (solo plan de 1 mes, solo liordark.com).
  CREATE TABLE IF NOT EXISTS promos (
    platform    TEXT PRIMARY KEY,
    promo_price REAL NOT NULL,
    mode        TEXT NOT NULL DEFAULT 'until',
    ends_at     TEXT,
    enabled     INTEGER NOT NULL DEFAULT 1,
    ended_at    TEXT,
    stock_total INTEGER NOT NULL DEFAULT 0,
    stock_sold  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- Promos «mientras el directo esté activo» (las maneja la sección Directos; valen solo con admin_settings live_active = '1').
  CREATE TABLE IF NOT EXISTS promos_live (
    platform    TEXT PRIMARY KEY,
    promo_price REAL NOT NULL
  );
  -- Directos: links de prueba para ver sin cuenta (solo se guarda el hash del token; un solo uso; caducan a los 2 min si no se abren).
  CREATE TABLE IF NOT EXISTS live_links (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER,
    revoked    INTEGER NOT NULL DEFAULT 0
  );
  -- Aviso de promos por correo: bajas por cliente y envíos (uno por campaña; no se duplica el correo a un cliente).
  CREATE TABLE IF NOT EXISTS promo_unsub (
    customer_id INTEGER PRIMARY KEY,
    at          TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS promo_mail_runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_key TEXT NOT NULL,
    started_at  TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT,
    total       INTEGER NOT NULL DEFAULT 0,
    sent        INTEGER NOT NULL DEFAULT 0,
    failed      INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'running'
  );
  CREATE TABLE IF NOT EXISTS promo_mail_recips (
    run_id      INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',
    PRIMARY KEY (run_id, customer_id)
  );
  CREATE TABLE IF NOT EXISTS promos_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_migrations (
    name TEXT PRIMARY KEY,
    at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

console.log("🗄️  SQLite inicializado:", DB_PATH);
