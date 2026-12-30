# Mecan iOS

Proyecto de Mecan para iPhone con Firebase Messaging y el identificador `ar.com.asisto.mecan`.

La compilación de simulador se ejecuta en GitHub Actions al actualizar la rama `codex/mecan-ios-avisos`.

## TestFlight

El workflow Mecan TestFlight se ejecuta manualmente cuando está disponible en la rama por defecto, o al subir una etiqueta `mecan-testflight-*` sobre el commit a distribuir. Requiere el certificado Apple Distribution con su clave privada y un perfil App Store Connect de Mecan con APNs de producción. Configurar el P12 y el perfil como secretos `MECAN_IOS_CERTIFICATE_BASE64` y `MECAN_IOS_PROFILE_BASE64`, y la contraseña como `MECAN_IOS_CERTIFICATE_PASSWORD`.

La carga requiere una clave de App Store Connect con permisos de carga. Configurar `MECAN_ASC_KEY_BASE64`, `MECAN_ASC_KEY_ID` y `MECAN_ASC_ISSUER_ID`. Usar una clave de App Store Connect distinta de la clave APNs configurada en Firebase.

El workflow verifica el entitlement de producción en el archivo firmado antes de cargarlo. Confirmar el procesamiento en TestFlight desde App Store Connect, app 6837477271.

Si un trabajo se interrumpe antes de la carga, comprobar primero que App Store Connect no recibió ese número. La etiqueta `mecan-testflight-1.0.0-r<N>-retry<K>` conserva el número de compilación N al repetir la firma. El llavero temporal permanece desbloqueado durante la compilación y se elimina al concluir el trabajo.

## Avisos para iPhone 1.0.2 · 30/12/2026

El proyecto parte de la compilación 10 publicada (2e02b33). El trabajo experimental del App Clip para descarga desde Safari permanece en la rama codex/mecan-iphone-install-turno (9d358e1). Ese flujo exige perfiles adicionales y no forma parte de esta entrega.

Con permiso de notificaciones, la app vuelve a registrar APNs al activarse, espera la asociación con Firebase Messaging y actualiza el registro al rotar el token. El primer inicio conserva el identificador de la instalación web de asisto.com.ar. Los siguientes comparten el identificador persistido entre turnos, precios y cuenta de MCN. La app no usa números telefónicos, identificadores de publicidad ni nombres personales del teléfono. Si el usuario denegó los avisos, «Configurar avisos» abre Ajustes y se solicita la eliminación del token antes registrado. Un registro anterior podría seguir visible hasta que el proveedor confirme su invalidez.

- Alta o renovación mediante POST /api/customer-app/MCN/devices en asistobot.com.ar (installId, pushToken, deviceName iPhone y User-Agent MecanIOS con iPhone). El servidor asigna plataforma iOS. Se reintenta ante fallos transitorios. Un teléfono habilitado figura en Dispositivos sin exigir cuenta.
- El puente se crea únicamente en el marco principal, por HTTPS, para inicio de MCN, código de producto y cuenta en los dos orígenes de Asisto. Tras confirmar el alta se notifica a la vista. Al entrar en Mi cuenta con sesión válida, el cliente existente usa POST /api/mecan-account/link-device. La acción individual de Usuarios valida la sesión y la pertenencia. Al salir de la cuenta se pierde la elegibilidad para ese envío. La visión del panel no confirma la entrega física.
- Al tocar una notificación sólo se admiten destinos de Mecan. Se conservan la vista y el comprobante asisto_notice válido para la medición de apertura. La bandeja del sistema presenta el aviso también en primer plano. No se imprimen los identificadores privados en logs.
- El servidor conserva los contratos, permisos y colecciones existentes. No hay migración, claves nuevas ni cambios de Android. Verificar los endpoints y la salud del backend en AWS y el turnero local de Mecan. El binario se distribuye por Apple.
- Desde la raíz, ejecutar npm ci y node --test ios-mecan/Tests/push.test.cjs tests/app_center_users.test.js. Usan instancias efímeras independientes, una pasarela simulada y datos sintéticos. En macOS las pruebas Swift de enrutamiento y aislamiento se ejecutan antes de firmar.
- Para aceptar en iPhone, abrir la actualización, habilitar avisos, comprobar una sola instalación iOS en Dispositivos y entrar en Mi cuenta. Con un destinatario autorizado comprobar el aviso en primer y segundo plano, abrir Mis turnos, revisar la apertura, volver a abrir Mecan y cerrar sesión. La prueba simulada no sustituye la entrega por APNs. Validar este recorrido después de instalar la versión.

## QR de turnos en iPhone

La cámara de iOS puede abrir la beta instalada desde un QR de turno o de presencia de MCN en `asistobot.com.ar` o `asisto.com.ar`. El servidor publica `deploy/turnero/apple-app-site-association` en `/.well-known/apple-app-site-association` (JSON, HTTPS directo). Nginx sirve el archivo desde `/var/www/asisto-mecan/apple-app-site-association`. La distribución a los iPhone depende también de la copia del CDN de Apple.

La app abre el turno en su origen habitual `asisto.com.ar` y conserva la instalación del cliente. Para un ticket lleva el identificador en la consulta y el código en el fragmento hasta que la web vincula el mismo ticket con el endpoint de claim. Para el QR de presencia abre los sectores. Una vinculación previa hecha en Safari pertenece a la instalación web. Para verificar en un dispositivo con la beta actualizada, escanear desde Cámara un ticket nuevo, comprobar número y sector en «Mis turnos» y volver a abrir la app para comprobar la persistencia.
