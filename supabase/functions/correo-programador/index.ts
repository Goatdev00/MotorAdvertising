/**
 * correo-programador — Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * Envía los correos programados desde el panel de correo cuando llega su hora.
 * La llama pg_cron cada minuto, solo si hay alguno vencido (ver
 * supabase/setup-correo-programados.sql). Toma hasta 5 por llamada y los envía
 * por Resend Inboxes, igual que el botón «Enviar» del panel.
 *
 * Seguridad:
 *   - Es pública (verify_jwt = false) porque la llama la base de datos, que no
 *     tiene sesión. Rechaza todo lo que no traiga la cabecera
 *     x-programador-secreto igual a CORREO_PROGRAMADOR_SECRETO (el mismo valor
 *     está en Vault como correo_programador_secreto). Rechaza también cualquier
 *     llamada que venga de un navegador (con Origin).
 *   - Ese secreto solo permite pedir que salgan los correos que ya están
 *     vencidos: no deja leer, crear ni cambiar correos.
 *   - RESEND_API_KEY vive SOLO en Supabase Secrets. Usa la clave de servicio
 *     solo para la tabla correo_programados y los ajustes del correo.
 *
 * Código: supabase/functions/_shared/correo/programados.js
 * Deploy: npx supabase functions deploy correo-programador --remote=seeaexvmdvmlbbezuosm --use-api
 */

import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { Resend } from "npm:resend@6.41.0";
import { crearServidorProgramador } from "../_shared/correo/servidor.js";

Deno.serve(crearServidorProgramador({
  obtenerEnv: (nombre: string) => Deno.env.get(nombre),
  Resend,
  createClient,
}));
