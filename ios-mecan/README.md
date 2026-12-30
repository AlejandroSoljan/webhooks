# Mecan iOS

Proyecto de Mecan para iPhone con Firebase Messaging y el identificador `ar.com.asisto.mecan`.

La compilación de simulador se ejecuta en GitHub Actions al actualizar la rama `codex/mecan-ios-build`.

## TestFlight

El workflow Mecan TestFlight se ejecuta manualmente cuando está disponible en la rama por defecto, o al subir una etiqueta `mecan-testflight-*` sobre el commit a distribuir. Requiere el certificado Apple Distribution con su clave privada y un perfil App Store Connect de Mecan con APNs de producción. Configurar el P12 y el perfil como secretos `MECAN_IOS_CERTIFICATE_BASE64` y `MECAN_IOS_PROFILE_BASE64`, y la contraseña como `MECAN_IOS_CERTIFICATE_PASSWORD`.

La carga requiere una clave de App Store Connect con permisos de carga. Configurar `MECAN_ASC_KEY_BASE64`, `MECAN_ASC_KEY_ID` y `MECAN_ASC_ISSUER_ID`. Usar una clave de App Store Connect distinta de la clave APNs configurada en Firebase.

El workflow verifica el entitlement de producción en el archivo firmado antes de cargarlo. Confirmar el procesamiento en TestFlight desde App Store Connect, app 6837477271.

Si un trabajo se interrumpe antes de la carga, comprobar primero que App Store Connect no recibió ese número. La etiqueta `mecan-testflight-1.0.0-r<N>-retry<K>` conserva el número de compilación N al repetir la firma. El llavero temporal permanece desbloqueado durante la compilación y se elimina al concluir el trabajo.

Pendientes de la beta: vincular los tokens FCM al turnero, implementar la apertura desde avisos y verificar cámara, cuenta y notificaciones en un iPhone.

## QR de turnos en iPhone

La cámara de iOS puede abrir la beta instalada desde un QR de turno o de presencia de MCN en `asistobot.com.ar` o `asisto.com.ar`. El servidor publica `deploy/turnero/apple-app-site-association` en `/.well-known/apple-app-site-association` (JSON, HTTPS directo). Nginx sirve el archivo desde `/var/www/asisto-mecan/apple-app-site-association`. La distribución a los iPhone depende también de la copia del CDN de Apple.

La app abre el turno en su origen habitual `asisto.com.ar` y conserva la instalación del cliente. Para un ticket lleva el identificador en la consulta y el código en el fragmento hasta que la web vincula el mismo ticket con el endpoint de claim. Para el QR de presencia abre los sectores. Una vinculación previa hecha en Safari pertenece a la instalación web. Para verificar en un dispositivo con la beta actualizada, escanear desde Cámara un ticket nuevo, comprobar número y sector en «Mis turnos» y volver a abrir la app para comprobar la persistencia.
