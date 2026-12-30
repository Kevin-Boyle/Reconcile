import type { EvidenceItem } from "@/components/match-evidence";
import type { MatchChoice } from "@/components/match-review";
import type { IsoDate } from "@/core/dates";
import type { Cents } from "@/core/money";
import type { Db } from "./db";

export interface QueueItem {
  paymentId: string;
  customer: string;
  amount: Cents;
  received: IsoDate;
  state: "needs a match" | "unknown sender" | "proposal ready" | "agent working";
}

/** Lists the payments that still have unapplied cash, oldest first. */
export async function getQueue(db: Db): Promise<QueueItem[]> {
  const { rows } = await db.query(
    `select p.id as "paymentId", coalesce(c.name, 'an unknown sender') as customer, p.unapplied as amount, p.received,
       case
         when exists (select 1 from company.proposals
                      where payment_id = p.id and status = 'waiting') then 'proposal ready'
         when exists (select 1 from company.agent_runs
                      where payment_id = p.id and status = 'running'
                        and started_at >= now() - interval '10 minutes') then 'agent working'
         when p.customer_id is null then 'unknown sender'
         else 'needs a match'
       end as state
     from company.payment_balances p left join company.customers c on c.id = p.customer_id
     where p.unapplied > 0 order by p.received, p.id`,
  );
  return rows;
}

export interface SavedProposal {
  id: string;
  isExample: boolean;
  status: "waiting" | "approved" | "rejected";
  entryId: number | null;
  choices: MatchChoice[];
  summary: string;
  evidence: EvidenceItem[];
}

export async function getLastProposal(db: Db, paymentId: string): Promise<SavedProposal | null> {
  const { rows } = await db.query(
    `select p.id, r.is_example as "isExample", p.status, p.entry_id as "entryId", p.choices,
       p.summary, p.evidence
     from company.proposals p join company.agent_runs r on r.id = p.run_id
     where p.payment_id = $1 order by p.created_at desc limit 1`,
    [paymentId],
  );
  return rows[0] ?? null;
}

export interface LastRun {
  id: string;
  status: string;
  outcome: string | null;
}

export async function getLastRun(db: Db, paymentId: string): Promise<LastRun | null> {
  const { rows } = await db.query(
    `select id, status, outcome from company.agent_runs
     where payment_id = $1 order by started_at desc limit 1`,
    [paymentId],
  );
  return rows[0] ?? null;
}

export interface DayCheck {
  day: IsoDate;
  checks: number;
  failed: string[];
}

export async function getDayChecks(db: Db, limit = 31): Promise<DayCheck[]> {
  const { rows } = await db.query("select * from company.day_checks order by day desc limit $1", [
    limit,
  ]);
  return rows;
}

export interface ClockState {
  today: IsoDate;
  movedAt: Date | null;
  movedBy: number | null;
}

export async function getClock(db: Db): Promise<ClockState> {
  const { rows } = await db.query(
    `select today, moved_at as "movedAt", moved_by as "movedBy" from company.clock`,
  );
  return rows[0];
}

export interface AuditEvent {
  id: number;
  at: Date;
  visitorNumber: number | null;
  role: string | null;
  action: string;
  subject: string;
}

export async function getActivity(db: Db, limit = 10): Promise<AuditEvent[]> {
  const { rows } = await db.query(
    `select id, at, visitor_number as "visitorNumber", role, action, subject
     from company.audit_events order by id desc limit $1`,
    [limit],
  );
  return rows;
}
