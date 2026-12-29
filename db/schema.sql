-- The demo company. The daily reset drops this schema and builds it again.
-- Visitor accounts and usage limits are in other tables, so a reset keeps them.
drop schema if exists company cascade;
create schema company;
set local search_path to company;

create table clock (
  only_row boolean primary key default true check (only_row),
  today date not null
);

create table customers (
  id bigint generated always as identity primary key,
  name text not null,
  -- Where the record came from. A repeated import finds the same record.
  source_system text not null,
  source_id text not null,
  unique (source_system, source_id)
);

create table periods (
  month date primary key check (extract(day from month) = 1),
  status text not null check (status in ('open', 'closing', 'locked'))
);

-- Counters give numbers with no gaps. A sequence skips a number after a rollback.
create table counters (
  name text primary key,
  last_value bigint not null
);

create table entries (
  id bigint generated always as identity primary key,
  number text not null unique,
  date date not null,
  description text not null,
  source_type text not null,
  source_id text not null,
  created_at timestamptz not null default now(),
  -- The same source cannot be posted twice for the same reason.
  unique (source_type, source_id, description)
);

create table entry_lines (
  entry_id bigint not null references entries,
  line_number int not null,
  account text not null,
  debit bigint not null check (debit >= 0),
  credit bigint not null check (credit >= 0),
  note text,
  primary key (entry_id, line_number),
  check ((debit = 0) <> (credit = 0))
);

create table invoices (
  number text primary key,
  customer_id bigint not null references customers,
  issued date not null,
  due date not null,
  amount bigint not null check (amount > 0),
  source_system text not null,
  source_id text not null,
  unique (source_system, source_id)
);

create table payments (
  id text primary key,
  customer_id bigint not null references customers,
  received date not null,
  amount bigint not null check (amount > 0),
  memo text not null,
  source_system text not null,
  source_id text not null,
  unique (source_system, source_id)
);

create table applications (
  payment_id text not null references payments,
  invoice_number text not null references invoices,
  amount bigint not null check (amount > 0),
  entry_id bigint not null references entries,
  primary key (payment_id, invoice_number)
);

create view invoice_balances as
select i.*, i.amount - coalesce(sum(a.amount), 0)::bigint as balance
from invoices i left join applications a on a.invoice_number = i.number
group by i.number;

create view payment_balances as
select p.*, p.amount - coalesce(sum(a.amount), 0)::bigint as unapplied
from payments p left join applications a on a.payment_id = p.id
group by p.id;

create table agent_runs (
  id uuid primary key default gen_random_uuid(),
  agent text not null,
  payment_id text not null references payments,
  status text not null check (status in ('running', 'proposed', 'passed to a person', 'failed')),
  -- An example is written by hand. No model is called for it.
  is_example boolean not null,
  model text,
  prompt_version text,
  steps jsonb not null default '[]',
  outcome text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_micros bigint not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

-- Only one run at a time can work on a payment.
create unique index one_run_per_payment on agent_runs (payment_id) where status = 'running';

create table proposals (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references agent_runs,
  payment_id text not null references payments,
  -- The sets that a reviewer can select. The agent proposes the first.
  choices jsonb not null,
  summary text not null,
  evidence jsonb not null,
  -- A digest of the records that the agent read. If they change, approval fails.
  records_digest text not null,
  status text not null default 'waiting' check (status in ('waiting', 'approved', 'rejected')),
  entry_id bigint references entries,
  created_at timestamptz not null default now(),
  check ((status = 'approved') = (entry_id is not null))
);

create unique index one_waiting_proposal on proposals (payment_id) where status = 'waiting';

create table audit_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- A number such as 12. Other visitors see "Visitor 12" and never a name.
  visitor_number int,
  role text,
  action text not null,
  subject text not null,
  detail jsonb not null default '{}'
);

create function refuse_change() returns trigger language plpgsql as $$
begin
  raise exception '% cannot be changed or deleted. Post a reversal.', tg_table_name;
end $$;

create trigger entries_fixed before update or delete on entries
  for each row execute function refuse_change();
create trigger entry_lines_fixed before update or delete on entry_lines
  for each row execute function refuse_change();
create trigger audit_events_fixed before update or delete on audit_events
  for each row execute function refuse_change();

-- This check runs at commit, after all the lines of an entry are saved.
create function check_entry() returns trigger language plpgsql as $$
declare
  target bigint := coalesce((to_jsonb(new) ->> 'entry_id'), (to_jsonb(new) ->> 'id'))::bigint;
  debits bigint;
  credits bigint;
begin
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into debits, credits
  from company.entry_lines where entry_id = target;
  if debits = 0 or debits <> credits then
    raise exception 'Entry % does not balance: debits %, credits %.', target, debits, credits;
  end if;
  return null;
end $$;

create constraint trigger entries_balance after insert on entries
  deferrable initially deferred for each row execute function check_entry();
create constraint trigger entry_lines_balance after insert on entry_lines
  deferrable initially deferred for each row execute function check_entry();

create function check_period() returns trigger language plpgsql as $$
begin
  if not exists (
    select 1 from company.periods
    where month = date_trunc('month', new.date)::date and status = 'open'
  ) then
    raise exception 'The month of % is not open for posting.', new.date;
  end if;
  return new;
end $$;

create trigger entries_period before insert on entries
  for each row execute function check_period();
