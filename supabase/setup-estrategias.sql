-- ============================================================================
-- Estrategia mensual de pauta de cada cliente — Motor Advertising
-- ----------------------------------------------------------------------------
-- EJECUTAR UNA VEZ en: Supabase Dashboard → SQL Editor → New query → Run
-- (Requiere haber ejecutado antes setup-profiles.sql. Es idempotente.)
--
-- Una fila por cliente y por mes. Se escribe desde Gestión → Perfil de usuario
-- y el cliente la ve en su panel, en la pestaña «Estrategia». Igual que los
-- reportes y las recomendaciones: se crea como BORRADOR y solo las PUBLICADAS
-- llegan al cliente.
--
-- Todo lo que se guarda aquí lo puede leer el cliente cuando se publica: no
-- poner notas internas en estos campos.
--
-- Formato de los textos (el mismo de las recomendaciones, ver
-- assets/js/recs-render.js): línea en blanco = párrafo, "- " viñeta,
-- "1. " paso, "> " frase destacada, **negrita**. Además, en presupuesto,
-- metas y calendario, las líneas "Nombre: valor" se dibujan como reparto,
-- indicadores y semanas (ver assets/js/estrategia-render.js).
-- ============================================================================

create table if not exists public.estrategias (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references public.profiles(id) on delete cascade,
  -- Mes de la estrategia, siempre el día 1 (2027-01-01 = enero de 2027).
  mes         date not null check (extract(day from mes) = 1),
  objetivo    text not null default '' check (char_length(objetivo) <= 600),
  presupuesto text not null default '' check (char_length(presupuesto) <= 2000),
  campanas    text not null default '' check (char_length(campanas) <= 4000),
  creativos   text not null default '' check (char_length(creativos) <= 4000),
  metas       text not null default '' check (char_length(metas) <= 2000),
  calendario  text not null default '' check (char_length(calendario) <= 4000),
  status      text not null default 'borrador' check (status in ('borrador', 'publicado')),
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- Una sola estrategia por cliente y por mes (también sirve de índice).
  constraint estrategias_un_mes unique (profile_id, mes),
  -- No se publica una estrategia sin objetivo.
  constraint estrategias_publicada_con_objetivo
    check (status = 'borrador' or char_length(btrim(objetivo)) > 0)
);

-- updated_at automático (reutiliza la función de setup-profiles.sql)
drop trigger if exists estrategias_touch on public.estrategias;
create trigger estrategias_touch
  before update on public.estrategias
  for each row execute function public.profiles_touch();

alter table public.estrategias enable row level security;

drop policy if exists "superadmin lee estrategias" on public.estrategias;
create policy "superadmin lee estrategias" on public.estrategias
  for select using (public.is_superadmin());

-- El cliente dueño SOLO ve las PUBLICADAS (los borradores son internos).
drop policy if exists "dueno lee sus estrategias" on public.estrategias;
create policy "dueno lee sus estrategias" on public.estrategias
  for select using (auth.uid() = profile_id and status = 'publicado');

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
-- profile_id, created_by y las fechas no se cambian después de crear la fila.
grant update (mes, objetivo, presupuesto, campanas, creativos, metas, calendario, status)
  on public.estrategias to authenticated;
