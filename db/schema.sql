-- The demo company. The daily reset drops this schema and builds it again.
-- Visitor accounts and usage limits are in other tables, so a reset keeps them.
drop schema if exists company cascade;
create schema company;
set local search_path to company;

create table clock (
  only_row boolean primary key default true check (only_row),
  today date not null,
  started_at timestamptz not null default now(),
  moved_at timestamptz,
  moved_by int
);

create table customers (
  id bigint generated always as identity primary key,
  name text not null,
  -- Where the record came from. A repeated import finds the same record.
  source_system text not null,
  source_id text not null,
  unique (source_system, source_id)
);

-- The terms are one document, because the billing code reads them together.
-- A contract is not edited after it is confirmed.
create table contracts (
  id text primary key,
  customer_id bigint not null references customers,
  document jsonb not null,
  needs_purchase_order boolean not null default false
);

-- A contract has at most one next term.
create unique index one_next_term on contracts ((document ->> 'renews'));

-- The proposal for the next term of a contract. A signed one names the new contract.
create table renewals (
  id bigint generated always as identity primary key,
  contract_id text not null references contracts,
  status text not null check (status in ('drafted', 'waiting', 'signed', 'rejected')),
  drafted date not null,
  -- What code read from the records when the proposal was drafted.
  facts jsonb not null,
  -- The proposal as it was drafted, and the terms that a person sent for approval.
  proposal jsonb not null,
  terms jsonb not null,
  prepared_by int,
  decided_by int,
  decided date,
  new_contract_id text unique references contracts,
  check ((status = 'signed') = (new_contract_id is not null))
);
create unique index one_open_renewal on renewals (contract_id) where status <> 'rejected';

-- How each invented customer behaves. The simulator reads this. The app does not.
create table simulated_customers (
  customer_id bigint primary key references customers,
  habit text not null check (habit in ('early', 'on time', 'late', 'very late', 'in batches')),
  meter jsonb,
  pays_by_card boolean not null default false
);

create table purchase_orders (
  number text primary key,
  contract_id text not null references contracts,
  value bigint not null check (value > 0),
  starts date not null,
  ends date not null check (ends > starts)
);

-- Usage as it arrives. The unique ID stops the same event from counting twice.
create table usage_events (
  event_id text primary key,
  contract_id text not null references contracts,
  line_id text not null,
  day date not null,
  quantity bigint not null check (quantity >= 0),
  -- A person can leave out an event that came from a meter error. It stays on record.
  excluded boolean not null default false
);
create index usage_by_contract on usage_events (contract_id, day);

create table periods (
  month date primary key check (extract(day from month) = 1),
  status text not null check (status in ('open', 'closing', 'locked'))
);

-- What people did to close each month. The figures come from the ledger.
create table closes (
  month date primary key references periods,
  started_by int not null,
  started date not null,
  -- The large movements, with the text that explains each one.
  movements jsonb,
  explanations jsonb,
  run_id uuid,
  accepted_by int,
  signed_by int,
  signed date,
  check ((movements is null) = (explanations is null)),
  check (accepted_by is null or explanations is not null),
  check (signed_by is null or accepted_by is not null)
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
  contract_id text references contracts,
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
  -- These are empty for work that has no contract.
  contract_id text references contracts,
  billing_date date,
  credit_used bigint not null default 0,
  purchase_order text references purchase_orders,
  unique (source_system, source_id),
  unique (contract_id, billing_date)
);

create table invoice_lines (
  invoice_number text not null references invoices,
  line_number int not null,
  kind text not null check (kind in ('recurring', 'usage', 'credit', 'late charge')),
  amount bigint not null,
  -- The period, the description and the working, as they were on the day of issue.
  charge jsonb not null,
  primary key (invoice_number, line_number)
);

-- An invoice that a person must look at before it gets a number.
create table invoice_drafts (
  id uuid primary key default gen_random_uuid(),
  contract_id text not null references contracts,
  billing_date date not null,
  reason text not null check (reason in ('usage', 'purchase order')),
  detail text not null,
  document jsonb not null,
  invoice_number text references invoices,
  unique (contract_id, billing_date)
);

-- The usage charge for each month, accrued on the last day of the month.
create table usage_months (
  contract_id text not null references contracts,
  line_id text not null,
  month date not null,
  quantity bigint not null,
  amount bigint not null check (amount >= 0),
  invoice_number text references invoices,
  primary key (contract_id, line_id, month)
);

-- The card processor collects payments and sends them to the bank together, less its fee.
create table payouts (
  id text primary key,
  date date not null,
  gross bigint not null check (gross > 0),
  fee bigint not null check (fee >= 0)
);

create table payments (
  id text primary key,
  method text not null default 'bank' check (method in ('bank', 'card')),
  -- A card payment has no payout until the processor sends the money.
  payout_id text references payouts,
  -- This is empty until a person finds out who sent the money.
  customer_id bigint references customers,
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
  -- What the payment covers, and the bank fee that was taken out on the way.
  amount bigint not null check (amount > 0),
  fee bigint not null default 0 check (fee >= 0),
  entry_id bigint not null references entries,
  primary key (payment_id, invoice_number)
);

-- What the bank says, in its own words. The platform compares its cash with these lines.
create table bank_lines (
  id bigint generated always as identity primary key,
  date date not null,
  amount bigint not null check (amount <> 0),
  description text not null,
  payout_id text references payouts,
  -- A charge by the bank itself. The platform made no entry for it.
  is_bank_charge boolean not null default false
);

-- Something that the daily comparison could not explain.
create table differences (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('short payout', 'bank line')),
  found date not null,
  -- For a short payout, what is missing. For a bank line, the line itself.
  amount bigint not null check (amount <> 0),
  payout_id text unique references payouts,
  bank_line_id bigint unique references bank_lines,
  status text not null default 'open' check (status in ('open', 'asked', 'closed')),
  entry_id bigint references entries,
  check ((payout_id is null) <> (bank_line_id is null)),
  check ((status = 'closed') = (entry_id is not null))
);

-- A customer says that part of an invoice is wrong. Interest stops on that amount.
create table disputes (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null references invoices,
  line_number int not null,
  amount bigint not null check (amount > 0),
  reason text not null,
  opened date not null,
  -- An accepted dispute stays accepted until its credit memo is decided.
  status text not null default 'open' check (status in ('open', 'accepted', 'closed')),
  closed date,
  check ((status = 'closed') = (closed is not null)),
  foreign key (invoice_number, line_number) references invoice_lines
);
create unique index one_dispute on disputes (invoice_number) where status <> 'closed';

-- A change to what a customer owes, or money sent back. A person prepares it and
-- another role approves it.
create table adjustments (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('credit memo', 'waiver', 'refund', 'write-off')),
  customer_id bigint references customers,
  invoice_number text references invoices,
  line_number int,
  payment_id text references payments,
  dispute_id uuid references disputes,
  amount bigint not null check (amount > 0),
  reason text not null,
  status text not null default 'waiting' check (status in ('waiting', 'approved', 'rejected')),
  requested date not null,
  decided date,
  prepared_by int,
  -- Each decision: the role, the visitor and the date.
  decisions jsonb not null default '[]',
  -- A waiver of interest that was not billed yet has no entry.
  entry_id bigint references entries,
  check ((invoice_number is null) <> (payment_id is null)),
  check ((status = 'waiting') = (decided is null))
);
create unique index one_request_per_invoice on adjustments (invoice_number) where status = 'waiting';
create unique index one_request_per_payment on adjustments (payment_id) where status = 'waiting';

-- The interest on a late invoice that was billed or waived so far.
create table late_charges (
  id bigint generated always as identity primary key,
  late_invoice text not null references invoices,
  through date not null,
  amount bigint not null check (amount > 0),
  billed_on text references invoices,
  waived_by uuid references adjustments,
  check ((billed_on is null) <> (waived_by is null))
);
create index late_charges_by_invoice on late_charges (late_invoice);
create index adjustments_by_invoice on adjustments (invoice_number);
create index adjustments_by_payment on adjustments (payment_id);

create index payments_in_transit on payments (received) where method = 'card' and payout_id is null;
create index entries_by_contract on entries (contract_id);
create index applications_by_invoice on applications (invoice_number);
create index invoices_by_customer on invoices (customer_id);
create index payments_by_customer on payments (customer_id);

-- The sum is a subquery, so a filter on the customer reads only that customer's rows.
create view invoice_balances as
select i.*, i.amount - (
  select coalesce(sum(a.amount + a.fee), 0)::bigint from applications a
  where a.invoice_number = i.number
) - (
  -- A refund returns money for an invoice that was paid before it was reduced.
  select coalesce(sum(case kind when 'refund' then -d.amount else d.amount end), 0)::bigint
  from adjustments d
  where d.invoice_number = i.number and d.status = 'approved' and d.entry_id is not null
) as balance
from invoices i;

create view payment_balances as
select p.*, p.amount - (
  select coalesce(sum(a.amount), 0)::bigint from applications a where a.payment_id = p.id
) - (
  select coalesce(sum(d.amount), 0)::bigint from adjustments d
  where d.payment_id = p.id and d.status = 'approved'
) as unapplied
from payments p;

-- Payments that the simulator will send later. Each is planned when its invoice is issued.
create table planned_payments (
  id bigint generated always as identity primary key,
  customer_id bigint not null references customers,
  pay_on date not null,
  amount bigint not null check (amount > 0),
  memo text not null,
  invoices text[] not null,
  sent boolean not null default false
);
-- The invoices that the simulated customers have already seen.
create table seen_invoices (number text primary key references invoices);
create index planned_by_date on planned_payments (pay_on) where not sent;

-- The result of the checks on the books after each simulated day.
create table day_checks (
  day date primary key,
  checks int not null,
  failed text[] not null
);

-- The CRM that orders come from. Visitors can switch it off or change it.
create table connections (
  slot text primary key check (slot in ('crm', 'books')),
  vendor text not null,
  is_on boolean not null,
  check (vendor in ('salesforce', 'hubspot') and slot = 'crm'
    or vendor in ('quickbooks', 'netsuite') and slot = 'books')
);

-- Each entry that was sent to an accounting package, with its id there or the refusal.
create table ledger_copies (
  vendor text not null,
  entry_id bigint not null references entries,
  their_id text,
  problem text,
  sent date not null,
  primary key (vendor, entry_id),
  check ((their_id is null) <> (problem is null))
);

-- Stands in for the outside accounting package when no real one is connected.
create table sample_books (
  id bigint generated always as identity primary key,
  vendor text not null,
  kind text not null check (kind in ('customer', 'vendor', 'entry')),
  key text not null,
  document jsonb not null,
  unique (vendor, kind, key)
);

-- How the fields of a CRM become ours. A change makes a new version, for later imports.
create table mappings (
  vendor text not null,
  version int not null,
  document jsonb not null,
  approved_by int,
  primary key (vendor, version)
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  source_system text not null,
  source_id text not null,
  source_customer_id text not null,
  mapping_version int not null,
  -- The record as the CRM gave it, and the same record in the platform's form.
  source jsonb not null,
  document jsonb,
  -- Why the import stopped.
  problems text[] not null default '{}',
  imported date not null,
  status text not null check (status in ('stopped', 'new', 'read', 'confirmed', 'rejected')),
  -- An order or contract that looks the same. A person must decide.
  looks_like text,
  -- The terms that the agent read from the signed contract.
  reading jsonb,
  contract_id text unique references contracts,
  unique (source_system, source_id),
  check ((status = 'stopped') = (document is null)),
  check (status not in ('read', 'confirmed') or reading is not null),
  check ((status = 'confirmed') = (contract_id is not null))
);

-- Each way in which a confirmed contract is not standard, and who accepted it.
create table exceptions (
  id bigint generated always as identity primary key,
  contract_id text not null references contracts,
  type text not null,
  detail text not null,
  clause text,
  approved_role text not null,
  approved_by int,
  approved date not null
);

-- The companies that Harborline buys from.
create table vendors (
  id bigint generated always as identity primary key,
  name text not null unique,
  terms int not null check (terms >= 0),
  -- The end of the bank account on file. A payment never goes to another one.
  bank text not null,
  prefix text not null,
  format text not null check (format in ('electronic', 'pdf'))
);

create table vendor_orders (
  number text primary key,
  vendor_id bigint not null references vendors,
  placed date not null,
  -- The items, with quantity, price and account. They do not change.
  lines jsonb not null,
  total bigint not null check (total > 0),
  status text not null check (status in ('waiting', 'approved', 'rejected')),
  prepared_by int,
  decided_by int
);

create table deliveries (
  id bigint generated always as identity primary key,
  order_number text not null references vendor_orders,
  date date not null,
  lines jsonb not null
);

-- One transfer to several suppliers. One role prepares it and another approves it.
create table payment_runs (
  number text primary key,
  prepared date not null,
  prepared_by int,
  total bigint not null check (total > 0),
  status text not null check (status in ('waiting', 'approved', 'rejected')),
  decided date,
  decided_by int,
  check ((status = 'waiting') = (decided is null))
);
create unique index one_waiting_run on payment_runs (status) where status = 'waiting';

create table bills (
  id bigint generated always as identity primary key,
  vendor_id bigint not null references vendors,
  arrived date not null,
  format text not null check (format in ('electronic', 'pdf')),
  -- The bill as the supplier wrote it, and what was read from it.
  document jsonb not null,
  reading jsonb,
  status text not null check (status in ('new', 'held', 'approved', 'paid', 'rejected')),
  -- What an approval pays for, and how much.
  number text,
  order_number text references vendor_orders,
  accepted jsonb,
  amount bigint check (amount > 0),
  decided_by int,
  run_number text references payment_runs,
  check (status = 'new' or reading is not null),
  check ((status in ('approved', 'paid')) = (amount is not null)),
  check ((amount is null) = (accepted is null)),
  check (status <> 'paid' or run_number is not null)
);
-- The database also refuses to approve the same bill twice.
create unique index one_payment_per_bill on bills (vendor_id, number)
  where status in ('approved', 'paid');

-- What the simulated suppliers will do. Each delivery plans its own bill.
create table supplier_events (
  id bigint generated always as identity primary key,
  day date not null,
  order_number text not null references vendor_orders,
  plan jsonb not null,
  done boolean not null default false
);
create index supplier_events_by_day on supplier_events (day) where not done;

create table agent_runs (
  id uuid primary key default gen_random_uuid(),
    agent text not null,
  payment_id text references payments,
    order_id uuid references orders,
    month date references periods,
    bill_id bigint references bills,
  -- A renewal proposal belongs to the contract that ends.
  contract_id text references contracts,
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
    finished_at timestamptz,
  check (num_nonnulls(payment_id, order_id, month, bill_id, contract_id) = 1)
);

-- Only one run at a time can work on a payment.
create unique index one_run_per_payment on agent_runs (payment_id) where status = 'running';
create unique index one_run_per_order on agent_runs (order_id) where status = 'running';
create unique index one_run_per_month on agent_runs (month) where status = 'running';
create unique index one_run_per_bill on agent_runs (bill_id) where status = 'running';
create unique index one_run_per_contract on agent_runs (contract_id) where status = 'running';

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
    -- While a month closes, it accepts only the entry that explains a bank difference.
  if not exists (
    select 1 from company.periods
    where month = date_trunc('month', new.date)::date
      and (status = 'open' or status = 'closing' and new.source_type = 'difference')
  ) then
    raise exception 'The month of % is not open for posting.', new.date;
  end if;
  return new;
end $$;

create trigger entries_period before insert on entries
  for each row execute function check_period();

-- A month moves only forward, and the oldest month locks first.
create function check_lock() returns trigger language plpgsql as $$
begin
  if (old.status, new.status) not in (('open', 'closing'), ('closing', 'locked'))
    or new.month <> old.month then
    raise exception 'The month of % cannot go from % to %.', old.month, old.status, new.status;
  end if;
  if exists (select 1 from company.periods where month < new.month and status <> 'locked') then
    raise exception 'An earlier month is not locked.';
  end if;
  return new;
end $$;

create trigger periods_lock before update on periods
  for each row execute function check_lock();

-- The web app connects with a role of its own. It cannot drop a table or switch off
-- a trigger, so a fault in the app cannot get around the rules in this file.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'reconcile_web') then
    grant usage on schema company to reconcile_web;
    grant select, insert on all tables in schema company to reconcile_web;
    grant usage on all sequences in schema company to reconcile_web;
    grant update on company.clock, company.counters, company.agent_runs, company.proposals,
      company.planned_payments, company.usage_events, company.usage_months,
      company.invoice_drafts, company.day_checks to reconcile_web;
    grant update on company.orders, company.connections, company.closes, company.ledger_copies, company.adjustments, company.disputes, company.differences to reconcile_web;
            grant update (status, decided_by) on company.vendor_orders to reconcile_web;
    grant update (status, decided, decided_by) on company.payment_runs to reconcile_web;
    grant update (reading, status, number, order_number, accepted, amount, decided_by, run_number)
      on company.bills to reconcile_web;
        grant update (done) on company.supplier_events to reconcile_web;
    grant update (status, drafted, facts, proposal, terms, prepared_by, decided_by, decided,
      new_contract_id) on company.renewals to reconcile_web;
    grant update (status) on company.periods to reconcile_web;
    grant update (customer_id, payout_id) on company.payments to reconcile_web;
    grant delete on company.planned_payments to reconcile_web;
  end if;
end $$;
