-- Individual administrative deadline extensions for monthly VAD and activity plans.
create table if not exists public.delais_supplementaires_mensuels (
  id uuid primary key default gen_random_uuid(),
  type_plan text not null check (type_plan in ('VAD','ACTIVITE')),
  superviseur_id uuid not null references public.profiles(id) on delete cascade,
  mois date not null,
  nouvelle_limite timestamptz not null,
  motif text not null check (length(btrim(motif)) > 0),
  accorde_par uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(type_plan, superviseur_id, mois),
  check (date_trunc('month', mois)::date = mois)
);

alter table public.delais_supplementaires_mensuels enable row level security;
drop policy if exists delais_mensuels_select on public.delais_supplementaires_mensuels;
create policy delais_mensuels_select on public.delais_supplementaires_mensuels
for select to authenticated
using (public.is_admin() or (public.is_superviseur() and superviseur_id = (select auth.uid())));
drop policy if exists delais_mensuels_admin_write on public.delais_supplementaires_mensuels;
create policy delais_mensuels_admin_write on public.delais_supplementaires_mensuels
for all to authenticated
using (public.is_admin())
with check (public.is_admin() and accorde_par = (select auth.uid()));
grant select, insert, update, delete on public.delais_supplementaires_mensuels to authenticated;

create or replace function public.delai_mensuel_effectif(
  p_type_plan text, p_superviseur_id uuid, p_mois date
) returns timestamptz
language sql stable
set search_path = public
as $$
  select d.nouvelle_limite
  from public.delais_supplementaires_mensuels d
  where d.type_plan = p_type_plan
    and d.superviseur_id = p_superviseur_id
    and d.mois = date_trunc('month', p_mois)::date
    and d.nouvelle_limite > now()
  limit 1
$$;
revoke all on function public.delai_mensuel_effectif(text,uuid,date) from public;
grant execute on function public.delai_mensuel_effectif(text,uuid,date) to authenticated;

create or replace function public.guard_vad_plan_deadline()
returns trigger
language plpgsql
set search_path to 'public'
as $$
declare v_deadline timestamptz;
begin
  v_deadline := coalesce(
    public.delai_mensuel_effectif('VAD', new.superviseur_id, new.mois),
    public.graal_deadline_mensuelle(new.mois)
  );
  if now() > v_deadline and not public.is_admin() then
    raise exception 'Le plan VAD est fermé : échéance dépassée. Contactez un administrateur pour obtenir un délai supplémentaire.';
  end if;
  return new;
end;
$$;

create or replace function public.guard_plan_activite_deadline()
returns trigger
language plpgsql
set search_path to 'public'
as $$
declare v_deadline timestamptz;
begin
  v_deadline := coalesce(
    public.delai_mensuel_effectif('ACTIVITE', new.superviseur_id, new.mois),
    (((date_trunc('month', new.mois)::date - interval '1 month')::date + 24 + time '23:59:59') at time zone 'Africa/Porto-Novo')
  );
  if now() > v_deadline
     and not public.is_admin()
     and not (tg_op = 'UPDATE' and old.statut = 'REFUSE') then
    raise exception 'Le plan d''activité est fermé : échéance dépassée. Contactez un administrateur pour obtenir un délai supplémentaire.';
  end if;
  return new;
end;
$$;

create or replace function public.guard_vad_quota_deadline()
returns trigger
language plpgsql
set search_path to 'public'
as $$
declare v_deadline timestamptz;
begin
  v_deadline := coalesce(
    public.delai_mensuel_effectif('VAD', new.superviseur_id, new.mois),
    public.graal_deadline_mensuelle(new.mois)
  );
  if now() > v_deadline
     and not public.is_admin()
     and not (tg_op = 'UPDATE' and old.statut = 'REFUSE') then
    raise exception 'Le plan VAD est fermé : échéance dépassée. Contactez un administrateur pour obtenir un délai supplémentaire.';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_vad_quota_deadline on public.vad_duo_quotas_mensuels;
create trigger trg_vad_quota_deadline
before insert or update on public.vad_duo_quotas_mensuels
for each row execute function public.guard_vad_quota_deadline();
