# Transcripción local 5.00.360 / extensión 1.0.73

89 pruebas focalizadas aprobadas: servicio, aislamiento, API bloqueada, controles locales, extensión y agente. Prueba real del instalador con assets fijados y SHA-256, seguida de transcripción offline en Windows x64: «La impresora no funcionaba. Listo, ya está solucionado. Configuré el sistema y ahora imprime correctamente.» Audio sintético SAPI Helena, sin datos de clientes ni API. No equivale a prueba física en todas las PCs.

Python embebido 3.12.10 x64, paquetes fijados en desktop/support/transcription-runtime-lock.txt. PyAV 16.0.1: la versión 19 fue descartada por incompatibilidad con faster-whisper. ZIP runtime final -2, hash registrado en transcription-assets.json. Modelo oficial Systran Small, revisión y SHA fijados; tamaño y SHA LFS verificados. Python, paquetes y licencias incluidos en runtime.

Publicación parcial sobre release 260e3afc08e6-auto-pKZwrZRu, conservando módulos ajenos. Script con verificación, healthz y rollback. Assets grandes se distribuyen como descargas públicas, no en Git. El ZIP de agente incluye Extension/. No activa modo ni descarga modelos para usuarios automáticamente. Es necesario actualizar agente y extensión; el modelo se descarga desde Configuración. Análisis de tareas sigue usando IA facturable.

Verificacion publica detecto bloqueo por login en auth_ui; corregido con whitelist exacta de POST transcription/settings, next, complete, manteniendo credenciales y lease del dispositivo. Regresion HTTP con protector completo: 10 casos aprobados. Release final v5.00.360-local-spanish-auth-20261130.
