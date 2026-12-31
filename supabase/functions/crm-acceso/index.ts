/**
 * crm-acceso  —  Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * Entrada al CRM sin segundo login. La llama /paginas/crm/ con la sesión del
 * usuario y devuelve { ticket }: un pase firmado de 60 segundos que el navegador
 * envía por POST a https://app.motoradvertising.co/api/auth/sso.
 *
 * Rol y plan se leen SIEMPRE de la base; no se acepta nada del navegador.
 * Secret necesario: CRM_SSO_SECRET (el mismo valor que en Railway).
 * ----------------------------------------------------------------------------
 */
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { clavePublica } from "../_shared/claves.ts";
import { COLUMNAS_PLANES, crearTicket, secretoValido, tieneAccesoCrm } from "../_shared/crm-acceso.js";

const ALLOWED_ORIGINS = new Set<string>([
  "https://motoradvertising.co",
  "https://www.motoradvertising.co",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
]);

Deno.serve(async (req: Request): Promise<Response> => {
  const origin = req.headers.get("Origin") ?? "";
  const headers: Record<string, string> = {
    "Vary": "Origin",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
    "Access-Control-Max-Age": "86400",
  };
  if (ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;

  const json = (status: number, obj: Record<string, unknown>): Response =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
    });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (!ALLOWED_ORIGINS.has(origin)) return json(403, { error: "origen_no_permitido" });
  if (req.method !== "POST") return json(405, { error: "metodo_no_permitido" });

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return json(401, { error: "sin_sesion" });

  const secreto = secretoValido(Deno.env.get("CRM_SSO_SECRET"));
  if (!secreto) {
    console.error("[crm-acceso] falta CRM_SSO_SECRET o tiene menos de 32 caracteres");
    return json(503, { error: "no_disponible" });
  }

  const supa = createClient(Deno.env.get("SUPABASE_URL") ?? "", clavePublica(), {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error: userErr } = await supa.auth.getUser();
  if (userErr || !data?.user) return json(401, { error: "sin_sesion" });
  if (!data.user.email_confirmed_at) return json(403, { error: "sin_acceso" });

  const { data: perfil, error: perfilErr } = await supa
    .from("profiles").select(`id, email, full_name, role, ${COLUMNAS_PLANES}`)
    .eq("id", data.user.id).maybeSingle();
  if (perfilErr) {
    console.error("[crm-acceso] no se pudo leer el perfil:", perfilErr.message);
    return json(500, { error: "error" });
  }
  if (!tieneAccesoCrm(perfil)) return json(403, { error: "sin_acceso" });

  return json(200, { ticket: await crearTicket(perfil, secreto) });
});
