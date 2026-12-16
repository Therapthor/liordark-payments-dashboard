-- ═══════════════════════════════════════════════════════════════════
-- ESQUEMA — liordark-payments-dashboard
-- Se ejecuta automáticamente al iniciar (CREATE TABLE IF NOT EXISTS,
-- idempotente en cada arranque).
-- ═══════════════════════════════════════════════════════════════════

-- Espejo permanente de yape_payments del bot. El bot borra pagos de
-- más de 7 días — acá se guardan para siempre (o hasta que el usuario
-- los borre), para poder armar el historial mensual/anual.
CREATE TABLE IF NOT EXISTS payments (
  id            INTEGER PRIMARY KEY,
  sender_name   TEXT    NOT NULL,
  amount        TEXT    NOT NULL,
  security_code TEXT    NOT NULL DEFAULT '',
  has_code      INTEGER NOT NULL DEFAULT 0,
  status        TEXT    NOT NULL DEFAULT 'pending',
  order_name    TEXT    NOT NULL DEFAULT '',
  created_at    TEXT    NOT NULL, -- ISO 8601 UTC, tal como lo manda el bot
  received_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payments_created ON payments(created_at);
CREATE INDEX IF NOT EXISTS idx_payments_status  ON payments(status);

-- Entradas manuales para días sin datos automáticos (antes de que
-- existiera este panel, o días donde falló la sincronización).
CREATE TABLE IF NOT EXISTS manual_ledger (
  date        TEXT PRIMARY KEY, -- YYYY-MM-DD (hora Lima)
  amount      REAL NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Bookkeeping simple de la sincronización con el bot (para diagnóstico).
CREATE TABLE IF NOT EXISTS sync_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Historial de totales por mes (YYYY-MM) — se recalcula y se actualiza
-- solo cada vez que se consulta un mes (nunca queda "congelado" mal si
-- se corrige un dato viejo), pero queda guardado para no recalcular
-- desde cero cada vez y para poder listar meses pasados más adelante.
CREATE TABLE IF NOT EXISTS monthly_totals (
  month       TEXT PRIMARY KEY, -- YYYY-MM (hora Lima)
  total       REAL NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Historial permanente de órdenes aprobadas (el bot no las guarda una
-- vez entregadas — acá quedan para siempre). Se ven en "Aprobados".
CREATE TABLE IF NOT EXISTS orders_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  message     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_log_created ON orders_log(created_at);

-- ═══════════════════════════════════════════════════════════════════
-- PANEL ACCESOS — cuentas y perfiles de clientes.
--
-- Vive solo acá. Una cuenta (ej. un correo de NETFLIX) tiene
-- N perfiles (5 si la plataforma usa perfiles, 1 si es cuenta única
-- como CANVA/CAPCUT PRO). El vencimiento es UNO solo por cuenta,
-- compartido por todos los clientes que tiene asignados — se renueva
-- la cuenta entera, no cada cliente por separado.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS access_accounts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  platform      TEXT    NOT NULL,
  email         TEXT    NOT NULL,
  password      TEXT    NOT NULL,
  provider      TEXT    NOT NULL DEFAULT '',  -- proveedor — de quién se compró la cuenta
  has_profiles  INTEGER NOT NULL DEFAULT 1,   -- 0 = cuenta única (1 solo cliente, sin perfiles)
  expires_at    TEXT,                         -- YYYY-MM-DD, vencimiento compartido por la cuenta
  link          TEXT    NOT NULL DEFAULT '',  -- enlace opcional (info que se llena a mano), botón "Abrir enlace"
  notes         TEXT    NOT NULL DEFAULT '',
  -- Renovación con el proveedor (independiente del vencimiento del cliente)
  -- — se vende como plan anual pero se paga/renueva mes a mes. Opcional,
  -- se activa por cuenta al crearla o editarla.
  provider_renewal_enabled    INTEGER NOT NULL DEFAULT 0,
  provider_renewal_cost       TEXT    NOT NULL DEFAULT '',
  provider_renewal_currency   TEXT    NOT NULL DEFAULT 'USDT',
  provider_renewal_next_date  TEXT,   -- YYYY-MM-DD
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_access_accounts_platform ON access_accounts(platform);
CREATE INDEX IF NOT EXISTS idx_access_accounts_email    ON access_accounts(email);

CREATE TABLE IF NOT EXISTS access_profiles (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    INTEGER NOT NULL REFERENCES access_accounts(id) ON DELETE CASCADE,
  slot_number   INTEGER NOT NULL,
  profile_name  TEXT    NOT NULL DEFAULT '',
  client_phone  TEXT    NOT NULL DEFAULT '',  -- vacío = perfil libre
  renewal_status TEXT   NOT NULL DEFAULT '',  -- '' = sin marcar, 'yes' = renueva, 'no' = no renueva
  order_ref     TEXT    NOT NULL DEFAULT '',  -- código de orden del bot que compró este perfil (rastreo)
  expires_override TEXT,                      -- fecha "congelada" al reemplazar por Soporte (ver db.ts)
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, slot_number)
);
CREATE INDEX IF NOT EXISTS idx_access_profiles_account ON access_profiles(account_id);
CREATE INDEX IF NOT EXISTS idx_access_profiles_phone   ON access_profiles(client_phone);

-- Historial de cuentas vencidas — cuando una cuenta de access_accounts
-- vence (expires_at < hoy), se copia acá completa (con sus perfiles como
-- snapshot en JSON, tal como estaban al momento de archivarse) y se borra
-- de access_accounts/access_profiles. Es de solo lectura desde el panel —
-- existe para poder resolver reclamos de clientes viejos, no para operar.
CREATE TABLE IF NOT EXISTS access_accounts_history (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  original_account_id INTEGER NOT NULL,
  platform           TEXT    NOT NULL,
  email              TEXT    NOT NULL,
  password           TEXT    NOT NULL,
  provider           TEXT    NOT NULL DEFAULT '',
  has_profiles       INTEGER NOT NULL DEFAULT 1,
  expires_at         TEXT,
  link               TEXT    NOT NULL DEFAULT '',
  notes              TEXT    NOT NULL DEFAULT '',
  profiles_json      TEXT    NOT NULL DEFAULT '[]', -- snapshot de access_profiles al momento de vencer
  archived_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_access_history_platform ON access_accounts_history(platform);
CREATE INDEX IF NOT EXISTS idx_access_history_email    ON access_accounts_history(email);

-- Bitácora de pedidos. Registro puro para seguimiento del admin —
-- no decide si el cliente recibe su cuenta o no, eso ya lo maneja
-- access_accounts/access_profiles. order_name es la clave natural, igual
-- que el código de orden que ya usa el bot.
CREATE TABLE IF NOT EXISTS pending_orders_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  order_name        TEXT    NOT NULL UNIQUE,
  phone             TEXT    NOT NULL,
  platform          TEXT    NOT NULL,
  order_type        TEXT    NOT NULL DEFAULT '', -- 'Compra' | 'Renovación' | 'Compra sin stock'
  payment_confirmed INTEGER NOT NULL DEFAULT 0,
  assigned          INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pending_orders_order_name ON pending_orders_log(order_name);

-- Bitácora de renovaciones.
-- Registro para seguimiento del admin — la fecha de vencimiento real ya
-- se actualiza sola vía access_accounts (cuenta nueva) o el botón
-- "Renovar" del panel (misma cuenta), esto es solo el historial.
CREATE TABLE IF NOT EXISTS renewals_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_name     TEXT    NOT NULL UNIQUE,
  phone          TEXT    NOT NULL,
  platform       TEXT    NOT NULL,
  initial_email  TEXT    NOT NULL DEFAULT '',
  status         TEXT    NOT NULL DEFAULT 'Pendiente de aprobar',
  created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_renewals_order_name ON renewals_log(order_name);

-- Registro de renovaciones YA HECHAS desde Accesos (botón "Renovar" de
-- una cuenta) — una fila por cada cliente ocupando esa cuenta en el
-- momento de renovarla. Para el resumen exportable "Renovados — registro".
CREATE TABLE IF NOT EXISTS renewal_history_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id      INTEGER NOT NULL,
  platform        TEXT    NOT NULL,
  platform_tag    TEXT    NOT NULL DEFAULT '',
  client_phone    TEXT    NOT NULL,
  profile_name    TEXT    NOT NULL DEFAULT '',
  new_expires_at  TEXT,
  renewed_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_renewal_history_renewed_at ON renewal_history_log(renewed_at);

-- Corridas de recordatorios de vencimiento (panel > Renovaciones) — una
-- fila por día (hora Lima). Reemplaza el historial que antes venía del
-- bot de Meta (dado de baja) — ahora registra las tandas manuales que
-- arma el admin acá mismo. pending = no se mandó nada todavía hoy,
-- incomplete = se mandaron tandas pero quedan pendientes, complete =
-- ya no queda nadie pendiente de recordatorio.
CREATE TABLE IF NOT EXISTS reminder_runs (
  run_date     TEXT PRIMARY KEY, -- YYYY-MM-DD (hora Lima)
  sent_count   INTEGER NOT NULL DEFAULT 0,
  status       TEXT    NOT NULL DEFAULT 'pending',
  last_sent_at TEXT,
  completed_at TEXT
);

-- Corridas de SMS de vencimiento (panel > Renovaciones) — igual que
-- reminder_runs pero para el canal SMS (ClickLab/Infobip), que es
-- automático (un solo clic manda a todos los pendientes de hoy, sin el
-- límite de tandas de 5 que tiene WhatsApp por el bloqueador de pop-ups).
-- sending = la corrida está en curso, incomplete = terminó pero algún
-- envío falló, complete = se mandó a todos sin errores.
CREATE TABLE IF NOT EXISTS sms_reminder_runs (
  run_date     TEXT PRIMARY KEY, -- YYYY-MM-DD (hora Lima)
  sent_count   INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  status       TEXT    NOT NULL DEFAULT 'pending', -- pending | sending | incomplete | complete
  started_at   TEXT,
  completed_at TEXT
);

-- Detalle por cliente de cada corrida de SMS — para el modal "Ver
-- clientes notificados" de panel > Renovaciones > SMS.
CREATE TABLE IF NOT EXISTS sms_reminder_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_date     TEXT    NOT NULL,
  client_phone TEXT    NOT NULL,
  platforms    TEXT    NOT NULL DEFAULT '', -- plataformas incluidas en ese SMS, separadas por coma
  status       TEXT    NOT NULL DEFAULT 'sent', -- sent | failed
  message_id   TEXT    NOT NULL DEFAULT '',
  error        TEXT    NOT NULL DEFAULT '',
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sms_reminder_log_run_date ON sms_reminder_log(run_date);

-- SMS automáticos (6 am): quién ya recibió cada etapa (3 días / 1 día) de
-- cada vencimiento. Al renovar cambia la fecha, así que el próximo ciclo
-- vuelve a avisar.
CREATE TABLE IF NOT EXISTS sms_auto_sent (
  profile_id INTEGER NOT NULL,
  expires_on TEXT    NOT NULL,
  stage      INTEGER NOT NULL,
  sent_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (profile_id, expires_on, stage)
);

-- Enlace de renovación de un solo SMS — a diferencia del correo (que usa
-- un token firmado largo, sin problema porque va en un botón HTML), el
-- SMS tiene 160 caracteres de presupuesto, así que acá se guarda un
-- código corto por fila en vez de armar el token en el propio link.
-- Mismo destino final que el botón del correo: renovar.html, sin login.
CREATE TABLE IF NOT EXISTS sms_renewal_links (
  code       TEXT PRIMARY KEY,
  phone      TEXT NOT NULL,
  platform   TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Bitácora de activación manual (CANVA, GEMINI AI PRO, ...). Estas plataformas no
-- usan el modelo de stock (access_accounts): el admin activa el plan a
-- mano con el correo del cliente, y esto solo queda como registro de esa
-- aprobación.
CREATE TABLE IF NOT EXISTS canva_orders_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_name   TEXT    NOT NULL UNIQUE,
  phone        TEXT    NOT NULL,
  client_email TEXT    NOT NULL DEFAULT '',
  platform     TEXT    NOT NULL DEFAULT 'CANVA ANUAL',
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_canva_orders_order_name ON canva_orders_log(order_name);

-- Catálogo propio del panel (Configuración > Catálogo). Alimenta el
-- desplegable de plataforma en Accesos. NO está conectado al bot/WhatsApp
-- todavía — es un catálogo aparte hasta que se decida migrar esa fuente.
CREATE TABLE IF NOT EXISTS catalog_products (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  platform     TEXT    NOT NULL,
  title        TEXT    NOT NULL DEFAULT '',
  price        TEXT    NOT NULL DEFAULT '0',
  has_profiles INTEGER NOT NULL DEFAULT 1,
  description  TEXT    NOT NULL DEFAULT '',
  image_url    TEXT    NOT NULL DEFAULT '',
  keywords     TEXT    NOT NULL DEFAULT '', -- separadas por coma — para que el bot reconozca "quiero netflix 4k"
  active       INTEGER NOT NULL DEFAULT 1,  -- apagado = no sale más en el desplegable de Accesos
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Combos (Configuración > Catálogo > Combos) — un combo agrupa perfiles de
-- VARIAS plataformas distintas bajo un solo pago (ej. 1 Netflix + 1 Spotify
-- + 1 Crunchyroll), no varios perfiles repetidos de una misma plataforma.
-- Todavía NO está conectado al flujo de WhatsApp — se prepara para cuando
-- el catálogo se traspase al panel y la entrega pueda ser inmediata.
CREATE TABLE IF NOT EXISTS catalog_combos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  price        TEXT    NOT NULL DEFAULT '0',
  description  TEXT    NOT NULL DEFAULT '',
  image_url    TEXT    NOT NULL DEFAULT '',
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Cada fila es una plataforma dentro de un combo (ej. combo #3 → "NETFLIX"
-- x1, "SPOTIFY" x1, "CRUNCHYROLL" x1). quantity casi siempre es 1, pero se
-- deja libre por si algún combo repite perfiles de una misma plataforma.
CREATE TABLE IF NOT EXISTS catalog_combo_items (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  combo_id  INTEGER NOT NULL,
  platform  TEXT    NOT NULL,
  quantity  INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_combo_items_combo ON catalog_combo_items(combo_id);

-- Métodos de pago (Configuración > Métodos de pago). Por ahora solo se usa
-- como referencia/lista propia del panel — no está conectado al selector
-- de método de pago que ya usa el bot en WhatsApp.
CREATE TABLE IF NOT EXISTS payment_methods (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  image_url    TEXT    NOT NULL DEFAULT '', -- ej. QR de Yape
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Flujo del bot (Configuración > Flujo). Fila única (id=1) — textos y
-- títulos de botones del flujo de WhatsApp, editables sin tocar código
-- ni redeployar el bot. El bot los lee cada pocos minutos vía
-- /api/stock/flow-config; si no puede, sigue con lo último que tenía.
-- La FORMA del flujo (qué botones existen, qué hacen) sigue viviendo
-- en el código del bot — acá solo se edita el texto.
CREATE TABLE IF NOT EXISTS bot_flow_config (
  id                      INTEGER PRIMARY KEY CHECK (id = 1),
  welcome_greeting        TEXT    NOT NULL DEFAULT '',
  menu_prompt             TEXT    NOT NULL DEFAULT '',
  btn_terms_title         TEXT    NOT NULL DEFAULT '',
  btn_products_title      TEXT    NOT NULL DEFAULT '',
  btn_support_title       TEXT    NOT NULL DEFAULT '',
  terms_text              TEXT    NOT NULL DEFAULT '',
  support_message         TEXT    NOT NULL DEFAULT '',
  contact_phone           TEXT    NOT NULL DEFAULT '',
  contact_wa_link         TEXT    NOT NULL DEFAULT '',
  fallback_unknown_option TEXT    NOT NULL DEFAULT '',
  fallback_unknown_type   TEXT    NOT NULL DEFAULT '',
  back_main_response      TEXT    NOT NULL DEFAULT '',
  updated_at              TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Proveedores (Configuración > Proveedores). Alimenta el desplegable de
-- "Proveedor" al crear/editar cuentas en Accesos, y el botón 🔑 de soporte
-- (abre WhatsApp al proveedor de esa cuenta).
CREATE TABLE IF NOT EXISTS providers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  whatsapp     TEXT    NOT NULL DEFAULT '',
  notes        TEXT    NOT NULL DEFAULT '',
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ═══════════════════════════════════════════════════════════════════
-- CLIENTES DE LA TIENDA WEB (liordark.com) — login propio, separado
-- del login de admin (que sigue siendo una sola contraseña compartida).
--
-- phone vincula al cliente con sus compras ya existentes en
-- access_profiles/access_accounts_history (mismo teléfono que usaba
-- con el bot de WhatsApp) — así alguien que ya compró antes ve sus
-- cuentas activas apenas se registra con el mismo número.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS customers (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  phone               TEXT    NOT NULL UNIQUE,
  password_hash       TEXT    NOT NULL,
  password_plain      TEXT    NOT NULL DEFAULT '', -- para reenviar accesos por WhatsApp desde el panel
  is_guest            INTEGER NOT NULL DEFAULT 0,
  suspended_until     TEXT,                        -- ISO datetime; NULL o pasado = no suspendida
  created_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Notificaciones para el cliente en liordark.com (campanita del topbar) —
-- se crean solo en dos eventos: cuenta nueva asignada (sellProfile) o
-- cuenta renovada (renewAccount / createAccountFromRenewal). read_at NULL
-- = no leída todavía.
CREATE TABLE IF NOT EXISTS customer_notifications (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  client_phone  TEXT    NOT NULL,
  type          TEXT    NOT NULL, -- 'new_account' | 'renewed'
  platform      TEXT    NOT NULL,
  account_email TEXT    NOT NULL DEFAULT '', -- para resaltar la tarjeta exacta en "Mis cuentas"
  message       TEXT    NOT NULL,
  read_at       TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_notifications_phone ON customer_notifications(client_phone);

-- Reportes de soporte del cliente (botón "Soporte" en Mis cuentas de
-- liordark.com, o del mayorista en Clientes — panel admin > Soportes los
-- junta a todos). account_email/password quedan como foto del momento del
-- reporte — si la cuenta se reemplaza después, el reporte sigue mostrando
-- con qué credenciales tenía el problema. wholesaler_id: NULL = lo reportó
-- un cliente de liordark.com; si no, lo reportó ESE mayorista a nombre de
-- client_phone (uno de sus propios clientes).
CREATE TABLE IF NOT EXISTS support_tickets (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  client_phone     TEXT    NOT NULL,
  wholesaler_id    INTEGER,
  platform         TEXT    NOT NULL,
  account_email    TEXT    NOT NULL DEFAULT '',
  account_password TEXT    NOT NULL DEFAULT '',
  provider         TEXT    NOT NULL DEFAULT '',
  problem          TEXT    NOT NULL DEFAULT '',
  status           TEXT    NOT NULL DEFAULT 'pending', -- 'pending' | 'seen' | 'attended'
  resolution_message TEXT  NOT NULL DEFAULT '', -- mensaje del admin al atender, para la notificación del cliente/mayorista
  replaced_at      TEXT, -- se marca al usar "Reemplazar" (pool o manual) — cambia el mensaje por defecto
  created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  attended_at      TEXT
);
-- (el índice sobre wholesaler_id se crea en db.ts, después de la
-- migración que agrega la columna — acá rompería en una base ya existente
-- donde support_tickets no la tenía todavía.)

-- Reemplazo manual de Soporte (liordark.com o mayorista) — una garantía
-- puntual para el cliente hasta que venza, SIN pasar por el inventario de
-- Accesos (no es cuenta real del pool, no aparece en Accesos). Exclusivo
-- del flujo de Soporte — ver manual-overrides.repository.ts y
-- access.repository.ts (replaceClientAccountManual). wholesaler_id: NULL
-- = cliente retail de liordark.com; si no, cliente de ESE mayorista.
CREATE TABLE IF NOT EXISTS manual_account_overrides (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  client_phone  TEXT    NOT NULL,
  wholesaler_id INTEGER,
  platform      TEXT    NOT NULL,
  email         TEXT    NOT NULL DEFAULT '',
  password      TEXT    NOT NULL DEFAULT '',
  profile_name  TEXT    NOT NULL DEFAULT '',
  provider      TEXT    NOT NULL DEFAULT '',
  expires_at    TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_manual_overrides_phone ON manual_account_overrides(client_phone);
CREATE INDEX IF NOT EXISTS idx_manual_overrides_wholesaler ON manual_account_overrides(wholesaler_id);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status);
-- «↩️ Reversa»: foto de dónde estaba el cliente ANTES de cambiarle la cuenta,
-- para poder regresarlo si el cambio fue un error (ver account-undo.repository.ts).
CREATE TABLE IF NOT EXISTS account_change_undo (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at         TEXT    NOT NULL DEFAULT (datetime('now')),
  platform           TEXT    NOT NULL,
  client_phone       TEXT    NOT NULL,
  wholesaler_id      INTEGER,
  mode               TEXT    NOT NULL DEFAULT 'fresh',
  temporary          INTEGER NOT NULL DEFAULT 0,
  from_kind          TEXT    NOT NULL DEFAULT 'profile',
  from_account_id    INTEGER,
  from_account_email TEXT    NOT NULL DEFAULT '',
  from_profile_id    INTEGER,
  from_profile_name  TEXT    NOT NULL DEFAULT '',
  from_expires_at    TEXT,
  from_snapshot      TEXT    NOT NULL DEFAULT '{}',
  to_kind            TEXT    NOT NULL DEFAULT 'profile',
  to_account_id      INTEGER,
  to_account_email   TEXT    NOT NULL DEFAULT '',
  to_profile_id      INTEGER,
  to_override_id     INTEGER,
  to_profile_name    TEXT    NOT NULL DEFAULT '',
  to_account_expires_before TEXT,
  ticket_id          INTEGER,
  undone_at          TEXT
);
CREATE INDEX IF NOT EXISTS idx_account_change_undo_client ON account_change_undo(client_phone, platform);


-- ═══════════════════════════════════════════════════════════════════
-- MAYORISTA — distribuidores con cuenta propia (la crea el admin, nunca
-- se auto-registran), que recargan un saldo de créditos por Yape y lo
-- gastan comprando perfiles a precio mayorista o pidiendo cuentas
-- completas a pedido, y gestionan sus propios sub-clientes desde
-- mayorista.liordark.com. Ver access_profiles.wholesaler_id más abajo
-- (migración en db.ts) para cómo se reparte el stock.
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS wholesalers (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  phone               TEXT    NOT NULL UNIQUE,
  password_hash       TEXT    NOT NULL,
  password_plain      TEXT    NOT NULL DEFAULT '', -- igual que customers, para reenviar por WhatsApp
  display_name        TEXT    NOT NULL DEFAULT '',
  balance_cents       INTEGER NOT NULL DEFAULT 0,  -- lectura rápida; la fuente de verdad es el ledger
  status              TEXT    NOT NULL DEFAULT 'active', -- 'active' | 'disabled'
  last_activity_at    TEXT    NOT NULL DEFAULT (datetime('now')), -- última compra/recarga — regla de 1 mes
  failed_login_count  INTEGER NOT NULL DEFAULT 0,
  locked_until        TEXT,
  created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Bitácora de movimientos de saldo — append-only, es la fuente de verdad
-- para auditoría (balance_cents de arriba es solo la lectura rápida).
-- Toda fila la escribe applyWholesalerCreditChange, nunca a mano.
CREATE TABLE IF NOT EXISTS wholesaler_credit_ledger (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  wholesaler_id       INTEGER NOT NULL REFERENCES wholesalers(id),
  type                TEXT    NOT NULL, -- 'topup_yape' | 'topup_manual_admin' | 'debit_manual_admin' |
                                         -- 'purchase_profile' | 'purchase_full_account' | 'renewal' | 'wipe_inactive'
  amount_cents        INTEGER NOT NULL, -- positivo = crédito, negativo = débito
  balance_after_cents INTEGER NOT NULL, -- snapshot después de este movimiento
  reference           TEXT    NOT NULL DEFAULT '', -- order_name del Yape, id de perfil/pedido, o nota del admin
  created_by          TEXT    NOT NULL DEFAULT '', -- 'system' o identificador del admin
  created_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wholesaler_ledger_wholesaler ON wholesaler_credit_ledger(wholesaler_id);

-- Cola de "cuentas completas a pedido" — no sale de stock, el admin la
-- prepara a mano (hasta 5 horas) y la entrega desde acá.
CREATE TABLE IF NOT EXISTS wholesale_full_account_orders (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  wholesaler_id             INTEGER NOT NULL REFERENCES wholesalers(id),
  platform                  TEXT    NOT NULL,
  quantity                  INTEGER NOT NULL DEFAULT 1,
  unit_price_cents          INTEGER NOT NULL,
  total_cents               INTEGER NOT NULL,
  end_client_phone          TEXT    NOT NULL DEFAULT '',
  status                    TEXT    NOT NULL DEFAULT 'queued', -- 'queued' | 'prepared' | 'delivered' | 'cancelled'
  due_by                    TEXT    NOT NULL, -- created_at + 5h
  delivered_account_email   TEXT    NOT NULL DEFAULT '',
  delivered_account_password TEXT   NOT NULL DEFAULT '',
  seen_by_wholesaler        INTEGER NOT NULL DEFAULT 0,
  notes                     TEXT    NOT NULL DEFAULT '',
  created_at                TEXT    NOT NULL DEFAULT (datetime('now')),
  prepared_at               TEXT,
  delivered_at              TEXT
);
CREATE INDEX IF NOT EXISTS idx_wfao_wholesaler ON wholesale_full_account_orders(wholesaler_id);
CREATE INDEX IF NOT EXISTS idx_wfao_status     ON wholesale_full_account_orders(status);

-- Notificaciones para el mayorista en mayorista.liordark.com (campanita del
-- header) — mismo criterio que customer_notifications: compra añadida a su
-- registro (sellProfileForWholesaler / activación manual), cuenta completa
-- ya entregada (markFullAccountDelivered), o un sub-cliente suyo por vencer
-- (generado al pedir /notifications, ver access_profiles.expiry_notified_at).
CREATE TABLE IF NOT EXISTS wholesaler_notifications (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  wholesaler_id INTEGER NOT NULL REFERENCES wholesalers(id),
  type          TEXT    NOT NULL, -- 'purchase_added' | 'full_account_ready' | 'client_expiring'
  platform      TEXT    NOT NULL,
  account_email TEXT    NOT NULL DEFAULT '',
  message       TEXT    NOT NULL,
  read_at       TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wholesaler_notifications_wid ON wholesaler_notifications(wholesaler_id);

-- «Avísame cuando haya stock»: una suscripción por cliente y plataforma.
-- notified_at NULL = sigue esperando; con fecha = ya se le avisó (un solo aviso).
CREATE TABLE IF NOT EXISTS stock_alerts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  platform    TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  notified_at TEXT,
  UNIQUE (customer_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_stock_alerts_pending ON stock_alerts(platform, notified_at);
