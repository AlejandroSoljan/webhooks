# Inventario generado desde el código

Regenerar: `node scripts/build_technical_manual.cjs`. No contiene valores de producción.

## Rutas HTTP detectadas

Este índice estático no es un contrato OpenAPI: incluye rutas internas, posibles registros no montados y prefijos parciales. La columna final es un fragmento literal posterior a la ruta, no una certificación de autenticación. Verificar el montaje y el handler enlazado antes de integrar. No detecta todas las rutas construidas dinámicamente ni arrays de aliases.

| Método | Ruta declarada | Implementación | Inicio de registro / middleware |
|---|---|---|---|
| DELETE | `/api/ext/ayuda/playlists/:id` | [help_playlists.js:104](../../help_playlists.js#L104) | `, requireAccess, (req, res) => handle(req, res, false, 'delete'));` |
| DELETE | `/api/ext/help/playlists/:id` | [help_playlists.js:109](../../help_playlists.js#L109) | `, requireAccess, (req, res) => handle(req, res, false, 'delete'));` |
| DELETE | `/api/leads/:id` | [auth_ui.js:3513](../../auth_ui.js#L3513) | `, requireAuth, requireAdmin, async (req, res) => {` |
| DELETE | `/api/leads/:id` | [auth_ui.js:5454](../../auth_ui.js#L5454) | `, requireAuth, requireAdmin, async (req, res) => {` |
| DELETE | `/api/products/:id` | [endpoint.js:7929](../../endpoint.js#L7929) | `, async (req, res) => {` |
| DELETE | `/api/products/:id` | [src/web/web_admin.routes.js:123](../../src/web/web_admin.routes.js#L123) | `, async (req, res) => {` |
| DELETE | `/api/tenant-channels/:id` | [endpoint.js:458](../../endpoint.js#L458) | `, auth.requireAdmin, async (req, res) => {` |
| DELETE | `/api/tenant-config` | [auth_ui.js:5226](../../auth_ui.js#L5226) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/.well-known/assetlinks.json` | [customer_app_web.js:139](../../customer_app_web.js#L139) | `, (_req, res) => res.sendFile(require('path').join(__dirname, 'static/turnero/assetlinks.json')));` |
| GET | `/` | [app_asisto_ws.js:529](../../app_asisto_ws.js#L529) | `, (req, res) => {` |
| GET | `/` | [endpoint.js:1899](../../endpoint.js#L1899) | `, async (req, res) => {` |
| GET | `/admin/billing` | [billing_subscriptions.js:84](../../billing_subscriptions.js#L84) | `, auth.requireAuth, requireSuper, (_req, res) => res.set('Cache-Control', 'no-store').type('html').send(render` |
| GET | `/admin/bot-test` | [bot_test_panel.js:238](../../bot_test_panel.js#L238) | `, async (req, res) => {` |
| GET | `/admin/client-phone-access` | [client_phone_access.js:389](../../client_phone_access.js#L389) | `, requireAdmin, async (req, res) => {` |
| GET | `/admin/conversation` | [endpoint.js:7249](../../endpoint.js#L7249) | `, async (req, res) => {` |
| GET | `/admin/fleteros/viajes` | [fleteros_viajes_panel.js:2639](../../fleteros_viajes_panel.js#L2639) | `, requireAuth, async (req, res) => {` |
| GET | `/admin/followup` | [conversation_followup_panel.js:1055](../../conversation_followup_panel.js#L1055) | `, async (req, res) => {` |
| GET | `/admin/help-stats` | [help_stats.js:6](../../help_stats.js#L6) | `,...access,(req,res)=>req.query.embed==='1'?res.type('html').send(page()):res.redirect('/ui/help_stats'));` |
| GET | `/admin/inbox/asisto` | [msm_conversations.js:104](../../msm_conversations.js#L104) | `, ...access, (_req, res) =>` |
| GET | `/admin/inbox` | [endpoint.js:4142](../../endpoint.js#L4142) | `, async (req, res) => {` |
| GET | `/admin/inbox` | [wa_inbox_panel.js:974](../../wa_inbox_panel.js#L974) | `, async (req, res) => {` |
| GET | `/admin/leads` | [auth_ui.js:5320](../../auth_ui.js#L5320) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/admin/messages/:convId` | [endpoint.js:7525](../../endpoint.js#L7525) | `, async (req, res) => {` |
| GET | `/admin/monetization` | [monetization_config.js:45](../../monetization_config.js#L45) | `,auth.requireAuth,requireSuper,(_req,res)=>res.type('html').send(renderPage()));` |
| GET | `/admin/order-config` | [order_config_panel.js:309](../../order_config_panel.js#L309) | `, auth.requireAdmin, async (req, res) => {` |
| GET | `/admin/resto` | [restaurant.js:284](../../restaurant.js#L284) | `, (_req, res) => res.sendFile(path.join(__dirname, 'static', 'restaurant_panel.html')));` |
| GET | `/admin/support` | [src/support/routes.js:137](../../src/support/routes.js#L137) | `, (req, res) => {` |
| GET | `/admin/telegram` | [telegram_runtime.js:2255](../../telegram_runtime.js#L2255) | `, auth.requireAuth, auth.requireAdmin, async (_req, res) => {` |
| GET | `/admin/tenant-config` | [auth_ui.js:5016](../../auth_ui.js#L5016) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/admin/ticket/:convId` | [endpoint.js:7561](../../endpoint.js#L7561) | `, async (req, res) => {` |
| GET | `/admin/token-control/billing` | [billing_cycle_routes.js:24](../../billing_cycle_routes.js#L24) | `, ...guard, adminOnly, route(async (_,res) => res.type('html').send(renderAdmin())));` |
| GET | `/admin/token-control/mine` | [billing_cycle_routes.js:25](../../billing_cycle_routes.js#L25) | `, ...guard, route(async (req,res) => res.type('html').send(renderCustomer(isSuper(req)))));` |
| GET | `/admin/token-control` | [token_control_stats.js:2727](../../token_control_stats.js#L2727) | `, requireAuth, requireTokenControlAccess, async (req, res) => {` |
| GET | `/admin/users` | [auth_ui.js:3745](../../auth_ui.js#L3745) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/admin/web-access` | [web_access_stats.js:508](../../web_access_stats.js#L508) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/admin/wweb` | [auth_ui.js:5471](../../auth_ui.js#L5471) | `, requireAuth, (req, res, next) => hasAccess(req.user, 'wweb', 'support') ? next() : res.status(403).send('403` |
| GET | `/admin` | [endpoint.js:5322](../../endpoint.js#L5322) | `, async (req, res) => {` |
| GET | `/api/admin/asisto-inbox/:id` | [msm_conversations.js:122](../../msm_conversations.js#L122) | `, ...access, route(async (_req, res, db, channel, chat) => {` |
| GET | `/api/admin/asisto-inbox` | [msm_conversations.js:107](../../msm_conversations.js#L107) | `, ...access, route(async (_req, res, db, channel) => {` |
| GET | `/api/admin/conversation-meta` | [endpoint.js:4091](../../endpoint.js#L4091) | `, async (req, res) => {` |
| GET | `/api/admin/wa-inbox/conversations` | [wa_inbox_panel.js:989](../../wa_inbox_panel.js#L989) | `, async (req, res) => {` |
| GET | `/api/admin/wa-inbox/media/:msgId` | [wa_inbox_panel.js:1201](../../wa_inbox_panel.js#L1201) | `, async (req, res) => {` |
| GET | `/api/admin/wa-inbox/messages` | [wa_inbox_panel.js:1038](../../wa_inbox_panel.js#L1038) | `, async (req, res) => {` |
| GET | `/api/admin/wa-inbox/meta` | [wa_inbox_panel.js:1000](../../wa_inbox_panel.js#L1000) | `, async (req, res) => {` |
| GET | `/api/behavior` | [endpoint.js:9819](../../endpoint.js#L9819) | `, async (req, res) => {` |
| GET | `/api/behavior` | [src/web/web_admin.routes.js:416](../../src/web/web_admin.routes.js#L416) | `, async (req, res) => {` |
| GET | `/api/billing/accounts` | [billing_subscriptions.js:85](../../billing_subscriptions.js#L85) | `, auth.requireAuth, requireSuper, wrap(async (_req, res) => {` |
| GET | `/api/client-phone-access` | [client_phone_access.js:401](../../client_phone_access.js#L401) | `, requireAdmin, async (req, res) => {` |
| GET | `/api/conversation-followup/:id/history` | [conversation_followup_panel.js:1334](../../conversation_followup_panel.js#L1334) | `, async (req, res) => {` |
| GET | `/api/conversation-followup/:id/messages` | [conversation_followup_panel.js:1318](../../conversation_followup_panel.js#L1318) | `, async (req, res) => {` |
| GET | `/api/conversation-followup/:id` | [conversation_followup_panel.js:1358](../../conversation_followup_panel.js#L1358) | `, async (req, res) => {` |
| GET | `/api/conversation-followup/api-message-window/:id` | [conversation_followup_panel.js:1285](../../conversation_followup_panel.js#L1285) | `, async (req, res) => {` |
| GET | `/api/conversation-followup/api-message-windows` | [conversation_followup_panel.js:1230](../../conversation_followup_panel.js#L1230) | `, async (req, res) => {` |
| GET | `/api/conversation-followup/config` | [conversation_followup_panel.js:1092](../../conversation_followup_panel.js#L1092) | `, async (req, res) => {` |
| GET | `/api/conversation-followup/conversations` | [conversation_followup_panel.js:1118](../../conversation_followup_panel.js#L1118) | `, async (req, res) => {` |
| GET | `/api/conversation-followup/pilot-sessions/:id` | [conversation_followup_panel.js:1081](../../conversation_followup_panel.js#L1081) | `, async(req,res)=>{` |
| GET | `/api/conversation-followup/pilot-sessions` | [conversation_followup_panel.js:1075](../../conversation_followup_panel.js#L1075) | `, async(req,res)=>{` |
| GET | `/api/conversation-followup/version` | [conversation_followup_panel.js:1088](../../conversation_followup_panel.js#L1088) | `, (req, res) => {` |
| GET | `/api/customer-app-admin/:tenant/presence/:sessionId/status` | [customer_queue.js:179](../../customer_queue.js#L179) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-app-admin/:tenant/presence` | [customer_queue.js:150](../../customer_queue.js#L150) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-app-admin/:tenant/printer/status` | [customer_queue.js:272](../../customer_queue.js#L272) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-app-admin/:tenant/product-stats` | [product_insights_routes.js:9](../../product_insights_routes.js#L9) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-app-admin/:tenant/sellers` | [customer_queue.js:130](../../customer_queue.js#L130) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-app-admin/:tenant/state` | [customer_queue.js:220](../../customer_queue.js#L220) | `, state);` |
| GET | `/api/customer-app-admin/:tenant/stats` | [queue_stats.js:108](../../queue_stats.js#L108) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-app-admin/:tenant/tickets/:id/delivery` | [customer_queue.js:252](../../customer_queue.js#L252) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-app/:tenant/config` | [customer_app_web.js:142](../../customer_app_web.js#L142) | `, async (req, res) => { try { const t=tenant(req.params.tenant),{ sellers: _privateSellers, ...publicConfig }=` |
| GET | `/api/customer-app/:tenant/presence/:sessionId/status` | [customer_queue.js:173](../../customer_queue.js#L173) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-app/:tenant/queue` | [customer_queue.js:219](../../customer_queue.js#L219) | `, state);` |
| GET | `/api/customer-app/:tenant/tickets/:id` | [customer_queue.js:350](../../customer_queue.js#L350) | `, wrap(async (req, res) => {` |
| GET | `/api/customer-notifications/:tenant/center/devices/:id` | [app_center.js:43](../../app_center.js#L43) | `,guard,access,wrap(async(req,res)=>{` |
| GET | `/api/customer-notifications/:tenant/center/summary` | [app_activity_summary.js:5](../../app_activity_summary.js#L5) | `,guard,access,wrap(async(req,res)=>{` |
| GET | `/api/customer-notifications/:tenant/center/users/:id` | [app_center_users.js:114](../../app_center_users.js#L114) | `,guard,access,protect,wrap(async(req,res)=>{` |
| GET | `/api/customer-notifications/:tenant/center/users` | [app_center_users.js:112](../../app_center_users.js#L112) | `,guard,access,protect,directory);` |
| GET | `/api/customer-notifications/:tenant/center` | [app_center.js:32](../../app_center.js#L32) | `,guard,access,wrap(async(req,res)=>{` |
| GET | `/api/customer-notifications/:tenant` | [customer_notifications.js:15](../../customer_notifications.js#L15) | `,requireAuth,async(req,res)=>{try{const t=tenant(req.params.tenant);if(!t&#124;&#124;!canUse(req,t))return res` |
| GET | `/api/customer-notifications/:tenant` | [deploy/patch-notification-devices.cjs:7](../../deploy/patch-notification-devices.cjs#L7) | `,", "app.post('/api/customer-notifications/:tenant',",'async function firebaseSender(){']){` |
| GET | `/api/ext/ayuda/playlists/:id` | [help_playlists.js:102](../../help_playlists.js#L102) | `, requireAccess, (req, res) => handle(req, res, false));` |
| GET | `/api/ext/ayuda/playlists` | [help_playlists.js:101](../../help_playlists.js#L101) | `, requireAccess, (req, res) => handle(req, res, false));` |
| GET | `/api/ext/ayuda` | [help_tool.js:2366](../../help_tool.js#L2366) | `, requireHelpExternalAccess, handleHelpQuery);` |
| GET | `/api/ext/domain-status` | [endpoint.js:1526](../../endpoint.js#L1526) | `, requireDomainStatusAccess, async (req, res) => {` |
| GET | `/api/ext/help/playlists/:id` | [help_playlists.js:107](../../help_playlists.js#L107) | `, requireAccess, (req, res) => handle(req, res, false));` |
| GET | `/api/ext/help/playlists` | [help_playlists.js:106](../../help_playlists.js#L106) | `, requireAccess, (req, res) => handle(req, res, false));` |
| GET | `/api/ext/help/status` | [help_tool.js:2370](../../help_tool.js#L2370) | `, requireHelpExternalAccess, async (req, res) => {` |
| GET | `/api/ext/help` | [help_tool.js:2364](../../help_tool.js#L2364) | `, requireHelpExternalAccess, handleHelpQuery);` |
| GET | `/api/ext/qr/alternatives` | [qr_product_web.js:1619](../../qr_product_web.js#L1619) | `, async (req, res) => {` |
| GET | `/api/ext/qr/chat/messages` | [qr_product_web.js:1653](../../qr_product_web.js#L1653) | `, async (req, res) => {` |
| GET | `/api/ext/qr/product` | [qr_product_web.js:1571](../../qr_product_web.js#L1571) | `, async (req, res) => {` |
| GET | `/api/ext/qr/scanner-assets/:asset` | [qr_local_scanner.js:131](../../qr_local_scanner.js#L131) | `, (req, res) => {` |
| GET | `/api/ext/wweb/qr-image` | [endpoint.js:1684](../../endpoint.js#L1684) | `, requireWwebExternalAccess, async (req, res) => {` |
| GET | `/api/ext/wweb/qr` | [endpoint.js:1626](../../endpoint.js#L1626) | `, requireWwebExternalAccess, async (req, res) => {` |
| GET | `/api/ext/wweb/status` | [endpoint.js:1477](../../endpoint.js#L1477) | `, requireWwebExternalAccess, async (req, res) => {` |
| GET | `/api/fleteros/api-config` | [fleteros_viajes_panel.js:2710](../../fleteros_viajes_panel.js#L2710) | `, requireAuth, async (req, res) => {` |
| GET | `/api/fleteros/search` | [fleteros_viajes_panel.js:2654](../../fleteros_viajes_panel.js#L2654) | `, requireAuth, async (req, res) => {` |
| GET | `/api/fleteros/status` | [fleteros_viajes_panel.js:2684](../../fleteros_viajes_panel.js#L2684) | `, requireAuth, async (req, res) => {` |
| GET | `/api/fleteros/viajes/:id` | [fleteros_viajes_panel.js:2950](../../fleteros_viajes_panel.js#L2950) | `, requireAuth, async (req, res) => {` |
| GET | `/api/fleteros/viajes` | [fleteros_viajes_panel.js:2928](../../fleteros_viajes_panel.js#L2928) | `, requireAuth, async (req, res) => {` |
| GET | `/api/help-stats` | [help_stats.js:7](../../help_stats.js#L7) | `,...access,async(req,res)=>{try{` |
| GET | `/api/hours` | [endpoint.js:10341](../../endpoint.js#L10341) | `, async (req, res) => {` |
| GET | `/api/hours` | [src/web/web_admin.routes.js:494](../../src/web/web_admin.routes.js#L494) | `, async (req, res) => {` |
| GET | `/api/leads/:id` | [auth_ui.js:3494](../../auth_ui.js#L3494) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/api/leads/:id` | [auth_ui.js:5438](../../auth_ui.js#L5438) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/api/leads` | [auth_ui.js:3459](../../auth_ui.js#L3459) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/api/leads` | [auth_ui.js:5425](../../auth_ui.js#L5425) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/api/logs/conversations` | [endpoint.js:3781](../../endpoint.js#L3781) | `, async (req, res) => {` |
| GET | `/api/logs/messages` | [endpoint.js:4061](../../endpoint.js#L4061) | `, async (req, res) => {` |
| GET | `/api/logs/pedido` | [endpoint.js:5200](../../endpoint.js#L5200) | `, async (req, res) => {` |
| GET | `/api/media/:msgId` | [endpoint.js:3926](../../endpoint.js#L3926) | `, async (req, res) => {` |
| GET | `/api/monetization/config` | [monetization_config.js:47](../../monetization_config.js#L47) | `,auth.requireAuth,requireSuper,async(req,res)=>{const tenantId=tenant(req.query.tenantId);if(!tenantId)return ` |
| GET | `/api/monetization/summary` | [monetization_config.js:48](../../monetization_config.js#L48) | `,auth.requireAuth,async(req,res)=>{try{const {buildMonetizationSummary}=require('./monetization_engine'),isSup` |
| GET | `/api/monetization/tenants` | [monetization_config.js:46](../../monetization_config.js#L46) | `,auth.requireAuth,requireSuper,async(req,res)=>{const current=tenant(req.user?.tenantId),tenants=await listMon` |
| GET | `/api/operations-dashboard/tenants` | [operations_dashboard.js:265](../../operations_dashboard.js#L265) | `, requireAuth, async (req, res) => {` |
| GET | `/api/operations-dashboard` | [operations_dashboard.js:253](../../operations_dashboard.js#L253) | `, requireAuth, async (req, res) => {` |
| GET | `/api/order-config/current` | [order_config_panel.js:325](../../order_config_panel.js#L325) | `, auth.requireAdmin, async (req, res) => {` |
| GET | `/api/order-config/defaults` | [order_config_panel.js:320](../../order_config_panel.js#L320) | `, auth.requireAdmin, async (req, res) => {` |
| GET | `/api/products/domains` | [endpoint.js:7702](../../endpoint.js#L7702) | `, async (req, res) => {` |
| GET | `/api/products` | [endpoint.js:7711](../../endpoint.js#L7711) | `, async (req, res) => {` |
| GET | `/api/products` | [src/web/web_admin.routes.js:21](../../src/web/web_admin.routes.js#L21) | `, async (req, res) => {` |
| GET | `/api/public/resto/:tenant/:token/account` | [restaurant_operations.js:220](../../restaurant_operations.js#L220) | `, route(async (req, res) => {` |
| GET | `/api/public/resto/:tenant/:token/menu` | [restaurant.js:93](../../restaurant.js#L93) | `, async (req, res) => {` |
| GET | `/api/public/resto/:tenant/:token/notifications` | [restaurant.js:111](../../restaurant.js#L111) | `, async (req, res) => {` |
| GET | `/api/resto/domains` | [restaurant.js:62](../../restaurant.js#L62) | `, async (req, res) => {` |
| GET | `/api/resto/events` | [restaurant.js:257](../../restaurant.js#L257) | `, async (req, res) => {` |
| GET | `/api/resto/operations` | [restaurant_operations.js:170](../../restaurant_operations.js#L170) | `, route(async (req, res) => {` |
| GET | `/api/resto/qr-pdf` | [restaurant.js:230](../../restaurant.js#L230) | `, async (req, res) => {` |
| GET | `/api/resto/settings` | [restaurant_operations.js:168](../../restaurant_operations.js#L168) | `, route(async (req, res) => { const { config } = await context(req); res.json({ features:settings(config) }); ` |
| GET | `/api/resto/summary` | [restaurant.js:73](../../restaurant.js#L73) | `, async (req, res) => {` |
| GET | `/api/resto/tables/:id/qr` | [restaurant.js:221](../../restaurant.js#L221) | `, async (req, res) => {` |
| GET | `/api/resto/tables` | [restaurant.js:174](../../restaurant.js#L174) | `, async (req, res) => {` |
| GET | `/api/support/status` | [src/support/routes.js:102](../../src/support/routes.js#L102) | `, async (req, res) => {` |
| GET | `/api/tenant-channels` | [endpoint.js:362](../../endpoint.js#L362) | `, auth.requireAdmin, async (req, res) => {` |
| GET | `/api/tenant-channels` | [src/web/tenant_channels.routes.js:15](../../src/web/tenant_channels.routes.js#L15) | `, auth.requireAdmin, async (req, res) => {` |
| GET | `/api/tenant-config/whatsapp-metrics` | [auth_ui.js:5068](../../auth_ui.js#L5068) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/api/tenant-config` | [auth_ui.js:5104](../../auth_ui.js#L5104) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/api/tg/chats` | [telegram_runtime.js:2310](../../telegram_runtime.js#L2310) | `, auth.requireAuth, auth.requireAdmin, async (req, res) => {` |
| GET | `/api/tg/stats` | [telegram_runtime.js:2295](../../telegram_runtime.js#L2295) | `, auth.requireAuth, auth.requireAdmin, async (req, res) => {` |
| GET | `/api/tg/status` | [telegram_runtime.js:2263](../../telegram_runtime.js#L2263) | `, auth.requireAuth, auth.requireAdmin, async (req, res) => {` |
| GET | `/api/token-control/api-message-windows` | [token_control_stats.js:2830](../../token_control_stats.js#L2830) | `, requireAuth, requireTokenControlAccess, async (req, res) => {` |
| GET | `/api/token-control/billing` | [billing_cycle_routes.js:38](../../billing_cycle_routes.js#L38) | `, ...guard, route(async (req,res) => {` |
| GET | `/api/token-control/conversations` | [token_control_stats.js:2805](../../token_control_stats.js#L2805) | `, requireAuth, requireTokenControlAccess, async (req, res) => {` |
| GET | `/api/token-control/exchange-rate` | [token_control_stats.js:2772](../../token_control_stats.js#L2772) | `, requireAuth, requireTokenControlAccess, async (_req, res) => {` |
| GET | `/api/token-control/media/:id/content` | [token_control_media.js:65](../../token_control_media.js#L65) | `, auth.requireAuth, superOnly, wrap(async (req, res) => {` |
| GET | `/api/token-control/media/:id` | [token_control_media.js:60](../../token_control_media.js#L60) | `, auth.requireAuth, superOnly, wrap(async (req, res) => {` |
| GET | `/api/token-control/summary` | [token_control_stats.js:2749](../../token_control_stats.js#L2749) | `, requireAuth, requireTokenControlAccess, async (req, res) => {` |
| GET | `/api/token-control/timeline` | [token_control_stats.js:2783](../../token_control_stats.js#L2783) | `, requireAuth, requireTokenControlAccess, async (req, res) => {` |
| GET | `/api/web-access/summary` | [web_access_stats.js:517](../../web_access_stats.js#L517) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/api/wweb/history` | [auth_ui.js:6221](../../auth_ui.js#L6221) | `, requireAuth, requireWwebAccess, async (req, res) => {` |
| GET | `/api/wweb/history` | [endpoint.js:1831](../../endpoint.js#L1831) | `, async (req, res) => {` |
| GET | `/api/wweb/locks` | [auth_ui.js:5714](../../auth_ui.js#L5714) | `, requireAuth, requireWwebAccess, async (req, res) => {` |
| GET | `/api/wweb/qr` | [auth_ui.js:5809](../../auth_ui.js#L5809) | `, requireAuth, requireWwebAccess, async (req, res) => {` |
| GET | `/api/wweb/sessions` | [endpoint.js:1414](../../endpoint.js#L1414) | `, async (req, res) => {` |
| GET | `/api/wweb/stats` | [auth_ui.js:6091](../../auth_ui.js#L6091) | `, requireAuth, requireAdmin, async (req, res) => {` |
| GET | `/app` | [auth_ui.js:3619](../../auth_ui.js#L3619) | `, requireAuth, (req, res) => {` |
| GET | `/audit` | [src/support/routes.js:78](../../src/support/routes.js#L78) | `, route((req, s, scope) => s.col('audit').find(scope).sort({ at: -1 }).limit(100).toArray()));` |
| GET | `/cache/audio/:id` | [endpoint.js:2417](../../endpoint.js#L2417) | `, (req, res) => {` |
| GET | `/cache/media/:id` | [endpoint.js:2423](../../endpoint.js#L2423) | `, (req, res) => {` |
| GET | `/canales` | [endpoint.js:9439](../../endpoint.js#L9439) | `, async (req, res) => {` |
| GET | `/capabilities` | [src/support/routes.js:44](../../src/support/routes.js#L44) | `, (req, res) => res.json({ hubspotEnabled, ...req.supportScope }));` |
| GET | `/comportamiento-ui.js` | [endpoint.js:8929](../../endpoint.js#L8929) | `, (_req, res) => {` |
| GET | `/comportamiento` | [endpoint.js:9263](../../endpoint.js#L9263) | `, async (req, res) => {` |
| GET | `/comportamiento` | [src/web/web_admin.routes.js:360](../../src/web/web_admin.routes.js#L360) | `, async (req, res) => {` |
| GET | `/contact-control` | [src/support/extension.js:280](../../src/support/extension.js#L280) | `, route(async (req, s, scope) => {` |
| GET | `/customer-app/:tenant/` | [customer_queue.js:114](../../customer_queue.js#L114) | ` + mode, wrap(async (req, res) => {` |
| GET | `/customer-app/:tenant` | [customer_app_web.js:141](../../customer_app_web.js#L141) | `, (req, res) => { const t = tenant(req.params.tenant); if (!t) return res.status(400).send("Dominio inválido")` |
| GET | `/customer-app/MCN/account` | [mecan_accounts.js:266](../../mecan_accounts.js#L266) | `,(req,res)=>{if(req.hostname!=='asistobot.com.ar')return res.redirect(origin+'/customer-app/MCN/account');res.` |
| GET | `/customer-app/download/android` | [customer_app_web.js:140](../../customer_app_web.js#L140) | `, (_req, res) => res.download(require('path').join(__dirname, 'Asisto-1.1.7.apk'), 'Asisto-1.1.7.apk'));` |
| GET | `/drafts/:id/evidence` | [src/support/routes.js:63](../../src/support/routes.js#L63) | `, route((req, s, scope) => s.evidence(scope, req.params.id)));` |
| GET | `/drafts/:id/mail` | [src/support/extension.js:92](../../src/support/extension.js#L92) | `, route(async (req,s,scope) => { const row = await rowFor(req,s,scope); return mailFactory(s).history(scope,ro` |
| GET | `/drafts/:id` | [src/support/extension.js:308](../../src/support/extension.js#L308) | `, route(async (req, s, scope) => {` |
| GET | `/drafts` | [src/support/extension.js:129](../../src/support/extension.js#L129) | `, route(async (req, s, scope) => {` |
| GET | `/drafts` | [src/support/routes.js:62](../../src/support/routes.js#L62) | `, route((req, s, scope) => s.listDrafts(scope, req.query.before, req.query.view &#124;&#124; 'tasks')));` |
| GET | `/favicon.ico` | [endpoint.js:159](../../endpoint.js#L159) | `, (_req, res) => res.set("Cache-Control", "no-cache").sendFile(path.join(__dirname, "static", "favicon-asisto.` |
| GET | `/healthz` | [endpoint.js:2406](../../endpoint.js#L2406) | `, (_req, res) => res.json({ ok: true }));` |
| GET | `/healthz` | [turnero_server.js:29](../../turnero_server.js#L29) | `, async (_req, res) => {` |
| GET | `/history/status` | [src/support/routes.js:61](../../src/support/routes.js#L61) | `, route((req, s, scope) => s.historyStatus(scope, req.query.from, req.query.to)));` |
| GET | `/horarios` | [endpoint.js:8544](../../endpoint.js#L8544) | `, async (req, res) => {` |
| GET | `/horarios` | [src/web/web_admin.routes.js:233](../../src/web/web_admin.routes.js#L233) | `, async (req, res) => {` |
| GET | `/hubspot/companies/:id/tickets` | [src/support/routes.js:91](../../src/support/routes.js#L91) | `, route(async (req, s, scope) => (await client(s, scope)).companyTickets(req.params.id)));` |
| GET | `/hubspot/company-contacts` | [src/support/extension.js:478](../../src/support/extension.js#L478) | `, route(async (req, s, scope) => {` |
| GET | `/hubspot/company` | [src/support/extension.js:484](../../src/support/extension.js#L484) | `, route(async (req, s, scope) => {` |
| GET | `/hubspot/mail-contacts` | [src/support/extension.js:457](../../src/support/extension.js#L457) | `, route(async (req, s, scope) => {` |
| GET | `/hubspot/metadata` | [src/support/routes.js:90](../../src/support/routes.js#L90) | `, route(async (req, s, scope) => (await client(s, scope)).metadata()));` |
| GET | `/hubspot/search` | [src/support/extension.js:473](../../src/support/extension.js#L473) | `, route(async (req, s, scope) => {` |
| GET | `/hubspot` | [src/support/extension.js:446](../../src/support/extension.js#L446) | `, route(async (req, s, scope) => {` |
| GET | `/index` | [src/support/extension.js:108](../../src/support/extension.js#L108) | `, route(async (req, s, scope) => {` |
| GET | `/jobs` | [src/support/routes.js:76](../../src/support/routes.js#L76) | `, route((req, s, scope) => s.col('jobs').find(scope, { projection: { claim: 0 } }).sort({ createdAt: -1 }).lim` |
| GET | `/login` | [auth_ui.js:3403](../../auth_ui.js#L3403) | `, (req, res) => {` |
| GET | `/mail/settings` | [src/support/extension.js:89](../../src/support/extension.js#L89) | `, route(async (req,s,scope) => mailFactory(s).view(scope)));` |
| GET | `/memory` | [src/support/routes.js:79](../../src/support/routes.js#L79) | `, route((req, s, scope) => s.col('memory').find(scope).limit(500).toArray()));` |
| GET | `/messages` | [src/support/extension.js:179](../../src/support/extension.js#L179) | `, route(async (req, s, scope) => {` |
| GET | `/mis-consumos/datos` | [billing_cycle_routes.js:64](../../billing_cycle_routes.js#L64) | `, route(async (req,res) => {` |
| GET | `/mis-consumos` | [billing_cycle_routes.js:54](../../billing_cycle_routes.js#L54) | `, route(async (req,res) => {` |
| GET | `/novedades` | [endpoint.js:1908](../../endpoint.js#L1908) | `, (_req, res) => {` |
| GET | `/productos` | [endpoint.js:7980](../../endpoint.js#L7980) | `, async (req, res) => {` |
| GET | `/productos` | [src/web/web_admin.routes.js:174](../../src/web/web_admin.routes.js#L174) | `, async (req, res) => {` |
| GET | `/qr/:tenant/:codigo` | [qr_product_web.js:1520](../../qr_product_web.js#L1520) | `, async (req, res) => {` |
| GET | `/qr/:tenant` | [qr_product_web.js:1503](../../qr_product_web.js#L1503) | `, async (req, res) => {` |
| GET | `/r` | [web_access_stats.js:501](../../web_access_stats.js#L501) | `, async (req, res) => {` |
| GET | `/recuperar-mecan` | [mecan_accounts.js:177](../../mecan_accounts.js#L177) | `,(req,res)=>{` |
| GET | `/request/:code` | [src/support/devices.js:83](../../src/support/devices.js#L83) | `, route(async (req, s) => {` |
| GET | `/resto/:tenant/:token` | [restaurant.js:86](../../restaurant.js#L86) | `, async (req, res) => {` |
| GET | `/resto/image/:id` | [restaurant_image.js:27](../../restaurant_image.js#L27) | `, async (req, res) => {` |
| GET | `/robots.txt` | [auth_ui.js:3574](../../auth_ui.js#L3574) | `, (req, res) => {` |
| GET | `/robots.txt` | [endpoint.js:2380](../../endpoint.js#L2380) | `, (_req, res) => {` |
| GET | `/session` | [src/support/extension.js:104](../../src/support/extension.js#L104) | `, route(async (req, s, scope) => {` |
| GET | `/session` | [src/support/routes.js:48](../../src/support/routes.js#L48) | `, route(async (req, s, scope) => {` |
| GET | `/settings` | [src/support/routes.js:45](../../src/support/routes.js#L45) | `, route((req, s, scope) => s.config(scope)));` |
| GET | `/sitemap.xml` | [auth_ui.js:3596](../../auth_ui.js#L3596) | `, (req, res) => {` |
| GET | `/sitemap.xml` | [endpoint.js:2390](../../endpoint.js#L2390) | `, (_req, res) => {` |
| GET | `/static/app-activity-chart.js` | [app_activity_summary.js:4](../../app_activity_summary.js#L4) | `,guard,(_q,r)=>r.type('js').sendFile(require('path').join(__dirname,'app_activity_chart.js')));` |
| GET | `/static/app-center-client.js` | [app_center.js:86](../../app_center.js#L86) | `,(_req,res)=>res.type('js').sendFile(require('path').join(__dirname,'app_center_client.js')));` |
| GET | `/static/app-center-panel.js` | [app_center.js:87](../../app_center.js#L87) | `,guard,(_req,res)=>res.type('js').sendFile(require('path').join(__dirname,'app_center_panel.js')));` |
| GET | `/static/mecan-account-nav.js` | [app_center.js:21](../../app_center.js#L21) | `,(_q,res)=>res.type('js').sendFile(require('path').join(__dirname,'mecan_account_nav.js')));` |
| GET | `/status/lock` | [app_asisto_ws.js:752](../../app_asisto_ws.js#L752) | `, requireStatusToken, async (req, res) => {` |
| GET | `/status/qr` | [app_asisto_ws.js:757](../../app_asisto_ws.js#L757) | `, requireStatusToken, async (req, res) => {` |
| GET | `/status` | [app_asisto_ws.js:732](../../app_asisto_ws.js#L732) | `, requireStatusToken, async (req, res) => {` |
| GET | `/ui/:page` | [auth_ui.js:3671](../../auth_ui.js#L3671) | `, requireAuth, (req, res) => {` |
| GET | `/ui/configuracion` | [auth_ui.js:3663](../../auth_ui.js#L3663) | `, requireAuth, (req, res) => {` |
| GET | `/ui/notificaciones-app` | [customer_notifications.js:14](../../customer_notifications.js#L14) | `,requireAuth,async(req,res)=>{const isSuper=String(req.user?.role&#124;&#124;'').toLowerCase()==='superadmin',` |
| GET | `/ui/turnero/:tenant/estadisticas` | [queue_stats.js:97](../../queue_stats.js#L97) | `, wrap(async (req, res) => {` |
| GET | `/ui/turnero/:tenant/vendedores` | [customer_queue.js:125](../../customer_queue.js#L125) | `, wrap(async (req, res) => {` |
| GET | `/ui/turnero/:tenant` | [customer_queue.js:119](../../customer_queue.js#L119) | `, wrap(async (req, res) => {` |
| GET | `/usage` | [src/support/routes.js:77](../../src/support/routes.js#L77) | `, route((req, s, scope) => s.col('usage').find(scope).sort({ at: -1 }).limit(100).toArray()));` |
| GET | `/webhook` | [endpoint.js:10754](../../endpoint.js#L10754) | `, async (req, res) => {` |
| GET | `/webhook` | [src/whatsapp/webhook.routes.js:52](../../src/whatsapp/webhook.routes.js#L52) | `, async (req, res) => {` |
| GET | `/webhooks/mercadopago/subscriptions/return` | [billing_subscriptions.js:119](../../billing_subscriptions.js#L119) | `, (_req, res) => res.type('html').send('<!doctype html><html lang="es"><meta charset="utf-8"><title>Asisto · M` |
| GET | `/whatsapp/session` | [src/support/extension.js:81](../../src/support/extension.js#L81) | `, route((req, s, scope) => whatsappSession(s, scope)));` |
| PATCH | `/api/customer-notifications/:tenant/center/devices/:id` | [app_center.js:48](../../app_center.js#L48) | `,guard,access,json,wrap(async(req,res)=>{` |
| PATCH | `/api/customer-notifications/:tenant/devices/:installId` | [customer_notifications.js:16](../../customer_notifications.js#L16) | `,requireAuth,notificationJson,async(req,res)=>{const t=tenant(req.params.tenant);if(!t&#124;&#124;!canUse(req,` |
| PATCH | `/api/ext/ayuda/playlists/:id` | [help_playlists.js:103](../../help_playlists.js#L103) | `, requireAccess, json, (req, res) => handle(req, res, false, 'edit'));` |
| PATCH | `/api/ext/help/playlists/:id` | [help_playlists.js:108](../../help_playlists.js#L108) | `, requireAccess, json, (req, res) => handle(req, res, false, 'edit'));` |
| PATCH | `/api/resto/events/:id` | [restaurant.js:265](../../restaurant.js#L265) | `, json, async (req, res) => {` |
| PATCH | `/drafts/:id` | [src/support/routes.js:64](../../src/support/routes.js#L64) | `, route((req, s, scope) => s.editDraft(scope, req.params.id, req.body.revision, req.body.fields)));` |
| POST | `/admin/leads/delete` | [auth_ui.js:5410](../../auth_ui.js#L5410) | `, requireAuth, requireAdmin, async (req, res) => {` |
| POST | `/admin/users/create` | [auth_ui.js:3768](../../auth_ui.js#L3768) | `, requireAuth, requireAdmin, async (req, res) => {` |
| POST | `/admin/users/delete` | [auth_ui.js:3934](../../auth_ui.js#L3934) | `, requireAuth, requireAdmin, async (req, res) => {` |
| POST | `/admin/users/reset-password` | [auth_ui.js:3895](../../auth_ui.js#L3895) | `, requireAuth, requireAdmin, async (req, res) => {` |
| POST | `/admin/users/update` | [auth_ui.js:3825](../../auth_ui.js#L3825) | `, requireAuth, requireAdmin, async (req, res) => {` |
| POST | `/api-chat-cab/procesar-mensaje` | [endpoint.js:10696](../../endpoint.js#L10696) | `, handleApiChatCabProcesarMensajePost);` |
| POST | `/api/admin/asisto-inbox/:id/reply` | [msm_conversations.js:138](../../msm_conversations.js#L138) | `, ...access, route(async (req, res, db, channel, chat) => {` |
| POST | `/api/admin/conversation-delivered` | [endpoint.js:4936](../../endpoint.js#L4936) | `, async (req, res) => {` |
| POST | `/api/admin/conversation-kitchen` | [endpoint.js:4985](../../endpoint.js#L4985) | `, async (req, res) => {` |
| POST | `/api/admin/conversation-manual` | [endpoint.js:5034](../../endpoint.js#L5034) | `, async (req, res) => {` |
| POST | `/api/admin/send-message` | [endpoint.js:5077](../../endpoint.js#L5077) | `, async (req, res) => {` |
| POST | `/api/admin/wa-inbox/finalize` | [wa_inbox_panel.js:1093](../../wa_inbox_panel.js#L1093) | `, async (req, res) => {` |
| POST | `/api/admin/wa-inbox/manual` | [wa_inbox_panel.js:1063](../../wa_inbox_panel.js#L1063) | `, async (req, res) => {` |
| POST | `/api/admin/wa-inbox/send-file` | [wa_inbox_panel.js:1159](../../wa_inbox_panel.js#L1159) | `, async (req, res) => {` |
| POST | `/api/admin/wa-inbox/send-message` | [wa_inbox_panel.js:1134](../../wa_inbox_panel.js#L1134) | `, async (req, res) => {` |
| POST | `/api/behavior/refresh-cache` | [endpoint.js:10144](../../endpoint.js#L10144) | `, async (req, res) => {` |
| POST | `/api/behavior/refresh-cache` | [src/web/web_admin.routes.js:446](../../src/web/web_admin.routes.js#L446) | `, async (req, res) => {` |
| POST | `/api/behavior` | [endpoint.js:9913](../../endpoint.js#L9913) | `, async (req, res) => {` |
| POST | `/api/behavior` | [src/web/web_admin.routes.js:426](../../src/web/web_admin.routes.js#L426) | `, async (req, res) => {` |
| POST | `/api/billing/accounts/:owner/cancel-test` | [billing_subscriptions.js:112](../../billing_subscriptions.js#L112) | `, auth.requireAuth, requireSuper, writeGuard, express.json({ limit: '8kb' }), wrap(async (req, res) => {` |
| POST | `/api/billing/accounts/:owner/reconcile` | [billing_subscriptions.js:106](../../billing_subscriptions.js#L106) | `, auth.requireAuth, requireSuper, writeGuard, express.json({ limit: '8kb' }), wrap(async (req, res) => {` |
| POST | `/api/billing/accounts/:owner/test-subscription` | [billing_subscriptions.js:101](../../billing_subscriptions.js#L101) | `, auth.requireAuth, requireSuper, writeGuard, express.json({ limit: '8kb' }), wrap(async (req, res) => {` |
| POST | `/api/bot-test/reset` | [bot_test_panel.js:307](../../bot_test_panel.js#L307) | `, botTestJson, async (req, res) => {` |
| POST | `/api/bot-test/send` | [bot_test_panel.js:254](../../bot_test_panel.js#L254) | `, botTestJson, async (req, res) => {` |
| POST | `/api/client-phone-access` | [client_phone_access.js:411](../../client_phone_access.js#L411) | `, requireAdmin, async (req, res) => {` |
| POST | `/api/conversation-followup/:id/classify` | [conversation_followup_panel.js:1480](../../conversation_followup_panel.js#L1480) | `, async (req, res) => {` |
| POST | `/api/conversation-followup/:id/close` | [conversation_followup_panel.js:1555](../../conversation_followup_panel.js#L1555) | `, async (req, res) => {` |
| POST | `/api/conversation-followup/:id/reopen` | [conversation_followup_panel.js:1385](../../conversation_followup_panel.js#L1385) | `, async (req, res) => {` |
| POST | `/api/conversation-followup/:id/send` | [conversation_followup_panel.js:1431](../../conversation_followup_panel.js#L1431) | `, async (req, res) => {` |
| POST | `/api/conversation-followup/:id` | [conversation_followup_panel.js:1498](../../conversation_followup_panel.js#L1498) | `, async (req, res) => {` |
| POST | `/api/conversation-followup/config` | [conversation_followup_panel.js:1103](../../conversation_followup_panel.js#L1103) | `, async (req, res) => {` |
| POST | `/api/customer-app-admin/:tenant/sectors/:sector/:action` | [customer_queue.js:374](../../customer_queue.js#L374) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-app-admin/:tenant/settings` | [customer_queue.js:193](../../customer_queue.js#L193) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-app-admin/:tenant/tickets/:id/cancel` | [customer_queue.js:259](../../customer_queue.js#L259) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-app-admin/:tenant/tickets/:id/print` | [customer_queue.js:276](../../customer_queue.js#L276) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-app/:tenant/activity` | [app_center.js:75](../../app_center.js#L75) | `,json,wrap(async(req,res)=>{` |
| POST | `/api/customer-app/:tenant/devices` | [customer_app_web.js:143](../../customer_app_web.js#L143) | `, async (req,res)=>{ try{const t=tenant(req.params.tenant),installId=clean(req.body.installId,120),pushToken=c` |
| POST | `/api/customer-app/:tenant/presence/checkin` | [customer_queue.js:161](../../customer_queue.js#L161) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-app/:tenant/tickets/:id/cancel` | [customer_queue.js:359](../../customer_queue.js#L359) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-app/:tenant/tickets/:id/claim` | [customer_queue.js:310](../../customer_queue.js#L310) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-app/:tenant/tickets/:id/handoff` | [customer_queue.js:337](../../customer_queue.js#L337) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-app/:tenant/tickets/:id/handoff` | [deploy/mecan-install/patch-runtime.cjs:25](../../deploy/mecan-install/patch-runtime.cjs#L25) | `, wrap(async (req, res) => {", "  app.post('/api/customer-app/:tenant/tickets/:id/handoff', wrap(async (req, r` |
| POST | `/api/customer-app/:tenant/tickets/:id/handoff` | [deploy/mecan-install/patch-runtime.cjs:25](../../deploy/mecan-install/patch-runtime.cjs#L25) | `, wrap(async (req, res) => {\n    const expiresAt = new Date(Date.now() + handoffDuration(req.body?.purpose));` |
| POST | `/api/customer-app/:tenant/tickets` | [customer_queue.js:221](../../customer_queue.js#L221) | `, wrap(async (req, res) => {` |
| POST | `/api/customer-notifications/:tenant/center/send` | [app_center.js:52](../../app_center.js#L52) | `,guard,access,json,wrap(async(req,res)=>{` |
| POST | `/api/customer-notifications/:tenant/center/users/search` | [app_center_users.js:113](../../app_center_users.js#L113) | `,guard,access,protect,require('express').json({limit:'2kb'}),directory);` |
| POST | `/api/customer-notifications/:tenant` | [customer_notifications.js:17](../../customer_notifications.js#L17) | `,requireAuth,notificationJson,async(req,res)=>{const t=tenant(req.params.tenant);if(!t&#124;&#124;!canUse(req,` |
| POST | `/api/customer-notifications/:tenant` | [deploy/patch-notification-devices.cjs:7](../../deploy/patch-notification-devices.cjs#L7) | `,",'async function firebaseSender(){']){` |
| POST | `/api/ext/ayuda/chat-web` | [help_tool.js:2344](../../help_tool.js#L2344) | `, json, async (req, res) => {` |
| POST | `/api/ext/ayuda/playlists` | [help_playlists.js:100](../../help_playlists.js#L100) | `, requireAccess, json, (req, res) => handle(req, res, true));` |
| POST | `/api/ext/ayuda` | [help_tool.js:2367](../../help_tool.js#L2367) | `, json, requireHelpExternalAccess, handleHelpQuery);` |
| POST | `/api/ext/help/playlists` | [help_playlists.js:105](../../help_playlists.js#L105) | `, requireAccess, json, (req, res) => handle(req, res, true));` |
| POST | `/api/ext/help` | [help_tool.js:2365](../../help_tool.js#L2365) | `, json, requireHelpExternalAccess, handleHelpQuery);` |
| POST | `/api/ext/qr/chat` | [qr_product_web.js:1703](../../qr_product_web.js#L1703) | `, qrJson, async (req, res) => {` |
| POST | `/api/ext/qr/photo` | [qr_product_web.js:1537](../../qr_product_web.js#L1537) | `, qrPhotoJson, async (req, res) => {` |
| POST | `/api/ext/queue-sequence` | [queue_cloud_sync.js:84](../../queue_cloud_sync.js#L84) | `, express.json({ limit: '8kb' }), async (req, res) => {` |
| POST | `/api/ext/queue-sync` | [queue_cloud_sync.js:96](../../queue_cloud_sync.js#L96) | `, express.json({ limit: '10mb' }), async (req, res) => {` |
| POST | `/api/ext/wweb/agent/bootstrap` | [endpoint.js:918](../../endpoint.js#L918) | `, wwebAgentJson, async (req, res) => {` |
| POST | `/api/ext/wweb/agent/db` | [endpoint.js:1007](../../endpoint.js#L1007) | `, wwebAgentJson, wwebAgentRequestMetrics, requireWwebAgentAccess, async (req, res) => {` |
| POST | `/api/ext/wweb/agent/operator-message` | [endpoint.js:1109](../../endpoint.js#L1109) | `, wwebAgentJson, requireWwebAgentAccess, async (req, res) => {` |
| POST | `/api/ext/wweb/agent/ping` | [endpoint.js:977](../../endpoint.js#L977) | `, wwebAgentJson, requireWwebAgentAccess, async (req, res) => {` |
| POST | `/api/ext/wweb/chatgpt/process` | [endpoint.js:10694](../../endpoint.js#L10694) | `, handleApiChatCabProcesarMensajePost);` |
| POST | `/api/ext/wweb/manager/intent` | [endpoint.js:10698](../../endpoint.js#L10698) | `, async (req, res) => {` |
| POST | `/api/fleteros/api-config` | [fleteros_viajes_panel.js:2733](../../fleteros_viajes_panel.js#L2733) | `, requireAuth, async (req, res) => {` |
| POST | `/api/fleteros/cpe/parse` | [fleteros_viajes_panel.js:2769](../../fleteros_viajes_panel.js#L2769) | `, requireAuth, maybeUploadCpe, async (req, res) => {` |
| POST | `/api/fleteros/seed-demo` | [fleteros_viajes_panel.js:2876](../../fleteros_viajes_panel.js#L2876) | `, requireAuth, async (req, res) => {` |
| POST | `/api/fleteros/viajes/:id/sync-terceros` | [fleteros_viajes_panel.js:2848](../../fleteros_viajes_panel.js#L2848) | `, requireAuth, async (req, res) => {` |
| POST | `/api/fleteros/viajes` | [fleteros_viajes_panel.js:2892](../../fleteros_viajes_panel.js#L2892) | `, requireAuth, async (req, res) => {` |
| POST | `/api/hours` | [endpoint.js:10361](../../endpoint.js#L10361) | `, async (req, res) => {` |
| POST | `/api/hours` | [src/web/web_admin.routes.js:514](../../src/web/web_admin.routes.js#L514) | `, async (req, res) => {` |
| POST | `/api/order-config/current` | [order_config_panel.js:336](../../order_config_panel.js#L336) | `, auth.requireAdmin, async (req, res) => {` |
| POST | `/api/products/:id/inactivate` | [endpoint.js:7946](../../endpoint.js#L7946) | `, async (req, res) => {` |
| POST | `/api/products/:id/inactivate` | [src/web/web_admin.routes.js:140](../../src/web/web_admin.routes.js#L140) | `, async (req, res) => {` |
| POST | `/api/products/:id/reactivate` | [endpoint.js:7963](../../endpoint.js#L7963) | `, async (req, res) => {` |
| POST | `/api/products/:id/reactivate` | [src/web/web_admin.routes.js:157](../../src/web/web_admin.routes.js#L157) | `, async (req, res) => {` |
| POST | `/api/products/bulk-save` | [endpoint.js:7827](../../endpoint.js#L7827) | `, async (req, res) => {` |
| POST | `/api/products/images` | [restaurant_image.js:13](../../restaurant_image.js#L13) | `, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '2mb' }), async (req, res) => {` |
| POST | `/api/products` | [endpoint.js:7730](../../endpoint.js#L7730) | `, async (req, res) => {` |
| POST | `/api/products` | [src/web/web_admin.routes.js:37](../../src/web/web_admin.routes.js#L37) | `, async (req, res) => {` |
| POST | `/api/public/resto/:tenant/:token/ask` | [restaurant.js:154](../../restaurant.js#L154) | `, json, async (req, res) => {` |
| POST | `/api/public/resto/:tenant/:token/events` | [restaurant.js:125](../../restaurant.js#L125) | `, json, async (req, res) => {` |
| POST | `/api/public/resto/:tenant/:token/scan` | [restaurant_operations.js:208](../../restaurant_operations.js#L208) | `,json,route(async(req,res)=>{` |
| POST | `/api/public/resto/:tenant/:token/visit` | [restaurant_operations.js:214](../../restaurant_operations.js#L214) | `, json, route(async(req,res)=>{` |
| POST | `/api/public/resto/:tenant/:token/visitors` | [restaurant.js:101](../../restaurant.js#L101) | `, json, async (req, res) => {` |
| POST | `/api/resto/devices` | [restaurant.js:211](../../restaurant.js#L211) | `, json, async (req, res) => {` |
| POST | `/api/resto/operations-ai` | [restaurant_operations.js:230](../../restaurant_operations.js#L230) | `, json, route(async (req, res) => {` |
| POST | `/api/resto/operations/:id` | [restaurant_operations.js:180](../../restaurant_operations.js#L180) | `, json, route(async (req, res) => {` |
| POST | `/api/resto/tables/:id/notifications` | [restaurant.js:184](../../restaurant.js#L184) | `, json, async (req, res) => {` |
| POST | `/api/resto/tables` | [restaurant.js:198](../../restaurant.js#L198) | `, json, async (req, res) => {` |
| POST | `/api/tenant-channels` | [endpoint.js:402](../../endpoint.js#L402) | `, auth.requireAdmin, async (req, res) => {` |
| POST | `/api/tenant-channels` | [src/web/tenant_channels.routes.js:47](../../src/web/tenant_channels.routes.js#L47) | `, auth.requireAdmin, async (req, res) => {` |
| POST | `/api/tenant-config` | [auth_ui.js:5138](../../auth_ui.js#L5138) | `, requireAuth, requireAdmin, async (req, res) => {` |
| POST | `/api/tg/policy` | [telegram_runtime.js:2394](../../telegram_runtime.js#L2394) | `, auth.requireAuth, auth.requireAdmin, async (req, res) => {` |
| POST | `/api/tg/release` | [telegram_runtime.js:2351](../../telegram_runtime.js#L2351) | `, auth.requireAuth, auth.requireAdmin, async (req, res) => {` |
| POST | `/api/tg/reload` | [telegram_runtime.js:2342](../../telegram_runtime.js#L2342) | `, auth.requireAuth, auth.requireAdmin, async (_req, res) => {` |
| POST | `/api/tg/restart` | [telegram_runtime.js:2378](../../telegram_runtime.js#L2378) | `, auth.requireAuth, auth.requireAdmin, async (req, res) => {` |
| POST | `/api/tg/start` | [telegram_runtime.js:2364](../../telegram_runtime.js#L2364) | `, auth.requireAuth, auth.requireAdmin, async (req, res) => {` |
| POST | `/api/token-control/billing/link/:owner` | [billing_cycle_routes.js:30](../../billing_cycle_routes.js#L30) | `, ...guard, adminOnly, route(async (req,res) => {` |
| POST | `/api/token-control/messages/:id/media` | [token_control_media.js:33](../../token_control_media.js#L33) | `, auth.requireAuth, superOnly, wrap(async (req, res) => {` |
| POST | `/api/wweb/action` | [auth_ui.js:6254](../../auth_ui.js#L6254) | `, requireAuth, requireWwebAccess, async (req, res) => {` |
| POST | `/api/wweb/delete-session` | [auth_ui.js:5925](../../auth_ui.js#L5925) | `, requireAuth, requireAdmin, async (req, res) => {` |
| POST | `/api/wweb/policy` | [auth_ui.js:5978](../../auth_ui.js#L5978) | `, requireAuth, requireWwebAccess, async (req, res) => {` |
| POST | `/api/wweb/policy` | [endpoint.js:1766](../../endpoint.js#L1766) | `, async (req, res) => {` |
| POST | `/api/wweb/release` | [auth_ui.js:5853](../../auth_ui.js#L5853) | `, requireAuth, requireWwebAccess, async (req, res) => {` |
| POST | `/api/wweb/release` | [endpoint.js:1807](../../endpoint.js#L1807) | `, async (req, res) => {` |
| POST | `/approve` | [src/support/devices.js:89](../../src/support/devices.js#L89) | `, route(async (req, s) => {` |
| POST | `/contact-control` | [src/support/extension.js:292](../../src/support/extension.js#L292) | `, route(async (req, s, scope) => {` |
| POST | `/contact` | [auth_ui.js:3415](../../auth_ui.js#L3415) | `, async (req, res) => {` |
| POST | `/contact` | [src/support/extension.js:306](../../src/support/extension.js#L306) | `, route(() => ({ saved: false })));` |
| POST | `/contacts` | [src/support/devices.js:179](../../src/support/devices.js#L179) | `, route(async (req, s) => {` |
| POST | `/contacts` | [src/support/extension.js:307](../../src/support/extension.js#L307) | `, route(() => ({ saved: 0 })));` |
| POST | `/control/release` | [app_asisto_ws.js:775](../../app_asisto_ws.js#L775) | `, requireStatusToken, async (req, res) => {` |
| POST | `/drafts/:id/acknowledge-source` | [src/support/routes.js:66](../../src/support/routes.js#L66) | `, route(async (req, s, scope) => {` |
| POST | `/drafts/:id/approve` | [src/support/routes.js:65](../../src/support/routes.js#L65) | `, route((req, s, scope) => s.editDraft(scope, req.params.id, req.body.revision, {}, true)));` |
| POST | `/drafts/:id/discard-changes` | [src/support/extension.js:433](../../src/support/extension.js#L433) | `, route(async (req, s, scope) => {` |
| POST | `/drafts/:id/dismiss` | [src/support/extension.js:425](../../src/support/extension.js#L425) | `, route(async (req, s, scope) => {` |
| POST | `/drafts/:id/mail` | [src/support/extension.js:93](../../src/support/extension.js#L93) | `, route(async (req,s,scope) => { const row = await rowFor(req,s,scope); return mailFactory(s).send(scope,row,r` |
| POST | `/drafts/:id/manual-authorize` | [src/support/extension.js:402](../../src/support/extension.js#L402) | `, route(async (req, s, scope) => {` |
| POST | `/drafts/:id/manual-complete` | [src/support/extension.js:412](../../src/support/extension.js#L412) | `, route(async (req, s, scope) => {` |
| POST | `/drafts/:id/publish` | [src/support/extension.js:500](../../src/support/extension.js#L500) | `, route(async (req, s, scope) => {` |
| POST | `/drafts/:id/queue` | [src/support/extension.js:390](../../src/support/extension.js#L390) | `, route(async (req, s, scope) => {` |
| POST | `/drafts/:id/reconcile` | [src/support/extension.js:369](../../src/support/extension.js#L369) | `, route(async (req, s, scope) => {` |
| POST | `/drafts/:id/resolve-followup` | [src/support/extension.js:357](../../src/support/extension.js#L357) | `, route(resolveFollowup));` |
| POST | `/drafts/:id/save` | [src/support/extension.js:358](../../src/support/extension.js#L358) | `, route(async (req, s, scope) => {` |
| POST | `/heartbeat` | [src/support/devices.js:108](../../src/support/devices.js#L108) | `, route(async (req, s) => {` |
| POST | `/history` | [src/support/routes.js:60](../../src/support/routes.js#L60) | `, route((req, s, scope) => s.history(scope, req.body.from, req.body.to)));` |
| POST | `/hubspot/connect` | [src/support/extension.js:454](../../src/support/extension.js#L454) | `, route(async (req, s, scope) => {` |
| POST | `/login` | [auth_ui.js:3529](../../auth_ui.js#L3529) | `, async (req, res) => {` |
| POST | `/logout` | [auth_ui.js:3613](../../auth_ui.js#L3613) | `, (req, res) => {` |
| POST | `/mail/settings` | [src/support/extension.js:90](../../src/support/extension.js#L90) | `, route(async (req,s,scope) => mailFactory(s).save(scope,req.body)));` |
| POST | `/mail/verify` | [src/support/extension.js:91](../../src/support/extension.js#L91) | `, route(async (req,s,scope) => mailFactory(s).verify(scope)));` |
| POST | `/messages/assign` | [src/support/extension.js:279](../../src/support/extension.js#L279) | `, route((req, s, scope) => s.assignMessages(scope, req.body, { requireObservedSource: true })));` |
| POST | `/messages/keys` | [src/support/extension.js:138](../../src/support/extension.js#L138) | `, route(async (req, s, scope) => {` |
| POST | `/messages/visible` | [src/support/extension.js:251](../../src/support/extension.js#L251) | `, route(async (req, s, scope) => {` |
| POST | `/messages` | [src/support/devices.js:153](../../src/support/devices.js#L153) | `, route(async (req, s) => {` |
| POST | `/poll` | [src/support/devices.js:79](../../src/support/devices.js#L79) | `, route(async (req, s) => {` |
| POST | `/revoke` | [src/support/devices.js:101](../../src/support/devices.js#L101) | `, route(async (req, s) => {` |
| POST | `/session` | [src/support/devices.js:123](../../src/support/devices.js#L123) | `, route(async (req, s) => {` |
| POST | `/session` | [src/support/routes.js:53](../../src/support/routes.js#L53) | `, route(async (req, s, scope) => {` |
| POST | `/start` | [src/support/devices.js:65](../../src/support/devices.js#L65) | `, route(async (req, s) => {` |
| POST | `/transcription/` | [src/support/devices.js:208](../../src/support/devices.js#L208) | ` + action, route(async (req, s) => {` |
| POST | `/transcription/settings` | [src/support/devices.js:204](../../src/support/devices.js#L204) | `, route(async (req, s) => {` |
| POST | `/v200/api/Api_Chat_Cab/ProcesarMensajePost` | [endpoint.js:10695](../../endpoint.js#L10695) | `, handleApiChatCabProcesarMensajePost);` |
| POST | `/webhook` | [endpoint.js:12524](../../endpoint.js#L12524) | `, handleWebhookPost);` |
| POST | `/webhook` | [src/whatsapp/webhook.routes.js:76](../../src/whatsapp/webhook.routes.js#L76) | `, async (req, res) => {` |
| POST | `/webhooks/mercadopago/subscriptions` | [billing_subscriptions.js:120](../../billing_subscriptions.js#L120) | `, express.json({ limit: '16kb' }), async (req, res) => {` |
| POST | `/whatsapp/session` | [src/support/extension.js:82](../../src/support/extension.js#L82) | `, route(async (req, s, scope) => {` |
| POST | `/work` | [src/support/devices.js:212](../../src/support/devices.js#L212) | `, route(async (req, s) => {` |
| PUT | `/api/billing/accounts/:owner` | [billing_subscriptions.js:96](../../billing_subscriptions.js#L96) | `, auth.requireAuth, requireSuper, writeGuard, express.json({ limit: '8kb' }), wrap(async (req, res) => {` |
| PUT | `/api/customer-app-admin/:tenant/sellers` | [customer_queue.js:134](../../customer_queue.js#L134) | `, wrap(async (req, res) => {` |
| PUT | `/api/fleteros/viajes/:id` | [fleteros_viajes_panel.js:2965](../../fleteros_viajes_panel.js#L2965) | `, requireAuth, async (req, res) => {` |
| PUT | `/api/monetization/config` | [monetization_config.js:49](../../monetization_config.js#L49) | `,auth.requireAuth,requireSuper,async(req,res)=>{const tenantId=tenant(req.body?.tenantId);if(!tenantId)return ` |
| PUT | `/api/products/:id` | [endpoint.js:7777](../../endpoint.js#L7777) | `, async (req, res) => {` |
| PUT | `/api/products/:id` | [src/web/web_admin.routes.js:80](../../src/web/web_admin.routes.js#L80) | `, async (req, res) => {` |
| PUT | `/api/resto/settings` | [restaurant_operations.js:169](../../restaurant_operations.js#L169) | `, (_req,res)=>res.status(410).json({ error:'Configurá estas variables en Configuración de dominio.' }));` |
| PUT | `/api/token-control/billing/minimum/:owner` | [billing_cycle_routes.js:34](../../billing_cycle_routes.js#L34) | `, ...guard, adminOnly, route(async (req,res) => {` |
| PUT | `/hubspot` | [src/support/routes.js:89](../../src/support/routes.js#L89) | `, route(async () => { requireHubSpot(); fail('hubspot_backend_managed', 410); }));` |
| PUT | `/memory/verify` | [src/support/routes.js:81](../../src/support/routes.js#L81) | `, route(async (req, s, scope) => {` |
| PUT | `/memory` | [src/support/routes.js:80](../../src/support/routes.js#L80) | `, route((req, s, scope) => s.rememberContact(scope, req.body)));` |
| PUT | `/settings` | [src/support/routes.js:46](../../src/support/routes.js#L46) | `, route((req, s, scope) => s.saveConfig(scope, req.body)));` |
| PUT | `/tenant-settings` | [src/support/routes.js:47](../../src/support/routes.js#L47) | `, route((req, s, scope) => { admin(req); return s.saveConfig({ ...scope, userId: '*' }, req.body); }));` |
| USE | `/api/customer-app-admin` | [customer_app_web.js:136](../../customer_app_web.js#L136) | `, express.json({ limit: "32kb" }));` |
| USE | `/api/customer-app` | [customer_app_web.js:135](../../customer_app_web.js#L135) | `, express.json({ limit: "32kb" }));` |
| USE | `/api/support/device` | [src/support/routes.js:128](../../src/support/routes.js#L128) | `, createDeviceRouter({ getService, publicOrigin }));` |
| USE | `/api/support/extension` | [src/support/routes.js:129](../../src/support/routes.js#L129) | `, createExtensionRouter({ getService }));` |
| USE | `/api/support` | [src/support/routes.js:130](../../src/support/routes.js#L130) | `, createRouter({ getService, publicOrigin }));` |
| USE | `/api/support` | [src/support/routes.js:133](../../src/support/routes.js#L133) | `, (req, res) => {` |
| USE | `/api/wweb` | [endpoint.js:488](../../endpoint.js#L488) | `, auth.requireWwebAccess);` |
| USE | `/customer-app/assets` | [customer_app_web.js:137](../../customer_app_web.js#L137) | `, express.static(require('path').join(__dirname, 'static', 'turnero')));` |
| USE | `/static/clientes` | [endpoint.js:151](../../endpoint.js#L151) | `, express.static(path.join(__dirname, "static", "clientes")));` |
| USE | `/static` | [endpoint.js:154](../../endpoint.js#L154) | `, express.static(path.join(__dirname, "static")));` |
| USE | `/static` | [endpoint.js:157](../../endpoint.js#L157) | `, express.static(path.join(__dirname)));` |
| USE | `/ui` | [endpoint.js:169](../../endpoint.js#L169) | `, auth.requireAuth);` |
