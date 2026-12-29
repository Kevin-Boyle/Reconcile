-- These tables stay after the daily reset. Better Auth makes its own tables
-- ("user", "session", "account", "verification") beside them.
create table if not exists visitors (
  user_id text primary key references "user" (id) on delete cascade,
  number int generated always as identity unique,
  role text not null default 'billing_specialist'
    check (role in ('account_owner', 'billing_specialist', 'controller', 'cfo', 'auditor'))
);

create table if not exists agent_usage (
  user_id text not null references "user" (id) on delete cascade,
  day date not null,
  runs int not null default 0,
  cost_micros bigint not null default 0,
  primary key (user_id, day)
);

-- The web app connects with a role of its own. It cannot drop a table or switch off
-- a trigger, so a fault in the app cannot get around the rules in this file.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'reconcile_web') then
    grant select, insert, update, delete on "user", session, account, verification to reconcile_web;
    grant select, insert, update on visitors, agent_usage to reconcile_web;
    grant usage on all sequences in schema public to reconcile_web;
  end if;
end $$;
