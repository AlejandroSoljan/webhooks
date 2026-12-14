# Accesos y publicación de Asisto

Actualizado el 14/12/2026. Guía operativa para el servidor de Asisto y staging. No contiene claves privadas, contraseñas, tokens ni credenciales de aplicación.

## Producción — Lightsail Linux

El servidor de producción está en la red Tailscale `100.76.215.98`; el nombre Linux informado es `ip-172-26-0-152`. El acceso autorizado para esta estación de trabajo es el usuario `ubuntu`, con sudo completo sin contraseña. No usar `manager-go-dev` para operaciones productivas: esa cuenta está limitada a staging y no tiene permisos para reparar el baseline de producción.

Clave SSH registrada en esta estación: `C:\Users\Usuario\.ssh\nuvile-ssm\deploy-key`. El archivo privado no se copia al proyecto, a otra PC ni a Git. Comando:

```powershell
ssh -i C:\Users\Usuario\.ssh\nuvile-ssm\deploy-key ubuntu@100.76.215.98
```

Alias opcional en `C:\Users\Usuario\.ssh\config`:

```sshconfig
Host asisto-produccion
    HostName 100.76.215.98
    User ubuntu
    IdentityFile C:/Users/Usuario/.ssh/nuvile-ssm/deploy-key
    IdentitiesOnly yes
```

Comprobaciones de solo lectura en el host:

```bash
hostname
sudo -n -l
readlink -f /opt/asisto/current
systemctl is-active asisto-production
curl -fsS http://127.0.0.1:3000/healthz
```

Desde PowerShell en esta estación se puede comprobar el acceso sin abrir una consola interactiva:

```powershell
ssh -o BatchMode=yes -o ConnectTimeout=8 -i C:\Users\Usuario\.ssh\nuvile-ssm\deploy-key ubuntu@100.76.215.98 "hostname; sudo -n -l; readlink -f /opt/asisto/current; systemctl is-active asisto-production; curl -fsS http://127.0.0.1:3000/healthz"
```

Para una publicación, integrar el cambio en `main`, verificar CI de Node 24 y ejecutar `sudo /usr/local/sbin/asisto-auto-deploy`. El publicador valida el release activo, ejecuta `npm ci` y la suite, cambia el enlace de release y comprueba `/healthz`; si falla la comprobación, vuelve al release anterior. Después comparar el release activo y `/var/lib/asisto-review/production.sha256`.

Si aparece `Active release changed or has no verified baseline`, **no editar ni saltar el control**. Primero revisar en Git las diferencias locales del release y guardarlas en `main`. Luego, desde el release Git ya integrado, instalar el reconciliador y registrar el baseline revisado:

```bash
sudo install -o root -g root -m 0755 deploy/lightsail/reconcile-active-baseline.sh /usr/local/sbin/asisto-reconcile-active-baseline
sudo /usr/local/sbin/asisto-reconcile-active-baseline --release NOMBRE_ACTIVO --reviewed-main-sha SHA_DE_MAIN --confirm-active-release NOMBRE_ACTIVO
sudo /usr/local/sbin/asisto-auto-deploy
```

`NOMBRE_ACTIVO` debe ser el nombre exacto que devuelve `readlink -f /opt/asisto/current` después de `/opt/asisto/releases/`. El SHA debe coincidir con `origin/main`. El comando verifica que producción esté saludable, que el release no haya cambiado, que no haya otro despliegue y que no exista un baseline distinto. Sólo escribe el fingerprint del release en `/var/lib/asisto-release-checks`; no reinicia el servicio ni toca datos. Si el control rechaza el registro, detenerse e inspeccionar el release.

### Runtime de transcripción local

`AsistoTranscriptionRuntime-win-x64-2.zip` (100 MB) no se versiona en Git. El desplegador valida su SHA contra `desktop/support/transcription-assets.json`, guarda una copia persistente en `/var/lib/asisto/static-assets/` y la incorpora a cada nuevo release. Si falta o no coincide el SHA, aborta antes de reemplazar producción. El modelo de voz se descarga aparte en cada PC cuando el usuario activa esa opción.

## Staging — uso de `manager-go-dev`

Staging comparte el host `100.76.215.98`, con usuario `manager-go-dev`, clave SSH de desarrollador independiente y servicio aislado en puerto 3101. Su permiso sudo se limita a `/usr/local/sbin/asisto-staging-activate`; no permite acceder a secretos ni modificar producción.

En el SSH config de una PC que tenga su propia clave pública autorizada:

```sshconfig
Host asisto-staging
    HostName 100.76.215.98
    User manager-go-dev
    IdentityFile ~/.ssh/asisto_staging
    IdentitiesOnly yes
    LocalForward 13101 127.0.0.1:3101
```

Con `ssh asisto-staging` conectado, el panel de staging está en `http://127.0.0.1:13101`. Se publica un commit integrado en Git; no copiar archivos productivos o credenciales a staging. Comprobar el release antes y después de activarlo porque el ambiente es compartido.

## GitHub y credenciales cloud

El repositorio es `AlejandroSoljan/webhooks`. En esta estación GitHub utiliza Windows Credential Manager; los comandos `git`/`gh` recuperan el acceso sin mostrar el token. No solicitar ni pegar tokens en chats, scripts o archivos del proyecto. Si Git no elige la credencial guardada del titular en Windows, fijar el usuario para este repositorio con `git config --local credential.https://github.com.username AlejandroSoljan`.

El helper local `C:\Users\Usuario\.ssh\nuvile-ssm\Read-EasvAws.ps1` pertenece a un usuario IAM de otra cuenta y no controla este Lightsail. No usarlo para publicar Asisto ni imprimir su salida. Para este servidor se utiliza SSH por Tailscale con la clave registrada indicada arriba. Si una PC distinta necesita acceso, se autoriza su propia clave pública y su propio acceso Tailscale; no se le transfiere la clave privada existente.

## Acceso de cada usuario a WhatsApp y al QR

El agente Baileys corre en la PC Windows del usuario, dentro de su sesión de Windows. No es un servicio de Lightsail ni forma parte del proceso de la extensión de Chrome. La extensión agrega la interfaz de WhatsApp Web; el agente local mantiene la conexión de WhatsApp y entrega mensajes/tareas al servidor. Para cada usuario/número deben coincidir el usuario de Asisto, su dominio y el WhatsApp que se vincula.

La instalación crea una tarea programada `AsistoSupport-<GUID>` para el usuario de Windows que ejecutó `Instalar.cmd`. Arranca al iniciar sesión, con permisos limitados. Mantener la PC encendida, conectada a Internet y con ese usuario de Windows conectado. La sesión y las credenciales de WhatsApp quedan en el perfil local protegido; no copiar el perfil ni la autenticación a otra PC, y no borrar `profiles` para intentar reparar el servicio.

### Instalación o vinculación inicial

1. Descargar el instalador vigente desde **Sesiones WhatsApp Web → Instalar o cambiar mi PC** e iniciarlo con el mismo usuario de Windows que usará el agente.
2. El instalador conserva un perfil existente. Si es una PC nueva, muestra un código y abre una página de autorización. Iniciar sesión ahí con el usuario de Asisto y dominio correspondientes y autorizar esa PC. Una nueva autorización reemplaza la PC anterior de ese usuario.
3. En esa página, después de autorizar el agente, abrir **Sesiones WhatsApp Web**, elegir el usuario y pulsar **Vincular / reconectar**. El QR aparece en Asisto; se escanea desde WhatsApp → **Dispositivos vinculados**. No hace falta desinstalar Chrome ni regenerar el perfil para actualizar el agente.
4. Cargar o recargar en Chrome la carpeta permanente `%LOCALAPPDATA%\AsistoSupport\Extension` indicada por el instalador. La extensión debe mostrar su versión actualizada; luego recargar WhatsApp Web.

### Diagnóstico sin borrar la sesión

Ejecutar estas comprobaciones en PowerShell, en la PC afectada y con el usuario de Windows del agente:

```powershell
Get-ScheduledTask | Where-Object TaskName -like 'AsistoSupport-*' | Select-Object TaskName, State
Get-ChildItem "$env:LOCALAPPDATA\AsistoSupport\profiles" -Directory
```

Cada GUID bajo `profiles` es un perfil. El estado está en `profiles\<GUID>\status.json` y el error reciente del agente en `profiles\<GUID>\logs\agent-error.log`; no en la raíz `%LOCALAPPDATA%\AsistoSupport`. Revisar el resultado de la tarea con `Get-ScheduledTaskInfo -TaskName 'AsistoSupport-<GUID>'` y consultar el estado del usuario en **Sesiones WhatsApp Web**. No adjuntar `account.json`, el contenido de `profiles`, cookies, tokens ni archivos de autenticación: pueden permitir acceso a WhatsApp. Si se necesita compartir diagnóstico, enviar únicamente el código de error y las últimas líneas de `agent-error.log`, después de revisar que no incluyan datos personales.

Interpretación rápida:

- **No aparece la tarea programada:** la instalación no registró el inicio automático para ese usuario de Windows; ejecutar `Instalar.cmd` o `Actualizar.cmd` en la cuenta correcta y leer el error final.
- **Tarea detenida o resultado distinto de cero:** comprobar que se inició sesión con el mismo usuario de Windows, revisar `status.json` y `agent-error.log`; no crear otra tarea manual con rutas antiguas.
- **`awaiting_approval`:** falta autorizar el código de esa PC en la página de Asisto con la cuenta/dominio que le corresponde. El enlace contiene un código de vinculación; no publicarlo ni adjuntarlo.
- **Agente activo, pero WhatsApp sin QR o reconectando:** revisar la sesión del mismo usuario en Asisto y que su `connectedNumber` corresponda al número esperado. El QR lo solicita la página de Asisto al agente; reiniciar el instalador no lo crea si la sesión de servidor está asociada a otro usuario/número.
- **`logged_out`, número cambiado o autenticación de WhatsApp revocada:** recién entonces hacer una nueva vinculación QR desde Asisto. No borrar el perfil local como primer paso.
- **Panel de Asisto muestra el agente en otra PC:** la autorización nueva reemplazó la anterior. No se pueden usar ambos agentes simultáneamente con el mismo usuario de Asisto.

La reparación del acceso al servidor central y la vinculación de WhatsApp son dos operaciones distintas. Si SSH funciona y `/healthz` da `{"ok":true}`, no pedir una nueva autorización Tailscale para resolver un QR de WhatsApp. Si el agente de una PC no reporta latido, revisar la tarea local y sus logs; no confundir ese fallo con caída del backend.

### Errores de acceso al servidor

- **SSH vence el tiempo de espera:** confirmar que Tailscale esté conectado en esta estación y que el nodo `100.76.215.98` esté disponible. No borrar claves ni reinstalar el agente WhatsApp.
- **`Permission denied (publickey)`:** verificar el usuario `ubuntu`, la ruta de clave indicada en esta guía y que se esté trabajando desde la estación autorizada. No pegar ni transferir la clave privada.
- **`sudo: a password is required`:** revisar que se haya conectado como `ubuntu`; `manager-go-dev` es staging y tiene permisos restringidos.
- **GitHub pide iniciar sesión:** esta estación usa Windows Credential Manager. No pegar un PAT en la consola, el chat ni un archivo del repositorio.
- **Una estación nueva necesita publicar:** primero conectarla a la tailnet autorizada y registrar una clave SSH pública propia. La clave privada existente es local de esta estación y no se copia a otras PCs.
- **La cuenta pide volver a autorizar Tailscale:** el titular de la cuenta debe completar la validación de Tailscale. Eso no es autorización de WhatsApp ni del usuario de Asisto, y no se resuelve con el QR de WhatsApp.

## Estado operativo

El agente Baileys se ejecuta en cada PC autorizada. La sesión WhatsApp y los datos del perfil quedan en esa PC; el servidor central recibe mensajes y tareas. Ante una falla, revisar primero healthz, release activo, estado del servicio, latido y cola del usuario. No pedir al usuario que reinstale, vuelva a escanear QR o comparta chats si los indicadores del servidor permiten identificar el problema.
