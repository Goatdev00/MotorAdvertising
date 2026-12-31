-- ============================================================================
-- Notas del cliente en su estrategia mensual — Motor Advertising
-- ----------------------------------------------------------------------------
-- EJECUTAR en: Supabase Dashboard → SQL Editor → New query → Run
-- (Requiere setup-profiles.sql y setup-estrategias.sql. Es idempotente.)
--
-- En su panel, el cliente puede dejar una nota en cada sección de una
-- estrategia PUBLICADA (objetivo, inversión, campañas…). La nota la guarda la
-- Edge Function nota-estrategia, que además avisa por correo a comercial@;
-- por eso nadie inserta desde el navegador: así ninguna nota llega sin aviso.
-- En Gestión → Perfil de usuario el equipo las lee y las marca como vistas, y
-- el cliente ve el estado de cada una («Enviada» o «Vista por Motor»).
--
-- Si el cliente puede dejar notas lo decide el superadmin con la columna
-- profiles.notas_estrategia (setup-profiles.sql).
-- ============================================================================

create table if not exists public.estrategia_notas (
  id            uuid primary key default gen_random_uuid(),
  estrategia_id uuid not null references public.estrategias(id) on delete cascade,
  -- Dueño de la estrategia: lo pone el trigger, no quien inserta.
  profile_id    uuid not null references public.profiles(id) on delete cascade,
  -- Sección de la estrategia (las claves de assets/js/estrategia-render.js).
  seccion       text not null,
  texto         text not null,
  created_at    timestamptz not null default now(),
  -- Cuándo la marcó como vista el equipo (null = nueva).
  visto_at      timestamptz
);

alter table public.estrategia_notas drop constraint if exists estrategia_notas_seccion_check;
alter table public.estrategia_notas add constraint estrategia_notas_seccion_check
  check (seccion in ('resumen', 'partida', 'objetivo', 'inversion', 'presupuesto', 'metas', 'publicos',
                     'campanas', 'creativos', 'calendario', 'pruebas', 'optimizacion', 'necesitamos'));
alter table public.estrategia_notas drop constraint if exists estrategia_notas_texto_check;
alter table public.estrategia_notas add constraint estrategia_notas_texto_check
  check (char_length(btrim(texto)) between 1 and 2000);

create index if not exists estrategia_notas_perfil_idx on public.estrategia_notas (profile_id, created_at desc);
create index if not exists estrategia_notas_nuevas_idx on public.estrategia_notas (profile_id) where visto_at is null;
create index if not exists estrategia_notas_estrategia_idx on public.estrategia_notas (estrategia_id);

-- El dueño de la nota es siempre el dueño de la estrategia.
create or replace function public.estrategia_notas_perfil() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select e.profile_id into new.profile_id from public.estrategias e where e.id = new.estrategia_id;
  if new.profile_id is null then
    raise exception 'La estrategia no existe.';
  end if;
  return new;
end $$;

drop trigger if exists estrategia_notas_perfil on public.estrategia_notas;
create trigger estrategia_notas_perfil
  before insert on public.estrategia_notas
  for each row execute function public.estrategia_notas_perfil();

alter table public.estrategia_notas enable row level security;

-- El cliente lee sus notas; el superadmin, todas.
drop policy if exists "dueno o superadmin lee notas" on public.estrategia_notas;
create policy "dueno o superadmin lee notas" on public.estrategia_notas
  for select using (profile_id = auth.uid() or public.is_superadmin());

-- Solo el superadmin las marca como vistas o las borra.
drop policy if exists "superadmin actualiza notas" on public.estrategia_notas;
create policy "superadmin actualiza notas" on public.estrategia_notas
  for update using (public.is_superadmin()) with check (public.is_superadmin());

drop policy if exists "superadmin borra notas" on public.estrategia_notas;
create policy "superadmin borra notas" on public.estrategia_notas
  for delete using (public.is_superadmin());

-- Nadie inserta desde el navegador (lo hace nota-estrategia con la clave de
-- servicio) y del resto solo se puede cambiar si ya se vio.
revoke all on public.estrategia_notas from anon;
revoke all on public.estrategia_notas from authenticated;
grant select, delete on public.estrategia_notas to authenticated;
grant update (visto_at) on public.estrategia_notas to authenticated;
