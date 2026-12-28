// Claves de Supabase para crear-usuario, generate-proposal y generate-report.
//
// Primero las claves nuevas (sb_publishable_... y sb_secret_...). El runtime las pone en
// SUPABASE_PUBLISHABLE_KEYS y SUPABASE_SECRET_KEYS como un JSON por nombre de clave
// ({"default": "sb_..."}). Las antiguas (anon y service_role) solo se usan si faltan las
// nuevas: cuando Supabase las desactive, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY
// pueden seguir definidas con un valor que ya no sirve.
//
// Es el mismo criterio que usa el panel de correo en _shared/correo/config.js.

function claveNueva(json: string | undefined): string {
  try {
    const claves = JSON.parse(json || "{}");
    if (!claves || typeof claves !== "object") return "";
    const valor = claves.default ?? Object.values(claves)[0];
    return typeof valor === "string" ? valor.trim() : "";
  } catch {
    return "";
  }
}

function elegir(nueva: string, antigua: string): string {
  return claveNueva(Deno.env.get(nueva)) || (Deno.env.get(antigua) ?? "").trim();
}

// Para leer con la sesión del usuario: con ella se aplican las reglas (RLS) de la base.
export function clavePublica(): string {
  return elegir("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
}

// Clave de servicio: salta las reglas de la base. Solo después de comprobar que es superadmin.
export function claveSecreta(): string {
  return elegir("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
}
