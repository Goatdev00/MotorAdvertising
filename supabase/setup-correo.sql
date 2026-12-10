-- ============================================================================
-- Panel de correo (comercial@motoradvertising.co) — Motor Advertising
-- ----------------------------------------------------------------------------
-- EJECUTAR UNA VEZ en: Supabase Dashboard → SQL Editor → New query → Run
-- (Es idempotente. Si actualizas una instalación anterior, publica antes la
-- función `correo` nueva: la anterior leía esta tabla con la sesión del sitio.)
--
-- Guarda los ajustes del panel /admin/correo/:
--   firma           nombre, cargo, web y WhatsApp que van al final de los correos
--   avisos          { "activos": true|false } — aviso a Gmail cuando llega un correo
--   cuota_cabecera  último dato de cupo diario que informó Resend (respaldo)
--
-- Los correos NO se guardan aquí: viven en Resend (Inboxes).
--
-- Acceso: solo las Edge Functions, con la clave de servicio.
--   - `correo` (el panel), después de comprobar que es el administrador
--     (CORREO_ADMINS y superadmin).
--   - `correo-webhook` y `correo-programador` (avisos y cupo del día).
--   - Las sesiones del sitio (anon y authenticated, también otros superadmin)
--     no tienen ningún permiso sobre la tabla.
-- ============================================================================

create table if not exists public.correo_ajustes (
  clave       text primary key
              check (clave in ('firma', 'avisos', 'cuota_cabecera')),
  valor       jsonb not null,
  actualizado timestamptz not null default now()
);

-- RLS activo y sin políticas: la clave de servicio no pasa por RLS y las
-- sesiones del sitio no ven ninguna fila.
alter table public.correo_ajustes enable row level security;

revoke all on public.correo_ajustes from anon;
revoke all on public.correo_ajustes from authenticated;
grant select, insert, update on public.correo_ajustes to service_role;

-- Política de una versión anterior (dejaba entrar a cualquier superadmin).
drop policy if exists "correo ajustes: solo superadmin" on public.correo_ajustes;
