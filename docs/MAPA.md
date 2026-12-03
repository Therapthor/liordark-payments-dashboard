# Mapa del repo — dónde está cada cosa

Para ubicarse rápido sin recorrer el repo. Se citan **nombres** de funciones y secciones (`// ── Sección ──`), no números de línea: búscalos con grep. Si mueves o creas algo importante, actualiza este mapa en el mismo commit.

## 1. Buscador rápido: «quiero cambiar…»

| Quiero cambiar… | Pantalla (front) | Servidor | Datos |
|---|---|---|---|
| Manguito Pro: claves de API, topes, celulares | `public/js/manguito-admin.js` (Configuración › 🥭 Manguito Pro, `#config-section-manguito`) | `routes/manguito-admin.routes.ts` → `services/manguito.service.ts` («Claves de API», `editCredential`) | `admin_settings` |
| Manguito Pro: avisos a Soportes (sin saldo, clave rechazada, errores) | Soportes | `manguito.service.ts` → `incident()`, `reportKeyProblem`, `noteChatError` | `support_tickets` (kind `system`, sin duplicar: `createSystemIncident`) |
| Manguito Pro: chat, modelos, compactar, memoria | `public-store/js/manguito.js`, `manguito-md.js`, `manguito-files.js`, `manguito-pdf.js` (lee PDF en el navegador con pdf.js 5.7.284, vendorizado en `js/vendor/pdfjs/`: texto + capturas de páginas con imágenes, subidas como `pdfpage`; el servidor las describe una vez en `describePdfPages`; con una clave marcada «lector» (oficial, Haiku) el servidor lee los adjuntos una vez en `digestAttachments`, guarda el resumen en `ai_messages.digest` y la respuesta solo recibe ese texto; si las claves de respuesta fallan, responde el lector con el nivel rápido) | `routes/manguito.routes.ts` (`/api/store/ai`) → `manguito.service.ts` (`runChat`, «Selector de modelo», «Compactación», «Memoria») | `ai_conversations`, `ai_messages`, `ai_usage`, `ai_uploads` |
| Manguito Pro: SOLO créditos (paquetes `ai_credit_packs`), compra Yape, campanita. El plan mensual (límites 3 h / semana / mes) se retiró en nov-2026 | `manguito.js` («paquetes y compra», «saldo») | `manguito.service.ts` («Compra», `pickSource` créditos → gratis, `sendWalletNotices`, `manguitoCatalogForAi`) | `ai_wallets` (`plan_*`/`window_start` ya sin uso; `plan_converted_at`), `ai_purchases` |
| Manguito Pro: migración única mensual → créditos (al arrancar; red de seguridad por cartera en `settledWallet`). Regla: el MAYOR entre S/ pagados × días que faltan ÷ 30 × (US$ por S/ del mejor paquete) y lo no gastado del plan; avisa por campanita + correo (clientes) y campanita (mayorista de la key) | — | `services/manguito-creditos.service.ts` (`runMonthlyToCreditsMigration`, `convertWalletPlan`, `creditsForPlan`), llamada desde `index.ts` | marca `admin_settings.manguito_creditos_v1` (resumen en JSON, solo totales); filas `ai_purchases` `conversion-mensual-<cartera>-<inicio>` (kind `gift`) |
| Manguito Pro: keys de mayoristas (cada key = un paquete de créditos a precio mayorista; sin «mensual» ni «quitar límites») / login con key | `public-wholesale/js/app.js` (MANGUITO PRO) | `services/manguito-keys.service.ts`, `routes/wholesaler.routes.ts` (`/manguito/*`) | `ai_keys` |
| Manguito Pro: freno a quien prueba keys (4 fallos → 1 min, 10 min, 1 h, 6 h, permanente) y desbloqueo | `public/js/manguito-admin.js` (Conexiones bloqueadas) | `services/manguito-key-guard.service.ts`, `routes/manguito-public.routes.ts` (`/key-login`), `routes/manguito-admin.routes.ts` (`/key-blocks/:id`) | `ai_key_login_guard` |
| Manguito Pro: compartir chat | `public-store/js/manguito-share.js`, `manguito/compartido.html` | `services/manguito-share.service.ts`, `routes/manguito-public.routes.ts` | `ai_shares` |
| Lista de precios para WhatsApp (PDF con precios de 1 mes en vivo, «Streaming» y «Música y IA», Yape con número y titular; incluye productos sin stock) | `public/lista-precios.html` + `css/lista-precios.css` + `js/lista-precios.js` (botón «📄 Lista de precios» en Configuración › Catálogo; «Descargar PDF» ajusta el alto de la hoja y abre imprimir; `MUSIC_AI` decide el cuadro, `cleanTitle` arregla títulos), logo `public/assets/logo-tienda.webp` | `GET /api/store/catalog` y `GET /api/store/payment-methods` (públicos) | catálogo + `payment_methods.description` |
| Cuentas y perfiles de streaming (dentro de una plataforma: «Vencen primero», «Vacías (N)» = solo cuentas sin clientes, en filas compactas, estado por plataforma en `localStorage` `access-empty-filter`; «Compactar todo») | `public/js/access.js` (Accesos; `isEmptyAccount`, `renderEmptyRow`, `togglePlatformEmpty`; estilos `.access-empty-*` en `mango.css`) | `routes/access.routes.ts` → `services/access.service.ts` | `access_accounts`, `access_profiles` |
| Renovaciones / cerebro de cuentas | `public/js/brain.js`, `full-renewals.js` (Pagos › Renovaciones) | `services/brain.service.ts` (`runBrain`, `brainOverview`), `access.service.ts` (`runRenewalCutover`) | `brain_runs`, `brain_sales`, `renewal_history_log` |
| «Subiendo stock» (sin stock = no se vende ni se reserva, en tienda y mayoristas). Stock = perfiles libres vendibles (`sellableCount`: cuentas activas, no en pausa, con el piso de días y sin «PIN por cambiar»); CANVA/GEMINI/YOUTUBE (activación a mano) no usan stock; renovaciones, curso, Manguito Pro, recargas y «cuenta completa a pedido» tampoco | tienda: `public-store/js/app.js` (`isOutOfStock`, `CLOCK_SVG`, `refreshStock` cada 20 s, ficha `paintStock`), `css/mango-store.css` (`.stock-clock`, reloj con `prefers-reduced-motion`); mayorista: `public-wholesale/js/app.js` (`catalogCardHtml`, `dropSoldOutFromCart`, `startComprarPolling`), `css/style.css` | `routes/store.routes.ts` (`GET /api/store/stock` y `/catalog` solo con booleano `inStock`; `POST /checkout` responde 409 «Estamos subiendo stock de X…»), `routes/wholesaler.routes.ts` (`/catalog` con `inStock`; `POST /purchase` rechaza con 409 antes de cobrar); un pago que ya entró y se queda sin stock sigue como «Compra sin stock» pendiente (lo maneja el bot). El bot de WhatsApp NO pasa por estas rutas | `access.repository.ts` (`freeProfileStats`, `listPlatforms`, `listWholesalerAvailability`) |
| Piso de venta por plataforma (28/25 días, a mano o automático), regalo de hasta 3 días para alinear fechas | `public/js/brain.js` (tarjetas «Piso de venta», «Agotado», «Días de regalo») | `db/sell-floor.ts`, `db/brain-platforms.ts` (`extendClientDate`, `alignRank`), `access.repository.ts` (`freeProfileStats`, `pickFreeProfile`), `PUT /api/access/brain/floor/:platform` | `admin_settings` (`brain_floor_*`), `brain_sales`, `brain_gifts` |
| Avisos / SMS de vencimiento | `public/js/app.js` (Renovaciones › Avisos) | `routes/renewals.routes.ts`, `services/sms*.ts`, `jobs/expiry-reminder-email.job.ts` | `reminder_runs`, `sms_reminder_*` |
| Códigos (bandeja, pedidos, actividad) | `public/js/codes.js`, `codes-inbox.js`, `code-viewer.js` | `access.routes.ts` (`/codes/*`), `services/codes-lookup.service.ts`, `codes-brain.service.ts`, `code-requests.service.ts`, `codes-lanes.ts`, `client-codes.service.ts` (consultas del cliente: tienda › Códigos y chat de Soporte, 3 por cuenta al día) | `account_codes`, `code_requests`, `code_links` |
| Buzones de correo (Gmail/Outlook) | `public/js/mail-admin.js` (Configuración › Correos) | `routes/mail-connections.routes.ts` → `services/mail-connections.service.ts`, `services/codes/gmail-codes.service.ts` | — |
| Soporte con IA: chat de la tienda (con o sin sesión), «Hablar con una persona», anti-abuso | `public-store/js/soporte-chat.js` + `css/soporte-chat.css` (`window.LiordarkSupport.open(tema)`; cualquier `data-support="tema"` lo abre) | `routes/support-ai.routes.ts` (`/api/store/support-ai`) → `services/support-ai.service.ts` («Guardia anti-abuso», herramientas del modelo `runTool`, `runModel`; cuadros en el chat: código, renovar, comprar, ingresar; catálogo para la IA `storeCatalogForAi`; un chat sin sesión pasa al cliente cuando inicia sesión), `services/access-recovery.service.ts` (`sendAccessCode`) | `ai_support_chats`, `ai_support_messages`, `ai_support_uploads` (disco `data/ai-support-uploads`, 30 días), `ai_support_usage` |
| Soporte en la tienda = un solo canal: botón «💬 Escríbenos por el chat» + «Mis reportes» (solo lectura). Imágenes del chat: 📎, pegar (Ctrl+V) y arrastrar y soltar (solo imágenes, se comprimen en el navegador) | `public-store/index.html` (`#page-support`), `public-store/js/app.js` (`loadSupportTickets`), `soporte-chat.js` (`addFiles`, `onPaste`) | `routes/store.routes.ts` (`/support/tickets`) | `support_tickets` |
| Soporte para mayoristas («💬 Mensaje a Manguito», misma IA al inicio y luego el dueño; sin herramientas de cuentas de clientes) | `public-wholesale/js/soporte-chat.js` + `css/soporte-chat.css` (COPIA de los de `public-store/`: al cambiar uno, copiar al otro; se configura con `data-*` del `<script>`: `data-api`, `data-key`, `data-title`, `data-manual`), `showLauncher()/hideLauncher()` desde `app.js` (`showView`); `data-support-chat="general"` abre el chat | `routes/support-ai.routes.ts` (`supportAiWholesaleRoutes`, montado en `wholesaler.routes.ts` → `/api/wholesaler/support-ai/…` antes de la membresía) → `services/support-ai.service.ts` (`wholesalePrompt`, `WHOLESALE_TOOLS`, `wholesaleCatalogForAi`) | `ai_support_chats.wholesaler_id` (`openChatForWholesaler`…); en el panel el chat llega con `kind: "wholesaler"`, `wholesalerName`, `wholesalerPhone` (3 últimos dígitos) |
| Soporte con IA: claves propias, modelo, instrucciones extra, información de plataformas (`sai_knowledge`), gasto (Configuración › 🎧 Soporte IA) y el chat de Soportes (como WhatsApp: Enter envía, imágenes 📎/pegar/arrastrar con visor propio, «✨ Corregir con IA» `polishAdminText` (kind `polish`, original en meta del mensaje), comandos `/codigo /cuenta /bienvenida /despedida /renovar /comprar`, cuadros comprar/renovar `sendCardToChat`, reportes abiertos del cliente dentro del chat `chatTickets`, correo «Tienes una respuesta de Soporte» máx. 1 cada 10 min por chat `emailSupportChatReply`) | `public/js/soporte-ia-admin.js` (Configuración) y `public/js/soporte-inbox.js` (el chat) | `routes/support-ai.routes.ts` (`/api/support-ai`, admin) | `admin_settings` (`sai_*`), `ai_support_*` |
| Telegram «Liordark Ops» (avisos con botones de reportes, incidencias, desbloqueos y chats; /pendientes, /cliente; resumen 8:00; vincular con código `/vincular`) | `public/js/telegram-admin.js` (Configuración › 📲 Telegram, `#config-section-telegram`) | `routes/telegram.routes.ts` (`/api/telegram`) → `services/telegram-ops.service.ts` (long polling `getUpdates`, escucha `onDashboardEvent`; acciones = mismas funciones del panel: `setTicketInReview`, `resolveTicketSolved`, `replaceTicketAccount`, `replyToTicket`, `approveUnlockRequest` en `login-unlock.service.ts`, `adminReply`/`adminClose`); variable opcional `TELEGRAM_API_BASE` (pruebas) | `admin_settings` (`tg_token`, `tg_chat`, `tg_users`, `tg_notify`, `tg_bot_id`) |
| Soportes = UNA bandeja como WhatsApp Web (izquierda: buscador + Todos/Te esperan/Cerrados y una fila por persona; derecha: su chat con IA, sus reportes `support_tickets` y pedidos de desbloqueo dentro de la línea de tiempo, franja «🧠 Contexto de la IA» + «🧠 Resumir», composer con Enter/📎/pegar/arrastrar/✨/`/` comandos). Conversación `⚙️ Sistema` fijada arriba (incidencias `kind='system'`). Claves: `c:<cliente>` `w:<mayorista>` `a:<chat sin sesión>` `p:<celular sin cuenta>` `sys`. En celular (≤760 px) lista → chat con ← | `public/js/soporte-inbox.js` (lista, chat, composer, imágenes, comandos; sondeo 5 s solo con sesión), `public/js/soportes.js` (acciones de reportes, ventana «Reemplazar cuenta» = `LiordarkReplace`, aprobar/rechazar desbloqueos), `soporte-ia-admin.js` solo Configuración › Soporte IA; estilos `.sx-*` (y `.sp-*` compartidos) al final de `mango.css` | `routes/support-ai.routes.ts` → `/api/support-ai/inbox` (`GET ?filter=all\|waiting\|closed&q=`, `GET /:key`, `POST /:key/send\|upload\|accounts\|send-code\|card\|close\|summary`; «Ver cuentas» trae un `ref` por cuenta y el botón «🔄 Reemplazar» abre `LiordarkReplace` con `GET /:key/replace-options?ref=` y `POST /:key/replace?ref=` → `inboxReplace` (comprueba que la cuenta es de esa persona, usa `replaceClientTo` como Accesos/reportes y deja la nota interna «🔄 Reemplazaste…» `meta.internal`, que `customerView` no muestra al cliente; funciona en clientes y en mayoristas = sus clientes, `canAccounts`) → `services/support-inbox.service.ts` (`gather` junta chats + reportes + desbloqueos + incidencias de los últimos 60 días; `inboxSend` crea chat «con una persona» si no hay; `p:` responde con `replyToTicket`; `inboxSummarize` con kind `summary`, 300 tokens, 10 s). Las rutas viejas `/chats…`, `/api/support/…` y `/api/customers/unlock-requests` siguen (Telegram y otros las usan); «Responder» un reporte → campanita/correo | `support_tickets`, `support_ticket_replies`, `login_unlock_requests`, `ai_support_chats` (`handoff_reason` = «resumen para Manguito», hasta 400), `ai_support_summaries` (resumen pedido), `admin_settings` (`sai_quick_replies`) |
| Correos mal escritos (Resend rechaza «…@gmail.con»): lista en Soportes › ⚙️ Sistema («📋 Ver correos mal escritos (N)»), etiqueta «⚠️ Correo mal escrito» en la cabecera del cliente, «💬 Avisar» (texto prellenado) y «🔄 Reiniciar correo»; al entrar con celular + PIN la tienda le pide el correo de nuevo (modo `fix` del cuadro de correo, con corrector de dominios) | `public/js/soporte-inbox.js` («Correos mal escritos»: `badBlockHtml`, `renderBadBar`, `badNotify`, `badReset`), `#sx-badbar` en `index.html`, estilos `.sx-bad-*`; tienda: `public-store/js/app.js` (`EMAIL_DOMAIN_FIXES`, `emailNeedsFix`, modo `fix`) | `routes/support-ai.routes.ts` (`GET /inbox/bad-emails`, `POST /inbox/bad-emails/:customerId/reset`) → `services/bad-emails.service.ts` (`listBadEmails`, `suggestEmailFix`, `resetBadEmail`; detalle de la bandeja trae `badEmails` en `sys` y `badEmail` en un cliente); `email.service.ts` (`emailHash`, `rejectedAddressLog`); `GET /api/store/auth/me` devuelve `emailReset` | `email_log.to_hash` (huella con llave, solo de rechazos; 60 días), `customers.email_reset_at`. email_log no guarda direcciones: se compara la huella con el correo ACTUAL del cliente (si lo cambió, sale solo de la lista); sin huella (rechazos viejos) se detecta por formato/dominio. Mayoristas: no tienen correo guardado |
| Bot de soporte en el chat (sin IA) | — | `services/support-bot.service.ts` (`runSupportBotSweep` cada 10 s) | `support_chats`, `support_chat_messages` |
| Mayoristas (admin) | `public/js/wholesalers.js` | `routes/wholesalers-admin.routes.ts` | `wholesalers`, `wholesaler_credit_ledger`, `wholesale_full_account_orders` |
| Panel del mayorista | `public-wholesale/js/app.js` | `routes/wholesaler.routes.ts`, `wholesaler-auth.routes.ts` | `wholesaler_*` |
| Tienda: catálogo, combo, checkout, Mis cuentas | `public-store/js/app.js` (secciones CATÁLOGO, ARMA TU COMBO, CHECKOUT…) | `routes/store.routes.ts` | `catalog_products`, `catalog_combos`, `store_web_orders` |
| Catálogo y combos (admin) / PDF | `public/js/catalog.js` | `routes/catalog.routes.ts`, `services/catalog-pdf.service.ts`, `product-media.service.ts` | `catalog_*` |
| Renovar desde link (SMS/correo) | `public-store/renovar.html` + `js/renovar.js` | `store.routes.ts` (`/renew/*`, `/renew-code/*`) | `renewal_pay_links`, `sms_renewal_links` |
| Clientes, bloqueos, seguridad | `public/js/web-customers.js`, `security.js`, `passkey.js` | `routes/customers.routes.ts`, `auth.routes.ts`, `services/security.service.ts` | `customers`, tablas de `security.repository.ts` |
| Entrar a la tienda con correo + código de 4 dígitos (registro, entrar, confirmar/cambiar correo, clientes antiguos celular+PIN) | `public-store/js/app.js` («Entrar con correo + código», `showCodeCard`, `openEmailReminderModal`), `index.html` (`#auth-modal`, `#email-reminder-modal`) | `routes/customer-auth.routes.ts` (`/register*`, `/login-code`, `/login-verify`, `/email/send`, `/email/verify`) → `services/email-login.service.ts` (códigos con hash, límites); `services/access-recovery.service.ts` (`sendAccessCode`, para el chat de Soporte); plantilla `loginCodeEmail` en `customer-update-email.service.ts` | `customers.email_verified_at`, `customers.phone_login_off`, `email_codes`, `auth_throttle` |
| «¿Olvidaste tu PIN?» por SMS y «Pedir que me desbloqueen» (tienda) | `public-store/js/app.js` (`showPinCodeCard`, `#forgot-card`, `#pin-code-card`, `#pin-new-card`, `#unlock-card`), `index.html` | `routes/customer-auth.routes.ts` (`/pin-sms/send|verify|reset`, `/unlock-request`) → `services/sms-pin-reset.service.ts` (límites, códigos con hash, SMS_OUTBOX_FILE en pruebas); panel: `routes/customers.routes.ts` (`/unlock-requests*`) → `db/login-unlock-requests.repository.ts` | `sms_pin_codes`, `sms_pin_sends`, `login_unlock_requests`, ajuste `sms_pin_daily_cap` (admin_settings) |
| Links de venta `/v/<código>` | `public/js/sale-links.js` | `routes/sale-links.routes.ts` | `sale_links` |
| Curso | `public/js/course-admin.js`; `public-store/curso/*`, `js/curso*.js`, `aprender.js` | `routes/course*.routes.ts` → `services/course.service.ts` | `course_*` (creadas en `db.ts`) |
| Avisos con imagen (tienda/mayorista) | `public/js/avisos-admin.js`; `public-store/js/avisos.js` | `routes/avisos.routes.ts` | `site_avisos` |
| Reseñas | `public/js/reviews-admin.js`; `public-store/js/resenas.js` | `routes/reviews.routes.ts` | `store_reviews`, `store_sections` |
| Métodos de pago / proveedores | `public/js/settings.js` | `routes/payment-method.routes.ts`, `provider.routes.ts` | `payment_methods`, `providers` |
| Copias de seguridad | `public/js/backup.js`; `tools/copias/` → `public/tools/copias.html` | `routes/backup.routes.ts` → `services/backup.service.ts` (03:20 diario) | — |
| Pagos en vivo / historial | `public/js/app.js` (Resumen, Historial) | `routes/live.routes.ts` (SSE), `history.routes.ts`, `stats.routes.ts`, `services/sync.service.ts` | `payments`, `sync_state`, `monthly_totals` |
| Lo que el bot de WhatsApp consulta/vende | — | `routes/stock.routes.ts` (header `x-bot-key`) | varias |

## 2. Servidor (`src/`)

**`src/index.ts`** — todo arranca aquí:
- Monta `apiRouter` en `/api`. Rutas admin con `requireAuth` (`middleware/auth.middleware.ts`: 404 si el host no es el panel, 401 sin sesión).
- Sirve estáticos **por host**: `liordark.com` → `public-store/` (CSP `SITE_CSP`; `/manguito*` con `MANGUITO_CSP`), `mayorista.liordark.com` → `public-wholesale/`, cualquier otro → `public/` (panel, `PANEL_CSP`).
- Páginas por regex antes del estático: `/codigo/<tok>`, `/renovar`, `/v/<tok>`, `/cambiar-pin/<tok>`, `/manguito/s/<tok>`.
- Tareas programadas:

| Cada | Qué corre |
|---|---|
| 10 s | `runSupportBotSweep` |
| 15 min | `runExpireChatMedia` |
| 1 h | `supportMaintenance` (imágenes del chat IA a 30 días, chats olvidados) |
| 30 min | campanita de vencimientos (clientes y mayoristas), membresías por vencer |
| 1 h | acceso web, archivar vencidas, limpiezas, `runPinRecovery` |
| 3 h | `manguitoMaintenance` (compactar, avisos de créditos) |
| 03:20 Lima | `runBackup("auto")` |
| 08:00 Lima | correos de vencimiento (3 días y 1 día antes) |
| 22:00 Lima | `runBrain("auto")` + `runRenewalCutover()` |

**Rutas (`src/routes/`, prefijo `/api/...`)**
- Panel admin (`requireAuth`): `access`, `live`, `stats`, `history`, `orders`, `catalog`, `payment-methods`, `providers`, `renewals`, `bot-flow`, `avisos`, `reviews`, `mail`, `backup`, `marketing`, `support`, `customers` (+ `pin-link` admin), `sale-links`, `code-viewer`, `course-admin`, `wholesalers`, `manguito-admin`. `auth` usa su propio guard de host.
- Tienda: `store/auth` (`customer-auth.routes.ts`), `store` (`store.routes.ts`; lo público va antes de `requireCustomerSession`), `store/ai-public` y `store/ai` (Manguito), `course`.
- Mayorista: `wholesaler/auth`, `wholesaler` (exige membresía salvo `OPEN_WITHOUT_MEMBERSHIP`).
- Por token, sin sesión: `code-link`, `pin-link`.
- Bot: `stock` (`x-bot-key` = `DASHBOARD_API_KEY`).

**Servicios clave (`src/services/`)**
- `manguito.service.ts` — secciones: Configuración · Claves de API · Prueba de conexión · Selector de modelo · Historial · Chat (streaming) · Pausa de 1 hora · Compactación · Memoria · Mantenimiento cada 3 horas · `settledWallet` · `pickSource` (créditos → gratis) · Medidor · Compra · Panel · **Incidencias automáticas a Soportes** · Avisos al cliente · Mayoristas S/ 5 menos.
- `access.service.ts` (renovar/reemplazar, avisos a suscriptores, corte de ciclo) · `brain.service.ts` (cerebro de renovaciones).
- Códigos: `codes-lookup.service.ts` (el más grande: un bloque por proveedor, reglas de entrega, reintentos), `codes-brain.service.ts` (salud, bandeja, vigilante cada 2 min), `code-requests.service.ts`, `codes-lanes.ts`.
- Soporte: `support-reports.service.ts` (tickets + mensajes WhatsApp), `support-bot.service.ts` (asistente por reglas), `support-ai.service.ts` (chat de la tienda con IA: claves propias, herramientas del servidor, guardia anti-abuso, gasto).
- Correo/SMS: `email.service.ts` (`sendEmail`), `mango-email.ts` (plantilla), `customer-update-email.service.ts`, `sms.service.ts`, `sms-reminder-message.service.ts`, `expiry-reminder-email-message.service.ts`.
- Auth/seguridad: `auth.service.ts` (panel), `customer-auth.service.ts`, `wholesaler-auth.service.ts`, `passkey.service.ts`, `login-lockout.service.ts`, `login-unlock.service.ts`, `security.service.ts`.
- Otros: `sync.service.ts` (pagos del bot, SSE), `backup.service.ts`, `course.service.ts`, `plans.service.ts`, `catalog*.ts`, `product-media.service.ts`, `stats.service.ts`, `one-time-repairs.service.ts`.
- Solo `manguito.service.ts` crea incidencias de sistema en Soportes. La campanita del cliente es `createCustomerNotification(s)`.

**Utilidades (`src/utils/`)**: `live-events` (eventos al panel), `chat-events`, `phone.util` (`normalizePeruPhone`), `rate-limit`, `one-at-a-time`, `renewal-token`, `safe-compare`, `totp`, `email.util`.

## 3. Base de datos (`src/db/`, archivo `data/payments.db`)

- `db.ts`: abre SQLite (WAL), ejecuta `data/tables.sql`, migra con `ensureColumn` (`PRAGMA table_info` + `ALTER TABLE`) y crea con `CREATE TABLE IF NOT EXISTS`: códigos, links, chats de soporte, curso, `brain_*` y `app_migrations`.
- Ajustes clave/valor del panel: `admin_settings` → `getAdminSetting` / `setAdminSetting` en `security.repository.ts`.
- Un repositorio por tema. Tablas que crea el propio repositorio:

| Repositorio | Tablas |
|---|---|
| `manguito.repository.ts` | `ai_conversations`, `ai_messages`, `ai_uploads`, `ai_usage`, `ai_customer_state`, `ai_wallets`, `ai_purchases`, `ai_shares` |
| `manguito-keys.repository.ts` | `ai_keys` |
| `support-ai.repository.ts` | `ai_support_chats`, `ai_support_messages`, `ai_support_uploads`, `ai_support_usage` |
| `security.repository.ts` | `admin_settings`, `admin_sessions`, `admin_passkeys`, `blocked_phones`, `blocked_ips`, `panel_blocked_ips`, `security_events`, `login_*`, `registration_log` |
| `reviews.repository.ts` | `store_reviews`, `store_sections` |
| `sale-links.repository.ts` | `sale_links`, `sale_link_orders` |
| `store-orders.repository.ts` | `store_web_orders` |
| `avisos.repository.ts` | `site_avisos` |
| `wholesaler-membership.repository.ts` | `wholesaler_membership_orders`, `wholesaler_membership_log` |

  El resto de las tablas está en `data/tables.sql`, y su repositorio lleva el nombre del tema: `access`, `customer`, `payments`, `support-tickets`, `wholesaler*`, `catalog`, `combo`, etc.

## 4. Frontends

**Panel — `public/`** (una página, `index.html`; cada pestaña es `<section id="view-X">`, cambio con `switchView` en `app.js`, marco visual en `mango.js`)
- Resumen `#view-live` · Pagos › Historial `#view-history` · Pagos › Renovaciones `#view-renewals` · Accesos `#view-access` · Códigos `#view-codes` · Mayoristas `#view-wholesalers` · Clientes `#view-web-customers` · Curso `#view-course` · Soportes `#view-soportes` · Configuración `#view-config`.
- Configuración (`#config-section-*`): `catalog`, `payment-methods`, `providers`, `avisos`, `reviews`, `mail`, `marketing`, `manguito`, `soporte-ia`, `security`, `backup`.
- Cada `js/*.js` es un IIFE sin compilación con su propio `api()`. Estilos: `css/mango.css` (tema actual) y `css/style.css` (base).

**Tienda — `public-store/`**
- `index.html` (tienda) → `js/app.js` (secciones en mayúsculas: CATÁLOGO, ARMA TU COMBO, CHECKOUT, INIT…).
- Otras páginas: `codigo.html` (código del cliente), `renovar.html`, `cambiar-pin.html`, `curso/`, `manguito/` (chat) y `manguito/compartido.html`.
- `js/cat.js` (el gatito) está repetido en las 3 carpetas: si lo cambias, cámbialo en todas.

**Mayorista — `public-wholesale/`**: una SPA en `js/app.js`, con secciones GATE, MANGUITO PRO, CLIENTES, CÓDIGOS, CUENTAS, CRÉDITOS, COMPRAR, RECORDATORIOS y SOPORTE.

## 5. Publicación e infraestructura
- `.github/workflows/deploy.yml` («Deploy al VPS»): con cada push a `main` entra por SSH al VPS y corre `git pull`, `npm install`, `npm run build` y `pm2 restart`.
- `deploy/nginx-panel.conf`: solo el panel, con proxy al Node en el puerto 4000. No fija `client_max_body_size`, así que el límite es 1 MB; por eso las subidas van en partes.
- Scripts: `npm run dev`, `npm run build` (`tsc`) y `npm start`. No hay tests ni lint; antes de publicar, verificar con `npx tsc --noEmit`.
- Variables de entorno: solo los nombres, en `.env.example` y `src/config/env.ts`.
