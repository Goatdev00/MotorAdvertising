/**
 * generate-strategy — Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * Convierte los apuntes del equipo (frases sueltas, ideas, cifras) en la
 * estrategia mensual de pauta de un cliente, profesional y bien estructurada,
 * usando la API de OpenAI. La estrategia se guarda en public.estrategias
 * (columna contenido) como BORRADOR; el cliente la ve cuando se publica.
 *
 * Prompt: se edita en PROMPT.md (en esta carpeta) y el ejemplo en
 * ejemplo-1-clinica.json. prompt.ts se GENERA con
 * `node tools/sync-prompt.js generate-strategy`; hazlo siempre antes de desplegar.
 *
 * Modos (campo `modo` del cuerpo):
 *   generar  apuntes → estrategia completa (crea la fila del mes si no existe).
 *   ajustar  estrategia actual + un cambio puntual pedido en `instruccion`.
 *
 * Contexto que recibe la IA: el plan del cliente, las semanas del mes, la
 * estrategia del mes anterior y el informe del período anterior
 * (../generate-report/anterior.js), para que la estrategia continúe la anterior.
 *
 * Se invoca desde Gestión → Perfil de usuario (solo superadmin) con
 * supabase.functions.invoke('generate-strategy').
 *
 * Seguridad:
 *   - El gateway exige JWT válido (verify_jwt = true en config.toml).
 *   - La función re-verifica que el usuario sea superadmin leyendo su perfil
 *     con SU PROPIO token (RLS aplica), y todo se lee y se guarda con ese token.
 *   - OPENAI_API_KEY vive SOLO en Supabase Secrets, nunca en el repo/frontend.
 *   - Los avisos internos de la IA se guardan en la columna avisos, que el
 *     cliente no puede leer (supabase/setup-estrategias.sql).
 *
 * Config (Dashboard → Edge Functions → Secrets):
 *   OPENAI_API_KEY          (obligatoria; la misma de los reportes)
 *   OPENAI_STRATEGY_MODEL   (opcional; default gpt-4.1)
 *
 * Deploy: npx supabase functions deploy generate-strategy --project-ref seeaexvmdvmlbbezuosm --use-api
 */

import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { clavePublica } from "../_shared/claves.ts";
import { EJEMPLOS, SYSTEM_PROMPT } from "./prompt.ts";
import { candidatosAnterior, elegirAnterior, resumenAnterior } from "../generate-report/anterior.js";
import {
  elegirEstrategiaAnterior, largoApuntes, limpiarApuntes, mesTexto, mesValido, normalizar,
  semanasDelMes, textoApuntes, textoEstrategiaAnterior, textoPlanes,
} from "./contexto.js";

const ALLOWED_ORIGINS = new Set<string>([
  "https://motoradvertising.co",
  "https://www.motoradvertising.co",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
]);
// El gateway de Supabase corta toda petición a los 150 s: la llamada a OpenAI se
// cancela antes para responder con un mensaje claro.
const PRESUPUESTO_MS = 130_000;
const MIN_OPENAI_MS = 25_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SYSTEM = SYSTEM_PROMPT + (EJEMPLOS.length
  ? "\n\n## 9. Ejemplo completo\n\nEstrategia terminada, en el JSON que debes producir. Es un ejemplo de FORMA y de PROFUNDIDAD: " +
    "estructura, cantidad y longitud de los textos, tono y uso de cada sección. Es de un cliente ficticio: no copies sus textos, " +
    "cifras ni datos; cada estrategia se escribe desde cero con los apuntes del cliente actual.\n\n" +
    EJEMPLOS.map((e, i) => `### Ejemplo ${i + 1} · ${e.descripcion}\n\n${e.json}`).join("\n\n")
  : "");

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

function hoyColombia(): string {
  return new Date().toLocaleDateString("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "long", year: "numeric" });
}

// '2027-01-01' − n meses → '2026-10-01'
function mesMenos(mes: string, n: number): string {
  let y = +mes.slice(0, 4), m = +mes.slice(5, 7) - n;
  while (m < 1) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, "0")}-01`;
}

const EST_COLS = "id, profile_id, mes, status, contenido, objetivo, presupuesto, campanas, creativos, metas, calendario, ideas";

Deno.serve(async (req: Request): Promise<Response> => {
  const inicio = Date.now();
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

  const json = (status: number, obj: Record<string, unknown>): Response =>
    new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });

  if (origin && !ALLOWED_ORIGINS.has(origin)) return json(403, { error: "Origen no permitido." });
  if (req.method !== "POST") return json(405, { error: "Método no permitido." });

  // ── Auth: sesión válida y rol superadmin ─────────────────────────────────
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return json(401, { error: "Sesión requerida." });

  const supa = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    clavePublica(),
    { global: { headers: { Authorization: authHeader } } },
  );
  const { data: userData, error: userErr } = await supa.auth.getUser();
  if (userErr || !userData?.user) return json(401, { error: "Sesión inválida o vencida." });
  const { data: me, error: meErr } = await supa.from("profiles").select("role").eq("id", userData.user.id).maybeSingle();
  if (meErr || !me || me.role !== "superadmin") return json(403, { error: "Solo Motor Advertising puede generar estrategias." });

  // ── Cuerpo ───────────────────────────────────────────────────────────────
  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 200_000) return json(413, { error: "Los apuntes son demasiado largos." });
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return json(400, { error: "Cuerpo inválido." });
    body = parsed as Record<string, unknown>;
  } catch {
    return json(400, { error: "Cuerpo inválido." });
  }

  const modo = body.modo === "ajustar" ? "ajustar" : body.modo === undefined || body.modo === "generar" ? "generar" : "";
  const profileId = String(body.profile_id ?? "").trim();
  const mes = String(body.mes ?? "").trim();
  const estrategiaId = body.estrategia_id == null || body.estrategia_id === "" ? "" : String(body.estrategia_id).trim();
  const apuntes = limpiarApuntes(body.apuntes);
  const instruccion = typeof body.instruccion === "string" ? body.instruccion.trim().slice(0, 2000) : "";

  if (!modo) return json(400, { error: "Modo no válido." });
  if (!UUID.test(profileId)) return json(400, { error: "profile_id inválido." });
  if (!mesValido(mes)) return json(400, { error: "Elige el mes de la estrategia." });
  if (estrategiaId && !UUID.test(estrategiaId)) return json(400, { error: "estrategia_id inválido." });
  if (modo === "generar" && largoApuntes(apuntes) < 20) {
    return json(400, { error: "Escribe al menos el objetivo del mes o algunas ideas para que la IA arme la estrategia." });
  }
  if (modo === "ajustar") {
    if (!estrategiaId) return json(400, { error: "Primero genera la estrategia; luego podrás ajustarla." });
    if (instruccion.length < 3) return json(400, { error: "Escribe qué quieres cambiar." });
  }

  const { data: target } = await supa.from("profiles").select("full_name, email, plan_mkt, plan_mkt_status, plan_web, plan_web_status").eq("id", profileId).maybeSingle();
  if (!target) return json(404, { error: "Ese perfil no existe." });
  const cliente = target.full_name || target.email || "Cliente";

  // ── La fila del mes ──────────────────────────────────────────────────────
  let fila: Record<string, unknown> | null = null;
  if (estrategiaId) {
    const { data, error } = await supa.from("estrategias").select(EST_COLS).eq("id", estrategiaId).maybeSingle();
    if (error) return json(500, { error: "No se pudo leer la estrategia: " + error.message });
    if (!data || data.profile_id !== profileId) return json(404, { error: "Esa estrategia ya no existe. Recarga la página." });
    fila = data;
  } else {
    const { data } = await supa.from("estrategias").select("id").eq("profile_id", profileId).eq("mes", mes).maybeSingle();
    if (data) return json(409, { error: `Ya hay una estrategia de ${mesTexto(mes)} para este cliente. Ábrela desde la lista para generarla de nuevo.`, id: data.id });
  }
  const actual = fila?.contenido && typeof fila.contenido === "object" && !Array.isArray(fila.contenido)
    ? fila.contenido as Record<string, unknown> : null;
  if (modo === "ajustar" && !actual) return json(400, { error: "Esta estrategia aún no se ha generado con IA: genérala primero." });
  const eraPublicada = fila?.status === "publicado";

  const falloGuardar = (e: { code?: string; message: string }) => e.code === "23505"
    ? json(409, { error: `Ya hay una estrategia de ${mesTexto(mes)} para este cliente. Elige otro mes o abre esa.` })
    : json(500, { error: "No se pudieron guardar los apuntes: " + e.message });

  // Los apuntes se guardan ANTES de llamar a la IA, para no perderlos si falla.
  // Excepción: una estrategia publicada se guarda solo al final, con el contenido
  // nuevo (en las escritas a mano antes de la IA, el cliente ve esos campos).
  let id = estrategiaId;
  let apuntesGuardados = false;
  if (!fila) {
    const { data, error } = await supa.from("estrategias")
      .insert({ profile_id: profileId, mes, ...apuntes, status: "borrador", created_by: userData.user.id })
      .select("id").single();
    if (error || !data) return falloGuardar(error ?? { message: "sin respuesta" });
    id = data.id;
    apuntesGuardados = true;
  } else if (!eraPublicada) {
    const { error } = await supa.from("estrategias").update({ mes, ...apuntes }).eq("id", id);
    if (error) return falloGuardar(error);
    apuntesGuardados = true;
  }
  // Para errores posteriores: Gestión necesita saber qué fila quedó creada.
  const conFila = { id, apuntes_guardados: apuntesGuardados };

  // ── Contexto: estrategia e informe anteriores ────────────────────────────
  const periodo = mesTexto(mes);
  const contexto: Record<string, unknown> = { estrategia: null, informe: null, estado: "ok" };
  let estAnterior: Record<string, unknown> | null = null;
  let repAnterior: Record<string, unknown> | null = null;
  try {
    const [ests, lista] = await Promise.all([
      supa.from("estrategias").select("id, mes, status, contenido, objetivo, presupuesto, metas, campanas, calendario")
        .eq("profile_id", profileId).lt("mes", mes).gte("mes", mesMenos(mes, 3)).neq("id", id),
      supa.from("pauta_reports").select("id, periodo").eq("profile_id", profileId).limit(1000),
    ]);
    if (ests.error || lista.error) throw new Error((ests.error ?? lista.error)!.message);
    estAnterior = elegirEstrategiaAnterior(ests.data ?? [], mes);
    const ids = candidatosAnterior(lista.data ?? [], periodo);
    if (ids.length) {
      const { data: filas, error } = await supa.from("pauta_reports")
        .select("id, periodo, status, report, metricas_raw, created_at").in("id", ids);
      if (error) throw new Error(error.message);
      repAnterior = elegirAnterior(filas ?? [], periodo);
    }
  } catch (e) {
    console.error("[generate-strategy] no se leyó el contexto:", String(e).slice(0, 200));
    contexto.estado = "error";
  }
  if (estAnterior) contexto.estrategia = mesTexto(String(estAnterior.mes));
  if (repAnterior) contexto.informe = String(repAnterior.periodo ?? "").replace(/\s+/g, " ").trim();

  const semanas = semanasDelMes(mes);
  const textoInforme = repAnterior
    ? `INFORME DEL PERÍODO ANTERIOR (${contexto.informe}), ya entregado a este cliente: lo que pasó, con sus cifras. Es contexto para la continuidad (sección 3): sus cifras son de ese período, no del mes nuevo.\n` +
      JSON.stringify(resumenAnterior(repAnterior))
    : `INFORME DEL PERÍODO ANTERIOR: no hay un informe de este cliente en los 3 meses previos a ${periodo}. No menciones resultados de meses anteriores.`;

  let userText =
    `Cliente: ${cliente}\n${textoPlanes(target)}\n` +
    `Mes de la estrategia: ${periodo}. Tiene ${semanas.dias} días. Semanas del calendario: ${semanas.texto}.\n` +
    `Fecha de hoy: ${hoyColombia()}.\n\n` +
    `APUNTES DEL EQUIPO PARA ${periodo.toUpperCase()}\n\n${textoApuntes(apuntes)}\n\n---\n` +
    textoEstrategiaAnterior(estAnterior, mes) + "\n\n---\n" + textoInforme;
  if (modo === "ajustar" && actual) {
    const { version: _v, ...sinVersion } = actual;
    userText += `\n\n---\nESTRATEGIA ACTUAL (la que el equipo ya revisó):\n${JSON.stringify(sinVersion)}\n\n` +
      `AJUSTE PEDIDO (modo ajuste, sección 7):\n${instruccion}`;
  }

  // ── OpenAI ───────────────────────────────────────────────────────────────
  const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY") ?? "";
  if (!OPENAI_API_KEY) return json(500, { error: "Falta configurar OPENAI_API_KEY en los Secrets de Supabase.", ...conFila });
  const model = Deno.env.get("OPENAI_STRATEGY_MODEL") || "gpt-4.1";
  const isReasoning = /^(o\d|gpt-5)/i.test(model);

  const restante = Math.max(MIN_OPENAI_MS, PRESUPUESTO_MS - (Date.now() - inicio));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), restante);
  const tardo = () => {
    console.error("[generate-strategy] OpenAI: tiempo agotado tras", restante, "ms");
    return json(504, { error: `La IA tardó más de ${Math.round(restante / 1000)} segundos y se canceló. Intenta de nuevo; si se repite, acorta los apuntes.`, ...conFila });
  };
  let salida: unknown;
  try {
    let aiRes: Response;
    try {
      aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Authorization": `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          ...(isReasoning ? {} : { temperature: 0.4 }),
          // Una estrategia completa ronda los 3.000 a 6.000 tokens; el tope frena respuestas desbocadas.
          max_completion_tokens: isReasoning ? 20000 : 12000,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: userText },
          ],
        }),
      });
    } catch (e) {
      if (ctrl.signal.aborted) return tardo();
      console.error("[generate-strategy] red OpenAI:", String(e).slice(0, 200));
      return json(502, { error: "No se pudo contactar a OpenAI. Intenta de nuevo.", ...conFila });
    }
    if (!aiRes.ok) {
      let detail = "";
      try { detail = await aiRes.text(); } catch { /* sin detalle */ }
      console.error("[generate-strategy] OpenAI HTTP", aiRes.status, detail.slice(0, 400));
      if (aiRes.status === 401) return json(502, { error: "La clave de OpenAI es inválida o fue revocada.", ...conFila });
      if (aiRes.status === 429) return json(502, { error: "OpenAI está limitando las peticiones (sin crédito o demasiadas seguidas). Intenta en un minuto.", ...conFila });
      if (aiRes.status === 404 || /model_not_found|does not exist/i.test(detail)) {
        return json(502, { error: `El modelo "${model}" no está disponible en tu cuenta de OpenAI. Configura OPENAI_STRATEGY_MODEL en los Secrets de Supabase.`, ...conFila });
      }
      let why = "";
      try { why = String(JSON.parse(detail)?.error?.message ?? "").slice(0, 200); } catch { /* sin detalle */ }
      return json(502, { error: `OpenAI respondió con error ${aiRes.status}${why ? `: ${why}` : "."}`, ...conFila });
    }
    try {
      const ai = await aiRes.json();
      const choice = ai?.choices?.[0];
      if (choice?.finish_reason === "length") {
        return json(502, { error: "La respuesta de la IA se cortó por longitud. Acorta los apuntes e intenta de nuevo.", ...conFila });
      }
      salida = JSON.parse(choice?.message?.content ?? "");
    } catch (e) {
      if (ctrl.signal.aborted) return tardo();
      console.error("[generate-strategy] JSON IA:", String(e).slice(0, 200));
      return json(502, { error: "No se pudo interpretar la respuesta de la IA. Intenta de nuevo.", ...conFila });
    }
  } finally {
    clearTimeout(timer);
  }

  const o = salida && typeof salida === "object" && !Array.isArray(salida) ? salida as Record<string, unknown> : null;
  // El prompt indica responder {"error": "..."} si los apuntes no dan para una estrategia.
  if (o && typeof o.error === "string" && !o.objetivo) {
    return json(422, { error: `La IA necesita más información: ${o.error.slice(0, 400)}`, ...conFila });
  }
  const limpio = normalizar(o);
  if (!limpio) return json(502, { error: "La IA devolvió un formato inesperado. Intenta de nuevo.", ...conFila });

  // ── Guardar: queda como borrador para revisarla antes de publicarla ──────
  const generadaAt = new Date().toISOString();
  const cambios: Record<string, unknown> = {
    contenido: { ...limpio.contenido, mes },
    avisos: limpio.avisos,
    generada_at: generadaAt,
    status: "borrador",
  };
  if (!apuntesGuardados) Object.assign(cambios, { mes, ...apuntes });
  const { error: saveErr } = await supa.from("estrategias").update(cambios).eq("id", id);
  if (saveErr) {
    console.error("[generate-strategy] no se guardó:", saveErr.message);
    if (saveErr.code === "23505") return falloGuardar(saveErr);
    return json(500, { error: "La estrategia se generó pero no se pudo guardar: " + saveErr.message, ...conFila });
  }

  return json(200, {
    id, mes, status: "borrador", era_publicada: eraPublicada,
    contenido: cambios.contenido, avisos: limpio.avisos, generada_at: generadaAt,
    contexto, modelo: model,
  });
});
