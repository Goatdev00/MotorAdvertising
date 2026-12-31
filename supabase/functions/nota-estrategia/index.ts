/**
 * nota-estrategia — Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * El cliente deja una nota en una sección de su estrategia mensual (panel
 * /paginas/perfil/, pestaña Estrategia). La función la guarda en
 * public.estrategia_notas y avisa por correo a comercial@ (panel de correo).
 *
 *   POST https://<proyecto>.supabase.co/functions/v1/nota-estrategia
 *   { estrategia_id, seccion, texto }   →   201 { nota, aviso }
 *   aviso = false si el correo no salió (la nota igual queda en Gestión).
 *
 * Reglas:
 *   - Sesión válida (verify_jwt = true) y rol empresa.
 *   - El superadmin debe tener activadas las notas de ese cliente
 *     (profiles.notas_estrategia).
 *   - La estrategia es del cliente y está publicada.
 *   - Hasta LIMITE_DIA notas por cliente en 24 horas.
 *   El navegador no puede insertar en la tabla (setup-estrategia-notas.sql):
 *   la nota se guarda aquí con la clave de servicio, después de comprobar todo
 *   lo anterior, para que ninguna nota llegue sin aviso.
 *
 * Config (secretos de Supabase): RESEND_API_KEY (la del panel de correo);
 * opcionales CORREO_AVISO_DE (remitente) y NOTAS_AVISO_PARA (default
 * comercial@motoradvertising.co).
 *
 * Deploy: npx supabase functions deploy nota-estrategia --project-ref seeaexvmdvmlbbezuosm --use-api
 */

import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { clavePublica, claveSecreta } from "../_shared/claves.ts";
import { correoNota, LIMITE_DIA, validar } from "./nota.js";

const ALLOWED_ORIGINS = new Set<string>([
  "https://motoradvertising.co",
  "https://www.motoradvertising.co",
]);
const SITIO = "https://motoradvertising.co";
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function corsHeaders(origin: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
    "Access-Control-Max-Age": "86400",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

type DatosAviso = { cliente: string; email: string; mes: string; seccion: string; texto: string; enlace: string };

// Aviso al equipo por Resend. Devuelve true si salió.
async function avisar(nota: { id: string }, datos: DatosAviso): Promise<boolean> {
  const clave = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
  if (!clave) {
    console.error("[nota-estrategia] falta RESEND_API_KEY: no se avisó la nota", nota.id);
    return false;
  }
  const base = (Deno.env.get("RESEND_BASE_URL") ?? "").trim().replace(/\/+$/, "") || "https://api.resend.com";
  const { subject, html, text } = correoNota(datos);
  const payload: Record<string, unknown> = {
    from: (Deno.env.get("CORREO_AVISO_DE") ?? "").trim() || "Avisos Motor Advertising <avisos@motoradvertising.co>",
    to: [(Deno.env.get("NOTAS_AVISO_PARA") ?? "").trim() || "comercial@motoradvertising.co"],
    subject, html, text,
  };
  if (datos.email && EMAIL.test(datos.email)) payload.reply_to = datos.email;
  try {
    const r = await fetch(base + "/emails", {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "Authorization": `Bearer ${clave}`,
        "Content-Type": "application/json",
        // Si la petición se repite, Resend no manda dos correos por la misma nota.
        "Idempotency-Key": `nota-${nota.id}`,
      },
      body: JSON.stringify(payload),
    });
    if (r.ok) return true;
    console.error("[nota-estrategia] Resend respondió", r.status, (await r.text()).slice(0, 300), "nota", nota.id);
  } catch (e) {
    console.error("[nota-estrategia] no se pudo avisar la nota", nota.id, String(e));
  }
  return false;
}

Deno.serve(async (req: Request): Promise<Response> => {
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

  const json = (status: number, obj: Record<string, unknown>): Response =>
    new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });

  if (origin && !ALLOWED_ORIGINS.has(origin)) return json(403, { error: "Origen no permitido." });
  if (req.method !== "POST") return json(405, { error: "Método no permitido." });

  // ── Sesión ───────────────────────────────────────────────────────────────
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return json(401, { error: "Sesión requerida." });
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const supa = createClient(url, clavePublica(), {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await supa.auth.getUser();
  if (userErr || !userData?.user) return json(401, { error: "Sesión inválida o vencida." });
  const uid = userData.user.id;

  // ── Cuerpo ───────────────────────────────────────────────────────────────
  let body: unknown;
  try {
    const raw = await req.text();
    if (raw.length > 20_000) return json(413, { error: "La nota es muy larga." });
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "Cuerpo inválido." });
  }
  const v = validar(body);
  if (v.error) return json(400, { error: v.error });

  const secreta = claveSecreta();
  if (!url || !secreta) {
    console.error("[nota-estrategia] faltan SUPABASE_URL o la clave de servicio");
    return json(500, { error: "No pudimos guardar tu nota. Intenta de nuevo." });
  }
  const admin = createClient(url, secreta, { auth: { persistSession: false, autoRefreshToken: false } });

  // ── Quién es y si puede ──────────────────────────────────────────────────
  const { data: perfil, error: perfilErr } = await admin.from("profiles")
    .select("id, email, full_name, role, notas_estrategia").eq("id", uid).maybeSingle();
  if (perfilErr) {
    console.error("[nota-estrategia] no se pudo leer el perfil:", perfilErr.message);
    return json(500, { error: "No pudimos guardar tu nota. Intenta de nuevo." });
  }
  if (!perfil || perfil.role !== "empresa") return json(403, { error: "Solo los clientes pueden dejar notas en su estrategia." });
  if (perfil.notas_estrategia === false) return json(403, { error: "Las notas en la estrategia no están activas en tu cuenta." });

  const { data: est, error: estErr } = await admin.from("estrategias")
    .select("id, profile_id, mes, status").eq("id", v.estrategiaId).maybeSingle();
  if (estErr) {
    console.error("[nota-estrategia] no se pudo leer la estrategia:", estErr.message);
    return json(500, { error: "No pudimos guardar tu nota. Intenta de nuevo." });
  }
  if (!est || est.profile_id !== uid || est.status !== "publicado") return json(404, { error: "No encontramos esa estrategia." });

  // ── Límite por día ───────────────────────────────────────────────────────
  const desde = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: recientes, error: recErr } = await admin.from("estrategia_notas")
    .select("id").eq("profile_id", uid).gte("created_at", desde).limit(LIMITE_DIA);
  if (recErr) {
    console.error("[nota-estrategia] no se pudo contar las notas:", recErr.message);
    return json(500, { error: "No pudimos guardar tu nota. Intenta de nuevo." });
  }
  if ((recientes ?? []).length >= LIMITE_DIA) {
    return json(429, { error: "Ya dejaste muchas notas hoy. Si es urgente, escríbenos por WhatsApp." });
  }

  // ── Guardar y avisar ─────────────────────────────────────────────────────
  const { data: nota, error: insErr } = await admin.from("estrategia_notas")
    .insert({ estrategia_id: est.id, profile_id: uid, seccion: v.seccion, texto: v.texto })
    .select("id, estrategia_id, seccion, texto, created_at, visto_at").single();
  if (insErr || !nota) {
    console.error("[nota-estrategia] no se pudo guardar:", insErr?.message);
    return json(500, { error: "No pudimos guardar tu nota. Intenta de nuevo." });
  }

  const aviso = await avisar(nota, {
    cliente: String(perfil.full_name ?? ""), email: String(perfil.email ?? ""), mes: String(est.mes ?? ""),
    seccion: String(v.seccion), texto: String(v.texto),
    enlace: `${SITIO}/paginas/gestion/usuario/?id=${encodeURIComponent(uid)}#notas`,
  });
  console.log(`[nota-estrategia] ${uid} dejó la nota ${nota.id} (${v.seccion}); aviso=${aviso}`);
  return json(201, { nota, aviso });
});
