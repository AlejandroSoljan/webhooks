# WhatsApp de Asisto y altas de Mecan

## Alcance y configuración

En instalaciones con agente dedicado sin fila en `tenant_channels`, el origen es exclusivamente `tenant_config` con `_id=MSM` y su campo `numero`. Para esa modalidad debe existir la sesión exacta de Baileys en `wa_locks` con número y dominio coincidentes. Una configuración de canal explícita tiene prioridad y nunca se sustituye si falla la validación. El envío se resuelve en la API central. Los turneros sirven la página y conservan la redirección del acceso local a la cuenta central sin cargar módulos de canales en el arranque.

Ambas funciones usan la línea predeterminada del dominio MSM. El servidor resuelve el canal mediante `getRuntimeByTenantId('MSM')`, exige dominio MSM, canal `whatsapp`, transporte `wweb` y número válido. El número determina el lock exacto. Para enviar, la sesión debe indicar online, ready o active, con un latido dentro de los 30 segundos y sin pausa o bloqueo según `effectiveSessionState`. Comprobar que el canal predeterminado sea el WhatsApp de Asisto antes de habilitar estas funciones. No se cambia el modo del bot. Si se quiere atención exclusivamente humana, comprobar la configuración actual del bot de esa línea.

| Variable del backend | Valor inicial | Uso |
| --- | --- | --- |
| `ASISTO_MSM_INBOX_ENABLED` | Desactivada | Con `true` muestra la bandeja y procesa nuevos mensajes del agente. |
| `ASISTO_MSM_ADMIN_PHONES` | Vacía | Destinatarios privados de los avisos. Cargar los tres celulares separados por comas en la configuración del entorno. Se eliminan duplicados. Un valor inválido, vacío o que incluya al emisor impide distribuir el aviso. |
| `MECAN_WHATSAPP_VERIFY_ENABLED` | Desactivada | Con `true` exige verificar el teléfono antes de crear la cuenta, incluso si también está habilitado el correo. Solo se acepta el canal vigente al verificar. Si cambia durante el alta, hay que pedir un código por el nuevo canal. |

Para Argentina se admiten los diez dígitos con área sin 0 ni 15 y los formatos 54 o 549 con el número. Se normalizan a 549 y diez dígitos. Para destinos extranjeros usar + y prefijo internacional. Los teléfonos de los administradores se configuran fuera de Git. Recibir un aviso no otorga permisos.

## Conversaciones

La vía de entrada es el agente autenticado de Asisto mediante `POST /api/ext/wweb/agent/db`. Requiere que la línea use la API de control y tenga habilitado el registro de conversaciones (`conversation_history_enabled`). Si el agente escribe directamente en Mongo, este mecanismo no se dispara. Solo se consideran registros nuevos de `wa_wweb_message_log` guardados por insertOne o por un upsert de updateOne. Se comprueban dominio, número, dirección entrante, origen customer, fuente message o message_create_fallback y filtro de celulares del cliente. Se excluyen históricos y salidas. El agente excluye grupos y estados. Se enlaza la entrada al chat de ese teléfono y línea mediante `msmChat`, conservando el texto en su registro original. No se importa el historial previo a la activación.

Cada teléfono de administración recibe un aviso con la misma URL privada de Asisto, sin nombre, texto, número de cliente ni credencial. Se genera una acción por destinatario, chat y minuto de reloj. Los envíos se intentan por separado. Si la línea no está disponible se conserva el chat sin encolar avisos. Si falla una entrega a la cola, el servidor registra el error sin imprimir datos personales. No hay reenvío histórico automático.

- `GET /admin/inbox/asisto?chat=<id>` abre el chat en el panel. Requiere login y el permiso de WhatsApp (`inbox`) para un administrador MSM o un superadministrador. La redirección de login conserva el chat.
- `GET /api/admin/asisto-inbox` lista las últimas 200 conversaciones de la línea y su estado. Todas las rutas consultan el mismo ámbito MSM y vuelven a comprobar permisos.
- `GET /api/admin/asisto-inbox/:id` reúne hasta 200 mensajes entre entradas de la línea y respuestas de este panel. Incluye el usuario que respondió y el resultado conocido del agente. Los adjuntos entrantes aparecen identificados por tipo. La pantalla consulta las novedades cada cinco segundos mientras está visible. Los borradores son locales a la pestaña y a cada conversación.
- `POST /api/admin/asisto-inbox/:id/reply` requiere JSON, cabecera `X-Asisto-Inbox: 1`, texto de hasta 4096 caracteres y `requestId` generado por el navegador. Resuelve el destinatario desde la conversación, comprueba el acceso del contacto y devuelve 202 al encolar. La misma operación repetida por el mismo usuario en el mismo chat no duplica el envío. El nombre del operador queda dentro del panel. El agente indica `message_sent` al enviar, sin acreditar lectura ni entrega al dispositivo. No hay asignación exclusiva ni bloqueo de otro administrador.

`msm_inbox_threads` mantiene un registro por dominio, línea y contacto. Caduca tras 365 días sin actividad. La retención de los mensajes entrantes sigue la configuración del registro del agente. Las respuestas de la bandeja caducan a los 365 días y los avisos a la hora. Las acciones del servicio en `wa_wweb_actions` llevan un índice TTL propio en `msmExpiresAt`. Se excluyen acciones vencidas al reclamarlas por la API de control.

## Alta de clientes de Mecan

Android y iPhone usan la página central `/customer-app/MCN/account`. El cliente consulta `GET /api/mecan-account/me` para mostrar la opción vigente. Se conserva el origen de registro autorizado `https://asistobot.com.ar`. Los datos de MCN quedan en las colecciones de cuentas centrales. Para WhatsApp se usa exclusivamente la acción de envío de MSM con teléfono y texto del código. La bandeja de administración no obtiene los datos de la cuenta.

1. `POST /api/mecan-account/register` valida los datos y el consentimiento, con límites por IP, correo y número normalizado. Se admiten hasta cinco solicitudes por hora por teléfono y una por minuto de reloj. Se devuelve un identificador aleatorio y `channel=whatsapp`. No se crea cuenta ni sesión en este paso. Si falla el encolado se elimina el reto y se devuelve 503. Un correo ya registrado conserva la respuesta genérica sin enviar código.
2. El código es de seis dígitos y vence a los diez minutos. La colección de retos guarda un hash. La acción contiene el texto hasta que el agente la reclama por la API de control o vence el TTL. Los avisos privados se ocultan en el registro del agente y se ignoran como respuestas de operador.
3. `POST /api/mecan-account/verify` recibe `challenge` y `code`. Se admiten cinco intentos. La verificación consume el reto una sola vez, crea la cuenta, registra `phoneVerifiedAt` y abre la sesión. No acredita el correo. Para corregir el celular o pedir otro código se vuelve al formulario. Las cuentas existentes conservan el acceso. El restablecimiento de contraseña por correo sigue dependiendo de su opción específica.

## Validación y activación

El publicador de Lightsail empaqueta `src/web/msm_conversations.html` dentro de `src` y el cliente en `static/msm_conversations_client.js`. Verificar ambos en el release activo antes de habilitar la bandeja. Comprobar que el enlace del aviso conserve el chat después del inicio de sesión. Para probar solo el enlace con un destinatario usar la URL de bandeja sin chat y evitar simular una nueva consulta en la línea productiva, porque una entrada real notifica a toda la lista configurada.

Ejecutar con Node 24 las pruebas de `tests/msm_conversations.test.js`, `tests/msm_ui.test.js`, `tests/mecan_account_whatsapp_route.test.js` y `tests/mecan_whatsapp_verification.test.js`. Usan Mongo temporal, interfaces simuladas y datos sintéticos. Verificar en staging con agente y destinatarios de demostración la recepción, la apertura después del login, las respuestas de distintos operadores y los estados del agente. Probar el registro de MCN en ambos clientes. No utilizar la línea productiva en desarrollo.

Tras el control del PR y la validación de staging, registrar el release y el historial según la guía del backend. El cambio MCN requiere publicación y comprobación en AWS y el servidor local de Mecan. Habilitar cada opción de modo independiente. Al apagar la bandeja dejan de ingresar avisos nuevos. Al desactivar verificación WhatsApp vuelve a regir el correo si está habilitado y, si ambos canales están apagados, el alta directa. Deshabilitar estas opciones no retira órdenes que ya entraron en la cola.
