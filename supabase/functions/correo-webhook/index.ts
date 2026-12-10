/**
 * correo-webhook — Supabase Edge Function (Deno)
 * ----------------------------------------------------------------------------
 * Recibe los eventos de Resend (webhook) y, cuando llega un correo a
 * comercial@, manda un aviso corto a Gmail: remitente, asunto y enlace al
 * panel, sin el contenido del correo. Los avisos se apagan desde el panel
 * (Firma y ajustes).
 *
 * Seguridad:
 *   - Es pública (verify_jwt = false) porque la llama Resend, pero rechaza todo
 *     lo que no traiga una firma válida de RESEND_WEBHOOK_SECRET.
 *   - Lee los ajustes del correo con la clave de servicio (solo esa tabla).
 *
 * URL para Resend → Webhooks:
 *   https://seeaexvmdvmlbbezuosm.supabase.co/functions/v1/correo-webhook
 * Deploy: npx supabase functions deploy correo-webhook --remote=seeaexvmdvmlbbezuosm --use-api
 */

import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { Resend } from "npm:resend@6.41.0";
import { crearServidorWebhook } from "../_shared/correo/servidor.js";

Deno.serve(crearServidorWebhook({
  obtenerEnv: (nombre: string) => Deno.env.get(nombre),
  Resend,
  createClient,
}));
