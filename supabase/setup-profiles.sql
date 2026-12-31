-- ============================================================================
-- Perfiles y roles de Motor Advertising
-- ----------------------------------------------------------------------------
-- EJECUTAR UNA VEZ en: Supabase Dashboard → SQL Editor → New query → pegar → Run
-- (Es idempotente: se puede volver a ejecutar sin romper nada.)
--
-- Qué crea:
--   - Tabla public.profiles: un perfil por usuario registrado.
--   - Trigger que crea el perfil automáticamente al registrarse (email o Google).
--     El correo de Motor (motoradvertisingservice@gmail.com) queda como superadmin;
--     todos los demás quedan en rol 'pendiente' hasta que el superadmin los apruebe.
--   - Políticas RLS: cada usuario solo ve su propio perfil; el superadmin ve y
--     edita todos. Un usuario normal NO puede cambiarse el rol ni sus planes
--     (bloqueado por trigger de guardia + permisos de columna).
--   - Dos planes por cliente (desde 2026-12-31): uno de Marketing (plan_mkt) y
--     uno de Web (plan_web), cada uno con su estado y sus fechas de inicio y
--     de activación, que se llenan solas (sección 1b).
-- ============================================================================

-- ── 1. Tabla ────────────────────────────────────────────────────────────────
create table if not exists public.profiles (
  id             uuid primary key references auth.users(id) on delete cascade,
  email          text not null,
  full_name      text not null default '',
  requested_role text check (requested_role in ('empresa', 'empleado')),
  role           text not null default 'pendiente'
                 check (role in ('pendiente', 'superadmin', 'empresa', 'empleado')),
  notes          text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- ── 1b. Planes: uno de Marketing y uno de Web ───────────────────────────────
-- Cada uno con su estado. Inicio = el día en que se le asignó ese plan;
-- activación = el último día en que su estado pasó a Activo. Las dos se
-- llenan solas (trigger profiles_planes) y el superadmin puede corregirlas.
alter table public.profiles
  add column if not exists plan_mkt            text,
  add column if not exists plan_mkt_status     text not null default 'sin_plan',
  add column if not exists plan_mkt_inicio     date,
  add column if not exists plan_mkt_activacion date,
  add column if not exists plan_web            text,
  add column if not exists plan_web_status     text not null default 'sin_plan',
  add column if not exists plan_web_inicio     date,
  add column if not exists plan_web_activacion date;

alter table public.profiles drop constraint if exists profiles_plan_mkt_check;
alter table public.profiles add constraint profiles_plan_mkt_check
  check (plan_mkt in ('mkt_inicial', 'mkt_crecimiento', 'mkt_elite'));
alter table public.profiles drop constraint if exists profiles_plan_web_check;
alter table public.profiles add constraint profiles_plan_web_check
  check (plan_web in ('webs_inicial', 'webs_crecimiento', 'webs_elite'));
alter table public.profiles drop constraint if exists profiles_plan_mkt_status_check;
alter table public.profiles add constraint profiles_plan_mkt_status_check
  check (plan_mkt_status in ('sin_plan', 'activo', 'pausado', 'cancelado'));
alter table public.profiles drop constraint if exists profiles_plan_web_status_check;
alter table public.profiles add constraint profiles_plan_web_status_check
  check (plan_web_status in ('sin_plan', 'activo', 'pausado', 'cancelado'));

-- Antes había un solo plan (columnas plan y plan_status): pasa a su lugar.
-- Las columnas viejas las borra quitar-plan-unico.sql, cuando ya nada las use.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'profiles' and column_name = 'plan') then
    update public.profiles set plan_mkt = plan, plan_mkt_status = plan_status
      where plan like 'mkt\_%' and plan_mkt is null;
    update public.profiles set plan_web = plan, plan_web_status = plan_status
      where plan like 'webs\_%' and plan_web is null;
  end if;
end $$;

-- Sin plan no hay estado ni fechas (el trigger lo deja así; esto lo asegura).
alter table public.profiles drop constraint if exists profiles_plan_mkt_vacio;
alter table public.profiles add constraint profiles_plan_mkt_vacio check (
  plan_mkt is not null or (plan_mkt_status = 'sin_plan' and plan_mkt_inicio is null and plan_mkt_activacion is null));
alter table public.profiles drop constraint if exists profiles_plan_web_vacio;
alter table public.profiles add constraint profiles_plan_web_vacio check (
  plan_web is not null or (plan_web_status = 'sin_plan' and plan_web_inicio is null and plan_web_activacion is null));

-- Fechas automáticas, con la fecha de Colombia. Si en el mismo cambio se
-- escribió la fecha a mano, se respeta la escrita.
create or replace function public.profiles_planes() returns trigger
language plpgsql set search_path = public as $$
declare
  hoy date := (now() at time zone 'America/Bogota')::date;
begin
  -- Marketing
  if new.plan_mkt is null then
    new.plan_mkt_status := 'sin_plan';
    new.plan_mkt_inicio := null;
    new.plan_mkt_activacion := null;
  elsif tg_op = 'INSERT' then
    new.plan_mkt_inicio := coalesce(new.plan_mkt_inicio, hoy);
    if new.plan_mkt_status = 'activo' then
      new.plan_mkt_activacion := coalesce(new.plan_mkt_activacion, hoy);
    end if;
  else
    -- Plan nuevo o distinto: empieza hoy.
    if new.plan_mkt is distinct from old.plan_mkt
       and new.plan_mkt_inicio is not distinct from old.plan_mkt_inicio then
      new.plan_mkt_inicio := hoy;
    end if;
    -- Pasa a Activo, o cambia de plan estando activo: se activó hoy.
    if new.plan_mkt_status = 'activo'
       and (old.plan_mkt_status is distinct from 'activo' or new.plan_mkt is distinct from old.plan_mkt)
       and new.plan_mkt_activacion is not distinct from old.plan_mkt_activacion then
      new.plan_mkt_activacion := hoy;
    end if;
  end if;

  -- Web
  if new.plan_web is null then
    new.plan_web_status := 'sin_plan';
    new.plan_web_inicio := null;
    new.plan_web_activacion := null;
  elsif tg_op = 'INSERT' then
    new.plan_web_inicio := coalesce(new.plan_web_inicio, hoy);
    if new.plan_web_status = 'activo' then
      new.plan_web_activacion := coalesce(new.plan_web_activacion, hoy);
    end if;
  else
    if new.plan_web is distinct from old.plan_web
       and new.plan_web_inicio is not distinct from old.plan_web_inicio then
      new.plan_web_inicio := hoy;
    end if;
    if new.plan_web_status = 'activo'
       and (old.plan_web_status is distinct from 'activo' or new.plan_web is distinct from old.plan_web)
       and new.plan_web_activacion is not distinct from old.plan_web_activacion then
      new.plan_web_activacion := hoy;
    end if;
  end if;
  return new;
end $$;

-- Corre después de profiles_guard (los triggers van en orden alfabético).
drop trigger if exists profiles_planes on public.profiles;
create trigger profiles_planes
  before insert or update on public.profiles
  for each row execute function public.profiles_planes();

-- ── 1c. Notas del cliente en su estrategia ──────────────────────────────────
-- Si el cliente puede dejar notas en las secciones de su estrategia mensual
-- (tabla estrategia_notas, setup-estrategia-notas.sql). Solo el superadmin la
-- cambia, desde Gestión → Perfil de usuario.
alter table public.profiles
  add column if not exists notas_estrategia boolean not null default true;

-- Un solo perfil por correo: impide que alguien cree una fila "duplicada"
-- con el correo de Motor para intentar colarse como superadmin.
create unique index if not exists profiles_email_lower_idx
  on public.profiles (lower(email));

-- ── 2. updated_at automático ────────────────────────────────────────────────
create or replace function public.profiles_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.profiles_touch();

-- ── 3. Crear perfil al registrarse ──────────────────────────────────────────
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, requested_role, role)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', ''),
    case when new.raw_user_meta_data->>'requested_role' in ('empresa', 'empleado')
         then new.raw_user_meta_data->>'requested_role' end,
    -- Superadmin SOLO si el correo es el de Motor Y entró por Google (que
    -- verifica la propiedad del correo). Así nadie puede reclamar el rol
    -- registrándose con ese correo por email/contraseña.
    case when lower(coalesce(new.email, '')) = 'motoradvertisingservice@gmail.com'
              and coalesce(new.raw_app_meta_data->>'provider', '') = 'google'
         then 'superadmin' else 'pendiente' end
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ── 4. Backfill: usuarios que ya existían antes de esta tabla ───────────────
insert into public.profiles (id, email, full_name, requested_role, role)
select u.id,
       coalesce(u.email, ''),
       coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''),
       case when u.raw_user_meta_data->>'requested_role' in ('empresa', 'empleado')
            then u.raw_user_meta_data->>'requested_role' end,
       case when lower(coalesce(u.email, '')) = 'motoradvertisingservice@gmail.com'
                 and coalesce(u.raw_app_meta_data->>'provider', '') = 'google'
            then 'superadmin' else 'pendiente' end
from auth.users u
on conflict (id) do nothing;

-- Asegurar el superadmin aunque la cuenta ya existiera (solo la cuenta de
-- Google real de Motor, verificada por el proveedor).
update public.profiles p
set role = 'superadmin'
from auth.users u
where p.id = u.id
  and lower(p.email) = 'motoradvertisingservice@gmail.com'
  and coalesce(u.raw_app_meta_data->>'provider', '') = 'google';

-- ── 5. Helper sin recursión para las políticas ──────────────────────────────
create or replace function public.is_superadmin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'superadmin'
  );
$$;

-- ── 6. Guardia: un usuario normal no puede cambiarse rol/planes/notas ───────
create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Contextos administrativos (service role / SQL editor) pasan directo.
  if auth.uid() is null then
    return new;
  end if;
  if not public.is_superadmin() then
    if new.role                   is distinct from old.role
       or new.email               is distinct from old.email
       or new.notes               is distinct from old.notes
       or new.plan_mkt            is distinct from old.plan_mkt
       or new.plan_mkt_status     is distinct from old.plan_mkt_status
       or new.plan_mkt_inicio     is distinct from old.plan_mkt_inicio
       or new.plan_mkt_activacion is distinct from old.plan_mkt_activacion
       or new.plan_web            is distinct from old.plan_web
       or new.plan_web_status     is distinct from old.plan_web_status
       or new.plan_web_inicio     is distinct from old.plan_web_inicio
       or new.plan_web_activacion is distinct from old.plan_web_activacion
       or new.notas_estrategia    is distinct from old.notas_estrategia then
      raise exception 'No autorizado: solo Motor Advertising puede cambiar rol o plan.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard
  before update on public.profiles
  for each row execute function public.profiles_guard();

-- ── 7. RLS ──────────────────────────────────────────────────────────────────
alter table public.profiles enable row level security;

drop policy if exists "leer mi perfil" on public.profiles;
create policy "leer mi perfil" on public.profiles
  for select using (auth.uid() = id);

drop policy if exists "superadmin lee todo" on public.profiles;
create policy "superadmin lee todo" on public.profiles
  for select using (public.is_superadmin());

drop policy if exists "crear mi perfil" on public.profiles;
create policy "crear mi perfil" on public.profiles
  for insert with check (
    auth.uid() = id
    and role = 'pendiente'
    -- El correo debe ser el del propio usuario (el del token verificado),
    -- no uno escrito a mano: evita falsear el email al crear el perfil.
    and lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "actualizar mi perfil" on public.profiles;
create policy "actualizar mi perfil" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "superadmin actualiza todo" on public.profiles;
create policy "superadmin actualiza todo" on public.profiles
  for update using (public.is_superadmin()) with check (public.is_superadmin());

-- ── 8. Permisos de columna ──────────────────────────────────────────────────
revoke all on public.profiles from anon;
revoke insert, update, delete on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant insert (id, email, full_name, requested_role) on public.profiles to authenticated;
-- Las columnas viejas plan y plan_status ya no se listan: el revoke de arriba
-- les quita el permiso de edición mientras existan.
grant update (full_name, requested_role, role, notes,
              plan_mkt, plan_mkt_status, plan_mkt_inicio, plan_mkt_activacion,
              plan_web, plan_web_status, plan_web_inicio, plan_web_activacion,
              notas_estrategia)
  on public.profiles to authenticated;
-- (el trigger profiles_guard impide que un no-superadmin cambie rol, planes,
-- notas internas o si puede dejar notas en su estrategia)
