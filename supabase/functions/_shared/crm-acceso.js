// Acceso al CRM (app.motoradvertising.co) con la cuenta de la web.
//
// La regla de quién entra vive SOLO aquí: la usan crm-acceso (emite el ticket)
// y crm-estado (el CRM pregunta si el plan sigue vigente). El navegador tiene
// una copia en assets/js/auth.js solo para mostrar u ocultar botones: si
// cambias los planes, cámbialos en los dos sitios.
//
// La web y el CRM comparten el secreto CRM_SSO_SECRET (Supabase Secrets y
// Railway). Nunca va en el repositorio ni en el navegador.

export const PLANES_CRM = ["webs_elite", "mkt_elite"];
// Columnas de profiles que necesita esta regla (cada cliente tiene un plan de
// Marketing y uno de Web, cada uno con su estado).
export const COLUMNAS_PLANES = "plan_mkt, plan_mkt_status, plan_web, plan_web_status";
const WEB = "motoradvertising.co";
const CRM = "app.motoradvertising.co";
const TICKET_SEGUNDOS = 60;
const MARGEN_RELOJ = 30;

// El plan Elite activo que le da el CRM (primero el de Marketing), o null.
export function planCrm(perfil) {
  if (!perfil) return null;
  if (perfil.plan_mkt_status === "activo" && PLANES_CRM.includes(perfil.plan_mkt)) return perfil.plan_mkt;
  if (perfil.plan_web_status === "activo" && PLANES_CRM.includes(perfil.plan_web)) return perfil.plan_web;
  return null;
}

export function tieneAccesoCrm(perfil) {
  if (!perfil) return false;
  if (perfil.role === "superadmin") return true;
  return perfil.role === "empresa" && planCrm(perfil) !== null;
}

// "" = sin configurar o demasiado corto: las funciones fallan cerradas.
export function secretoValido(valor) {
  const s = (valor || "").trim();
  return s.length >= 32 ? s : "";
}

const texto = new TextEncoder();

function aBase64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function deBase64url(s) {
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}
function llave(secreto, uso) {
  return crypto.subtle.importKey("raw", texto.encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, [uso]);
}

export async function firmarJwt(datos, secreto) {
  const parte = (o) => aBase64url(texto.encode(JSON.stringify(o)));
  const cuerpo = `${parte({ alg: "HS256", typ: "JWT" })}.${parte(datos)}`;
  const firma = await crypto.subtle.sign("HMAC", await llave(secreto, "sign"), texto.encode(cuerpo));
  return `${cuerpo}.${aBase64url(new Uint8Array(firma))}`;
}

export function crearTicket(perfil, secreto, ahora = Math.floor(Date.now() / 1000)) {
  return firmarJwt({
    iss: WEB,
    aud: CRM,
    sub: perfil.id,
    email: perfil.email || "",
    name: perfil.full_name || "",
    role: perfil.role === "superadmin" ? "agencia" : "cliente",
    // Un solo plan, como siempre lo recibió el CRM: el que le da el acceso.
    plan: planCrm(perfil) || perfil.plan_mkt || perfil.plan_web || null,
    iat: ahora,
    exp: ahora + TICKET_SEGUNDOS,
    jti: crypto.randomUUID(),
  }, secreto);
}

// ¿La petición de estado la firmó el CRM, y hace menos de un minuto?
export async function esPeticionDelCrm(autorizacion, secreto, ahora = Math.floor(Date.now() / 1000)) {
  const partes = /^Bearer (\S+)$/.exec(autorizacion || "")?.[1].split(".") ?? [];
  if (partes.length !== 3) return false;
  try {
    const valida = await crypto.subtle.verify(
      "HMAC", await llave(secreto, "verify"), deBase64url(partes[2]), texto.encode(`${partes[0]}.${partes[1]}`),
    );
    if (!valida) return false;
    const leer = (p) => JSON.parse(new TextDecoder().decode(deBase64url(p)));
    const d = leer(partes[1]);
    return leer(partes[0]).alg === "HS256" && d.iss === CRM && d.aud === "crm-estado" &&
      Number.isInteger(d.iat) && Number.isInteger(d.exp) &&
      d.exp - d.iat <= TICKET_SEGUNDOS && d.iat <= ahora + MARGEN_RELOJ && d.exp + MARGEN_RELOJ >= ahora;
  } catch {
    return false;
  }
}
