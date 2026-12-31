-- ============================================================================
-- Equipo: clientes asignados, links, entregas y tareas de cada empleado
-- ----------------------------------------------------------------------------
-- EJECUTAR UNA VEZ en: Supabase Dashboard → SQL Editor → New query → Run
-- (Requiere haber ejecutado antes setup-profiles.sql. Es idempotente.)
--
-- Cómo funciona:
--   - Las tablas solo las toca el superadmin (RLS). El empleado NO puede leerlas:
--     su panel usa las funciones de la sección 3, que devuelven únicamente lo
--     suyo y, de cada cliente, solo el nombre (ni correo, ni planes, ni notas).
--   - Links: los guarda el superadmin y elige qué empleados ve cada uno.
--   - Entregas: las sube el empleado, siempre para uno de sus clientes. Los
--     archivos viven en Google Drive; aquí solo se guarda el enlace.
-- ============================================================================

-- ── 1. Tablas ───────────────────────────────────────────────────────────────
-- Para qué clientes trabaja cada empleado.
create table if not exists public.equipo_asignaciones (
  empleado_id uuid not null references public.profiles(id) on delete cascade,
  cliente_id  uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (empleado_id, cliente_id)
);

-- Links del superadmin (es_entrega = false) y entregas de los empleados (true).
create table if not exists public.equipo_enlaces (
  id          uuid primary key default gen_random_uuid(),
  es_entrega  boolean not null default false,
  empleado_id uuid references public.profiles(id) on delete set null,  -- quién entregó
  cliente_id  uuid references public.profiles(id) on delete set null,  -- null = general
  tipo        text not null default 'enlace'
              check (tipo in ('documento', 'foto', 'video', 'carpeta', 'enlace')),
  titulo      text not null check (char_length(titulo) between 1 and 140),
  url         text not null check (char_length(url) <= 2000 and url ~* '^https://[^[:space:]]+$'),
  nota        text not null default '' check (char_length(nota) <= 1000),
  -- Solo para entregas: la revisión del superadmin.
  estado      text not null default 'por_revisar'
              check (estado in ('por_revisar', 'aprobado', 'cambios')),
  comentario  text not null default '' check (char_length(comentario) <= 1000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists equipo_enlaces_empleado_idx on public.equipo_enlaces (empleado_id, created_at desc);
create index if not exists equipo_enlaces_cliente_idx  on public.equipo_enlaces (cliente_id, created_at desc);

-- Qué empleados ven cada link del superadmin.
create table if not exists public.equipo_accesos (
  enlace_id   uuid not null references public.equipo_enlaces(id) on delete cascade,
  empleado_id uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (enlace_id, empleado_id)
);
create index if not exists equipo_accesos_empleado_idx on public.equipo_accesos (empleado_id);

create table if not exists public.equipo_tareas (
  id           uuid primary key default gen_random_uuid(),
  empleado_id  uuid not null references public.profiles(id) on delete cascade,
  cliente_id   uuid references public.profiles(id) on delete set null,
  titulo       text not null check (char_length(titulo) between 1 and 140),
  detalle      text not null default '' check (char_length(detalle) <= 2000),
  fecha_limite date,
  estado       text not null default 'pendiente'
               check (estado in ('pendiente', 'en_curso', 'hecha')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists equipo_tareas_empleado_idx on public.equipo_tareas (empleado_id, created_at desc);

drop trigger if exists equipo_enlaces_touch on public.equipo_enlaces;
create trigger equipo_enlaces_touch before update on public.equipo_enlaces
  for each row execute function public.profiles_touch();
drop trigger if exists equipo_tareas_touch on public.equipo_tareas;
create trigger equipo_tareas_touch before update on public.equipo_tareas
  for each row execute function public.profiles_touch();

-- ── 2. RLS: solo el superadmin ──────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['equipo_asignaciones', 'equipo_enlaces', 'equipo_accesos', 'equipo_tareas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "superadmin gestiona equipo" on public.%I', t);
    execute format('create policy "superadmin gestiona equipo" on public.%I for all to authenticated
                    using (public.is_superadmin()) with check (public.is_superadmin())', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

-- ── 3. Lo que puede hacer el empleado ───────────────────────────────────────
-- ¿La sesión es de este empleado (y sigue siendo empleado)?
create or replace function public.equipo_es_empleado(p_empleado uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and id = p_empleado and role = 'empleado'
  );
$$;

-- Todo el panel en una llamada. El superadmin también puede pedirlo, para la
-- vista previa «Ver como».
create or replace function public.equipo_panel(p_empleado uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_superadmin() or public.equipo_es_empleado(p_empleado)) then
    raise exception 'No autorizado.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'clientes', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', c.id, 'nombre', coalesce(nullif(trim(c.full_name), ''), 'Cliente sin nombre'))
               order by lower(c.full_name)), '[]'::jsonb)
      from public.equipo_asignaciones a join public.profiles c on c.id = a.cliente_id
      where a.empleado_id = p_empleado),
    'enlaces', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', e.id, 'tipo', e.tipo, 'titulo', e.titulo, 'url', e.url, 'nota', e.nota,
               'cliente_id', e.cliente_id, 'cliente', nullif(trim(c.full_name), ''),
               'created_at', e.created_at) order by e.created_at desc), '[]'::jsonb)
      from public.equipo_accesos x
      join public.equipo_enlaces e on e.id = x.enlace_id and not e.es_entrega
      left join public.profiles c on c.id = e.cliente_id
      where x.empleado_id = p_empleado),
    'entregas', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', e.id, 'tipo', e.tipo, 'titulo', e.titulo, 'url', e.url, 'nota', e.nota,
               'cliente_id', e.cliente_id, 'cliente', nullif(trim(c.full_name), ''),
               'estado', e.estado, 'comentario', e.comentario,
               'created_at', e.created_at) order by e.created_at desc), '[]'::jsonb)
      from public.equipo_enlaces e
      left join public.profiles c on c.id = e.cliente_id
      where e.es_entrega and e.empleado_id = p_empleado),
    'tareas', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', t.id, 'titulo', t.titulo, 'detalle', t.detalle, 'fecha_limite', t.fecha_limite,
               'estado', t.estado, 'cliente_id', t.cliente_id, 'cliente', nullif(trim(c.full_name), ''))
               order by t.estado = 'hecha', t.fecha_limite nulls last, t.created_at), '[]'::jsonb)
      from public.equipo_tareas t
      left join public.profiles c on c.id = t.cliente_id
      where t.empleado_id = p_empleado)
  );
end $$;

-- Sube una entrega (p_id null) o corrige una propia que aún no esté aprobada.
-- Al corregirla vuelve a «Por revisar».
create or replace function public.equipo_guardar_entrega(
  p_id uuid, p_cliente uuid, p_tipo text, p_titulo text, p_url text, p_nota text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid;
  v_url text := trim(coalesce(p_url, ''));
begin
  if not public.equipo_es_empleado(auth.uid()) then
    raise exception 'No autorizado.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.equipo_asignaciones
                 where empleado_id = auth.uid() and cliente_id = p_cliente) then
    raise exception 'Elige uno de tus clientes.' using errcode = 'P0001';
  end if;
  -- Los archivos van en Drive; solo el tipo «enlace» admite otra página.
  if p_tipo is distinct from 'enlace' and v_url !~* '^https://(drive|docs)\.google\.com/' then
    raise exception 'El archivo debe estar en Google Drive.' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into public.equipo_enlaces (es_entrega, empleado_id, cliente_id, tipo, titulo, url, nota)
    values (true, auth.uid(), p_cliente, p_tipo, trim(p_titulo), v_url, trim(coalesce(p_nota, '')))
    returning id into v_id;
  else
    update public.equipo_enlaces
       set cliente_id = p_cliente, tipo = p_tipo, titulo = trim(p_titulo), url = v_url,
           nota = trim(coalesce(p_nota, '')), estado = 'por_revisar'
     where id = p_id and es_entrega and empleado_id = auth.uid() and estado <> 'aprobado'
    returning id into v_id;
    if v_id is null then
      raise exception 'Esa entrega ya fue aprobada o no existe.' using errcode = 'P0001';
    end if;
  end if;
  return v_id;
end $$;

create or replace function public.equipo_borrar_entrega(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.equipo_es_empleado(auth.uid()) then
    raise exception 'No autorizado.' using errcode = '42501';
  end if;
  delete from public.equipo_enlaces
   where id = p_id and es_entrega and empleado_id = auth.uid() and estado <> 'aprobado';
  if not found then
    raise exception 'Esa entrega ya fue aprobada o no existe.' using errcode = 'P0001';
  end if;
end $$;

-- De una tarea, el empleado solo cambia el estado.
create or replace function public.equipo_estado_tarea(p_id uuid, p_estado text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.equipo_es_empleado(auth.uid()) then
    raise exception 'No autorizado.' using errcode = '42501';
  end if;
  update public.equipo_tareas set estado = p_estado
   where id = p_id and empleado_id = auth.uid();
  if not found then
    raise exception 'Esa tarea ya no existe.' using errcode = 'P0001';
  end if;
end $$;

revoke all on function public.equipo_es_empleado(uuid) from public, anon, authenticated;
revoke all on function public.equipo_panel(uuid) from public, anon;
revoke all on function public.equipo_guardar_entrega(uuid, uuid, text, text, text, text) from public, anon;
revoke all on function public.equipo_borrar_entrega(uuid) from public, anon;
revoke all on function public.equipo_estado_tarea(uuid, text) from public, anon;
grant execute on function public.equipo_panel(uuid) to authenticated;
grant execute on function public.equipo_guardar_entrega(uuid, uuid, text, text, text, text) to authenticated;
grant execute on function public.equipo_borrar_entrega(uuid) to authenticated;
grant execute on function public.equipo_estado_tarea(uuid, text) to authenticated;

-- Que la API vea las tablas y funciones nuevas de inmediato.
notify pgrst, 'reload schema';
