-- ============================================================================
-- Estrategia mensual de pauta de cada cliente — Motor Advertising
-- ----------------------------------------------------------------------------
-- EJECUTAR en: Supabase Dashboard → SQL Editor → New query → Run
-- (Requiere haber ejecutado antes setup-profiles.sql. Es idempotente: sirve
-- para instalar desde cero y para actualizar la versión de diciembre de 2026.)
--
-- Una fila por cliente y por mes. En Gestión → Perfil de usuario se escriben
-- los APUNTES (objetivo, presupuesto, metas, campañas, creativos, calendario e
-- ideas sueltas) y la Edge Function generate-strategy los convierte con IA en
-- la estrategia que ve el cliente (columna contenido, ver PROMPT.md de esa
-- función). Igual que los reportes: se crea como BORRADOR y solo las
-- PUBLICADAS llegan al cliente.
--
-- Privacidad: el cliente NO lee esta tabla. Su panel usa la función
-- estrategias_publicadas(), que devuelve el contenido generado y nunca los
-- apuntes ni los avisos internos de la IA. Solo las estrategias escritas a mano
-- antes de la IA (sin contenido) se muestran con sus campos, como entonces.
-- ============================================================================

create table if not exists public.estrategias (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references public.profiles(id) on delete cascade,
  -- Mes de la estrategia, siempre el día 1 (2027-01-01 = enero de 2027).
  mes         date not null check (extract(day from mes) = 1),
  -- Apuntes del equipo (texto libre: frases sueltas, ideas, cifras).
  objetivo    text not null default '',
  presupuesto text not null default '',
  campanas    text not null default '',
  creativos   text not null default '',
  metas       text not null default '',
  calendario  text not null default '',
  ideas       text not null default '',
  -- Estrategia generada con IA (JSON, ver assets/js/estrategia-render.js).
  contenido   jsonb,
  -- Avisos de la IA para el equipo (lo que faltó, supuestos): nunca al cliente.
  avisos      jsonb not null default '[]'::jsonb,
  generada_at timestamptz,
  status      text not null default 'borrador' check (status in ('borrador', 'publicado')),
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- Una sola estrategia por cliente y por mes (también sirve de índice).
  constraint estrategias_un_mes unique (profile_id, mes)
);

-- Columnas nuevas (versión con IA, diciembre de 2026).
alter table public.estrategias add column if not exists ideas       text not null default '';
alter table public.estrategias add column if not exists contenido   jsonb;
alter table public.estrategias add column if not exists avisos      jsonb not null default '[]'::jsonb;
alter table public.estrategias add column if not exists generada_at timestamptz;

-- Límites de largo. Se vuelven a crear para poder cambiarlos: los apuntes son
-- texto libre y los creativos suelen traer guiones y textos completos.
alter table public.estrategias drop constraint if exists estrategias_objetivo_check;
alter table public.estrategias add constraint estrategias_objetivo_check check (char_length(objetivo) <= 2000);
alter table public.estrategias drop constraint if exists estrategias_presupuesto_check;
alter table public.estrategias add constraint estrategias_presupuesto_check check (char_length(presupuesto) <= 2000);
alter table public.estrategias drop constraint if exists estrategias_campanas_check;
alter table public.estrategias add constraint estrategias_campanas_check check (char_length(campanas) <= 6000);
alter table public.estrategias drop constraint if exists estrategias_creativos_check;
alter table public.estrategias add constraint estrategias_creativos_check check (char_length(creativos) <= 8000);
alter table public.estrategias drop constraint if exists estrategias_metas_check;
alter table public.estrategias add constraint estrategias_metas_check check (char_length(metas) <= 2000);
alter table public.estrategias drop constraint if exists estrategias_calendario_check;
alter table public.estrategias add constraint estrategias_calendario_check check (char_length(calendario) <= 4000);
alter table public.estrategias drop constraint if exists estrategias_ideas_check;
alter table public.estrategias add constraint estrategias_ideas_check check (char_length(ideas) <= 8000);
alter table public.estrategias drop constraint if exists estrategias_contenido_check;
alter table public.estrategias add constraint estrategias_contenido_check
  check (contenido is null or (jsonb_typeof(contenido) = 'object' and octet_length(contenido::text) <= 150000));
alter table public.estrategias drop constraint if exists estrategias_avisos_check;
alter table public.estrategias add constraint estrategias_avisos_check
  check (jsonb_typeof(avisos) = 'array' and octet_length(avisos::text) <= 10000);

-- No se publica una estrategia vacía: necesita el contenido generado (o, en las
-- escritas a mano antes de la IA, el objetivo). Gestión exige además el
-- contenido generado para publicar.
alter table public.estrategias drop constraint if exists estrategias_publicada_con_objetivo;
alter table public.estrategias drop constraint if exists estrategias_publicada_con_contenido;
alter table public.estrategias add constraint estrategias_publicada_con_contenido
  check (status = 'borrador' or contenido is not null or char_length(btrim(objetivo)) > 0);

-- updated_at automático (reutiliza la función de setup-profiles.sql)
drop trigger if exists estrategias_touch on public.estrategias;
create trigger estrategias_touch
  before update on public.estrategias
  for each row execute function public.profiles_touch();

alter table public.estrategias enable row level security;

-- Solo Motor Advertising (superadmin) lee y escribe la tabla.
drop policy if exists "superadmin lee estrategias" on public.estrategias;
create policy "superadmin lee estrategias" on public.estrategias
  for select using (public.is_superadmin());

-- El cliente ya no lee la tabla (vería los apuntes): usa estrategias_publicadas().
drop policy if exists "dueno lee sus estrategias" on public.estrategias;

drop policy if exists "superadmin crea estrategias" on public.estrategias;
create policy "superadmin crea estrategias" on public.estrategias
  for insert with check (public.is_superadmin());

drop policy if exists "superadmin actualiza estrategias" on public.estrategias;
create policy "superadmin actualiza estrategias" on public.estrategias
  for update using (public.is_superadmin()) with check (public.is_superadmin());

drop policy if exists "superadmin borra estrategias" on public.estrategias;
create policy "superadmin borra estrategias" on public.estrategias
  for delete using (public.is_superadmin());

revoke all on public.estrategias from anon;
revoke all on public.estrategias from authenticated;
grant select, insert, delete on public.estrategias to authenticated;
-- profile_id, created_by y las fechas de creación no se cambian después.
grant update (mes, objetivo, presupuesto, campanas, creativos, metas, calendario, ideas,
              contenido, avisos, generada_at, status)
  on public.estrategias to authenticated;

-- ── Lo que ve el cliente ─────────────────────────────────────────────────────
-- Estrategias PUBLICADAS de un perfil, la más reciente primero. La pide el
-- propio cliente o el superadmin («Ver como»); a cualquier otro le devuelve
-- cero filas. Con contenido generado, los apuntes salen vacíos.
create or replace function public.estrategias_publicadas(p_profile uuid)
returns table (
  id uuid, mes date, contenido jsonb,
  objetivo text, presupuesto text, campanas text, creativos text, metas text, calendario text,
  status text, created_at timestamptz, updated_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select e.id, e.mes, e.contenido,
         case when e.contenido is null then e.objetivo    else '' end,
         case when e.contenido is null then e.presupuesto else '' end,
         case when e.contenido is null then e.campanas    else '' end,
         case when e.contenido is null then e.creativos   else '' end,
         case when e.contenido is null then e.metas       else '' end,
         case when e.contenido is null then e.calendario  else '' end,
         e.status, e.created_at, e.updated_at
  from public.estrategias e
  where e.profile_id = p_profile
    and e.status = 'publicado'
    and (p_profile = auth.uid() or public.is_superadmin())
  order by e.mes desc
$$;

revoke all on function public.estrategias_publicadas(uuid) from public;
revoke all on function public.estrategias_publicadas(uuid) from anon;
grant execute on function public.estrategias_publicadas(uuid) to authenticated;
