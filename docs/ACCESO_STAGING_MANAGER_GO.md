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

El repositorio es `AlejandroSoljan/webhooks`. En esta estación GitHub utiliza Windows Credential Manager; los comandos `git`/`gh` recuperan el acceso sin mostrar el token. No solicitar ni pegar tokens en chats, scripts o archivos del proyecto.

El helper local `C:\Users\Usuario\.ssh\nuvile-ssm\Read-EasvAws.ps1` pertenece a un usuario IAM de otra cuenta y no controla este Lightsail. No usarlo para publicar Asisto ni imprimir su salida. Para este servidor se utiliza SSH por Tailscale con la clave registrada indicada arriba. Si una PC distinta necesita acceso, se autoriza su propia clave pública y su propio acceso Tailscale; no se le transfiere la clave privada existente.

## Estado operativo

El agente Baileys se ejecuta en cada PC autorizada. La sesión WhatsApp y los datos del perfil quedan en esa PC; el servidor central recibe mensajes y tareas. Ante una falla, revisar primero healthz, release activo, estado del servicio, latido y cola del usuario. No pedir al usuario que reinstale, vuelva a escanear QR o comparta chats si los indicadores del servidor permiten identificar el problema.