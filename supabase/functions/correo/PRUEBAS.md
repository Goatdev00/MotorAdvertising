# Pruebas del panel de correo

Lista para comprobar en producción que todo funciona. Marca cada punto.

Cada correo enviado o recibido gasta 1 del cupo de 100 diarios, y cada destinatario cuenta aparte. Esta lista completa gasta unos 25. Hazla en un día tranquilo, o apaga los avisos (Firma y ajustes → Avisos a Gmail) mientras pruebas.

En los comandos, `<fn>` es `https://seeaexvmdvmlbbezuosm.supabase.co/functions/v1`.

## A. DNS, Resend y Supabase

- [ ] `Resolve-DnsName motoradvertising.co -Type MX -Server 1.1.1.1` muestra `receive-sae1.forge.rmta.net`, prioridad 10.
- [ ] En Resend → Domains, la recepción de motoradvertising.co aparece como verificada.
- [ ] En Resend → Inboxes existe `comercial@motoradvertising.co`.
- [ ] En Supabase → Table Editor existe la tabla `correo_ajustes` (se crea con `supabase/setup-correo.sql`).
- [ ] En Supabase → Edge Functions aparecen `correo`, `correo-webhook` y `correo-programador`.
- [ ] En Supabase → Edge Functions → Secrets existen `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` y `CORREO_PROGRAMADOR_SECRETO`.
- [ ] En Supabase → Table Editor existe la tabla `correo_programados`, y en Integrations → Vault, el secreto `correo_programador_secreto`.
- [ ] En Supabase → Integrations → Cron están `correo-programados` (cada minuto) y `correo-programados-limpieza` (cada día).
- [ ] La **prueba completa** del README (sección 1.6, paso 6) da `200` y `"ok":true` en `net._http_response`.
- [ ] En Resend → Webhooks, la URL es `https://seeaexvmdvmlbbezuosm.supabase.co/functions/v1/correo-webhook` con el evento `inbox.email.received`.

## B. Entrar con la cuenta de Google y bloquear a los demás

- [ ] Con tu sesión de Google de Motor en el sitio: icono de perfil → aparece **Correo** debajo de «Ver planes». Al tocarlo se abre el panel sin pedir contraseña.
- [ ] `https://motoradvertising.co/admin/correo/` también abre el panel directo.
- [ ] El logo de arriba a la izquierda y «Volver a Gestión» (en el menú del panel) llevan a Gestión.
- [ ] El ícono de la pestaña es el mismo del resto del sitio.
- [ ] Con una cuenta de cliente (otra cuenta de Google): el menú **no** muestra «Correo», y `https://motoradvertising.co/admin/correo/` dice «Esta sección es solo para el administrador», sin ningún correo.
- [ ] En Supabase → Table Editor → `correo_programados` → **RLS policies**: RLS activo y sin políticas. Lo mismo en `correo_ajustes`. (Solo las funciones las usan, con la clave de servicio.)
- [ ] En una ventana de incógnito, `https://motoradvertising.co/admin/correo/` dice «Inicia sesión» y no muestra ningún correo.
- [ ] `curl.exe -i <fn>/correo/bandejas` responde **401** (sin sesión).
- [ ] `curl.exe -i <fn>/correo-webhook` responde **405** (solo acepta POST firmados de Resend).
- [ ] `curl.exe -i -X POST <fn>/correo-programador` responde **401** con `{"error":"No autorizado."}` (sin el secreto compartido).
- [ ] El enlace de un aviso, abierto en el celular con la sesión del sitio iniciada, abre ese hilo directamente.
- [ ] Con el panel abierto en una pestaña, «Cerrar sesión» en otra pestaña del sitio: el panel deja de mostrar el correo y pide iniciar sesión.
- [ ] «Cerrar sesión» en el panel lleva al inicio del sitio. Al volver a `/admin/correo/` pide iniciar sesión.

## C. Recibir

- [ ] Desde **Gmail**, envía a comercial@motoradvertising.co un correo con asunto «Prueba 1» y un PDF adjunto.
  - [ ] Aparece en Entrada en segundos (botón ↻), en negrita y con el punto azul.
  - [ ] Llega el aviso a motoradvertisingservice@gmail.com con remitente, asunto y botón «Abrir en el panel», **sin** el texto del correo.
  - [ ] El botón del aviso abre ese hilo en el panel.
  - [ ] Al abrirlo, deja de estar en negrita.
  - [ ] **El adjunto se descarga** (se abre en una pestaña nueva). Esta es la parte que Resend no documenta: si falla, avísame con el mensaje que sale.
- [ ] Desde **Outlook/Hotmail**, envía «Prueba 2». Llega igual.
- [ ] Un correo con imágenes (un boletín o una firma con logo) muestra «Imágenes remotas bloqueadas». Al pulsar «Cargar imágenes» aparecen.
- [ ] En Resend → Webhooks → tu webhook, los eventos aparecen con estado 200.

## D. Responder (y que no caiga en spam)

- [ ] Responde «Prueba 1» desde el panel.
  - [ ] En Gmail llega **en la misma conversación**, en Recibidos y no en Spam, con la firma y la cita del mensaje original.
  - [ ] En Gmail → ⋮ → «Mostrar original» se ve `SPF: PASS`, `DKIM: PASS` con dominio motoradvertising.co y `DMARC: PASS`.
  - [ ] Si respondes otra vez desde Gmail, el mensaje aparece en el mismo hilo del panel.
- [ ] Responde «Prueba 2». En Outlook llega a la Bandeja de entrada (no a Correo no deseado) y en la misma conversación.
- [ ] «A todos» en un correo que tenía CC: llega al remitente y a los de CC.
- [ ] «Reenviar» a otra de tus cuentas: llega con el original y el adjunto.
- [ ] «Redactar» un correo nuevo a otra de tus cuentas: llega, y en el panel aparece en **Enviados**.
- [ ] Puntaje de entregabilidad: en <https://www.mail-tester.com> copia la dirección que te dan, envíale un correo normal desde «Redactar» y revisa el puntaje. Debe ser **9/10 o más**.

## E. Organizar

- [ ] Archivar → sale de Entrada y aparece en Archivo. «A Entrada» lo devuelve.
- [ ] Spam → aparece en Spam. «No es spam» lo devuelve.
- [ ] Papelera → aparece en Papelera. «Restaurar» lo devuelve.
- [ ] «No leído» → vuelve a la lista en negrita.
- [ ] La búsqueda encuentra «Prueba 1» (puede tardar un minuto después de llegar).

## F. Firma, contador y avisos

- [ ] Firma y ajustes: guarda nombre, cargo y WhatsApp. La vista previa y el siguiente correo los muestran.
- [ ] La pastilla «Hoy X/100» coincide con <https://resend.com/settings/usage>, y al tocarla muestra enviados, recibidos y la hora de reinicio (7:00 p. m.).
- [ ] Apaga **Avisos a Gmail** y envíate un correo a comercial@: llega al panel pero **no** llega aviso a Gmail. Vuelve a encenderlos.

## G. Correos programados

Cada correo programado gasta 1 del cupo cuando sale, no al programarlo. Usa otra de tus cuentas como destinatario.

- [ ] Redactar → **Programar** → «Otra fecha y hora», dentro de 3 minutos → **Programar**.
  - [ ] Sale el aviso «Programado. Se enviará hoy a las…».
  - [ ] La carpeta **Programados** muestra el número 1 y el correo en la lista.
- [ ] A la hora elegida (hasta un minuto después) llega a tu otra cuenta. En el panel desaparece de Programados y aparece en **Enviados**.
- [ ] Responde «Prueba 1» con **Programar** para dentro de 3 minutos.
  - [ ] En la conversación aparece «Respuesta programada para…» con el botón **Ver**.
  - [ ] Llega en la misma conversación de Gmail.
- [ ] Programa otro para mañana. Ábrelo en Programados → **Editar**: cambia el texto y la hora a dentro de 3 minutos → **Guardar**. Llega el texto nuevo a la hora nueva.
- [ ] Programa otro, ábrelo → **Editar**, cambia el texto y pulsa **Enviar** (no Guardar): llega en segundos con el texto nuevo, y en Programados ya no aparece.
- [ ] Programa otro y usa **Cancelar envío**: no llega nunca.
- [ ] Programa otro y usa **Enviar ahora**: llega en segundos.
- [ ] En Supabase → Integrations → Cron → `correo-programados`, las ejecuciones aparecen como exitosas.

## H. Celular

- [ ] En el celular: entra, lee, responde y archiva sin hacer zoom y sin que nada se salga de la pantalla.
- [ ] El botón «Redactar» no tapa los botones de responder.
- [ ] Al abrir **Programar**, se ven las horas sugeridas y el botón para confirmar sin tener que buscarlos, y Descartar y Enviar siguen abajo.
