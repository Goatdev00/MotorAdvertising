/**
 * contact-form  —  Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * Manejador unico de formularios para Motor Advertising.
 * Sustituye al backend Node/Express de Railway. Corre en Supabase Edge Functions
 * y se invoca desde el sitio estatico (GitHub Pages):
 *   POST https://<TU-PROYECTO>.supabase.co/functions/v1/contact-form
 *
 * Soporta tres tipos de formulario (campo "type" en el body JSON):
 *   - "empresa"     -> contacto de empresa (name, email, company, message)
 *   - "profesional" -> contacto profesional (name, email, role, portfolio, experience)
 *   - "cuenta"      -> creacion de cuenta (negocio, gmail, contrasena_gmail, ...,
 *                      contenido "si"/"no", links_drive[] y links_wetransfer[])
 *
 * Envia el correo via Resend: "empresa" y "profesional" a comercial@motoradvertising.co
 * (se leen y responden en el panel /admin/correo/); "cuenta" a la cuenta de Google del equipo.
 * La API key NUNCA va en el repo ni en el frontend: se lee de un SECRET de
 * Supabase (RESEND_API_KEY). Ver DEPLOY.md.
 *
 * Seguridad incluida:
 *   - CORS cross-origin con allowlist (apex + www) y manejo de preflight OPTIONS.
 *   - Honeypot anti-spam (campo oculto "_gotcha").
 *   - Validacion de campos requeridos por tipo + email/URL (http/https).
 *   - Escapado HTML de TODO valor que entra al correo.
 *   - Rate-limit por IP best-effort en memoria (30 envios / 10 min).
 *   - Limite de tamano del body (64 KB).
 *   - Las contrasenas llegan SOLO en el body POST sobre HTTPS; nunca se loguean.
 *
 * "cuenta" ademas crea la cuenta del cliente en el sitio: rol 'pendiente' con solicitud
 * de empresa, a la espera de que Motor le asigne el plan en Gestion. Entra con
 * «Continuar con Google» usando ese Gmail (igual que las de crear-usuario).
 *
 * NOTA: lo unico que se guarda es esa cuenta (correo y nombre del negocio). El resto de
 * los datos, incluidas las contrasenas, solo va en el correo.
 * ----------------------------------------------------------------------------
 */
import { leerConfig } from "../_shared/correo/config.js";

const ALLOWED_ORIGINS = new Set<string>([
  "https://motoradvertising.co",
  "https://www.motoradvertising.co",
  // Desarrollo local (opcional; quitar en produccion si se desea).
  "http://localhost:8080",
  "http://127.0.0.1:8080",
]);

// Empresa y Profesional llegan a la bandeja comercial@ (Resend Inboxes): se leen en el
// panel /admin/correo/, que responde al visitante gracias al reply_to.
const BANDEJA_COMERCIAL = "comercial@motoradvertising.co";
// Cuenta de Google del equipo. Recibe "cuenta" (trae contraseñas y es para el asesor) y es la
// invitada de las citas en Google Calendar, para que la reunión entre directo a su calendario
// (comercial@ no tiene calendario).
const GMAIL_EQUIPO = "motoradvertisingservice@gmail.com";

// ── CORS ──────────────────────────────────────────────────────────────────
function corsHeaders(origin: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    // "apikey" es necesario: el gateway de Supabase exige la anon key (publica)
    // en cada peticion; el navegador la incluye en el preflight.
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
    "Access-Control-Max-Age": "86400",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
  }
  return h;
}

// ── Rate limit best-effort (en memoria del isolate) ─────────────────────────
const RL_WINDOW = 600_000; // 10 min en ms
const RL_MAX = 30;
const rlMap = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const arr = (rlMap.get(ip) ?? []).filter((t) => now - t < RL_WINDOW);
  if (arr.length >= RL_MAX) {
    rlMap.set(ip, arr);
    return true;
  }
  arr.push(now);
  rlMap.set(ip, arr);
  return false;
}

// ── Helpers de validacion / escape ──────────────────────────────────────────
function validEmail(e: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}
function validUrl(u: string): boolean {
  try {
    const proto = new URL(u).protocol.toLowerCase();
    return proto === "http:" || proto === "https:";
  } catch {
    return false;
  }
}
// Enlaces del paso "Ya tienes contenido?": solo estos sitios (los mismos que revisa la pagina),
// para que nadie use el formulario para meter otros enlaces en el correo del equipo.
const MAX_LINKS = 5;
const SITIO_DRIVE = /^(drive|docs)\.google\.com$/;
const SITIO_WETRANSFER = /^(we\.tl|([a-z0-9-]+\.)*wetransfer\.com)$/;
function leerLinks(v: unknown, sitio: RegExp): string[] | null {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_LINKS) return null;
  const links: string[] = [];
  for (const item of v) {
    if (typeof item !== "string" || item.length > 2048 || !validUrl(item)) return null;
    const u = new URL(item);
    if (!sitio.test(u.hostname)) return null;
    links.push(u.href);
  }
  return links;
}
function esc(s: string): string {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// Crea la cuenta del cliente. El perfil lo hace el trigger handle_new_user: siempre
// 'pendiente', porque este formulario es publico y no puede dar acceso por si solo.
// Nunca lanza: si algo falla, la solicitud sigue y el correo le dice al equipo que hacer.
async function crearCuentaPendiente(correo: string, negocio: string): Promise<string> {
  const email = correo.toLowerCase();
  if (email.length > 254 || !validEmail(email)) {
    return "No se creó: el Gmail no es válido. Créala en Gestión con «Crear usuario».";
  }
  try {
    const cfg = leerConfig((n: string) => Deno.env.get(n));
    const r = await fetch(`${cfg.supabaseUrl}/auth/v1/admin/users`, {
      method: "POST",
      // La página espera 30 s en total y el correo puede tardar 22.
      signal: AbortSignal.timeout(6_000),
      headers: {
        "apikey": cfg.supabaseServiceKey,
        "Authorization": `Bearer ${cfg.supabaseServiceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email,
        email_confirm: true,
        user_metadata: {
          full_name: negocio.replace(/\s+/g, " ").slice(0, 120),
          requested_role: "empresa",
        },
      }),
    });
    if (r.ok) {
      await r.body?.cancel();
      return "Creada como empresa pendiente. Asígnale el plan en Gestión.";
    }
    const detalle = await r.text();
    if (/email_exists|already (been )?registered/i.test(detalle)) {
      return "Ya existía una cuenta con este correo y no se cambió. Revisa su plan en Gestión.";
    }
    console.error(`[Motor Contact] No se pudo crear la cuenta: HTTP ${r.status} ${detalle.slice(0, 300)}`);
  } catch (e) {
    console.error(`[Motor Contact] No se pudo crear la cuenta: ${String(e)}`);
  }
  return "No se pudo confirmar que se creara. Búscala en Gestión y, si no está, usa «Crear usuario».";
}

Deno.serve(async (req: Request): Promise<Response> => {
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin);

  // Preflight: responder SIN logica de correo.
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  const json = (status: number, obj: Record<string, unknown>): Response =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
    });

  // Origen presente pero NO permitido: cortar (defensa en profundidad).
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return json(403, { success: false, message: "Origen no permitido." });
  }
  if (req.method !== "POST") {
    return json(405, { success: false, message: "Metodo no permitido." });
  }

  // Rate-limit por IP (best-effort; el isolate puede reciclarse).
  const ip = (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim();
  if (rateLimited(ip)) {
    return json(429, { success: false, message: "Demasiadas solicitudes, por favor intenta mas tarde." });
  }

  // Parseo del body con limite de tamano (corte temprano por Content-Length
  // y verificacion real por bytes UTF-8, no por unidades UTF-16).
  const MAX_BODY = 65536;
  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (contentLength > MAX_BODY) {
    return json(413, { success: false, message: "Cuerpo demasiado grande." });
  }
  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (new TextEncoder().encode(raw).length > MAX_BODY) {
      return json(413, { success: false, message: "Cuerpo demasiado grande." });
    }
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json(400, { success: false, message: "Cuerpo de la solicitud invalido." });
  }

  // Honeypot: si viene relleno, es un bot. Exito falso (no revelar la trampa).
  if (body._gotcha) {
    return json(200, { success: true, enviado: true, message: "Informacion recibida." });
  }

  const type = typeof body.type === "string" ? body.type.trim() : "";
  const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));

  let typeLabel = "";
  let fields: Record<string, string> = {};
  let links: Record<string, string[]> = {};
  let cita: { pretty: string; fecha: string; hora: string } | null = null;

  // Cita agendada (opcional, formularios empresa/profesional).
  // Solo se acepta con formato estricto para evitar basura en el correo.
  function citaSolicitada(): { pretty: string; fecha: string; hora: string } | null {
    const f = str(body.fecha_cita).trim();
    const h = str(body.hora_cita).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(h)) return null;
    const d = new Date(f + "T12:00:00");
    if (isNaN(d.getTime())) return null;
    // Rechazar rollover del motor de fechas (p.ej. 2026-02-31 -> 3 de marzo).
    const [yy, mm, dd] = f.split("-").map(Number);
    if (d.getFullYear() !== yy || d.getMonth() + 1 !== mm || d.getDate() !== dd) return null;
    const pretty = d.toLocaleDateString("es-CO", {
      weekday: "long", day: "numeric", month: "long", year: "numeric",
    });
    return { pretty: `${pretty} a las ${h} (hora Colombia)`, fecha: f, hora: h };
  }

  if (type === "empresa") {
    typeLabel = "Empresa";
    const name = str(body.name).trim();
    const email = str(body.email).trim();
    const company = str(body.company).trim();
    const message = str(body.message).trim();
    if (!name || !email || !company || !message) {
      return json(400, { success: false, message: "Todos los campos son obligatorios." });
    }
    if (!validEmail(email)) {
      return json(400, { success: false, message: "Email invalido." });
    }
    fields = { name, email, company, message };
    cita = citaSolicitada();
  } else if (type === "profesional") {
    typeLabel = "Profesional";
    const name = str(body.name).trim();
    const email = str(body.email).trim();
    const role = str(body.role).trim();
    const portfolio = str(body.portfolio).trim();
    const experience = str(body.experience).trim();
    if (!name || !email || !role || !portfolio || !experience) {
      return json(400, { success: false, message: "Todos los campos son obligatorios." });
    }
    if (!validEmail(email)) {
      return json(400, { success: false, message: "Email invalido." });
    }
    if (!validUrl(portfolio)) {
      return json(400, { success: false, message: "URL de portafolio invalida." });
    }
    fields = { name, email, role, portfolio, experience };
    cita = citaSolicitada();
  } else if (type === "cuenta") {
    typeLabel = "Creacion de Cuenta";
    const negocio = str(body.negocio).trim();
    if (!negocio || negocio === "No especificado") {
      return json(400, { success: false, message: "El nombre del negocio es obligatorio." });
    }
    fields = {
      negocio,
      gmail: str(body.gmail ?? "No especificado").trim(),
      contrasena_gmail: str(body.contrasena_gmail ?? "No especificado"),
      celular: str(body.celular ?? "No especificado").trim(),
      instagram: str(body.instagram ?? "No especificado").trim(),
      contrasena_instagram: str(body.contrasena_instagram ?? "No especificado"),
      pagina_facebook: str(body.pagina_facebook ?? "No especificado").trim(),
      sitio_web: str(body.sitio_web ?? "No especificado").trim(),
      contenido: body.contenido === "si"
        ? "Sí, ya tiene"
        : body.contenido === "no" ? "Todavía no tiene" : "No especificado",
    };
    const drive = leerLinks(body.links_drive, SITIO_DRIVE);
    const wetransfer = leerLinks(body.links_wetransfer, SITIO_WETRANSFER);
    if (!drive || !wetransfer) {
      return json(400, { success: false, message: "Revisa los enlaces de tu contenido: deben ser de Google Drive o WeTransfer." });
    }
    links = { links_drive: drive, links_wetransfer: wetransfer };
    fields.cuenta_en_el_sitio = await crearCuentaPendiente(fields.gmail, negocio);
  } else {
    return json(400, { success: false, message: "Tipo de formulario no valido." });
  }

  // ── Construccion del correo ───────────────────────────────────────────────
  const requestId = crypto.randomUUID();
  const subject = cita
    ? `[Motor Contact] CITA ${typeLabel} · ${cita.fecha} ${cita.hora} · ${fields.name}`
    : `[Motor Contact] Nuevo perfil: ${typeLabel}`;
  const fecha = new Date().toLocaleString("es-CO", {
    timeZone: "America/Bogota", dateStyle: "long", timeStyle: "short",
  }) + " (hora Colombia)";

  let rowsHtml = "";
  const textLines: string[] = [
    `Nueva solicitud de contacto: ${typeLabel}`,
    `ID de solicitud: ${requestId}`,
    `Fecha de envio: ${fecha}`,
    "-".repeat(40),
  ];
  for (const [key, value] of Object.entries(fields)) {
    rowsHtml += `<p><strong>${esc(key)}:</strong> ${esc(value)}</p>`;
    textLines.push(`${key}: ${value}`);
  }
  for (const [key, urls] of Object.entries(links)) {
    if (!urls.length) continue;
    rowsHtml += `<p><strong>${esc(key)}:</strong>` +
      urls.map((u) => `<br><a href="${esc(u)}">${esc(u)}</a>`).join("") + `</p>`;
    textLines.push(`${key}:`, ...urls.map((u) => `  ${u}`));
  }

  // Bloque destacado de la cita + boton "Crear reunion en Google Calendar"
  // (enlace precargado con titulo, fecha/hora Colombia e invitados).
  let citaHtml = "";
  if (cita) {
    const c = cita;
    const [h, m] = c.hora.split(":").map(Number);
    const stamp = (hh: number, mm2: number) =>
      c.fecha.replaceAll("-", "") + "T" +
      String(hh).padStart(2, "0") + String(mm2).padStart(2, "0") + "00";
    const endH = Math.min(h + 1, 23);          // citas de 1 hora
    const endM = h + 1 > 23 ? 59 : m;          // sin rollover de dia
    const gcal = "https://calendar.google.com/calendar/render?" +
      new URLSearchParams({
        action: "TEMPLATE",
        text: `Cita Motor Advertising — ${fields.name} (${typeLabel})`,
        dates: `${stamp(h, m)}/${stamp(endH, endM)}`,
        details:
          `Cita agendada desde motoradvertising.co\n\n` +
          `Nombre: ${fields.name}\nEmail: ${fields.email}\nTipo: ${typeLabel}\n` +
          `ID de solicitud: ${requestId}`,
        ctz: "America/Bogota",
        add: [fields.email, GMAIL_EQUIPO].join(","),
      }).toString();

    citaHtml = `
        <div style="background:#f2f7f5;border:1px solid #cfe3db;border-radius:12px;padding:18px 22px;margin:20px 0;">
          <p style="margin:0 0 6px;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#0F394A;"><strong>&#128197; Cita agendada</strong></p>
          <p style="margin:0 0 4px;font-size:18px;color:#111111;"><strong>${esc(c.pretty)}</strong></p>
          <p style="margin:0 0 14px;font-size:13px;color:#555555;">Duraci&oacute;n estimada: 1 hora &middot; Solicitada por ${esc(fields.name)} (${esc(fields.email)})</p>
          <a href="${esc(gcal)}" style="display:inline-block;background:#0F394A;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-size:14px;font-weight:bold;">Crear reuni&oacute;n en Google Calendar</a>
        </div>`;
    textLines.push(
      "",
      `CITA AGENDADA: ${c.pretty} (duracion estimada: 1 hora)`,
      `Crear reunion en Google Calendar: ${gcal}`,
    );
  }

  const html = `
        <h2>Nueva solicitud de contacto: ${esc(typeLabel)}</h2>
        ${citaHtml}
        <p><strong>ID de solicitud:</strong> ${esc(requestId)}</p>
        <p><strong>Fecha de envio:</strong> ${esc(fecha)}</p>
        <hr>
        ${rowsHtml}
    `;
  const text = textLines.join("\n");

  const replyTo = fields.email && validEmail(fields.email) ? fields.email : "";

  // ── Envio via Resend ──────────────────────────────────────────────────────
  const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
  const RESEND_FROM = Deno.env.get("RESEND_FROM_EMAIL") ??
    "Motor Advertising <no-reply@motoradvertising.co>";

  let emailSent = false;
  let emailError = "";
  if (RESEND_API_KEY !== "") {
    const payload: Record<string, unknown> = {
      from: RESEND_FROM, // DEBE ser de un dominio VERIFICADO en Resend.
      to: [type === "cuenta" ? GMAIL_EQUIPO : BANDEJA_COMERCIAL],
      subject,
      html,
      text,
    };
    if (replyTo) payload.reply_to = replyTo;

    for (let attempt = 0; attempt < 2 && !emailSent; attempt++) {
      try {
        const r = await fetch("https://api.resend.com/emails", {
          method: "POST",
          // Si Resend acepta la conexion y no responde, no dejar al cliente en "Enviando..." minutos.
          signal: AbortSignal.timeout(10_000),
          headers: {
            "Authorization": `Bearer ${RESEND_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        });
        if (r.ok) {
          emailSent = true;
        } else {
          // 403 tipico = dominio NO verificado en Resend.
          emailError = `HTTP ${r.status} ${await r.text()}`;
          if (attempt === 0) await new Promise((res) => setTimeout(res, 2000));
        }
      } catch (e) {
        emailError = String(e);
        if (attempt === 0) await new Promise((res) => setTimeout(res, 2000));
      }
    }
  } else {
    emailError = "RESEND_API_KEY no configurada";
  }

  // Log de respaldo SIN contrasenas.
  if (!emailSent) {
    console.error(`[Motor Contact] Email NO enviado (${emailError}) tipo=${typeLabel} id=${requestId}`);
  }

  // ── Respuesta al cliente ──────────────────────────────────────────────────
  // `enviado` dice si el correo salió de verdad: el frontend solo muestra
  // "todo listo" cuando es true; si no, ofrece WhatsApp como alternativa.
  // El detalle del fallo queda solo en el log del servidor.
  const message = emailSent
    ? ((type === "cuenta")
      ? "Informacion recibida. Tu asesor ha sido notificado."
      : "Informacion recibida. Nuestro equipo te contactara pronto.")
    : "No pudimos enviar tu informacion por correo y aun no la tenemos.";
  return json(200, { success: true, enviado: emailSent, message, requestId });
});
