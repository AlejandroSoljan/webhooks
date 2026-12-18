<!-- Asisto | Version: 5.00.384 | Fecha: 2026-12-18 -->
# Tickets desde WhatsApp: agente personal en cada PC

## Transcripción local en el mensaje de audio (5.00.384 / extensión 1.0.103)

La respuesta `GET /api/support/extension/messages` incluye `localTranscript` sólo para IDs visibles de audio que pidió la extensión, hasta 120 por consulta. La clave combina la dirección y el ID de WhatsApp; el backend la contrasta con los mensajes verificados del JID solicitado y reutiliza el texto cifrado que ya se guardó al procesar la tarea, sin exigir una etiqueta de proveedor. No devuelve texto de otros chats ni de chats excluidos. El contenido se limita a 12.000 caracteres por audio.

La extensión agrega ese texto debajo del reproductor, dentro de la burbuja del mismo mensaje. No muestra la leyenda “transcripción procesada en esta PC”, no altera el mensaje de WhatsApp y no cambia la tarea, su estado ni su asignación. Al cambiar de conversación se limpian los textos que no pertenecen al chat activo.

## Diagnóstico de la cola local de audio (5.00.384 / extensión 1.0.103)

El agente ya no reemplaza todo error de transcripción por `local_audio_or_connection_failed`. Informa la etapa que falló y, si Baileys o el servidor proveen uno, un estado HTTP o código de red sin registrar mensajes, audio, URL privada ni credenciales. La cola fallida permanece guardada; se puede reintentar desde Configuración después de corregir la causa.

## Versiones visibles y estado de línea (5.00.384 / extensión 1.0.103)

El pie del panel informa la versión real de la extensión cargada y la del `agent.cjs` que responde desde esta PC. La extensión consulta `GET http://127.0.0.1:17658/runtime-info` cada 30 segundos sólo mientras está visible. La ruta local acepta únicamente el origen de la extensión, exige el agente aprobado y devuelve únicamente el nombre fijo del script y la versión embebida en el código que está ejecutándose. La solicitud incluye el ID de extensión para CORS local de Edge. Si el agente anterior no reconoce la consulta o no responde, el pie lo señala en vez de asumir la versión instalada.

Cuando no se pueda confirmar la línea propia de WhatsApp, el panel conserva el estado de conexión autenticada de Asisto y oculta el índice de tareas de esa pestaña. Indica que hay que recargar WhatsApp Web para cargar los scripts actuales; no muestra ni asigna tareas hasta confirmar la línea autorizada.

## Recepción Baileys 5.00.379

5.00.378 fijaba Baileys `7.0.0-rc14` y procesaba `messages.upsert`, el historial y la restauración de agenda en una cadena serial. Una restauración de estado de WhatsApp podía tardar varios minutos y dejar los mensajes nuevos esperando aunque el socket figurara abierto. 5.00.379 separa los mensajes de la cadena de conexión, procesa tandas en vivo antes que el historial y restaura los contactos en segundo plano. La cola retiene el JID original de cada mensaje y descarta el trabajo pendiente si cambia la generación de la sesión.

El paquete actualiza Baileys a `7.2.3`. La migración usa `AppStateSyncKeyData.create()` (la API que reemplaza `fromObject()` en Baileys 7), y el almacén local acepta los nuevos tipos de claves sin cambiar la vinculación cifrada. Esta versión incorpora arreglos de recepción de mensajes, del primer sync y de conexiones muertas. El archivo local `status.json` registra cantidad y hora de eventos entrantes, tandas observadas/procesadas y estado real del socket; nunca guarda el contenido del mensaje.

La suite simulada prueba que un mensaje entrante de dos JID distintos se entrega antes de que termine una restauración de agenda lenta y conserva cada JID. Antes de retirar la pausa de producción, el candidato se debe instalar en una sesión vinculada y probar con mensajes reales en los chats acordados, comprobar el número propio y observar la recepción `messages.upsert` en `status.json`. Un socket abierto o una prueba simulada no reemplaza ese piloto.

El agente de Windows consulta la versión vigente de WhatsApp Web antes de abrir una conexión y la conserva durante una hora. Una respuesta 405 adelanta la próxima consulta. Si falla la consulta, usa la última versión obtenida en el proceso o el valor incluido en Baileys. El registro local conserva el código numérico de cierre de WhatsApp. Una instalación nueva abre el panel de sesiones con el código de autorización de esa PC.

## Identidad de la línea y del chat

Para operar tareas, la extensión confirma el número propio de WhatsApp Web contra la línea configurada en Asisto. Si el estado de conexión tiene un formato desconocido, exige que la interfaz de chats esté montada y que el modelo activo de usuario identifique el número propio. Rechaza estados de desconexión reconocidos y fuentes que devuelven números distintos. El panel conserva la identidad de la pestaña, del usuario y del chat activo. Si WhatsApp cambia el encabezado antes de actualizar los mensajes, el panel espera una identidad coherente antes de habilitar la lectura o la edición.

Si WhatsApp Web muestra solo el ID corto en el DOM, `/api/support/extension/messages/keys` verifica el ID en las recepciones de Baileys de ese usuario, tras comprobar la línea de WhatsApp. Un audio anterior puede verificarse con la clave de su mensaje original. Una nueva recepción por Baileys confirma la clave de un registro previo que coincida exactamente. El agente retira de su memoria de deduplicación los mensajes que el servidor ya recibió, para permitir su recuperación posterior. El panel descarta respuestas ambiguas o de una conversación que cambió durante la consulta. Las filas sin evidencia verificada quedan sin acciones de tareas.

La resolución usa el número telefónico cuando dos direcciones del mismo mensaje tienen un vínculo recíproco verificado por Baileys. El agente sincroniza los pares recíprocos guardados en el dispositivo y los nuevos eventos de vinculación, respetando los conflictos existentes. La cola de contactos prioriza esos pares y omite temporalmente las entradas sin nombre para que no bloqueen las demás. Si un chat está excluido, la extensión puede identificarlo y mostrar la exclusión. Los endpoints de tareas y mensajes conservan el filtro de exclusión.

El indicador de tareas aparece en el chat seleccionado tras confirmar su identidad, y en filas que exponen el JID o el número completo. El indicador y el botón de la extensión abren el editor en el panel lateral del navegador. El manifiesto declara el panel desde el inicio. El editor comprueba el chat de origen antes de leer o guardar una tarea.

Una captura o selección usa la clave de WhatsApp de cada mensaje. Asisto comprueba el JID, el ID y la dirección contra esa clave. Los nombres, el parecido del texto y la cercanía entre horas sirven para presentar contexto. La pertenencia a una conversación se establece por su clave. Un número y un LID se consultan juntos únicamente con un vínculo recíproco del agente Baileys y sin otro vínculo en conflicto.

El análisis, el panel y los envíos verifican la procedencia de los mensajes de cada borrador. Un borrador con evidencia ambigua queda retenido para revisión. Para repararlo se pide el mensaje original al agente y se comprueba su conversación antes de recuperar el trabajo. Las decisiones de guardado y desestimación se conservan en el registro original.

### Contención de cruces de conversación

La contención temporal en Nginx usa `/etc/nginx/conf.d/asisto-chat-integrity-hold.conf` y la condición `asisto_chat_integrity_hold` en los dos sitios HTTPS. El mapa usa método y URI: deja pasar las lecturas y la captura acotada de mensajes con identidad verificada (`POST /api/support/extension/messages/keys` y `/messages/visible`), bloquea cambios de tareas y envíos externos con HTTP 503, y conserva las rutas del dispositivo Baileys. Los respaldos están en `/var/backups/asisto-chat-integrity-*`. Para retirarla, quitar la condición de ambos sitios y apartar el mapa; ejecutar `nginx -t`, recargar Nginx y confirmar que las rutas ya no devuelvan 503 en ambos dominios.

El retiro requiere validar el candidato sobre la evidencia real retenida y cambiar en una sesión de prueba entre dos chats con ventanas de mensajes superpuestas. La prueba incluye dos líneas de WhatsApp y verifica que una sesión abierta de una línea diferente quede bloqueada. Después de confirmar ese recorrido, retirar la condición de ambos sitios y el archivo de contención, ejecutar `nginx -t`, recargar Nginx y verificar los dos dominios y la recepción por Baileys.

## Actualización y cola de tareas

El actualizador de Windows desde 5.00.366 mide el latido por su instante UTC y usa como corte el inicio del agente nuevo. La extensión se copia a la carpeta existente sin depender del resultado de esa comprobación. Si el agente informa un problema, el resultado distingue la extensión disponible y el estado del agente. Se conserva el perfil vinculado.

El servidor revisa periódicamente la cola de chats recientes que ya recibieron mensajes. Si el agente deja de pedir trabajo, el servidor toma los chats vencidos de usuarios autorizados. Baileys y la transcripción se mantienen en la PC. Los borradores se arman con la evidencia disponible y las notas sin transcripción siguen en la cola de la PC.

El guion ámbar de un mensaje corresponde a un análisis abierto de ese chat. Una recepción confirmada no mantiene el guion cuando el trabajo terminó. Si el análisis quedó sin terminar, el detalle del control informa ese estado. La asociación de mensajes con tareas sigue mostrándose en el mismo lugar.

## Continuidad del análisis y recuperación de audios

Cuando el transcriptor local informa un fallo o el audio tampoco está disponible para descargar, Asisto analiza los mensajes que sí pudo leer. Si el agente todavía está transcribiendo, espera los reintentos normales de la cola y luego avanza con la evidencia disponible. La nota queda en WhatsApp y su transcripción sigue disponible para reintentar. Un audio sin texto por sí solo no genera una tarea. Si más adelante llega la transcripción, el chat se analiza otra vez con esa evidencia.

Baileys continúa recibiendo los chats habilitados. Si la extensión 1.0.81 ve una nota de voz reciente que falta en Asisto, solicita al agente de esa PC una copia por su ID de WhatsApp. El agente la pide al teléfono vinculado y procesa la respuesta por la cola habitual. En los grupos usa el identificador real del participante cuando WhatsApp Web lo muestra. El pedido está limitado por cuenta y por mensaje. WhatsApp puede tardar en devolver la nota o no tenerla disponible. La extensión reconoce los controles de reproducir y descargar, muestra la nota pendiente sin tildarla y vuelve a pedirla si Asisto solo guardó sus datos. Si Baileys devuelve el archivo de esa misma nota, el agente retoma la transcripción conservando el mensaje original.

El panel actualiza las tareas del chat abierto con su consulta periódica y conserva el borrador en edición. El índice y el panel usan los vínculos guardados entre teléfono e identificador de WhatsApp dentro del mismo usuario. Si los vínculos discrepan, Asisto muestra solo los datos del identificador exacto.

En una PC ya vinculada, ejecutar Actualizar.cmd del paquete 5.00.366 copia el agente y la extensión a sus carpetas actuales. Luego recargar Asisto en chrome://extensions y WhatsApp Web. El perfil y la cola siguen en la misma PC.

## Detección de pedidos en tandas

Extensión 1.0.78 / backend 5.00.362 agrega una ruta de respaldo cuando Baileys no entrega mensajes de texto nuevos: al abrir un chat, la extensión envía por su sesión autenticada lotes de hasta 8 mensajes recientes del contenido visible, sólo con fecha/hora visible y de las últimas 48 horas. El backend valida el JID, ámbito de usuario y dominio, límite de texto y fecha; omite IDs ya recibidos en el JID original o sus alias, conserva exclusiones y encola los nuevos mediante el agrupador normal. Si Baileys entrega la misma copia con otro ID, antes o después del respaldo visible, se reconcilia por texto normalizado, dirección y hora dentro de 90 segundos para no duplicar evidencia. La interfaz marca el lote mientras se analiza, muestra error si el backend todavía no acepta la ruta y reintenta cada 30 segundos; no marca errores como sincronizados. No lee chats cerrados ni historial no visible. Los audios sin transcripción visible continúan dependiendo de Baileys. Los mensajes guardados o desestimados con el mismo contenido y hora no vuelven a crear evidencia. Las casillas muestran un estado ámbar de análisis mientras el mensaje está en cola y luego la tarea real asignada; no se marcan como seleccionados para una operación manual.

Al reconectar una sesión con seguimiento establecido, la ventana de recuperación incluye hasta diez días anteriores para recibir mensajes fuera de orden entre chats. Se respeta el inicio del seguimiento y cada ID conserva su asignación. Una desconexión más prolongada mantiene el punto de reanudación anterior cuando corresponde.

Para agrupar conversaciones largas, el analizador asigna hasta 40 mensajes por consulta y revisa los objetivos de todos los bloques juntos. Los tickets conservan los índices e identificadores originales.

El primer mensaje elegible de cada chat abre la ventana configurada para detectar tareas. Cuando vence, el análisis lee los mensajes elegibles del chat en orden. Los mensajes recibidos mientras se analiza reservan otra pasada. Cada pasada conserva la relación entre el ID de WhatsApp y su evidencia. Una notificación en vivo también puede activar un mensaje que llegó primero como histórico. Una repetición de la misma notificación se reconoce por su ID, usuario y dominio.

Si el analizador devuelve un título inválido o atribuye un cierre sin respaldo, se genera un borrador revisable con la evidencia de la conversación y el estado calculado a partir de los mensajes. Las revisiones masivas de borradores existentes siguen validando el conjunto antes de modificarlo. El generador de resúmenes mantiene representados el pedido inicial, las intervenciones intermedias y la respuesta final dentro del presupuesto de contexto de cada modelo.

Si falla un audio de hace más de 24 horas respecto del último mensaje del chat, el trabajo original conserva su error y sus reintentos. El mismo proceso puede analizar la evidencia nueva de esas últimas 24 horas junto con los mensajes de las tareas abiertas anteriores. Si el audio pendiente está en la tanda reciente o ya pertenece a una tarea abierta, espera a obtener la transcripción para conservar el contexto.

La conexión del agente, la recepción de mensajes y la creación del borrador se comprueban por separado. El latido verifica que la PC se comunica con Asisto. La última fecha recibida y los IDs de mensajes vinculados a borradores permiten verificar los otros dos pasos.

## Vinculación desde la página web

Desde Chrome en la PC del agente, ingresá con el usuario del dominio del teléfono y abrí [Mi WhatsApp](https://asistobot.com.ar/admin/support?view=connection). Al pulsar **Vincular / reconectar**, la página consulta el agente local. Si la instalación está asociada a un dominio, comprueba el dominio de la sesión y solicita el código con la identidad del usuario. La aprobación inicia WhatsApp y el panel muestra el QR cuando el teléfono necesita vinculación. Un agente anterior que entrega el código en la primera consulta sigue siendo compatible.

## Revisión de objetivos 5.00.307 / extensión 1.0.61

5.00.308 completa la repartición de borradores automáticos con membresías cruzadas; la revisión explícita no reutiliza caché ni IDs archivados. Mini usa esquema estricto con una posición por mensaje. No relaja validación semántica de cierres ni protecciones humanas/HubSpot.

5.00.309 valida todos los resúmenes de la reparación antes de modificar membresías: un análisis inválido tardío no aplica cambios parciales. Registra consumo de respuestas rechazadas por la validación semántica, sin facturar éxitos ficticios.

ALSO, DEMJG y SANA agrupan ráfagas y seguimientos por objetivo, no por audio. Una segunda revisión acotada puede unir fragmentos; ambas llamadas se contabilizan. Se valida cobertura completa y resolución con cita original: un agradecimiento aislado no cierra, una confirmación explícita sí. Pruebas y avisos automáticos sin pedido no crean tarea. El panel separa estado operativo de “Sin guardar en HubSpot”. Conserva el modelo configurado.

`node scripts/review_support_generated.cjs` simula la revisión; `--apply` respalda cada borrador automático cifrado en support_audit y encola una reparación idempotente sobre sus mensajes originales. Exclusivamente ALSO/DEMJG/SANA y Cluster0. Excluye ediciones humanas, descartes y tickets guardados/enviándose/inciertos; vuelve a validar protecciones al aplicar. No llama a escrituras HubSpot, no borra mensajes ni cambia autenticación. Ante error queda reintentable sin reemplazar evidencia por inferencias.

## Agente Windows 5.00.305 — cortes de descarga

Paquete 5.00.306: para PCs ya instaladas, extraer el ZIP completo y ejecutar `Actualizar.cmd` con el mismo usuario Windows. `Actualizar.ps1` obtiene la ruta real desde la tarea del perfil existente, valida que esté bajo AsistoSupport del usuario, respalda sólo código y cambia únicamente agent.cjs, run.ps1 y el parche de medios. Mantiene rutas de perfil, cuenta, autenticación y cola cifrada, extensión, tarea programada y dependencias. Reinicia el supervisor existente y verifica un estado activo reciente; un fallo de verificación se informa sin iniciar una nueva vinculación. No es un actualizador remoto automático: debe ejecutarse en la PC correspondiente.

Baileys rc14 encadenaba el flujo HTTP de descarga con `pipe`, dejando `ECONNRESET`/`terminated` sin propagación al consumidor. `media-stream-patch.cjs` aplica antes de importar Baileys una corrección acotada a `downloadEncryptedContent`: `pipeline` destruye ambos flujos ante error y el consumidor recibe el rechazo, incluso si adjunta su iterador después del corte. Conserva copia original del módulo; es idempotente y rechaza fuentes inesperadas. No instala un manejador global que oculte excepciones. Instalador y agente incluyen la corrección aunque npm se ejecute con `--ignore-scripts`.

El supervisor, tras adquirir el mutex del perfil, recupera únicamente un proceso huérfano cuyo ejecutable, script y perfil coincidan exactamente. Conserva autenticación, cola cifrada, tareas y tickets. No ejecuta logout. Pruebas: corte ECONNRESET, consumidor tardío, siguiente descarga correcta, cancelación y regresión del agente. Distribución local/ZIP; no necesita cambio de API o Mongo.

Extensión 1.0.60 / backend 5.00.299: al desplegar los datos de empresa consulta `GET /api/support/extension/hubspot/company-contacts?id=...` con integración del tenant. Muestra nombre, cargo, email, teléfono y celular de contactos realmente asociados por `associations.company`. Paginación de 100 hasta 1000, con aviso de lista parcial; errores no ocultan la empresa ni alteran borradores. Sólo consulta al expandir; ignora respuestas de una selección anterior. Sin escritura en HubSpot ni envío automático.

Extensión 1.0.59: cabecera compacta y fija con logo, contacto activo y botones de actualizar/configurar. Campos en dos columnas (una en panel muy estrecho), descripción reducida y redimensionable, identificadores de HubSpot desplegables. Conserva los controles, valores, borradores y guardado existentes. Empresa y condición de abonado permanecen visibles; no abonado conserva indicador rojo.

## Destinatarios Manager — 5.00.298 / extensión 1.0.58

El compositor ofrece un listado explícito de contactos de HubSpot con email terminado exactamente en `@managersistemas.com`, sin duplicados, y conserva el ingreso manual. GET `/api/support/extension/hubspot/mail-contacts` usa la integración del tenant autenticado, busca páginas de 100 hasta 1000 resultados y devuelve `{contacts:[{name,email}],incomplete}`. La interfaz avisa ante resultados parciales o error; nunca elige ni envía automáticamente.

Los nuevos borradores de correo incluyen empresa y contacto de la edición vigente y fecha/hora de `fields.messageDate` (fecha de conversación utilizada para el ticket), en `America/Argentina/Buenos_Aires`. Si falta se indica «No disponible»; no se inventa la hora actual. Los borradores de correo existentes se conservan. El contenido se revisa antes de confirmar. Pruebas: directorio paginado/dominio exacto y DOM de selección, entrada manual, fecha y confirmación.

## Correo SMTP por usuario — 5.00.297 / extensión 1.0.56

Extensión 1.0.57: el engranaje junto a Actualizar abre Configuración, con correo por usuario y exclusiones de contactos. Ambos controles dejan de ocupar permanentemente la vista de tareas; se conservan nodos, campos, listeners y estado al abrir/cerrar, sin recargar tareas. Cerrar o Escape vuelve al engranaje y vacía solamente la contraseña SMTP aún escrita, no la cifrada en servidor. No cambia autenticación ni configuración persistida.

Configuración desde el desplegable de correo en la extensión, disponible a cada usuario habilitado de soporte (no se configura una cuenta global). Servidor público con IPv4, puerto 465 TLS o 587 STARTTLS obligatorio, usuario, contraseña/app password, dirección y nombre remitente. Gmail/Outlook u otros proveedores pueden requerir contraseña de aplicación y habilitar autenticación SMTP; no se implementa OAuth ni relays de LAN. Conexión sale de AWS, no de la PC. AWS/proveedor pueden bloquear SMTP. Verificar conexión autentica sin enviar correo; configurar no envía mensajes. No hay correos de prueba automáticos ni envío real durante validación de desarrollo.

Rutas autenticadas por dispositivo/sesión/origen: GET/POST `/api/support/extension/mail/settings`, POST `/mail/verify`, GET/POST `/drafts/:id/mail` bajo el mismo prefijo. Sólo dueño de tenant/user y tarea. Contraseña cifrada AES-GCM en `support_mail_settings.payload` con AAD de dueño; GET jamás devuelve contraseña. Vacío conserva únicamente si servidor/usuario siguen iguales. No se guarda contraseña en almacenamiento Chrome, logs ni auditoría. Cambiar usuario limpia formulario. DNS sólo público y fijado a IP tras validación, sin rangos privados, loopback, link-local/metadatos ni Tailscale; TLS valida certificado y hostname. Sin lectura de archivos/URL ni adjuntos arbitrarios.

Botón por tarea abre asunto/descripción editados como correo de texto plano. Destinatario explícito con sugerencias HubSpot, nunca asignado automáticamente; revisar y confirmar por separado. No guarda ni modifica tarea/estado/ticket; registro en Asisto asociado al draft y ticket existente, no añade nota HubSpot. Borrador de correo por dueño/tarea en sesión Chrome, sin tocar borrador del editor. No soporta adjuntos en esta primera versión.

Intentos en `support_mail_attempts` con contenido cifrado, identificador idempotente, estado sending/accepted/rejected/uncertain y fechas; últimas 10 entradas por tarea. Accepted significa aceptación SMTP, no entrega efectiva. Ante timeout/resultado ambiguo no hay reintento automático; repetir mismo identificador no reenvía. Editar contenido habilita un intento nuevo con confirmación explícita. Hasta 30 intentos por hora/usuario y separación mínima de 3s; verificación cada 10s. No reescribe eventos ni usa IA/tokens. Índices aditivos por dueño y tarea, sin eliminación de datos históricos. Pruebas con transporte simulado (ningún correo real), aislamiento/API, cifrado, TLS/SSRF, idempotencia, rechazo/timeout y DOM de confirmación/conservación de tareas.

## Agrupación por objetivo (2026-10-05)

Protección v5.00.285: en ALSO/DEMJG/SANA, la cola automática excluye de cualquier nueva asignación la evidencia de un ticket que ya tiene ID HubSpot o estado saved. Los mensajes nuevos se procesan en un borrador independiente, aun si la IA los agrupó con un asunto anterior. El ticket guardado, sus campos, estado, revisión y evidencia quedan intactos. Actualizarlo requiere la acción explícita existente del usuario; envíos inciertos o en curso siguen bloqueando procesamiento. No repara automáticamente asociaciones históricas anteriores. Regresión: un modelo que agrupa impresión y caja no puede modificar el ticket guardado; las continuaciones del borrador nuevo no lo duplican. 48 pruebas aprobadas.

Optimización incremental v5.00.282: la caché conserva huellas por mensaje. Si la evidencia previa es un prefijo idéntico, la siguiente consulta contiene un resumen de hasta 1000 caracteres por grupo, los dos últimos mensajes de ese grupo (hasta 600 caracteres cada uno) y los mensajes nuevos completos. La respuesta se expande a los identificadores originales antes de modificar borradores. Un bloque anterior es indivisible; no se pierden mensajes. Si cambia evidencia anterior, llega historia intercalada o cambia el período se usa análisis completo. La primera consulta después de migrar la caché también es completa. No cambia modelos, audios, estados, HubSpot ni límites de protección; los resúmenes finales de las tareas mantienen el contexto completo. Pruebas focalizadas: 47 aprobadas. El ahorro real depende de la longitud y actividad de las conversaciones; no es una reducción del consumo ya facturado.

ALSO, DEMJG y SANA usan el modelo configurado de Tareas WhatsApp (por defecto gpt-4o-mini) para agrupar la conversación elegible completa por problema u objetivo antes de generar títulos. Las transcripciones se reutilizan. Pasos de facturación, precios, filtros y códigos no se separan por una pausa o por decir «también»/«además»; sólo solicitudes independientes justifican varias tareas. La salida debe asignar cada mensaje exactamente una vez, sin índices inventados: una salida inválida deja los borradores intactos y el trabajo sujeto a reintentos limitados.

Se conserva una caché por contacto/usuario y huella de evidencia en `support_contacts.taskGrouping`. La clasificación se registra en `ai_token_usage_log` como `whatsapp_task_summary`, fuente `support_task_grouping`; no agrega una llamada si los mensajes no cambiaron. Límite explícito: 500 mensajes / 100.000 caracteres serializados por análisis, sin truncado silencioso. Conversaciones mayores requieren un período acotado.

Se mantiene la protección existente de ediciones, descartes y envíos HubSpot: sólo borradores automáticos compatibles se consolidan. Varias tareas editadas no se fusionan automáticamente. No se escriben tickets en HubSpot por reagrupar. Otros dominios conservan la agrupación anterior. La agrupación nueva se aplica al procesar mensajes/períodos; no hay reprocesamiento masivo automático. Pruebas: `support_task_grouping`, `support_title_analyzer`, `support_integration`.

## Arquitectura acordada

**Baileys corre en la PC de cada usuario, en un proceso propio.** Render aloja el panel y la API de Asisto; no inicia sockets de WhatsApp ni un worker compartido. Se retiraron el supervisor y el comando del worker de servidor introducidos en 5.00.052. Las integraciones preexistentes continúan independientes.

El agente de Windows se instala una vez por perfil y se inicia automáticamente al ingresar a Windows, aunque el navegador esté cerrado. La PC debe permanecer encendida y con Internet. No se ejecuta Baileys dentro del navegador. Cada instalación tiene un perfil local y un proceso independiente; cuentas distintas pueden funcionar simultáneamente en PCs distintas. Una cuenta de Asisto autoriza una PC activa a la vez.

La extensión puede publicar tickets mediante la aplicación privada de HubSpot. El token vive sólo en el backend y nunca se carga en la extensión, el navegador ni el panel de Asisto.

## Instalación y autorización

1. Ingresar a Asisto y abrir **Sesiones WhatsApp Web**, `/admin/wweb`. La sección personal muestra únicamente la PC y el QR del usuario autenticado. Los permisos `support` permiten esta sección; las APIs y controles legacy siguen requiriendo `wweb`.
2. Descargar `AsistoTareas-5.00.178.zip`, descomprimirlo y ejecutar `Instalar.cmd` en la PC del usuario.
3. El instalador prepara un runtime privado Node 24.12.0, verifica el SHA256 del ZIP oficial, instala con el lockfile las dependencias de Baileys y configura el inicio automático. No incluye `node_modules` ni requiere administrador.
4. El mismo instalador copia la extensión a `%LOCALAPPDATA%\AsistoSupport\Extension` y deja el acceso directo **Extension Asisto** en el Escritorio. Chrome exige que el usuario abra `chrome://extensions`, active Modo de desarrollador y confirme **Cargar descomprimida** sobre esa carpeta. Si ya estaba cargada, se pulsa **Recargar**.
5. El usuario ingresa normalmente a Asisto y abre **Sesiones WhatsApp Web → Escanear mi QR → Vincular / reconectar**. La web consulta exclusivamente `http://127.0.0.1:17658/pairing` y asocia el agente pendiente con la cuenta autenticada. El navegador puede pedir permiso de acceso local. No hay acceso de escritorio ni aperturas automáticas de páginas o diálogos.
6. El agente inicia Baileys automáticamente y el panel muestra el QR para escanear desde WhatsApp → Dispositivos vinculados.
7. Las siguientes sesiones de Windows recuperan el proceso y las credenciales locales; no necesitan otra instalación ni un QR salvo que WhatsApp cierre la vinculación.

La instalación inicial y el escaneo requieren al usuario. El clic en Vincular / reconectar autoriza la PC; no se ingresan códigos ni otra contraseña. El puente local sólo escucha en loopback y exige origen exacto de Asisto, Host de loopback y encabezado propio; no expone tokens ni credenciales de WhatsApp. Un agente ya asociado a otra cuenta se rechaza, comparando usuario y dominio. No se copian claves de Render, MongoDB ni OpenAI a las PCs.

`Desvincular mi PC` revoca su acceso a Asisto. Para desactivar también el arranque, deshabilitar la tarea `AsistoSupport-<perfil>` en el Programador de tareas. Se ejecuta al iniciar sesión con la cuenta actual de Windows, token interactivo y privilegios limitados, sin contraseña adicional. No tiene límite de duración, permite batería y evita instancias duplicadas. El supervisor reinicia el agente si termina inesperadamente.

Reinstalar conserva el único perfil existente de esa cuenta de Windows; registra la tarea antes de retirar el inicio anterior en HKCU Run y sustituye sólo los procesos de ese perfil. Si Windows impide registrar tareas, el instalador informa el error y conserva el arranque anterior. No hay borrado automático de conversaciones. Los enlaces de vinculación anteriores siguen aceptándose por compatibilidad; ningún agente abre el navegador. El puente local admite un perfil activo por PC.

## Componentes

| Componente | Función |
| --- | --- |
| `desktop/support/agent.cjs` | Proceso local por usuario, emparejamiento, Baileys, reconexión y cola de envío |
| `storage.cjs`, `protect.ps1` | Archivos AES-GCM y clave local protegida con DPAPI CurrentUser |
| `Instalar.ps1`, `run.ps1` | Runtime verificado, instalación sin administrador, tarea de inicio y preparación de la extensión |
| `src/support/devices.js` | Autorización de PCs, identidad autenticada, lease por usuario y API limitada |
| `routes.js`, `panel.html`, `static/support.*` | Panel dentro de Asisto, QR y revisión de borradores |
| `service.js`, `core.js` | Exclusiones, ingestión idempotente, cola, análisis y revisión por usuario |
| `crypto.js`, `config.js` | Reutilización de configuración y cifrado de datos guardados en Asisto |
| `migration.js` | Índices aditivos de las colecciones `support_*` |

Los adaptadores de `src/support/baileys.js` permanecen como utilidades de compatibilidad y pruebas; el arranque de producción no los ejecuta. El proceso efectivo está en `desktop/support/agent.cjs`.

## Configuración existente

Se reutilizan `MONGODB_URI`, `MONGODB_DBNAME`, `PUBLIC_BASE_URL` y `AUTH_COOKIE_SECRET`. `SUPPORT_ENABLED=true` habilita la API y el panel operativo, sin iniciar un worker en Render. `PUBLIC_BASE_URL` debe coincidir con el origen real: `https://asistobot.com.ar`. Se mantiene el inicio de sesión existente de Asisto.

Para HubSpot, en Render abrir el servicio **webhooks**, entrar en **Environment** y agregar `SUPPORT_HUBSPOT_ENABLED=true`, `HUBSPOT_TENANT_ID=ALSO` y `HUBSPOT_PRIVATE_APP_TOKEN` como valor secreto. En una instalación con varias cuentas se usa `HUBSPOT_PRIVATE_APP_TOKEN_<TENANT>`, por ejemplo `HUBSPOT_PRIVATE_APP_TOKEN_ALSO`; `HUBSPOT_PORTAL_ID_<TENANT>` es opcional. No guardar estos valores en Dominio Config. La aplicación privada requiere `tickets`, `crm.objects.companies.read` y `crm.objects.contacts.read`.

Antes de cualquier escritura, Asisto valida la cuenta, propiedades internas del ticket, pipelines y etapas, búsquedas de empresas y contactos y tipos de asociación. Un 401 se informa como credencial inválida y un 403 como permisos insuficientes. La publicación conserva un bloqueo por borrador y registra el usuario, tenant y resultado en auditoría.

El cifrado del servidor deriva una clave AES de 32 bytes con HKDF-SHA256, salt `asisto/support/v1` y contexto `session-and-content-encryption`. Selecciona el primer secreto existente de al menos 32 caracteres entre `AUTH_COOKIE_SECRET`, `WWEB_API_KEY` y `OPENAI_API_KEY`, con IDs `asisto-auth-v1`, `asisto-wweb-v1` y `asisto-openai-v1`. Todos los candidatos disponibles permanecen en el keyring para leer registros anteriores. Esta derivación es local: no llama a la API ni consume créditos.

**La rotación de la variable seleccionada también afecta los datos cifrados de soporte.** Conservar el valor anterior y planificar el recifrado antes de retirarlo. No hay recifrado masivo automático. Una instalación con `SUPPORT_ENCRYPTION_KEYS` / `SUPPORT_ACTIVE_KEY` explícitos mantiene esa configuración y no cambia silenciosamente a otra clave. El valor de cookie de desarrollo sigue bloqueado.

El agente obtiene su credencial de dispositivo automáticamente durante el emparejamiento y la guarda cifrada en Windows. No es una variable global que el administrador deba crear. Las credenciales de Baileys permanecen en la PC.

## Identidad y aislamiento

- El emparejamiento expira a los 10 minutos, tiene código aleatorio y límites de frecuencia. El servidor guarda sólo el hash del token secreto.
- La aprobación requiere cookie de Asisto, permiso `support`, origen exacto y `X-Asisto-Support: 1`. Tenant y usuario proceden de la sesión, nunca del formulario.
- Autorizar reemplaza sólo la PC anterior de ese usuario. Un índice parcial permite una sola PC aprobada por tenant/usuario.
- Cada petición comprueba token, usuario, bloqueo y permiso. La credencial aprobada expira al año y puede revocarse antes.
- Un lease de 30 segundos por tenant/usuario distingue procesos mediante un identificador de instancia. Usuarios diferentes tienen leases simultáneos. Un proceso anterior no puede escribir luego de perder su lease.
- El agente usa endpoints específicos, sin acceso general a MongoDB. Colas y trabajos se filtran por el propietario autenticado.
- Archivos locales cifrados con nonces aleatorios y contexto por registro; DPAPI liga la clave a la cuenta de Windows. El perfil tiene ACL para el usuario y SYSTEM.

Los metadatos de índices, como JID y nombre de WhatsApp, no se cifran en MongoDB. Los cuerpos, QR y borradores sí. Definir retención antes de ampliar el uso; no hay TTL de mensajes.

## Flujo y límites

La cola local puede contener historial anterior al período elegido. Ese total se muestra separado del resultado de Procesar. El agente prioriza mensajes recientes, sube lotes de hasta 25 mensajes/110 KB y cede ejecución durante la importación para mantener activa su conexión.

Los mensajes históricos se guardan sin disparar análisis automático fuera de los períodos solicitados. Procesar conserva la solicitud durante 30 días y agrega los mensajes del rango que lleguen después. El resultado y el estado aparecen junto al botón; los trabajos del período usan únicamente mensajes dentro de sus fechas. Los mensajes nuevos posteriores a la vinculación siguen el flujo automático.

El agente recibe mensajes entrantes, salientes e historial, omitiendo grupos, broadcasts y newsletters. Conserva una cola local cifrada para reintentar entregas. El backend aplica exclusiones del usuario y tenant al control de tareas y deduplica por propietario, chat, ID y dirección. Los mensajes de chats excluidos se conservan cifrados en el historial, pero no se encolan, analizan ni convierten en borradores; en esos mensajes no se guarda el payload bruto de audio. Esta conducta aplica a todos los dominios.

Se agrupan ventanas tras 3 minutos de inactividad (30 segundos a 30 minutos configurables). El agente solicita procesar trabajos únicamente de su usuario. El criterio `support-documentation-v3` documenta todos los intercambios no vacíos de chats no excluidos, incluso sin mencionar Manager o sin palabras clave. Los mensajes excluidos quedan disponibles como historial, pero nunca entran al análisis de tareas. Propone categoría y tipo de error con los nombres existentes de HubSpot. Las propuestas siguen basadas en reglas y requieren revisión; no se infieren empresa, identidad ni resolución. La versión del análisis permite recuperar descartes antiguos al reprocesar el mismo período, conservando las ediciones humanas.

Los borradores admiten nombres manuales de empresa/contacto y aprobación sin HubSpot. Se usa revisión optimista; evidencia tardía invalida la aprobación sin pisar ediciones. La memoria manual elimina verificaciones remotas anteriores.

El histórico procesa mensajes ya sincronizados, hasta 31 días por solicitud; no garantiza recuperar todos los chats antiguos del teléfono. Límites actuales: 5.000 mensajes por chat, ventanas de 500 mensajes / 100.000 caracteres. Un mensaje excesivo bloquea su ventana.

La transcripción reutiliza `transcribeAudioExternal` de Asisto, la clave del canal del tenant (o `OPENAI_API_KEY` existente) y el modelo de `tenant_config` con los mismos valores de respaldo. Un gateway `SUPPORT_TRANSCRIBER_URL` explícito conserva prioridad. Las claves permanecen en el servidor; no se envían a las PCs. Los audios se descargan con límites de tamaño y tiempo, se transcriben una vez y se conserva el texto cifrado con su consumo. Una transcripción vacía o fallida deja la conversación pendiente, sin omitir el audio. Los trabajos anteriores que fallaron por falta de proveedor se reactivan una sola vez por usuario. La prueba real debe comprobar registros de transcripción exitosa; pasar pruebas con datos simulados no acredita audio real.

No se soportan aún edición/revocación de mensajes, resolución completa LID↔teléfono, OCR, varias tareas semánticas por ventana ni publicación masiva. Validar un contacto permitido, uno excluido, reconexión real y un período corto antes de ampliar el volumen.

## API del agente

Base `/api/support/device`:

| Ruta | Autorización y función |
| --- | --- |
| `POST /start` | Solicitud limitada y temporal de una PC |
| `POST /poll` | Token del dispositivo; consulta aprobación |
| `GET /request/:code` | Usuario de Asisto; muestra la PC antes de autorizar |
| `POST /approve`, `/revoke` | Usuario + CSRF; autoriza/revoca su PC |
| `POST /heartbeat` | Token + instancia; adquiere/renueva lease propio |
| `POST /session` | Token + lease; publica estado y QR propios |
| `POST /messages` | Token + lease; entrega mensajes del propietario autenticado |
| `POST /work` | Token + lease; procesa un trabajo de ese usuario |
| `POST /transcription/settings` | Token del dispositivo aprobado; selecciona API o transcripción local |
| `POST /transcription/next` | Token + lease; entrega un audio de la cola local |
| `POST /transcription/complete` | Token + lease; guarda la transcripción cifrada y reencola el chat |

La API de revisión permanece en `/api/support`. `/status` informa el agente de la PC del usuario, no un worker global. HubSpot se habilita únicamente cuando la variable del backend está activa y existe una credencial para el tenant.

Los tres endpoints de transcripción local pasan el middleware global de sesión para evitar una redirección HTML a /login; el router sigue exigiendo el token del dispositivo aprobado y next/complete verifican además su lease. Un token inválido devuelve 401 JSON. La cola local no vuelve a la API si falla el modelo o el agente.

## Compilación, pruebas y despliegue

`scripts/build_support_desktop.ps1` produce `static/downloads/AsistoTareas-5.00.178.zip` con el agente y la extensión desde listas explícitas, sin `.env`, perfiles, claves ni `node_modules`. El instalador ejecuta `npm ci --omit=dev --ignore-scripts` con su lockfile.

Ejecutar `npm test`, `npm run support:migrate` y desplegar la web normalmente. La migración es aditiva y repetible; incorpora índices de dispositivos con expiración y unicidad por usuario. Los tests usan MongoDB efímero.

Se prueban emparejamiento/CSRF, usuarios simultáneos, reemplazo/revocación, recuperación de lease, aislamiento de mensajes/trabajos, DPAPI en Windows y los flujos previos. Las dependencias del instalador no reportaron vulnerabilidades en la validación. La vinculación y reconexión reales con WhatsApp requieren el teléfono del usuario.

Rollback: desactivar `SUPPORT_ENABLED`, revocar la PC o deshabilitar su inicio de Windows. Para detener sólo HubSpot, desactivar `SUPPORT_HUBSPOT_ENABLED` o retirar su variable secreta. Conservar perfiles y colecciones cifradas hasta decidir su retención.

La bandeja muestra por defecto borradores para revisar. El selector Mostrar permite consultar los descartados y todas las conversaciones, con contacto y fecha. Un descarte anterior explica el cambio de criterio y permite consultar los mensajes de origen, incluso para registros anteriores; no abre un formulario vacío. La evidencia tardía actualiza campos generados automáticamente sólo si no hubo intervención humana.

Ejemplo de referencia: un cliente pide un totalizador de gastos por cuenta y período y recibe orientación sobre sumas y saldos e interfaz contable. Se documenta como Soporte Remoto / Consulta / Capacitacion, En Proceso. La promesa de enviar un video no acredita envío ni cierre resuelto.

Las pausas de inactividad sólo controlan cuándo procesar. La agrupación reúne solicitudes, respuestas y confirmaciones tardías; una nueva solicitud explícita de otro tema inicia otro grupo. Los fragmentos generados se consolidan sin borrarlos (estado merged y vínculo al borrador principal). Si hay varias ediciones humanas incompatibles, se conserva todo y se exige reconciliación. Los contactos se sincronizan desde la agenda/nombre de perfil de WhatsApp por usuario, con alias LID/PN, sin usar el nombre propio de mensajes salientes. Se rellenan contactos vacíos; los nombres manuales existentes se conservan.
## Ficha de empresa en extensión 1.0.54 (5.00.296)

Extensión 1.0.55: se retira el selector manual visible de contactos. La navegación depende del chat activo de WhatsApp; se conserva el estado interno del contacto para no alterar selección de tareas, ficha de empresa ni protección de ediciones. Las indicaciones del panel ya no piden elegir en el desplegable. ZIP `AsistoChrome-1.0.55.zip` y carpeta habitual Z:.

Disponible para todos los usuarios habilitados de Tickets WhatsApp con conexión HubSpot. `GET /api/support/extension/hubspot/company?id=<companyId>` consulta con la credencial del dominio y devuelve únicamente nombre, tipo_cliente, cod_cliente, dirección, localidad, teléfonos y dominio web. Sin ID se admite `jid` y se resuelve memoria del usuario/contacto y aliases; ante asociaciones contradictorias no se elige una empresa. También funciona sin tareas pendientes si existe una asociación guardada. Conserva el control de dispositivo/sesión y no permite acceso desde content scripts WhatsApp a esta acción.

La ficha muestra el valor exacto `tipo_cliente`: Abonado verde, No Abonado rojo; Abonado (consulta), Baja, ¡¡Consultar!! y demás valores quedan explícitos y neutrales. Ausencia de valor es Sin dato, nunca No Abonado. Detalle desplegable y enlace al portal configurado. Lectura sin IA, sin modificar empresas ni tareas; errores no bloquean edición ni publicación. Caché del panel aislada por dueño, máximo 30 entradas y 2 minutos, con promesas compartidas. Cambio de contacto invalida respuestas en vuelo; editar nombre de empresa oculta información anterior hasta seleccionar una asociación verificada. No se reemplazan campos del editor por la respuesta.

Distribución: carpeta habitual Z: y `static/downloads/AsistoChrome-1.0.54.zip`. Guardar ediciones y terminar selecciones antes de recargar extensión/WhatsApp; no desinstalar ni borrar sesiones. Pruebas API de categorías/aliases/aislamiento y DOM de carreras, caché, texto seguro y preservación de edición.

## Identidad con diferencias de tildes (extensión 1.0.99)

La extensión normaliza nombres de WhatsApp y del índice de tareas sin distinguir tildes. Sólo acepta un resultado único entre la agenda completa y los JID con tareas; si varios contactos coinciden, mantiene el bloqueo para no mezclar conversaciones. No reanaliza mensajes ni cambia tareas, exclusiones o tickets. El ZIP de candidato es `AsistoChrome-1.0.99.zip`; el instalador anterior 5.00.378 aún contiene la extensión 1.0.98. El nuevo instalador 5.00.379 incorpora la extensión 1.0.99.

## Recuperación de Mirko y OCR local de imágenes (5.00.378 / extensión 1.0.98)

Un chat podía quedar en “Esperamos que WhatsApp confirme la conversación” aun con la fila activa y el encabezado coincidiendo, porque las filas de mensajes tenían IDs opacos y el servidor no había devuelto sus claves. La extensión ahora permite la ruta de directorio/índice únicamente si hay una identidad única y ningún JID explícito contradictorio. Los nombres repetidos continúan bloqueados. Esto atiende el patrón observado en Mirko Cubells; las tareas sólo aparecerán si su evidencia ya fue recibida y analizada por Asisto.

El agente Windows captura imágenes incluso sin pie. Hace OCR en español en la PC usando Tesseract.js y el modelo `spa` local, descargando imágenes de WhatsApp sólo mediante Baileys y limitándolas a 8 MB. Envía al backend texto OCR acotado junto con el pie; nunca envía bytes de imagen, `mediaKey` ni `directPath`. Si identifica texto de TeamViewer/AnyDesk, contraseñas, códigos de acceso o una secuencia probable de tarjeta, descarta todo el OCR de esa imagen para evitar que un dato sensible cercano se envíe. El filtro es heurístico; el texto impreso inusual puede no detectarse. El OCR es local; no lee escritura manual ni interpreta objetos/dibujos. Si falla, queda el marcador de imagen y se mantienen las demás tareas/audio. Las pruebas usan una imagen de texto sintética, nunca mensajes de clientes.

La actualización agrega el runtime/modelo OCR con lockfile separado, valida su instalación antes de reiniciar y mantiene el perfil, el estado de vinculación, la cola y las exclusiones. No cambia el dominio, la línea conectada, HubSpot ni la pausa de producción.

## Chat activo sin JID expuesto (5.00.377 / extensión 1.0.97)

Cuando WhatsApp muestra la marca automática de una conversación pero todavía no expone IDs en el encabezado, renglón seleccionado o mensajes, el panel podía quedarse esperando confirmación. Ahora puede usar el mismo emparejamiento único de agenda completa y JID con tareas que originó la marca, sólo si el renglón activo y el encabezado tienen el mismo nombre y no hay otra evidencia que contradiga el JID. Los nombres duplicados y los IDs en conflicto siguen sin autorizar el contexto. Regresión DOM para Pettarin Vacarini Alfredo sin IDs de mensaje visibles; tareas y datos no cambian.

## Paquete actual: instalador Windows y extensión 1.0.99 (5.00.380)

AsistoTareas-5.00.380.zip sirve para clientes existentes y equipos nuevos. Detecté que el actualizador anterior copiaba el agente y OCR, pero dejaba intacto `node_modules` del worker; por eso una PC podía conservar Baileys 7.0.0-rc14 aunque la carpeta del ZIP dijera 5.00.379. El nuevo actualizador instala primero Baileys y OCR en una carpeta temporal, verifica el Baileys exacto del lockfile, guarda código y dependencias anteriores, detiene el supervisor y el worker del perfil y reinicia el agente. Solo confirma éxito cuando el latido informa 5.00.380, Baileys conectado y WhatsApp conectado; ante un fallo restaura código y dependencias anteriores. Perfil, vinculación, tareas y cola permanecen en su carpeta. Una PC nueva instala las dependencias desde los lockfiles y crea un perfil protegido. El paquete conserva la extensión 1.0.99 y no incluye secretos ni `node_modules`. Tras la actualización hay que recargar Asisto en Edge y WhatsApp Web.

Piloto real local ALSO, 2026-12-16: agente 5.00.380 y Baileys 7.2.3 activos. La reconexión recuperó 6 mensajes del día de Yoana Venanfor (5 audios) y 7 de Hernán Pérez - Transporte Canals (3 audios). Asisto creó borradores pendientes con 2 y 5 mensajes respectivamente; todos los mensajes asignados coinciden con el JID de su borrador y no tienen retención por identidad. Se recibió además un evento `notify` en vivo, se guardó como no histórico y se vació la bandeja local. La vista del panel Edge y la alternancia rápida entre conversaciones quedaron pendientes de validación visual; no se levantó la pausa de las rutas de tareas.

## Marcas automáticas y búsqueda de empresas (5.00.375 / extensión 1.0.96)

El piloto real de 1.0.95 mostró la falla: el módulo WAWebChatCollection no está disponible en esta sesión, así que Conrado recibía la marca sólo mientras estaba seleccionado y la perdía al cambiar a Vane. La extensión ahora lee los registros `contact` y `chat` de IndexedDB `model-storage`, los combina por alias verificado y toma nombres de chats directos y grupos. Espera hasta encontrar registros completos y reintenta mientras WhatsApp inicializa su agenda; una lectura vacía no se considera completa. Las marcas siguen ligadas al JID y los nombres duplicados se rechazan. La búsqueda de empresa sigue consultando HubSpot mientras se escribe y muestra opciones con nombre y dominio; la verificación de la línea autorizada de ALSO no cambia.

Validación del candidato: 96/96 pruebas de extensión/DOM. En la sesión real de Edge se reprodujo el defecto de 1.0.95; luego el usuario confirmó que 1.0.96 ya muestra las tareas en la sesión vinculada. No se publicó a producción ni se retiró la pausa.

## Marcas de tareas en toda la lista de chats (5.00.369 / extensión 1.0.90)

La lista muestra en forma automática la cantidad de tareas pendientes de cada conversación aunque no esté abierta. Para una fila que no expone un número ni un JID, se espera que WhatsApp entregue la agenda completa; el nombre visible debe coincidir con un único registro local y uno de sus JID debe coincidir con el índice de tareas del mismo usuario, incluidos sus alias verificados LID/PN. Los nombres repetidos o sin coincidencia de identidad no reciben marca; nunca se usan como sustituto de la verificación de conversación. Las filas con identidad explícita siguen usando ese identificador. Al cambiar rápidamente de chat, cada marca conserva el JID de su fila y las tareas del panel siguen la conversación activa verificada.

Pruebas DOM: marcas en varias conversaciones cerradas, conteo por conversación durante un cambio de selección y rechazo de nombres duplicados. No modifica tareas, exclusiones ni tickets. Paquete de extensión: `AsistoChrome-1.0.90.zip`.

## Rendimiento de extensión 1.0.53 (5.00.294)

Agenda deduplicada por alias e índices reutilizables de teléfono/nombre evitan reconstruir y recorrer toda la agenda por cada chat. La sincronización de nombres agrupa lotes secuenciales, conserva su caché separada de nombres visibles y actualiza el índice una vez al finalizar. Consultas concurrentes de índice o mensajes comparten la operación en curso; después de asignar mensajes se solicita lectura nueva. Conserva guardas de usuario, chat y respuesta atrasada.

El observador ignora cambios fuera de WhatsApp, escritura en el compositor y elementos propios. El scroll sin cambios de contenido sólo reposiciona casilleros. La pestaña oculta pausa consultas periódicas; vuelve a consultar al mostrarse. El agente local sigue sincronizando independientemente. Se mantiene el estado de casilleros y el almacenamiento de borradores del panel; no se modifican tareas ni HubSpot para instalar la mejora. Las pruebas comprueban agenda repetida sin crecimiento, menos recorridos, consultas agrupadas, cambio de visibilidad y conservación de ediciones/selecciones.

Distribución en la carpeta habitual de Z: y ZIP `AsistoChrome-1.0.53.zip`. Reemplazar archivos no recarga la extensión activa. Para activarla se recarga desde el administrador de extensiones y después WhatsApp; antes deben guardarse las ediciones y terminarse las selecciones que aún no forman una tarea, porque recargar un contexto anterior no conserva necesariamente su memoria temporal. No se desinstala ni se borran perfiles o sesiones. No se afirma una reducción concreta de MB sin medición comparable posterior.

## Validación de cobertura de agrupación (5.00.293)

El agrupador recibe el número exacto de mensajes e índices esperados. Si la respuesta omite, repite o inventa índices, se admite una sola corrección con diagnóstico de índices faltantes y la misma evidencia. Ambas llamadas se registran en consumo. Sólo una respuesta con cobertura completa puede generar tareas; un segundo error mantiene el trabajo fallido con reintentos de cola acotados. No se inventan pertenencias de mensajes para completar la respuesta.

## Reconexión y continuidad sin repetición (5.00.292)

ALSO, DEMJG y SANA conservan un punto de continuidad por usuario (`support_sessions.historyResumeAt`), capturado antes de recibir el historial de una nueva conexión. Se recuperan mensajes desde la última fecha sincronizada aunque hayan pasado varios días. Para una primera conexión sin evidencia previa se inicia con el último día; los períodos históricos anteriores siguen disponibles mediante solicitud explícita.

Los mensajes aceptados conservan su punto de continuidad (`support_messages.historyResumeAt`) para que otra reconexión no invalide trabajo pendiente. Los IDs de WhatsApp ya recibidos no vuelven a encolar análisis; las tareas guardadas, descartes y ediciones siguen protegidos. Ingesta, procesamiento y recuperación de cola validan también las marcas históricas heredadas. Corrige la ventana fija de 24 días de versiones previas, sin imponer 24 horas a usuarios que ya tenían sincronización.

`scripts/repair_support_history_import.cjs` revisa un incidente delimitado por usuario y fechas, con `--boundary` explícito y modo de consulta por defecto. `--apply` archiva únicamente borradores pendientes no editados, no enviados a HubSpot y cuya evidencia completa es historial anterior al punto de continuidad. Conserva mensajes, campos y copias cifradas en `support_audit`; compara revisión antes de modificar y admite reejecución. No afecta borradores anteriores al incidente ni solicitudes con mensajes nuevos. Las marcas `catchup` incorrectas se corrigen conservando respaldo. La reversión de estados y marcas puede recuperarse desde esas copias; no borra documentos ni recalcula cargos históricos.

## Consolidación respaldada por evidencia (5.00.287)

Para ALSO, DEMJG y SANA, las conversaciones de hasta 12.000 caracteres se agrupan con todos sus mensajes originales. Las mayores conservan compresión incremental con extractos originales del inicio y final de cada objetivo, no títulos/descripciones generados. La caché tiene versión y una migración invalida la compresión anterior. Las pausas, pruebas, códigos de cliente y respuestas con datos no constituyen tareas independientes. Los avisos automáticos de horario por sí solos se conservan como ignorados, sin tarea accionable.

El resumen exige respaldo explícito en la evidencia y no presupone contraseñas, llamadas o soluciones típicas. No trunca silenciosamente el principio de la conversación; más de 100.000 caracteres exige revisar la ventana. Un agradecimiento por sí solo no cierra el estado automático. Los estados y campos editados por una persona y los tickets guardados mantienen su protección. Se consolida sin borrar evidencia (merged); no se reprocesa masivamente ni se modifica HubSpot. Modelo y tarifas sin cambios. Pruebas incluyen consolidación de fragmentos, tickets protegidos, aviso automático y cierre conservador.

## Detección y selección (5.00.286 / extensión 1.0.52)

ALSO, DEMJG y SANA excluyen la evidencia ya registrada en HubSpot antes de agrupar solicitudes nuevas. La exclusión no cambia tickets ni ediciones existentes; la asignación manual sigue disponible. Evita enviar historia ya atendida al agrupador y reduce su consumo. Los descartes humanos se conservan. Un fallo de agrupación sigue siendo un error, nunca una autorización para inventar tareas.

La extensión vuelve a conectar los casilleros cuando WhatsApp reemplaza el contenedor del chat. Seleccionar y crear una tarea manual no exige tareas pendientes previas. Pruebas de DOM cubren reconstrucción del chat y creación manual sin tareas; integración comprueba que evidencia guardada no llega al agrupador ni se modifica.

# Recuperación de procesamiento en vivo (5.00.277)

Un trabajo que se ejecuta antes de completar la inactividad del último mensaje se reprograma para esa fecha y permanece pendiente. No se contabiliza como terminado sin analizar la conversación. La extensión toma el nombre visible del contacto y descarta los textos de ayuda del encabezado de WhatsApp. Se verifica mediante pruebas de ejecución anticipada y encabezados con tooltip.

## QR desde Configuración de la extensión (1.0.62)
Vincular WhatsApp consulta la sesión del usuario autenticado por el agente local. GET/POST `/api/support/extension/whatsapp/session` usan aislamiento de usuario/dominio y grant de escritura. Conexión idempotente: conserva credenciales y sesiones conectadas. Consulta cada 5 s sólo con sección abierta y visible; borra QR vencido o al cerrar. Requiere agente iniciado y backend actualizado. No altera tareas ni tickets.

Publicación verificada: AWS release `/opt/asisto/releases/v5.00.329-extension-qr-20261101` sobre v5.00.328, sólo archivos de soporte y paquetes. 58 pruebas API/DOM aprobadas en AWS; healthz local/público OK. Instalador 5.00.329 contiene extensión 1.0.62. Carpeta Z:\BD_VIGENTES\Bd_Asisto\Extenciones\Asisto - Tareas WhatsApp y HubSpot y ambos ZIP actualizados, identidad Chrome conservada y 12 archivos contrastados por SHA-256. Respaldo anterior preservado. Lectura de Cluster0 tras despliegue: ALSO, DEMJG y SANA conectados y tareas presentes. Activación por usuario guardando ediciones antes de recargar, sin desinstalar. Sincronización del código a GitHub pendiente: conector devuelve 403 de escritura; commits locales en codex/extension-whatsapp-qr.

## Usuarios adicionales de tickets MSM
Desde v5.00.330 GUJO y HEMO comparten las reglas de agrupación por objetivo, protección de tickets guardados e interpretación de cierre de ALSO/DEMJG/SANA. Sus cuentas, credenciales, sesiones, exclusiones y correo son independientes. Comparten integración HubSpot del grupo re-cifrada para cada dominio, modelo explícito y costos/margen configurados en MSM. El responsable HubSpot requiere referencia verificada, sin heredar el de otro operador. El QR lo genera el agente de la PC autorizada al vincular su usuario.

Para usuarios MSM con agrupación por objetivos, se incluyen como contexto hasta cinco resúmenes de tickets guardados del mismo chat dentro de siete días. Si el análisis vincula mensajes nuevos con un ticket guardado, el panel muestra un seguimiento sugerido. El operador puede asignar los mensajes a una tarea existente o crear expresamente una tarea independiente desde la selección de mensajes. La sugerencia impide publicar como ticket nuevo desde el borrador automático.
