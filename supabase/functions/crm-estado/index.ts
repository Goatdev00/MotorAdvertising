/**
 * crm-estado  —  Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * La llama el SERVIDOR del CRM cada pocos minutos para saber qué clientes
 * conservan el acceso según su plan:
 *   { ids: ["<profiles.id>", ...] }  →  { clientes: [{ id, acceso }] }
 *
 * Sin sesión de usuario (verify_jwt = false): la protege la firma del CRM con
 * CRM_SSO_SECRET. Un id inexistente es acceso: false; un fallo de la base es un
 * 500, nunca "false", para no cortarle el servicio a nadie por error.
 * ----------------------------------------------------------------------------
 */
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { claveSecreta } from "../_shared/claves.ts";
import { COLUMNAS_PLANES, esPeticionDelCrm, secretoValido, tieneAccesoCrm } from "../_shared/crm-acceso.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (status: number, obj: Record<string, unknown>): Response =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { error: "metodo_no_permitido" });

  const secreto = secretoValido(Deno.env.get("CRM_SSO_SECRET"));
  if (!secreto) {
    console.error("[crm-estado] falta CRM_SSO_SECRET o tiene menos de 32 caracteres");
    return json(503, { error: "no_disponible" });
  }
  if (!(await esPeticionDelCrm(req.headers.get("Authorization"), secreto))) {
    return json(401, { error: "no_autorizado" });
  }

  let ids: unknown;
  try {
    const raw = await req.text();
    if (raw.length > 20_000) return json(413, { error: "cuerpo_grande" });
    ids = JSON.parse(raw)?.ids;
  } catch {
    return json(400, { error: "cuerpo_invalido" });
  }
  if (!Array.isArray(ids) || ids.length > 200 || !ids.every((i) => typeof i === "string" && UUID.test(i))) {
    return json(400, { error: "ids_invalidos" });
  }
  if (ids.length === 0) return json(200, { clientes: [] });

  const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", claveSecreta(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin
    .from("profiles").select(`id, role, ${COLUMNAS_PLANES}`).in("id", ids);
  if (error || !data) {
    console.error("[crm-estado] no se pudieron leer los perfiles:", error?.message);
    return json(500, { error: "error" });
  }
  const conAcceso = new Set(data.filter(tieneAccesoCrm).map((p) => p.id));
  return json(200, { clientes: ids.map((id) => ({ id, acceso: conAcceso.has(id.toLowerCase()) })) });
});
