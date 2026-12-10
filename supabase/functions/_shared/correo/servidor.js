// Entrada de las funciones del correo: CORS, sesión del administrador y rutas.
// Las funciones (correo/index.ts, correo-webhook/index.ts y
// correo-programador/index.ts) solo importan las dependencias de Deno y llaman a
// estas fábricas; así todo se puede probar con Node.

import { almacenSupabase } from './almacen.js';
import { crearApi } from './api.js';
import { ORIGENES, leerConfig } from './config.js';
import { error } from './http.js';
import { manejarProgramador } from './programados.js';
import { manejarWebhook } from './webhook.js';

const RE_BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const SIN_SESION = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

function cabecerasCors(origen) {
  return {
    'Access-Control-Allow-Origin': ORIGENES.has(origen) ? origen : 'https://motoradvertising.co',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, apikey, x-client-info',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function conCabeceras(respuesta, extra) {
  const r = new Response(respuesta.body, respuesta);
  for (const [k, v] of Object.entries(extra)) r.headers.set(k, v);
  return r;
}

// Ruta relativa a la función: /functions/v1/correo/hilos → /hilos
export function rutaDe(url) {
  return url.pathname.replace(/^.*?\/correo(?=\/|$)/, '').replace(/\/+$/, '') || '/';
}

// Comprueba que el token sea de una sesión vigente del sitio, de un correo
// autorizado y con rol superadmin. Devuelve { usuario } o una Response.
async function comprobarAdministrador(request, config, createClient) {
  const m = RE_BEARER.exec(request.headers.get('Authorization') || '');
  if (!m) return error('Sesión requerida.', 401);
  if (!config.supabaseUrl || !config.supabaseAnonKey) return error('Falta la configuración de Supabase.', 503);

  const supa = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    ...SIN_SESION,
    global: { headers: { Authorization: `Bearer ${m[1]}` } },
  });
  const { data, error: errUsuario } = await supa.auth.getUser(m[1]);
  const usuario = data && data.user;
  // Sin respuesta de Supabase Auth (caído o red) no es una sesión vencida.
  if (errUsuario && (!errUsuario.status || errUsuario.status >= 500)) {
    console.error('Auth getUser:', errUsuario.name, errUsuario.status, errUsuario.message);
    return error('No se pudo comprobar tu cuenta. Inténtalo de nuevo.', 502);
  }
  if (errUsuario || !usuario) return error('Tu sesión terminó. Vuelve a iniciar sesión en el sitio.', 401);

  const correo = String(usuario.email || '').toLowerCase();
  if (!correo || !config.admins.includes(correo)) return error('Esta sección es solo para el administrador.', 403);

  const { data: esAdmin, error: errRol } = await supa.rpc('is_superadmin');
  if (errRol) {
    console.error('is_superadmin:', errRol.code, errRol.message);
    return error('No se pudo comprobar tu cuenta. Inténtalo de nuevo.', 502);
  }
  if (esAdmin !== true) return error('Esta sección es solo para el administrador.', 403);
  return { usuario };
}

// Función `correo`: API del panel (solo el administrador).
export function crearServidorCorreo({ obtenerEnv, Resend, createClient }) {
  return async function (request) {
    const origen = request.headers.get('Origin');
    const cors = cabecerasCors(origen);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    let respuesta;
    try {
      if (origen && !ORIGENES.has(origen)) {
        respuesta = error('Origen no permitido.', 403);
      } else if (request.method !== 'GET' && request.method !== 'POST') {
        respuesta = error('Método no permitido.', 405, { Allow: 'GET, POST, OPTIONS' });
      } else {
        const config = leerConfig(obtenerEnv);
        const acceso = await comprobarAdministrador(request, config, createClient);
        if (acceso instanceof Response) {
          respuesta = acceso;
        } else if (!config.supabaseServiceKey) {
          respuesta = error('Falta la configuración de Supabase.', 503);
        } else {
          // Ajustes y programados se leen con la clave de servicio, y solo después
          // de comprobar arriba que es el administrador. Las tablas no están
          // abiertas a las sesiones del sitio (tampoco a otros superadmin).
          const servicio = createClient(config.supabaseUrl, config.supabaseServiceKey, SIN_SESION);
          const url = new URL(request.url);
          const api = crearApi({ config, Resend, almacen: almacenSupabase(servicio), db: servicio });
          respuesta = await api(request, rutaDe(url), url);
        }
      }
    } catch (e) {
      console.error('Error no controlado:', e && e.message);
      respuesta = error(e && e.estado ? e.message : 'Error interno del correo.', (e && e.estado) || 500);
    }
    return conCabeceras(respuesta, cors);
  };
}

// Función `correo-webhook`: eventos de Resend (los protege la firma, no la sesión).
export function crearServidorWebhook({ obtenerEnv, Resend, createClient }) {
  return async function (request) {
    try {
      const config = leerConfig(obtenerEnv);
      const almacen =
        config.supabaseUrl && config.supabaseServiceKey
          ? almacenSupabase(createClient(config.supabaseUrl, config.supabaseServiceKey, SIN_SESION))
          : null;
      return await manejarWebhook(request, { config, Resend, almacen });
    } catch (e) {
      console.error('Error no controlado en el webhook:', e && e.message);
      return error('Error interno.', 500);
    }
  };
}

// Función `correo-programador`: envía los correos programados vencidos. La llama
// pg_cron cada minuto con un secreto compartido (no hay sesión ni navegador).
export function crearServidorProgramador({ obtenerEnv, Resend, createClient }) {
  return async function (request) {
    try {
      return await manejarProgramador(request, { config: leerConfig(obtenerEnv), Resend, createClient });
    } catch (e) {
      console.error('Error no controlado en el programador:', e && e.message);
      return error(e && e.estado ? e.message : 'Error interno.', (e && e.estado) || 500);
    }
  };
}
