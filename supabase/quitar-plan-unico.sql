-- ============================================================================
-- Quita las columnas del plan único (plan, plan_status)
-- ----------------------------------------------------------------------------
-- Desde 2026-12-31 cada cliente tiene un plan de Marketing (plan_mkt) y uno de
-- Web (plan_web); setup-profiles.sql los creó y copió ahí el plan de antes.
-- Correr este archivo SOLO cuando las páginas y las Edge Functions que ya leen
-- plan_mkt / plan_web estén publicadas: crear-usuario, crm-acceso, crm-estado
-- y generate-strategy. Antes, cualquiera de ellas que siguiera pidiendo "plan"
-- fallaría. Se puede volver a correr: si ya no están, no hace nada.
-- ============================================================================

alter table public.profiles
  drop column if exists plan,
  drop column if exists plan_status;
