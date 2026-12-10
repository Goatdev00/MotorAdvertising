// Configuración del correo leída de los secretos de Supabase (variables de entorno).
// Todo tiene un valor por defecto salvo las claves; ver supabase/functions/correo/README.md.

// Páginas que pueden llamar a la API del panel desde el navegador.
export const ORIGENES = new Set(['https://motoradvertising.co', 'https://www.motoradvertising.co']);

function entero(valor, porDefecto) {
  const n = Number.parseInt(valor, 10);
  return Number.isFinite(n) && n >= 0 ? n : porDefecto;
}

// Claves nuevas de Supabase: el runtime las pone en SUPABASE_PUBLISHABLE_KEYS y
// SUPABASE_SECRET_KEYS como un JSON por nombre de clave ({"default": "sb_..."}).
function claveNueva(json) {
  try {
    const claves = JSON.parse(json || '{}');
    if (!claves || typeof claves !== 'object') return '';
    const valor = claves.default ?? Object.values(claves)[0];
    return typeof valor === 'string' ? valor.trim() : '';
  } catch {
    return '';
  }
}

// `obtener(nombre)` devuelve el valor de una variable (Deno.env.get en Supabase).
export function leerConfig(obtener) {
  const v = (nombre, porDefecto) => {
    const valor = obtener(nombre);
    return valor == null || String(valor).trim() === '' ? porDefecto : String(valor).trim();
  };
  return {
    resendKey: v('RESEND_API_KEY', ''),
    resendBaseUrl: v('RESEND_BASE_URL', ''),
    webhookSecret: v('RESEND_WEBHOOK_SECRET', ''),
    // Secreto compartido con pg_cron para llamar a correo-programador (también está en Vault).
    programadorSecreto: v('CORREO_PROGRAMADOR_SECRETO', ''),
    supabaseUrl: v('SUPABASE_URL', ''),
    // Primero las claves nuevas (sb_publishable / sb_secret). Al desactivar las
    // antiguas (anon y service_role), SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY
    // pueden seguir definidas con un valor que ya no sirve: por eso solo se usan
    // si no están las nuevas.
    supabaseAnonKey: claveNueva(obtener('SUPABASE_PUBLISHABLE_KEYS')) || v('SUPABASE_ANON_KEY', ''),
    supabaseServiceKey: claveNueva(obtener('SUPABASE_SECRET_KEYS')) || v('SUPABASE_SERVICE_ROLE_KEY', ''),
    // Solo entra quien tenga sesión en el sitio, sea superadmin y tenga uno de estos correos.
    admins: v('CORREO_ADMINS', 'motoradvertisingservice@gmail.com')
      .split(',')
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean),
    avisoPara: v('CORREO_AVISO_PARA', 'motoradvertisingservice@gmail.com'),
    avisoDe: v('CORREO_AVISO_DE', 'Avisos Motor Advertising <avisos@motoradvertising.co>'),
    // Si quedan menos de estos correos en el cupo del día, no se manda el aviso.
    avisoReserva: entero(v('CORREO_AVISO_RESERVA', '10'), 10),
    // Límite diario del plan gratuito (solo se usa si Resend no lo informa).
    limiteDiario: entero(v('CORREO_LIMITE_DIARIO', '100'), 100) || 100,
    // El enlace del aviso abre el hilo en este sitio.
    panelUrl: v('CORREO_PANEL_URL', 'https://motoradvertising.co').replace(/\/+$/, ''),
  };
}
