# Mecan iOS

## Instalación desde un turno en Safari (1.0.1)

Safari vincula el QR como siempre. El botón de instalación solicita al backend un pase temporal para ese turno y abre la experiencia de Apple `ar.com.asisto.mecan.Clip`. El App Clip comprueba el turno con el servidor, muestra sector y número, guarda en el llavero del iPhone la referencia del turno y recién entonces presenta la descarga oficial de Mecan. La app completa recupera el turno en «Mis turnos» aunque se abra desde el ícono. La importación conserva los otros turnos y se puede reintentar si falla la red. Un turno finalizado se descarta. El flujo usa las operaciones existentes de vinculación del turnero.

Registrar el identificador de tipo App Clip como hijo de `ar.com.asisto.mecan`, generar perfiles App Store para ambos destinos y guardar los perfiles en GitHub Actions como `MECAN_IOS_CLIP_PROFILE_BASE64` y `MECAN_IOS_PARENT_CLIP_PROFILE_BASE64`. La firma verifica que los binarios contengan los identificadores recíprocos. En App Store Connect configurar la experiencia predeterminada con acción «Abrir» y encabezado de 1800 × 1200. El enlace usa el dominio de Apple, por lo que no requiere cambiar los QR impresos.

La opción web se habilita con `MECAN_IOS_APP_CLIP_ENABLED=1` en ambos servicios del turnero una vez que la versión con el Clip y su experiencia estén disponibles en Argentina. Para la aceptación física, empezar sin app, escanear un turno, anotar el número, instalar desde la invitación y abrir desde el App Store o el ícono. Comprobar que aparecen el número y el sector originales y que una segunda apertura conserva un solo turno.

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
