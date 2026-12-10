# Panel de correo de Motor Advertising

Panel privado para leer y responder el correo de **comercial@motoradvertising.co** desde el celular o el computador, con **Resend Inboxes**.

- **Cómo se entra:** con tu sesión de Google en motoradvertising.co, sin otra contraseña. Icono de perfil → **Correo**, debajo de «Ver planes». Solo lo ve el superadmin. También sirve abrir directamente `https://motoradvertising.co/admin/correo/`.
- **Dónde vive:** todo en lo que ya usa el sitio, sin servicios nuevos.
  - La página del panel está en GitHub Pages: `admin/correo/` del repositorio.
  - El servidor son tres Edge Functions de Supabase:
    - `correo`: la API del panel.
    - `correo-webhook`: el aviso de correo nuevo.
    - `correo-programador`: envía los correos programados cuando llega su hora.
  - Los ajustes se guardan en la tabla `correo_ajustes` y los correos programados en `correo_programados`, las dos en Supabase.
- **Costo:** $0. Usa el plan actual de Supabase y el plan gratuito de Resend.

```
Navegador ──(token de la sesión de Google del sitio)──► función correo ──(clave de API)──► Resend
                                                              │
                                                              ├─► tabla correo_ajustes (firma, avisos)
                                                              └─► tabla correo_programados
pg_cron (cada minuto, solo si hay alguno vencido) ──(secreto compartido)──► función correo-programador ──► Resend
Resend ──(webhook firmado)──► función correo-webhook ──► aviso corto a Gmail
```

La clave de API de Resend **solo** existe en los secretos de Supabase (`RESEND_API_KEY`). No está en el repositorio ni en el JavaScript del navegador.

Código:

| Qué | Dónde |
|---|---|
| Página del panel | `admin/correo/` (`index.html`, `app.js`, `app.css`; DOMPurify y supabase-js copiados ahí) |
| Funciones | `supabase/functions/correo/index.ts`, `supabase/functions/correo-webhook/index.ts`, `supabase/functions/correo-programador/index.ts` |
| Lógica compartida | `supabase/functions/_shared/correo/` (los programados, en `programados.js`) |
| Tabla de ajustes | `supabase/setup-correo.sql` |
| Correos programados (tabla, permisos y tareas de pg_cron) | `supabase/setup-correo-programados.sql` |
| Lista de pruebas en producción | [PRUEBAS.md](PRUEBAS.md) |

---

## 1. Puesta en marcha (una vez)

### 1.1 Resend: recepción y bandeja

Esto ya quedó hecho el 3 de diciembre de 2026: recepción activa en `motoradvertising.co` (MX `receive-sae1.forge.rmta.net`, prioridad 10, en Hostinger) y la bandeja `comercial@motoradvertising.co` creada en Resend → **Inboxes**.

El plan gratuito permite **3 bandejas**. Las que crees después aparecen solas en el selector del panel.

### 1.2 Tabla de ajustes

Supabase → **SQL Editor** → **New query** → pega el contenido de `supabase/setup-correo.sql` → **Run**. Se puede ejecutar varias veces sin dañar nada.

Si actualizas una instalación anterior, publica primero las funciones (paso 1.4) y después ejecuta el SQL. La versión anterior de la función `correo` leía esta tabla con tu sesión, y el SQL nuevo le quita ese permiso.

### 1.3 Secretos de Supabase

Supabase → **Edge Functions** → **Secrets**:

| Secreto | Qué es |
|---|---|
| `RESEND_API_KEY` | Ya existe: es la clave que usa el formulario del sitio. En Resend → API Keys su permiso debe decir **Full access**. Si dice *Sending access*, el panel muestra «La clave de API de Resend no es válida o no tiene acceso completo». |
| `RESEND_WEBHOOK_SECRET` | El *Signing secret* del webhook de Resend (empieza por `whsec_`). Ver el paso 1.5. |

Los secretos se escriben **solo** ahí. Nunca en un chat, un correo ni un archivo del repositorio.

`SUPABASE_URL`, `SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY` los pone Supabase solo; no hay que crearlos.

**Opcionales** (si no existen, se usa el valor por defecto):

| Variable | Por defecto | Qué hace |
|---|---|---|
| `CORREO_ADMINS` | `motoradvertisingservice@gmail.com` | Correos que pueden entrar, separados por coma. Además deben ser superadmin en el sitio. |
| `CORREO_AVISO_PARA` | `motoradvertisingservice@gmail.com` | A dónde llega el aviso de correo nuevo. |
| `CORREO_AVISO_DE` | `Avisos Motor Advertising <avisos@motoradvertising.co>` | Remitente del aviso. |
| `CORREO_AVISO_RESERVA` | `10` | Si quedan menos de estos correos en el cupo del día, no se avisa, para que siempre puedas responder. |
| `CORREO_LIMITE_DIARIO` | `100` | Límite diario, solo si Resend no lo informa. |
| `CORREO_PANEL_URL` | `https://motoradvertising.co` | Dirección base del enlace del aviso. |

### 1.4 Publicar las funciones

En PowerShell, en la raíz del repositorio. Primero comprueba que la CLI ve el proyecto `seeaexvmdvmlbbezuosm`:

```powershell
npx supabase projects list
npx supabase functions deploy correo --remote=seeaexvmdvmlbbezuosm --use-api
npx supabase functions deploy correo-webhook --remote=seeaexvmdvmlbbezuosm --use-api
npx supabase functions deploy correo-programador --remote=seeaexvmdvmlbbezuosm --use-api
```

(La CLI 3.x usa `--remote=`; las versiones anteriores usaban `--project-ref`.)

`supabase/config.toml` ya fija `verify_jwt = true` para `correo`, y `verify_jwt = false` para `correo-webhook` y `correo-programador`. Al primero lo llama Resend y al segundo la base de datos, y ninguno de los dos tiene sesión: al webhook lo protege la firma y al programador, el secreto compartido (paso 1.6).

Publica las funciones **antes** de subir el sitio. Si no, el menú lleva a un panel que todavía no tiene servidor.

### 1.5 Webhook (aviso a Gmail cuando llega un correo)

1. Resend → **Webhooks** → abre el webhook del correo, o crea uno con **Add webhook**.
2. URL: `https://seeaexvmdvmlbbezuosm.supabase.co/functions/v1/correo-webhook`
3. Evento: **`inbox.email.received`**. Solo ese; los demás se ignoran.
4. Copia el **Signing secret** (`whsec_…`) a `RESEND_WEBHOOK_SECRET` en los secretos de Supabase (paso 1.3). Si solo cambiaste la URL de un webhook que ya existía, el secreto es el mismo.

El aviso incluye remitente, asunto y un enlace al hilo en el panel. **No** copia el contenido del correo. Se apaga y se enciende desde el panel: **Firma y ajustes → Avisos a Gmail**.

### 1.6 Correos programados

Cada minuto, pg_cron revisa la tabla `correo_programados`. Solo si algún correo ya llegó a su hora, llama a la función `correo-programador`, que lo envía por Resend. Esa llamada lleva un secreto compartido que debe estar en **dos lugares con el mismo valor**: los secretos de las funciones y Vault, de donde lo lee pg_cron.

1. **Genera el secreto** en PowerShell. Queda en el portapapeles, sin mostrarse en pantalla:

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) | Set-Clipboard
   ```

2. **Secreto de las funciones:** Supabase → **Edge Functions** → **Secrets** → nuevo secreto `CORREO_PROGRAMADOR_SECRETO` → pega el valor.
3. **Vault:** Supabase → **Integrations** → **Vault** → **Add new secret** → nombre `correo_programador_secreto` → pega el mismo valor. Después borra el portapapeles con `Set-Clipboard -Value ' '`.
4. **Publica** `correo-programador` y vuelve a publicar `correo` y `correo-webhook`, porque comparten código (paso 1.4).
5. **SQL:** SQL Editor → pega el contenido de `supabase/setup-correo-programados.sql` → **Run**. Instala pg_cron y pg_net, y crea la tabla, sus permisos y las dos tareas. Se puede ejecutar varias veces. Si actualizas desde una versión anterior, ejecuta también `supabase/setup-correo.sql` (paso 1.2).
6. **Comprueba:**
   - En Supabase → **Integrations** → **Cron** aparecen dos tareas:
     - `correo-programados`, cada minuto;
     - `correo-programados-limpieza`, cada día.
   - `curl.exe -i -X POST https://seeaexvmdvmlbbezuosm.supabase.co/functions/v1/correo-programador` responde **401** con `{"error":"No autorizado."}`. Si el 401 dice otra cosa (por ejemplo `Missing authorization header`), la función quedó con `verify_jwt` activado y la base de datos no la puede llamar: vuelve a publicarla desde la raíz del repositorio (paso 1.4).
   - **Prueba completa** (comprueba el secreto de Vault, la clave de servicio y la función, sin enviar nada). En el SQL Editor:

     ```sql
     select net.http_post(
       url := 'https://seeaexvmdvmlbbezuosm.supabase.co/functions/v1/correo-programador',
       headers := jsonb_build_object('Content-Type', 'application/json', 'x-programador-secreto',
         (select decrypted_secret from vault.decrypted_secrets where name = 'correo_programador_secreto')),
       body := '{}'::jsonb);
     ```

     Unos segundos después:

     ```sql
     select status_code, content::text from net._http_response order by created desc limit 1;
     ```

     Debe decir `200` y `{"ok":true,"enviados":0,…}`. Un `401` quiere decir que el secreto de Vault no coincide con el de las funciones.
   - La página **Cron** solo dice si la tarea corrió, no si la función respondió bien. Para ver las respuestas de las llamadas usa la segunda consulta.

Si algún día cambias el secreto, cámbialo en los dos lugares. Mientras no coincidan, los programados no salen: se quedan esperando en la carpeta, sin perderse.

---

## 2. Uso del panel

- **Bandejas:** el selector muestra todas las bandejas de la cuenta de Resend.
- **Carpetas:** Entrada, Enviados, Archivo, Spam y Papelera. Los no leídos se ven en negrita y con un punto azul.
- **Búsqueda:** busca en la carpeta abierta. Los correos de hace menos de un minuto pueden tardar en aparecer.
- **Leer:** los mensajes del hilo van en orden. Abrir un hilo lo marca como leído.
- **Responder y Responder a todos:** Resend fija los destinatarios (el remitente y, con «a todos», los demás) y deja la respuesta en el mismo hilo. Para sumar a alguien, usa CC o CCO.
- **Reenviar:** Para, CC y CCO son libres. El original y sus adjuntos van incluidos.
- **Redactar:** Para, CC, CCO y asunto. El correo nuevo queda en Enviados.
- **Programar el envío** (como «Programar envío» de Gmail):
  - En Redactar, Responder y Reenviar, el botón **Programar** ofrece horas sugeridas o una fecha y hora a mano. Las sugeridas son mañana a las 8:00 a. m., mañana a la 1:00 p. m. y el lunes a las 8:00 a. m. Todas las horas son de Colombia, sin importar la zona del dispositivo.
  - La hora va de 1 minuto a un año adelante. Puede haber hasta 50 programados abiertos a la vez.
  - El correo sale solo a su hora, con hasta un minuto de diferencia. Queda en Enviados y en su conversación, igual que si lo hubieras enviado en ese momento.
  - **Carpeta Programados:** el número dice cuántos esperan, y se pone rojo si alguno no se envió. Al abrir uno ves la vista previa y puedes **Editar** (texto y hora), **Enviar ahora** o **Cancelar envío**. Una respuesta programada aparece también como aviso al final de su conversación.
  - **Editar y luego «Enviar»** guarda los cambios y lo envía en ese momento. Si Resend falla, el correo queda guardado con el texto nuevo y se reintenta solo, o queda «No se envió». Nunca vuelve el texto anterior.
  - La firma y la cita se arman al programar. Si cambias la firma después, abre los programados y guárdalos de nuevo para que la tomen.
  - **Si Resend falla,** se reintenta después de 1, 5, 15 y 60 minutos, hasta 5 intentos. Cada reintento usa las mismas claves de idempotencia, así que no puede salir dos veces. Si el cupo diario está agotado, espera al reinicio de las 7:00 p. m. sin gastar intentos.
  - **Si se corta la conexión** al programar o enviar, vuelve a pulsar el mismo botón: el servidor reconoce el reintento y no lo duplica, aunque hayas cambiado el texto o la hora. Si se cortó mientras se **enviaba** y después eliges **Programar**, el panel te pide revisar Enviados primero, porque puede que ya haya salido.
  - **Si no sale,** queda marcado «No se envió» con el motivo, y llega un aviso a Gmail con un enlace para corregirlo, enviarlo o cancelarlo. Este aviso llega aunque los avisos de correo nuevo estén apagados, porque pide una acción. Gasta 1 envío del cupo. Si el mismo correo vuelve a fallar más tarde, llega otro aviso.
  - **Respuestas y reenvíos:** si pasan casi un día (23 horas) desde un intento que pudo haber salido (Resend no respondió o falló de su lado), no se reintentan solos, para no arriesgar un envío doble. Revisa la conversación y, si no salió, usa **Enviar ahora**. Las esperas por cupo agotado no cuentan para ese plazo, porque en ellas Resend no envía nada.
  - **Plan gratuito de Supabase:** si el proyecto se pausa por inactividad, los programados no salen hasta que se reactive. Al reactivarse, salen los que ya estaban vencidos.
- **Organizar:** Archivar, Spam, Papelera, No leído, y A Entrada / Restaurar / No es spam.
- **Adjuntos:** al tocarlos se abren en una pestaña nueva, desde un enlace temporal de Resend.
- **Firma y ajustes:**
  - **Firma:** nombre, cargo, web y WhatsApp. «Motor Advertising» va siempre. Cada correo trae la casilla «Incluir firma».
  - **Avisos a Gmail:** casilla para encenderlos o apagarlos.
- **Contador de uso:** la pastilla «Hoy X/100» arriba a la derecha. Tócala para ver enviados y recibidos por separado y la hora de reinicio. El cupo se reinicia a medianoche UTC, que son las **7:00 p. m. en Colombia**.
- **Cerrar sesión** cierra la sesión del sitio (es la misma). Si cierras sesión en otra pestaña del sitio, el panel deja de mostrar el correo.

Se aceptan **máximo 10 destinatarios por correo** y **50 programados abiertos**. Este panel no hace envíos masivos ni tiene listas de contactos: la política de Resend prohíbe correos no solicitados y contacto en frío. Úsalo para responder a quien te escribe y para conversaciones que ya existen.

---

## 3. Seguridad

- **Quién entra.** El panel manda el token de tu sesión del sitio en la cabecera `Authorization` a la función `correo`. Cada llamada pasa dos filtros:
  - La puerta de Supabase rechaza lo que no traiga un token válido (`verify_jwt = true`).
  - La función comprueba tres cosas, en cada llamada:
    1. que Supabase Auth acepte el token como vigente;
    2. que el correo de la cuenta esté en `CORREO_ADMINS`;
    3. que `is_superadmin()` responda `true` con ese token.

  Solo después de esos tres filtros la función lee o cambia los ajustes y los programados, con la clave de servicio.

  Una cuenta de cliente ve «Esta sección es solo para el administrador», sin ningún correo. Sin sesión, el panel pide iniciar sesión.
- **Tu cuenta de Google es la llave.** Quien entre a motoradvertisingservice@gmail.com entra también al correo. Mantén activa la verificación en 2 pasos de esa cuenta.
- **Sin CSRF posible.** No hay cookies. El token viaja en una cabecera que otra página no puede poner por ti. Además, la función solo responde a `https://motoradvertising.co` (y `www`): rechaza cualquier otro `Origin` y el CORS solo autoriza esas dos.
- **Ajustes y programados.** Las tablas `correo_ajustes` y `correo_programados` solo las usan las funciones, con la clave de servicio:
  - `correo`, después de los tres filtros de arriba;
  - `correo-webhook` y `correo-programador`, con su firma o su secreto.

  Las sesiones del sitio no tienen ningún permiso sobre ellas, ni siquiera con la API REST directa y la clave pública. Esto incluye a otros superadmin que no estén en `CORREO_ADMINS`. Así nadie puede leer los programados ni dejar un correo en la cola sin pasar por las validaciones de la función: destinatarios, asunto, hora y el máximo de 50. Las dos tablas tienen RLS activo y sin políticas, como segunda barrera.
- **Programados:**
  - La función `correo-programador` no tiene sesión, porque la llama la base de datos. Por eso exige la cabecera `x-programador-secreto` con el valor de `CORREO_PROGRAMADOR_SECRETO`, y rechaza las llamadas que traen `Origin`, es decir, las de un navegador.
  - Con ese secreto solo se puede pedir que salgan los correos que ya están vencidos. No permite leer, crear ni cambiar correos.
  - Solo la clave de servicio puede tomar los correos vencidos (`correo_tomar_programados`).
  - El secreto vive en Vault y en los secretos de las funciones. Nunca en el repositorio ni en el navegador.
- **Correos recibidos:**
  - El HTML pasa por DOMPurify (copiado en `admin/correo/`, sin CDN) y se muestra en un `iframe` con `sandbox`. Al iframe le falta `allow-scripts`, así que ningún script del correo se ejecuta.
  - El iframe tiene su propia política de seguridad (CSP), que bloquea las imágenes remotas (píxeles de rastreo) hasta que pulses **Cargar imágenes**.
  - Los enlaces abren en una pestaña nueva sin enviar el `Referer`.
- **La página del panel:**
  - Tiene CSP sin scripts en línea ni de terceros. supabase-js 2.120.0 y DOMPurify 3.5.1 están copiados en la carpeta.
  - Solo puede hablar con `seeaexvmdvmlbbezuosm.supabase.co`.
  - Lleva `noindex` y `no-referrer`.
  - GitHub Pages no deja poner cabeceras como `X-Frame-Options`. Por eso el panel se oculta y no pide nada si lo cargan dentro de un marco de otra página.
- **Adjuntos:** la función pide a Resend un enlace firmado y temporal y se lo da al panel. El archivo se descarga desde Resend.
- **Webhook:** verifica la firma de cada llamada con el SDK oficial (`resend.webhooks.verify`). Rechaza con 401 lo que no venga firmado, lo que tenga la firma alterada y lo que tenga más de 5 minutos. Si Resend reintenta un evento, la clave de idempotencia `aviso-<id del evento>` evita un aviso repetido.

**Cerrar todas las sesiones**, por ejemplo si perdiste el celular: en el sitio, entra y usa **Cerrar sesión**. Eso cierra la sesión en todos los dispositivos. Luego cambia la contraseña de la cuenta de Google si hace falta.

---

## 4. Lo que Resend no documenta (y cómo se resolvió)

Inboxes salió en octubre de 2026. Esta lista está verificada contra la documentación y el SDK oficial `resend` 6.41.0, la versión que importan las funciones.

| Tema | Situación | Qué hace el panel |
|---|---|---|
| Descargar adjuntos de un hilo | Inboxes solo da `{id, filename, size}`. No documenta cómo descargarlos. | Usa los endpoints documentados de adjuntos de correos recibidos (`emails.receiving.attachments.get`) y enviados (`emails.attachments.get`) con el id del mensaje. **Confírmalo con la primera prueba real.** Si falla, el panel lo dice y el archivo sigue disponible en el dashboard de Resend. |
| Contador de uso diario | El SDK trae `resend.usage.get()` (`GET /usage`), con usados, límite, enviados, recibidos y hora de reinicio. No aparece en las páginas de documentación que leímos. | Lo usa como fuente principal. Si falla, usa la cabecera documentada `x-resend-daily-quota` del último envío (solo cuenta envíos) y lo indica. |
| Responder a todos | La página de la API no lo menciona. El SDK sí tiene `replyAll`. | Se usa `replyAll: true`. |
| Firma | Inboxes no tiene firmas. | El panel la agrega al final del mensaje. |

---

## 5. Cambios al código

- **Al cambiar `admin/correo/app.js` o `app.css`:** sube el `?v=` en `admin/correo/index.html`.
- **Al cambiar algo en `supabase/functions/_shared/correo/`:** publica de nuevo las tres funciones (paso 1.4).
- **`RESEND_BASE_URL`** solo existe para pruebas locales contra un simulador de Resend. No lo definas en Supabase.
- **Claves de Supabase:** las funciones usan primero las claves nuevas (`SUPABASE_PUBLISHABLE_KEYS` y `SUPABASE_SECRET_KEYS`) y, si no están, las antiguas (`SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY`). Supabase pone todas solo. El orden importa: al desactivar las antiguas en **Settings → API Keys**, sus variables pueden seguir definidas con un valor que ya no sirve. Las otras funciones del sitio (por ejemplo `crear-usuario`) todavía usan solo las antiguas: revísalas antes de desactivarlas.
- **Si cambia el proyecto de Supabase o el dominio:**
  - Actualiza `SUPABASE_URL` y `SUPABASE_KEY` en `admin/correo/app.js`.
  - Actualiza `connect-src` en la CSP de `admin/correo/index.html`.
  - Actualiza `ORIGENES` en `supabase/functions/_shared/correo/config.js`.
  - Cambia la URL de la tarea `correo-programados` en `supabase/setup-correo-programados.sql` (`https://<proyecto>.supabase.co/functions/v1/correo-programador`) y ejecútalo en el proyecto nuevo, con su propio secreto en Vault (paso 1.6). Si no, la tarea llama a la función del proyecto anterior y los programados del nuevo nunca salen.
