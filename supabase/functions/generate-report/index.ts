/**
 * generate-report — Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * Genera un reporte profesional de pauta a partir de capturas de pantalla y/o
 * métricas en texto, usando la API de OpenAI (ChatGPT).
 *
 * Prompt: se edita en PROMPT.md (en esta carpeta). prompt.ts se GENERA a partir
 * de él con `node tools/sync-prompt.js generate-report`; hazlo siempre antes de
 * desplegar.
 *
 * Continuidad: la IA recibe además el reporte del período anterior del mismo
 * cliente (anterior.js), para que el reporte nuevo y su conclusión retomen lo
 * que pasó y lo que se propuso el mes pasado.
 *
 * Se invoca desde Gestión → Perfil de usuario (solo superadmin) con
 * supabase.functions.invoke('generate-report').
 *
 * Seguridad:
 *   - El gateway exige JWT válido (verify_jwt = true, default).
 *   - La función re-verifica que el usuario sea superadmin leyendo su perfil
 *     con SU PROPIO token (RLS aplica).
 *   - OPENAI_API_KEY vive SOLO en Supabase Secrets, nunca en el repo/frontend.
 *   - El reporte se guarda en pauta_reports con el token del usuario (RLS:
 *     solo superadmin puede insertar).
 *
 * Config (Dashboard → Edge Functions → Secrets):
 *   OPENAI_API_KEY        = sk-...        (obligatoria)
 *   OPENAI_MODEL          = gpt-4o-mini   (opcional; solo texto, default gpt-4o-mini)
 *   OPENAI_VISION_MODEL   = gpt-4.1-mini  (opcional; cuando hay capturas, default gpt-4.1-mini)
 *
 * Deploy: npx supabase functions deploy generate-report --project-ref seeaexvmdvmlbbezuosm --use-api
 */

import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { clavePublica } from "../_shared/claves.ts";
import { SYSTEM_PROMPT } from "./prompt.ts";
import { candidatosAnterior, elegirAnterior, periodoClave, textoAnterior } from "./anterior.js";

const ALLOWED_ORIGINS = new Set<string>([
  "https://motoradvertising.co",
  "https://www.motoradvertising.co",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
]);

function corsHeaders(origin: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
    "Access-Control-Max-Age": "86400",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
  }
  return h;
}

Deno.serve(async (req: Request): Promise<Response> => {
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  const json = (status: number, obj: Record<string, unknown>): Response =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
    });

  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return json(403, { error: "Origen no permitido." });
  }
  if (req.method !== "POST") {
    return json(405, { error: "Método no permitido." });
  }

  // ── Auth: usuario con sesión y rol superadmin ─────────────────────────────
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return json(401, { error: "Sesión requerida." });
  }

  const supa = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    clavePublica(),
    { global: { headers: { Authorization: authHeader } } },
  );

  const { data: userData, error: userErr } = await supa.auth.getUser();
  if (userErr || !userData?.user) {
    return json(401, { error: "Sesión inválida o vencida." });
  }

  const { data: me, error: meErr } = await supa
    .from("profiles").select("role").eq("id", userData.user.id).maybeSingle();
  if (meErr || !me || me.role !== "superadmin") {
    return json(403, { error: "Solo Motor Advertising puede generar reportes." });
  }

  // ── Body ──────────────────────────────────────────────────────────────────
  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    // Las capturas viajan como data-URLs base64: cuerpo grande permitido.
    if (raw.length > 18_000_000) return json(413, { error: "Las capturas pesan demasiado. Sube máximo 6 imágenes." });
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "Cuerpo inválido." });
  }

  const profileId = String(body.profile_id ?? "").trim();
  const periodo = String(body.periodo ?? "").trim();
  const metricas = String(body.metricas ?? "").trim().slice(0, 20_000);
  const imagenes = Array.isArray(body.imagenes) ? body.imagenes : [];
  if (!/^[0-9a-f-]{36}$/i.test(profileId)) return json(400, { error: "profile_id inválido." });
  if (!periodo) return json(400, { error: "Indica el período del reporte." });
  if (imagenes.length === 0 && metricas.length < 30) {
    return json(400, { error: "Pega al menos una captura de las métricas o escribe los datos del mes." });
  }
  if (imagenes.length > 6) return json(400, { error: "Máximo 6 capturas por reporte." });
  for (const img of imagenes) {
    if (typeof img !== "string" || !/^data:image\/(png|jpe?g|webp);base64,/.test(img)) {
      return json(400, { error: "Formato de imagen no válido (usa PNG, JPG o WebP)." });
    }
    if (img.length > 6_000_000) return json(413, { error: "Una de las capturas pesa demasiado (máx ~4MB cada una)." });
  }

  // Nombre del cliente para el título del reporte.
  const { data: target } = await supa
    .from("profiles").select("full_name, email").eq("id", profileId).maybeSingle();
  if (!target) return json(404, { error: "Ese perfil no existe." });
  const clientName = target.full_name || target.email || "Cliente";

  // Reporte del período anterior (ver anterior.js). Primero solo los períodos,
  // luego el contenido de los pocos que caen en la ventana. Si la lectura falla
  // el reporte se genera igual, sin comparación, y se avisa en la respuesta.
  let anterior: Record<string, unknown> | null = null;
  let anteriorEstado = "no-hay";
  if (periodoClave(periodo) == null) {
    anteriorEstado = "periodo-no-reconocido";
  } else {
    const { data: lista, error: listaErr } = await supa
      .from("pauta_reports").select("id, periodo").eq("profile_id", profileId).limit(1000);
    const ids = listaErr ? [] : candidatosAnterior(lista ?? [], periodo);
    const { data: filas, error: filasErr } = ids.length
      ? await supa.from("pauta_reports")
        .select("id, periodo, status, report, metricas_raw, created_at").in("id", ids)
      : { data: [], error: null };
    if (listaErr || filasErr) {
      console.error("[generate-report] no se leyó el reporte anterior:", (listaErr ?? filasErr)?.message);
      anteriorEstado = "error";
    } else {
      anterior = elegirAnterior(filas ?? [], periodo);
      if (anterior) anteriorEstado = "usado";
    }
  }
  const infoAnterior = anterior ? { id: anterior.id, periodo: anterior.periodo, status: anterior.status } : null;

  // ── OpenAI ────────────────────────────────────────────────────────────────
  const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY") ?? "";
  if (!OPENAI_API_KEY) {
    return json(500, { error: "Falta configurar OPENAI_API_KEY en los Secrets de Supabase." });
  }
  // Con capturas se usa un modelo con tokenización de imagen normal: en gpt-4o-mini
  // cada captura en detail:"high" cuesta ~37k tokens (2833 + 5667 por tile), y 4
  // capturas ya exceden la ventana de 128k. gpt-4.1-mini lee la misma imagen en
  // ~1.7k tokens. Ambos modelos son configurables por Secrets.
  const model = imagenes.length
    ? (Deno.env.get("OPENAI_VISION_MODEL") || "gpt-4.1-mini")
    : (Deno.env.get("OPENAI_MODEL") || "gpt-4o-mini");
  const isReasoning = /^(o\d|gpt-5)/i.test(model);

  // Contenido multimodal: texto + capturas de pantalla (si las hay).
  const userContent: Array<Record<string, unknown>> = [{
    type: "text",
    text: `Cliente: ${clientName}\nPeríodo: ${periodo}\n\n` +
      (imagenes.length
        ? `Adjunto ${imagenes.length} captura(s) de pantalla con las métricas del período. Extrae los datos de las imágenes.` +
          (metricas ? `\n\nDatos/notas adicionales en texto:\n${metricas}` : "")
        : `Métricas del período:\n${metricas}`) +
      textoAnterior(anterior, periodo),
  }];
  for (const img of imagenes) {
    userContent.push({ type: "image_url", image_url: { url: img, detail: "high" } });
  }

  let report: Record<string, unknown>;
  try {
    const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        // Los modelos de razonamiento (o3, o4-mini, gpt-5…) rechazan temperature y
        // consumen parte del límite en razonar; los demás usan temperatura baja.
        ...(isReasoning ? {} : { temperature: 0.3 }),
        max_completion_tokens: isReasoning ? 16000 : 8000,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userContent },
        ],
      }),
    });

    if (!aiRes.ok) {
      const detail = await aiRes.text();
      console.error("[generate-report] OpenAI HTTP", aiRes.status, detail.slice(0, 400));
      if (aiRes.status === 401) return json(502, { error: "La clave de OpenAI es inválida o fue revocada." });
      if (aiRes.status === 429) return json(502, { error: "OpenAI está limitando las peticiones (sin crédito o demasiadas seguidas). Intenta en un minuto." });
      if (aiRes.status === 404 || /model_not_found|does not exist/i.test(detail)) {
        return json(502, { error: `El modelo "${model}" no está disponible en tu cuenta de OpenAI. Configura ${imagenes.length ? "OPENAI_VISION_MODEL" : "OPENAI_MODEL"} en los Secrets de Supabase.` });
      }
      if (/context_length|maximum context|too many tokens/i.test(detail)) {
        return json(502, { error: "Las capturas son demasiado grandes para el modelo. Intenta con menos capturas o recórtalas a la tabla de métricas." });
      }
      // Cualquier otro error de configuración se muestra con el mensaje de OpenAI
      // (solo lo ve el superadmin; el frontend lo pinta como texto plano).
      let why = "";
      try { why = String(JSON.parse(detail)?.error?.message ?? "").slice(0, 200); } catch { /* sin detalle */ }
      return json(502, { error: `OpenAI respondió con error ${aiRes.status}${why ? `: ${why}` : "."}` });
    }

    const ai = await aiRes.json();
    const choice = ai?.choices?.[0];
    if (choice?.finish_reason === "length") {
      return json(502, { error: "La respuesta de la IA se cortó por longitud. Intenta con menos capturas o notas más cortas." });
    }
    const content = choice?.message?.content ?? "";
    report = JSON.parse(content);
  } catch (e) {
    console.error("[generate-report] fallo IA:", String(e).slice(0, 300));
    return json(502, { error: "No se pudo interpretar la respuesta de la IA. Intenta de nuevo." });
  }

  if (typeof report !== "object" || report === null || Array.isArray(report)) {
    return json(502, { error: "La IA devolvió un formato inesperado. Intenta de nuevo." });
  }

  // El prompt indica al modelo responder {"error": "..."} cuando el input no
  // contiene métricas de pauta reconocibles: se devuelve al usuario, no se guarda.
  if (typeof report.error === "string" && typeof report.titulo !== "string") {
    return json(422, { error: `No se reconocieron métricas de pauta: ${report.error.slice(0, 300)}` });
  }

  // Validación mínima de forma.
  if (typeof report.titulo !== "string" || !Array.isArray(report.kpis) || !Array.isArray(report.graficas)) {
    return json(502, { error: "La IA devolvió un formato inesperado. Intenta de nuevo." });
  }

  // ── Guardar (RLS: solo superadmin inserta) ────────────────────────────────
  const { data: saved, error: saveErr } = await supa
    .from("pauta_reports")
    .insert({
      profile_id: profileId,
      periodo,
      // Las imágenes no se almacenan (pesan mucho); queda constancia de cuántas fueron.
      metricas_raw: (imagenes.length ? `[${imagenes.length} captura(s) de pantalla adjunta(s)]\n` : "") + metricas,
      report,
      created_by: userData.user.id,
    })
    .select("id, created_at")
    .single();

  if (saveErr) {
    console.error("[generate-report] no se guardó:", saveErr.message);
    // El reporte se devuelve igual aunque no se haya podido guardar.
    return json(200, { report, saved: false, anterior: infoAnterior, anterior_estado: anteriorEstado });
  }

  return json(200, {
    report, saved: true, id: saved.id, created_at: saved.created_at,
    anterior: infoAnterior, anterior_estado: anteriorEstado,
  });
});
