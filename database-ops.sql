-- Romeo Lane Nagpur — operations back office
-- Issues and comments for head managers, the accountant's daily close,
-- Posist/Petpooja bill imports and Zomato/Swiggy payout reconciliation.
-- Safe to run more than once. Everything is private to signed-in team members;
-- the public website's visitors (anon) cannot read or write any of it.

-- ---------------------------------------------------------------- roles
-- Team roles: owner, head_manager, manager, accountant, staff.
do $$
declare c record;
begin
  for c in select con.conname from pg_constraint con
           join pg_class t on t.oid = con.conrelid
           join pg_namespace n on n.oid = t.relnamespace
           where n.nspname = 'public' and t.relname = 'staff' and con.contype = 'c'
             and pg_get_constraintdef(con.oid) ilike '%role%'
  loop
    execute format('alter table public.staff drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.staff add constraint staff_role_check
  check (role in ('owner','head_manager','manager','accountant','staff'));

create or replace function public.ops_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.staff where user_id = auth.uid() limit 1
$$;

create or replace function public.ops_is(variadic roles text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role from public.staff where user_id = auth.uid() limit 1) = any(roles), false)
$$;

create or replace function public.ops_name() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select name from public.staff where user_id = auth.uid() limit 1), 'Team')
$$;

-- ---------------------------------------------------------------- issues
create table if not exists public.ops_issues (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid not null default auth.uid(),
  created_by_name text,
  title        text not null check (char_length(title) between 3 and 140),
  details      text check (char_length(details) <= 4000),
  area         text not null default 'other'
               check (area in ('kitchen','bar','service','guest','maintenance','housekeeping','staff','supplies','billing','other')),
  priority     text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status       text not null default 'open' check (status in ('open','in_progress','resolved','closed')),
  assigned_to  uuid,
  assigned_name text,
  due_date     date,
  resolved_at  timestamptz
);
create index if not exists ops_issues_status_idx on public.ops_issues (status, priority, created_at desc);

create table if not exists public.ops_issue_comments (
  id          bigint generated always as identity primary key,
  issue_id    bigint not null references public.ops_issues(id) on delete cascade,
  created_at  timestamptz not null default now(),
  author      uuid default auth.uid(),
  author_name text,
  body        text not null check (char_length(body) between 1 and 4000),
  is_system   boolean not null default false
);
create index if not exists ops_issue_comments_issue_idx on public.ops_issue_comments (issue_id, created_at);

create or replace function public.ops_issue_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_by_name := public.ops_name();
    new.status := 'open';
    new.resolved_at := null;
  else
    new.created_by := old.created_by;
    new.created_by_name := old.created_by_name;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  if new.assigned_to is not null then
    new.assigned_name := (select name from public.staff where user_id = new.assigned_to);
    if new.assigned_name is null then raise exception 'That person is not on the team.'; end if;
  else
    new.assigned_name := null;
  end if;
  if new.status in ('resolved','closed') and (tg_op = 'INSERT' or old.status not in ('resolved','closed')) then
    new.resolved_at := now();
  elsif new.status in ('open','in_progress') then
    new.resolved_at := null;
  end if;
  return new;
end $$;
drop trigger if exists ops_issue_before on public.ops_issues;
create trigger ops_issue_before before insert or update on public.ops_issues
  for each row execute function public.ops_issue_before();

-- A short note in the thread whenever status, priority or assignment changes.
create or replace function public.ops_issue_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare msg text := '';
begin
  if new.status is distinct from old.status then
    msg := msg || 'Status: ' || replace(old.status,'_',' ') || ' → ' || replace(new.status,'_',' ') || '. ';
  end if;
  if new.priority is distinct from old.priority then
    msg := msg || 'Priority: ' || old.priority || ' → ' || new.priority || '. ';
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    msg := msg || 'Assigned to ' || coalesce(new.assigned_name, 'nobody') || '. ';
  end if;
  if msg <> '' then
    insert into public.ops_issue_comments (issue_id, author, author_name, body, is_system)
    values (new.id, auth.uid(), public.ops_name(), trim(msg), true);
  end if;
  return null;
end $$;
drop trigger if exists ops_issue_after on public.ops_issues;
create trigger ops_issue_after after update on public.ops_issues
  for each row execute function public.ops_issue_after();

create or replace function public.ops_comment_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- A comment typed by a person (not written by the status-change trigger) is always
  -- in their own name and never marked as a system note.
  if pg_trigger_depth() <= 1 then
    new.author := auth.uid();
    new.author_name := public.ops_name();
    new.is_system := false;
    update public.ops_issues set updated_at = now() where id = new.issue_id;
  end if;
  new.created_at := now();
  return new;
end $$;
drop trigger if exists ops_comment_before on public.ops_issue_comments;
create trigger ops_comment_before before insert on public.ops_issue_comments
  for each row execute function public.ops_comment_before();

-- ---------------------------------------------------------------- imports
create table if not exists public.ops_imports (
  id           bigint generated always as identity primary key,
  imported_at  timestamptz not null default now(),
  imported_by  uuid default auth.uid(),
  imported_by_name text,
  kind         text not null check (kind in ('pos','payout')),
  source       text not null check (source in ('posist','petpooja','pos_other','zomato','swiggy')),
  file_name    text,
  rows_total   integer not null default 0,
  period_from  date,
  period_to    date
);

create or replace function public.ops_import_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.imported_by := auth.uid();
  new.imported_by_name := public.ops_name();
  new.imported_at := now();
  return new;
end $$;
drop trigger if exists ops_import_before on public.ops_imports;
create trigger ops_import_before before insert on public.ops_imports
  for each row execute function public.ops_import_before();

-- One row per bill from Posist / Petpooja.
-- payments: amount per payment type, e.g. {"cash":1200,"upi":800}
-- Types: cash, card, upi, zomato_pay, eazydiner, dineout, credit, comp, aggregator, other
create table if not exists public.ops_pos_bills (
  id            bigint generated always as identity primary key,
  source        text not null check (source in ('posist','petpooja','pos_other')),
  business_date date not null,
  bill_no       text not null,
  bill_time     text,
  order_type    text not null default 'dine_in' check (order_type in ('dine_in','delivery','takeaway','other')),
  channel       text not null default 'direct' check (channel in ('direct','zomato','swiggy','other')),
  aggregator_order_id text,
  gross         numeric(12,2) not null default 0,
  discount      numeric(12,2) not null default 0,
  tax           numeric(12,2) not null default 0,
  total         numeric(12,2) not null default 0,
  payments      jsonb not null default '{}'::jsonb,
  status        text not null default 'ok' check (status in ('ok','cancelled','complimentary')),
  import_id     bigint references public.ops_imports(id) on delete set null,
  raw           jsonb,
  unique (source, business_date, bill_no)
);
create index if not exists ops_pos_bills_date_idx on public.ops_pos_bills (business_date);
create index if not exists ops_pos_bills_agg_idx on public.ops_pos_bills (channel, aggregator_order_id) where aggregator_order_id is not null;

-- One row per order from the Zomato / Swiggy payout (settlement) reports.
create table if not exists public.ops_payouts (
  id            bigint generated always as identity primary key,
  platform      text not null check (platform in ('zomato','swiggy')),
  order_id      text not null,
  order_date    date,
  order_value   numeric(12,2) not null default 0,   -- what the customer was billed for the food (incl. taxes/charges as the platform reports it)
  commission    numeric(12,2) not null default 0,   -- platform commission + its GST
  deductions    numeric(12,2) not null default 0,   -- TDS, TCS, payment gateway, ads, other charges
  net_payout    numeric(12,2) not null default 0,   -- what reaches the bank
  payout_date   date,
  utr           text,
  status        text,
  import_id     bigint references public.ops_imports(id) on delete set null,
  raw           jsonb,
  unique (platform, order_id)
);
create index if not exists ops_payouts_date_idx on public.ops_payouts (platform, order_date);

-- ---------------------------------------------------------------- daily close
create table if not exists public.ops_daily_close (
  business_date   date primary key,
  opening_float   numeric(12,2) not null default 0,
  cash_counted    numeric(12,2),
  cash_expenses   numeric(12,2) not null default 0,   -- petty cash paid out of the drawer
  cash_deposited  numeric(12,2) not null default 0,
  card_settled    numeric(12,2),                      -- card machine settlement credited
  upi_settled     numeric(12,2),
  zomato_pay_settled numeric(12,2),
  eazydiner_settled  numeric(12,2),
  dineout_settled    numeric(12,2),
  credit_notes    text,                               -- which company / regular owes what
  notes           text,
  status          text not null default 'draft' check (status in ('draft','submitted','approved')),
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  updated_by_name text,
  submitted_by_name text,
  submitted_at    timestamptz,
  approved_by_name text,
  approved_at     timestamptz
);

create or replace function public.ops_close_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare finance boolean := public.ops_is('owner','accountant');
begin
  if tg_op = 'UPDATE' and old.status = 'approved' and not finance then
    raise exception 'This day is approved. Only the accountant or owner can change it.';
  end if;
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status <> 'approved') then
    if not finance then raise exception 'Only the accountant or owner can approve a day.'; end if;
    new.approved_by_name := public.ops_name();
    new.approved_at := now();
  elsif new.status <> 'approved' then
    new.approved_by_name := null; new.approved_at := null;
  end if;
  if new.status = 'submitted' and (tg_op = 'INSERT' or old.status = 'draft') then
    new.submitted_by_name := public.ops_name();
    new.submitted_at := now();
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  new.updated_by_name := public.ops_name();
  return new;
end $$;
drop trigger if exists ops_close_before on public.ops_daily_close;
create trigger ops_close_before before insert or update on public.ops_daily_close
  for each row execute function public.ops_close_before();

-- ---------------------------------------------------------------- views
-- What the POS says should have come in, per day and payment type.
create or replace view public.ops_daily_expected with (security_invoker = true) as
select
  b.business_date,
  count(*) filter (where b.status = 'ok')                       as bills,
  count(*) filter (where b.status = 'cancelled')                as cancelled,
  count(*) filter (where b.status = 'complimentary')            as complimentary,
  coalesce(sum(b.gross)    filter (where b.status <> 'cancelled'),0) as gross,
  coalesce(sum(b.discount) filter (where b.status <> 'cancelled'),0) as discount,
  coalesce(sum(b.tax)      filter (where b.status <> 'cancelled'),0) as tax,
  coalesce(sum(b.total)    filter (where b.status = 'ok'),0)         as total,
  coalesce(sum(b.total)    filter (where b.status = 'complimentary'),0) as comp_value,
  coalesce(sum((b.payments->>'cash')::numeric)       filter (where b.status = 'ok'),0) as cash,
  coalesce(sum((b.payments->>'card')::numeric)       filter (where b.status = 'ok'),0) as card,
  coalesce(sum((b.payments->>'upi')::numeric)        filter (where b.status = 'ok'),0) as upi,
  coalesce(sum((b.payments->>'zomato_pay')::numeric) filter (where b.status = 'ok'),0) as zomato_pay,
  coalesce(sum((b.payments->>'eazydiner')::numeric)  filter (where b.status = 'ok'),0) as eazydiner,
  coalesce(sum((b.payments->>'dineout')::numeric)    filter (where b.status = 'ok'),0) as dineout,
  coalesce(sum((b.payments->>'credit')::numeric)     filter (where b.status = 'ok'),0) as credit,
  coalesce(sum((b.payments->>'aggregator')::numeric) filter (where b.status = 'ok'),0) as aggregator,
  coalesce(sum((b.payments->>'other')::numeric)      filter (where b.status = 'ok'),0) as other,
  coalesce(sum(b.total) filter (where b.status = 'ok' and b.channel = 'zomato'),0) as zomato_orders,
  coalesce(sum(b.total) filter (where b.status = 'ok' and b.channel = 'swiggy'),0) as swiggy_orders
from public.ops_pos_bills b
group by b.business_date;

-- Zomato / Swiggy: every order from either side, matched on the platform's order id.
create or replace view public.ops_aggregator_recon with (security_invoker = true) as
with pos as (
  select channel as platform, aggregator_order_id as order_id, business_date,
         string_agg(bill_no, ', ' order by bill_no) as bill_no,
         sum(total) as pos_total, bool_or(status = 'cancelled') as pos_cancelled
  from public.ops_pos_bills
  where channel in ('zomato','swiggy') and aggregator_order_id is not null and aggregator_order_id <> ''
  group by channel, aggregator_order_id, business_date
)
select
  coalesce(p.platform, y.platform) as platform,
  coalesce(p.order_id, y.order_id) as order_id,
  coalesce(p.business_date, y.order_date) as order_date,
  p.bill_no,
  p.pos_total,
  y.order_value,
  y.commission,
  y.deductions,
  y.net_payout,
  y.payout_date,
  y.utr,
  case
    when p.order_id is null then 'not_in_pos'
    when y.order_id is null and p.pos_cancelled then 'cancelled'
    when y.order_id is null and p.business_date >= current_date - 10 then 'awaiting_payout'
    when y.order_id is null then 'missing_payout'
    when abs(coalesce(p.pos_total,0) - coalesce(y.order_value,0)) <= 1 then 'matched'
    else 'amount_mismatch'
  end as result,
  round(coalesce(p.pos_total,0) - coalesce(y.order_value,0), 2) as difference
from pos p
full outer join public.ops_payouts y on y.platform = p.platform and y.order_id = p.order_id;

-- ---------------------------------------------------------------- team
create or replace function public.ops_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when s.user_id is null then jsonb_build_object('role', null)
         else jsonb_build_object('role', s.role, 'name', s.name, 'user_id', s.user_id) end
  from (select 1) x left join public.staff s on s.user_id = auth.uid()
$$;

-- Names and roles of everyone on the team (for assigning issues). Emails only for the owner.
create or replace function public.ops_team() returns table (user_id uuid, name text, role text, email text)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if public.ops_role() is null then raise exception 'Not on the team.'; end if;
  return query
    select s.user_id, s.name, s.role,
           case when public.ops_is('owner') then u.email::text else null end
    from public.staff s left join auth.users u on u.id = s.user_id
    order by s.role, s.name;
end $$;

-- Owner: add someone who already has a login (created in Supabase → Authentication → Users), or change their role.
create or replace function public.ops_set_member(p_email text, p_name text, p_role text) returns jsonb
language plpgsql security definer set search_path = public, auth as $$
declare uid uuid;
begin
  if not public.ops_is('owner') then raise exception 'Only the owner can change the team.'; end if;
  if p_role not in ('owner','head_manager','manager','accountant','staff') then raise exception 'Unknown role.'; end if;
  if coalesce(trim(p_name),'') = '' then raise exception 'Enter a name.'; end if;
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then
    raise exception 'No login exists for % yet. Create it first in Supabase → Authentication → Users.', p_email;
  end if;
  if uid = auth.uid() and p_role <> 'owner' then raise exception 'You cannot remove your own owner role.'; end if;
  insert into public.staff (user_id, name, role) values (uid, trim(p_name), p_role)
  on conflict (user_id) do update set name = excluded.name, role = excluded.role;
  return jsonb_build_object('user_id', uid, 'role', p_role);
end $$;

create or replace function public.ops_remove_member(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.ops_is('owner') then raise exception 'Only the owner can change the team.'; end if;
  if p_user = auth.uid() then raise exception 'You cannot remove yourself.'; end if;
  delete from public.staff where user_id = p_user;
end $$;

-- ---------------------------------------------------------------- security
alter table public.ops_issues         enable row level security;
alter table public.ops_issue_comments enable row level security;
alter table public.ops_imports        enable row level security;
alter table public.ops_pos_bills      enable row level security;
alter table public.ops_payouts        enable row level security;
alter table public.ops_daily_close    enable row level security;

do $$ declare p record; begin
  for p in select policyname, tablename from pg_policies
           where schemaname = 'public' and tablename in
           ('ops_issues','ops_issue_comments','ops_imports','ops_pos_bills','ops_payouts','ops_daily_close')
  loop execute format('drop policy %I on public.%I', p.policyname, p.tablename); end loop;
end $$;

-- Issues: everyone on the team can see and raise them and comment.
-- Editing: the person who raised it, the person it's assigned to, managers and the owner.
create policy ops_issues_read on public.ops_issues for select to authenticated
  using (public.ops_role() is not null);
create policy ops_issues_add on public.ops_issues for insert to authenticated
  with check (public.ops_role() is not null);
create policy ops_issues_edit on public.ops_issues for update to authenticated
  using (public.ops_is('owner','head_manager','manager') or created_by = auth.uid() or assigned_to = auth.uid())
  with check (public.ops_role() is not null);
create policy ops_issues_delete on public.ops_issues for delete to authenticated
  using (public.ops_is('owner'));

create policy ops_comments_read on public.ops_issue_comments for select to authenticated
  using (public.ops_role() is not null);
create policy ops_comments_add on public.ops_issue_comments for insert to authenticated
  with check (public.ops_role() is not null);

-- Money: the accountant and the owner. Managers can see the daily close and enter the
-- night's cash count, but cannot approve a day or touch imports and payouts.
create policy ops_imports_all on public.ops_imports for all to authenticated
  using (public.ops_is('owner','accountant')) with check (public.ops_is('owner','accountant'));
create policy ops_bills_all on public.ops_pos_bills for all to authenticated
  using (public.ops_is('owner','accountant')) with check (public.ops_is('owner','accountant'));
create policy ops_payouts_all on public.ops_payouts for all to authenticated
  using (public.ops_is('owner','accountant')) with check (public.ops_is('owner','accountant'));

create policy ops_close_read on public.ops_daily_close for select to authenticated
  using (public.ops_is('owner','accountant','head_manager','manager'));
create policy ops_close_add on public.ops_daily_close for insert to authenticated
  with check (public.ops_is('owner','accountant','head_manager','manager'));
create policy ops_close_edit on public.ops_daily_close for update to authenticated
  using (public.ops_is('owner','accountant','head_manager','manager'))
  with check (public.ops_is('owner','accountant','head_manager','manager'));
create policy ops_close_delete on public.ops_daily_close for delete to authenticated
  using (public.ops_is('owner','accountant'));

revoke all on public.ops_issues, public.ops_issue_comments, public.ops_imports,
              public.ops_pos_bills, public.ops_payouts, public.ops_daily_close,
              public.ops_daily_expected, public.ops_aggregator_recon from anon, public;
grant select, insert, update, delete on public.ops_issues, public.ops_imports,
              public.ops_pos_bills, public.ops_payouts, public.ops_daily_close to authenticated;
grant select, insert on public.ops_issue_comments to authenticated;
grant select on public.ops_daily_expected, public.ops_aggregator_recon to authenticated;

revoke execute on function public.ops_role(), public.ops_is(text[]), public.ops_name(),
  public.ops_me(), public.ops_team(), public.ops_set_member(text,text,text),
  public.ops_remove_member(uuid), public.ops_issue_before(), public.ops_issue_after(),
  public.ops_comment_before(), public.ops_import_before(), public.ops_close_before()
  from public, anon;
grant execute on function public.ops_role(), public.ops_is(text[]), public.ops_name(),
  public.ops_me(), public.ops_team(), public.ops_set_member(text,text,text),
  public.ops_remove_member(uuid) to authenticated;
