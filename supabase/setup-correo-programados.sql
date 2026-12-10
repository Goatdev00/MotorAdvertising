-- ============================================================================
-- Correos programados del panel de correo — Motor Advertising
-- ----------------------------------------------------------------------------
-- EJECUTAR UNA VEZ en: Supabase Dashboard → SQL Editor → New query → Run
-- (Requiere setup-correo.sql. Es idempotente: se puede volver a ejecutar sin
-- dañar nada. Publica antes las funciones correo, correo-webhook y
-- correo-programador: ver la sección «Correos programados» del README.)
--
-- Antes de ejecutarlo debe existir en Vault el secreto
-- `correo_programador_secreto`, con el mismo valor que el secreto
-- CORREO_PROGRAMADOR_SECRETO de las Edge Functions. Ver la sección
-- «Correos programados» de supabase/functions/correo/README.md. El valor NUNCA
-- va en este archivo ni en el repositorio.
--
-- Qué crea:
--   1. Las extensiones pg_cron (tareas cada minuto) y pg_net (llamadas HTTP).
--   2. La tabla public.correo_programados: un correo por fila, con su hora y el
--      cuerpo ya armado (texto y HTML, con la firma).
--   3. correo_tomar_programados(): toma los vencidos para enviarlos. Solo la
--      puede usar la clave de servicio (la función correo-programador).
--   4. Dos tareas de pg_cron:
--      - correo-programados: cada minuto mira si hay algún correo vencido y,
--        solo entonces, llama a la función correo-programador.
--      - correo-programados-limpieza: cada día borra los ya enviados hace más
--        de 30 días y el historial viejo de estas dos tareas.
--
-- Acceso: solo las Edge Functions, con la clave de servicio.
--   - `correo` (el panel), después de comprobar que es el administrador
--     (CORREO_ADMINS y superadmin). Ahí se validan los destinatarios, el
--     asunto, la hora y el máximo de programados.
--   - `correo-programador`, después de comprobar su secreto.
--   - Las sesiones del sitio (anon y authenticated, también otros superadmin)
--     no tienen ningún permiso sobre la tabla, ni con la API REST directa.
-- ============================================================================

-- ── 1. Extensiones ──────────────────────────────────────────────────────────
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
create extension if not exists pg_net with schema extensions;

-- ── 2. Tabla ────────────────────────────────────────────────────────────────
create table if not exists public.correo_programados (
  id                uuid primary key default gen_random_uuid(),
  -- Clave que manda el panel: si reintenta tras un corte de red, no se duplica.
  clave             text not null unique check (clave ~ '^[A-Za-z0-9-]{8,64}$'),
  -- Base de las claves de idempotencia de Resend. Cambia al editar el correo.
  clave_envio       uuid not null default gen_random_uuid(),
  bandeja           text not null check (bandeja ~ '^[A-Za-z0-9_-]{1,100}$'),
  modo              text not null check (modo in ('nuevo', 'responder', 'responder_todos', 'reenviar')),
  hilo              text check (hilo ~ '^[A-Za-z0-9_-]{1,100}$'),
  correo            text check (correo ~ '^[A-Za-z0-9_-]{1,100}$'),
  para              text[] not null default '{}' check (cardinality(para) <= 10),
  cc                text[] not null default '{}' check (cardinality(cc) <= 10),
  cco               text[] not null default '{}' check (cardinality(cco) <= 10),
  -- Destinatarios tal como se muestran en el panel (en las respuestas los fija Resend).
  resumen_para      text not null default '' check (char_length(resumen_para) <= 1000),
  asunto            text not null default '' check (char_length(asunto) <= 300),
  mensaje           text not null check (char_length(mensaje) between 1 and 50000),
  extracto          text not null default '' check (char_length(extracto) <= 200),
  firma             boolean not null default true,
  cita              jsonb,
  -- Cuerpo final (texto y HTML con firma y cita): se arma al programar o editar.
  cuerpo_texto      text not null check (char_length(cuerpo_texto) <= 500000),
  cuerpo_html       text not null check (char_length(cuerpo_html) <= 2000000),
  programado_para   timestamptz not null,
  -- Cuándo se intenta: la hora elegida o la del próximo reintento.
  siguiente_intento timestamptz not null,
  estado            text not null default 'pendiente'
                    check (estado in ('pendiente', 'enviando', 'enviado', 'fallido')),
  intentos          integer not null default 0 check (intentos >= 0),
  -- Primer intento con las claves actuales que pudo haber salido (Resend no
  -- respondió o falló de su lado): respuestas y reenvíos no se reintentan solos
  -- pasado un día (Resend recuerda las claves 24 horas). Lo marca la función.
  primer_intento    timestamptz,
  bloqueado_hasta   timestamptz,
  borrador_id       text,
  ultimo_error      text check (char_length(ultimo_error) <= 500),
  enviado_id        text,
  enviado_en        timestamptz,
  creado            timestamptz not null default now(),
  actualizado       timestamptz not null default now(),
  check (modo = 'nuevo' or (hilo is not null and correo is not null)),
  check (cardinality(para) + cardinality(cc) + cardinality(cco) <= 10)
);

-- Columnas agregadas después de la primera versión (si la tabla ya existía).
alter table public.correo_programados add column if not exists primer_intento timestamptz;

create index if not exists correo_programados_vencidos
  on public.correo_programados (siguiente_intento) where estado = 'pendiente';
create index if not exists correo_programados_bloqueados
  on public.correo_programados (bloqueado_hasta) where estado = 'enviando';
create index if not exists correo_programados_abiertos
  on public.correo_programados (bandeja, programado_para) where estado in ('pendiente', 'enviando', 'fallido');
create index if not exists correo_programados_hilo
  on public.correo_programados (bandeja, hilo) where hilo is not null and estado in ('pendiente', 'enviando', 'fallido');

-- RLS activo y sin políticas: aunque alguien diera permisos por error, las
-- sesiones del sitio no verían ninguna fila. La clave de servicio no pasa por RLS.
alter table public.correo_programados enable row level security;

revoke all on public.correo_programados from anon;
revoke all on public.correo_programados from authenticated;
-- Supabase suele darlo por defecto; se deja explícito por si el proyecto no
-- expone las tablas nuevas.
grant select, insert, update, delete on public.correo_programados to service_role;

-- Política de una versión anterior (dejaba entrar a cualquier superadmin).
drop policy if exists "correo programados: solo superadmin" on public.correo_programados;

-- ── 3. Tomar los vencidos (programador) ─────────────────────────────────────
-- Pasa a 'enviando' hasta `limite` correos vencidos (o los que quedaron
-- 'enviando' más de 3 minutos porque la función se cortó) y los devuelve.
-- FOR UPDATE SKIP LOCKED: si dos llamadas coinciden, nunca toman el mismo correo.
create or replace function public.correo_tomar_programados(limite integer default 5)
returns setof public.correo_programados
language sql
set search_path = ''
as $$
  update public.correo_programados p
     set estado = 'enviando',
         intentos = p.intentos + 1,
         bloqueado_hasta = now() + interval '3 minutes',
         actualizado = now()
   where p.id in (
     select q.id
       from public.correo_programados q
      where (q.estado = 'pendiente' and q.siguiente_intento <= now())
         or (q.estado = 'enviando' and (q.bloqueado_hasta is null or q.bloqueado_hasta < now()))
      order by q.siguiente_intento
      limit greatest(1, least(coalesce(limite, 5), 20))
      for update skip locked
   )
  returning p.*;
$$;

revoke all on function public.correo_tomar_programados(integer) from public;
revoke all on function public.correo_tomar_programados(integer) from anon;
revoke all on function public.correo_tomar_programados(integer) from authenticated;
grant execute on function public.correo_tomar_programados(integer) to service_role;

-- ── 4. Tareas de pg_cron ────────────────────────────────────────────────────
-- cron.schedule con un nombre que ya existe reemplaza la tarea (idempotente).
-- La llamada solo sale si hay algo vencido: el resto del tiempo no se invoca la
-- función. El secreto se lee de Vault en cada llamada.
select cron.schedule(
  'correo-programados',
  '* * * * *',
  $cron$
  select net.http_post(
    url := 'https://seeaexvmdvmlbbezuosm.supabase.co/functions/v1/correo-programador',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-programador-secreto',
      (select decrypted_secret from vault.decrypted_secrets where name = 'correo_programador_secreto' limit 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  where exists (
          select 1 from public.correo_programados
           where (estado = 'pendiente' and siguiente_intento <= now())
              or (estado = 'enviando' and (bloqueado_hasta is null or bloqueado_hasta < now()))
        )
    and exists (select 1 from vault.decrypted_secrets where name = 'correo_programador_secreto');
  $cron$
);

select cron.schedule(
  'correo-programados-limpieza',
  '17 9 * * *',
  $cron$
  do $limpieza$
  begin
    delete from public.correo_programados
     where estado = 'enviado' and enviado_en < now() - interval '30 days';
    delete from cron.job_run_details
     where end_time < now() - interval '7 days'
       and jobid in (select jobid from cron.job where jobname in ('correo-programados', 'correo-programados-limpieza'));
  end
  $limpieza$;
  $cron$
);

-- Para comprobar:
--   select jobname, schedule, active from cron.job where jobname like 'correo-programados%';
--   select status, return_message, start_time from cron.job_run_details
--    where jobid = (select jobid from cron.job where jobname = 'correo-programados')
--    order by start_time desc limit 5;
