-- Agent Provisit: accès conversationnel pour tous les rôles actifs.
-- Les opérations métiers restent soumises aux RLS des tables et aux contrôles du Worker.
drop policy if exists sales_ai_conversations_admin_owner on public.sales_ai_conversations;
create policy sales_ai_conversations_owner
  on public.sales_ai_conversations for all to authenticated
  using (owner_id = auth.uid() and exists (
    select 1 from public.profiles p where p.id = auth.uid() and p.actif = true
  ))
  with check (owner_id = auth.uid() and exists (
    select 1 from public.profiles p where p.id = auth.uid() and p.actif = true
  ));

drop policy if exists sales_ai_messages_admin_owner on public.sales_ai_messages;
create policy sales_ai_messages_owner
  on public.sales_ai_messages for all to authenticated
  using (
    owner_id = auth.uid()
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.actif = true)
    and exists (
      select 1 from public.sales_ai_conversations c
      where c.id = conversation_id and c.owner_id = auth.uid()
    )
  )
  with check (
    owner_id = auth.uid()
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.actif = true)
    and exists (
      select 1 from public.sales_ai_conversations c
      where c.id = conversation_id and c.owner_id = auth.uid()
    )
  );

drop policy if exists sales_ai_usage_admin_owner_select on public.sales_ai_usage_reservations;
create policy sales_ai_usage_owner_select
  on public.sales_ai_usage_reservations for select to authenticated
  using (user_id = auth.uid());

create or replace function public.reserve_sales_ai_request()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_day date := (timezone('utc', now()))::date;
  v_account_requests integer;
  v_user_requests integer;
  v_account_reserved numeric;
  v_reservation uuid;
begin
  if v_user is null or not exists (
    select 1 from public.profiles p where p.id = v_user and p.actif = true
  ) then
    raise exception 'Accès réservé aux utilisateurs actifs.';
  end if;

  perform pg_advisory_xact_lock(hashtext('sales-ai-usage:' || v_day::text));

  select count(*), coalesce(sum(reserved_neurons), 0)
    into v_account_requests, v_account_reserved
  from public.sales_ai_usage_reservations
  where usage_day = v_day;

  select count(*) into v_user_requests
  from public.sales_ai_usage_reservations
  where usage_day = v_day and user_id = v_user;

  if v_account_requests >= 20 or v_user_requests >= 10 or v_account_reserved + 300 > 6000 then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'quota_daily',
      'requests_remaining', greatest(0, 20 - v_account_requests),
      'user_requests_remaining', greatest(0, 10 - v_user_requests),
      'neurons_reserved', v_account_reserved,
      'neurons_limit', 6000
    );
  end if;

  insert into public.sales_ai_usage_reservations(user_id, usage_day, reserved_neurons, status)
  values (v_user, v_day, 300, 'reserved')
  returning id into v_reservation;

  return jsonb_build_object(
    'allowed', true,
    'reservation_id', v_reservation,
    'requests_remaining', greatest(0, 19 - v_account_requests),
    'user_requests_remaining', greatest(0, 9 - v_user_requests),
    'neurons_reserved', v_account_reserved + 300,
    'neurons_limit', 6000
  );
end;
$$;

create or replace function public.finalize_sales_ai_request(
  p_reservation_id uuid,
  p_actual_neurons numeric,
  p_prompt_tokens integer,
  p_completion_tokens integer,
  p_status text default 'completed'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_updated integer;
begin
  if v_user is null or not exists (
    select 1 from public.profiles p where p.id = v_user and p.actif = true
  ) then
    raise exception 'Accès réservé aux utilisateurs actifs.';
  end if;
  if p_status not in ('completed','failed') then
    raise exception 'Statut de finalisation invalide.';
  end if;

  update public.sales_ai_usage_reservations
  set actual_neurons = greatest(coalesce(p_actual_neurons, 0), 0),
      prompt_tokens = greatest(coalesce(p_prompt_tokens, 0), 0),
      completion_tokens = greatest(coalesce(p_completion_tokens, 0), 0),
      status = p_status,
      finalized_at = now()
  where id = p_reservation_id
    and user_id = v_user
    and status = 'reserved';

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'Réservation IA introuvable ou déjà finalisée.';
  end if;

  return jsonb_build_object('finalized', true);
end;
$$;
