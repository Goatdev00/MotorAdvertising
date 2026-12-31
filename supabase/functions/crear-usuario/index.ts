/**
 * crear-usuario  —  Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * Crea un usuario nuevo desde Gestión (solo superadmin):
 *   POST https://<proyecto>.supabase.co/functions/v1/crear-usuario
 *   { email, full_name, role: "empresa"|"empleado",
 *     plan_mkt, plan_mkt_status, plan_web, plan_web_status, notes }
 *   Cada cliente puede tener un plan de Marketing y uno de Web; las fechas de
 *   inicio y de activación las pone la base (trigger profiles_planes).
 *
 * - La cuenta se crea con el correo ya confirmado y SIN contraseña. El usuario entra
 *   con «Continuar con Google» usando ese correo: Supabase une su cuenta de Google a
 *   esta misma cuenta (vinculación automática por correo confirmado), así que llega
 *   con el rol, el plan y todo lo que el superadmin ya le haya preparado.
 * - No se envía ningún correo: el superadmin le avisa al usuario.
 * - El perfil lo crea el trigger handle_new_user (rol 'pendiente'); aquí se completa
 *   con la clave de servicio. Si eso falla, se borra la cuenta recién creada para no
 *   dejar usuarios a medias.
 * - Seguridad: verify_jwt = true (config.toml) y aquí se re-verifica que quien llama
 *   sea superadmin. No se puede crear otro superadmin desde aquí.
 * ----------------------------------------------------------------------------
 */
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { clavePublica, claveSecreta } from "../_shared/claves.ts";

const ALLOWED_ORIGINS = new Set<string>([
  "https://motoradvertising.co",
  "https://www.motoradvertising.co",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
]);

const ROLES = new Set(["empresa", "empleado"]);
const PLANES_MKT = new Set(["mkt_inicial", "mkt_crecimiento", "mkt_elite"]);
const PLANES_WEB = new Set(["webs_inicial", "webs_crecimiento", "webs_elite"]);
const ESTADOS = new Set(["sin_plan", "activo", "pausado", "cancelado"]);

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

const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");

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

  // ── Auth: sesión válida y rol superadmin ──────────────────────────────────
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return json(401, { error: "Sesión requerida." });
  }
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const supa = createClient(url, clavePublica(), {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await supa.auth.getUser();
  if (userErr || !userData?.user) {
    return json(401, { error: "Sesión inválida o vencida." });
  }
  const { data: me, error: meErr } = await supa
    .from("profiles").select("role").eq("id", userData.user.id).maybeSingle();
  if (meErr || !me || me.role !== "superadmin") {
    return json(403, { error: "Solo Motor Advertising puede crear usuarios." });
  }

  // ── Datos ───────────────────────────────────────────────────────────────────
  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 20_000) return json(413, { error: "Cuerpo demasiado grande." });
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("no es un objeto");
    body = parsed as Record<string, unknown>;
  } catch {
    return json(400, { error: "Cuerpo inválido." });
  }

  const email = texto(body.email).toLowerCase();
  const fullName = texto(body.full_name).replace(/\s+/g, " ");
  const role = texto(body.role) || "empresa";
  const planMkt = texto(body.plan_mkt) || null;
  const planWeb = texto(body.plan_web) || null;
  // Sin plan no hay estado (la base también lo deja así).
  const planMktStatus = planMkt ? texto(body.plan_mkt_status) || "sin_plan" : "sin_plan";
  const planWebStatus = planWeb ? texto(body.plan_web_status) || "sin_plan" : "sin_plan";
  const notes = typeof body.notes === "string" ? body.notes.trim() : "";

  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(400, { error: "Escribe un correo válido." });
  }
  if (!fullName) return json(400, { error: "Escribe el nombre del usuario o de la empresa." });
  if (fullName.length > 120) return json(400, { error: "El nombre es demasiado largo (máximo 120 caracteres)." });
  if (!ROLES.has(role)) return json(400, { error: "El rol debe ser Empresa o Empleado." });
  if (planMkt !== null && !PLANES_MKT.has(planMkt)) return json(400, { error: "Plan de Marketing no válido." });
  if (planWeb !== null && !PLANES_WEB.has(planWeb)) return json(400, { error: "Plan de Web no válido." });
  if (!ESTADOS.has(planMktStatus) || !ESTADOS.has(planWebStatus)) return json(400, { error: "Estado de suscripción no válido." });
  if (notes.length > 2000) return json(400, { error: "Las notas son demasiado largas (máximo 2000 caracteres)." });

  // ── Crear ─────────────────────────────────────────────────────────────────
  const admin = createClient(url, claveSecreta(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Supabase guarda los correos en minúsculas (y el perfil copia el de la cuenta).
  const { data: previo, error: previoErr } = await admin
    .from("profiles").select("id").eq("email", email).limit(1);
  if (previoErr) {
    console.error("[crear-usuario] no se pudo revisar si el correo existe:", previoErr.message);
    return json(500, { error: "No se pudo crear el usuario. Intenta de nuevo." });
  }
  if (previo && previo.length) {
    return json(409, { error: "Ya existe un usuario con ese correo." });
  }

  const { data: creado, error: crearErr } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  if (crearErr || !creado?.user) {
    const yaExiste = crearErr && ((crearErr as { code?: string }).code === "email_exists" ||
      /already (been )?registered|already exists/i.test(crearErr.message ?? ""));
    if (yaExiste) return json(409, { error: "Ya existe un usuario con ese correo." });
    console.error("[crear-usuario] createUser falló:", crearErr?.message);
    return json(500, { error: "No se pudo crear el usuario. Intenta de nuevo." });
  }
  const nuevoId = creado.user.id;

  const { data: perfil, error: perfilErr } = await admin
    .from("profiles")
    .upsert({
      id: nuevoId,
      email,
      full_name: fullName,
      role,
      plan_mkt: planMkt,
      plan_mkt_status: planMktStatus,
      plan_web: planWeb,
      plan_web_status: planWebStatus,
      notes,
    }, { onConflict: "id" })
    .select("*")
    .single();
  if (perfilErr || !perfil) {
    console.error("[crear-usuario] no se pudo guardar el perfil:", perfilErr?.message);
    const { error: borrarErr } = await admin.auth.admin.deleteUser(nuevoId);
    if (borrarErr) console.error("[crear-usuario] y no se pudo deshacer la cuenta", nuevoId, borrarErr.message);
    return json(500, { error: "No se pudo crear el usuario. Intenta de nuevo." });
  }

  console.log(`[crear-usuario] ${userData.user.id} creó ${nuevoId} (${role})`);
  return json(201, { usuario: perfil });
});
