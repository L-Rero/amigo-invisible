-- Pega esto en Supabase → SQL Editor → New query → Run
create table if not exists public.amigo_invisible (
  id          text primary key,
  datos       jsonb not null default '{}'::jsonb,
  sorteo      jsonb,
  actualizado timestamptz not null default now()
);

-- Seguridad: nadie puede leer ni escribir la tabla desde fuera.
-- Solo la función "amigo-invisible" (que usa la clave de servicio) accede a ella.
alter table public.amigo_invisible enable row level security;
revoke all on public.amigo_invisible from anon, authenticated;
