// Activity: what the operator learns about past visits to their own
// deployment, for the admin's Activity page.
//
// Interface: record / configure / prune / report. Behind it: the visits
// table, one row per finished visit (never a client address nor any other
// identifier), the retention, and the aggregates computed at read time in the
// admin's time zone. State lives in Postgres so every control plane instance
// records into, and reports from, the same table.
import type { Db, Query } from "../db/db.ts";
import type { FinishedVisit, VisitOutcome } from "../queue/queue.ts";

/** Every outcome, in the order the admin lists them. */
export const OUTCOMES: readonly VisitOutcome[] = ["visitor_ended", "time_limit", "left_queue", "start_failed", "stopped"];

const DAY_MS = 86_400_000;

/** Advisory lock key for the table's migration: arbitrary, distinct from the queue's. */
const SCHEMA_LOCK = 0x74727961; // "trya"

/**
 * Applied in order at every startup, so each statement must be idempotent.
 * Times are in ms since the epoch, like the tickets'. `session_ms` is null for
 * a visit whose session never became active; `wait_ms` runs from arrival to
 * the session's start, or to the end for those.
 */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS visits (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project     text NOT NULL,
  node        text NOT NULL,
  arrived_at  double precision NOT NULL,
  wait_ms     double precision NOT NULL,
  session_ms  double precision,
  outcome     text NOT NULL,
  gpu         boolean NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS visits_arrived ON visits (arrived_at)`,
];

/** The figures of a set of visits; the medians are null when no visit started. */
export interface VisitFigures {
  visits: number;
  /** Visits whose session became active. */
  sessions: number;
  medianSessionMs: number | null;
  /** From arrival to the session's start, over the visits that started. */
  medianWaitMs: number | null;
  left: number;
  failed: number;
}

/** One day of the period, as YYYY-MM-DD in the report's time zone. */
export interface DayFigures {
  date: string;
  visits: number;
  sessions: number;
}

/** The visits that arrived during a period, by day, outcome and project. */
export interface ActivityReport {
  /** Every day of the period, oldest first, today last. */
  days: DayFigures[];
  outcomes: Record<VisitOutcome, number>;
  total: VisitFigures;
  /** Projects with at least one visit, by name; `gpu` when any of its visits took a GPU. */
  projects: (VisitFigures & { project: string; gpu: boolean })[];
}

/** The period of a report: the last `days` days, today included, in `timeZone` (an IANA name); one project or all. */
export interface ReportQuery {
  days: number;
  timeZone: string;
  project?: string;
}

export interface Activity {
  /** Stores a finished visit, unless recording is off (retention 0). */
  record(visit: FinishedVisit): Promise<void>;
  /** Sets the retention in days; 0 turns recording off. */
  configure(retentionDays: number): void;
  /** Deletes the visits older than the retention: every visit when it is 0. */
  prune(): Promise<void>;
  report(query: ReportQuery): Promise<ActivityReport>;
}

/** What the activity needs: its database, the retention in days, and an injectable clock. */
export interface ActivityDeps {
  db: Db;
  retentionDays: number;
  now?: () => number;
}

/** Creates the activity, after creating or upgrading its table. */
export async function createActivity({ db, retentionDays, now = Date.now }: ActivityDeps): Promise<Activity> {
  await migrate(db);
  let retention = retentionDays;

  return {
    async record(visit) {
      if (retention > 0) await insertVisit(db.query, visit);
    },

    configure(days) {
      retention = days;
    },

    async prune() {
      await db.query(`DELETE FROM visits WHERE arrived_at < $1`, [retention > 0 ? now() - retention * DAY_MS : Infinity]);
    },

    report: (query) => readReport(db.query, now(), query),
  };
}

/** Creates or upgrades the visits table, under an advisory lock since several instances may start at once. */
async function migrate(db: Db): Promise<void> {
  await db.tx(async (q) => {
    await q(`SELECT pg_advisory_xact_lock(${SCHEMA_LOCK})`);

    for (const statement of SCHEMA) {
      await q(statement);
    }
  });
}

/** Inserts one visit, with its wait and session length derived from its times. */
async function insertVisit(q: Query, v: FinishedVisit): Promise<void> {
  const waitMs = (v.startedAt ?? v.endedAt) - v.arrivedAt;
  const sessionMs = v.startedAt !== undefined ? v.endedAt - v.startedAt : null;

  await q(
    `INSERT INTO visits (project, node, arrived_at, wait_ms, session_ms, outcome, gpu)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [v.project, v.node, v.arrivedAt, waitMs, sessionMs, v.outcome, v.gpu],
  );
}

/**
 * The visits of the period, each with its local day, as a CTE named
 * `period`, plus `today`. Parameters: $1 now (ms), $2 time zone, $3 days,
 * $4 project or null. The arrival bound keeps the index in use; the day
 * bounds make the period exact in the time zone.
 */
const PERIOD = `
  WITH today AS (
    SELECT (to_timestamp($1 / 1000.0) AT TIME ZONE $2)::date AS day
  ), period AS (
    SELECT v.*, (to_timestamp(v.arrived_at / 1000.0) AT TIME ZONE $2)::date AS day
    FROM visits v
    WHERE v.arrived_at > $1 - ($3 + 2) * ${DAY_MS}.0
      AND ($4::text IS NULL OR v.project = $4)
  ), visits_in AS (
    SELECT p.* FROM period p, today t
    WHERE p.day > t.day - $3::int AND p.day <= t.day
  )`;

/** The figures columns, over the rows of `visits_in` in the group. */
const FIGURES = `
  count(*)::int AS visits,
  count(session_ms)::int AS sessions,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY session_ms) AS median_session_ms,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms) FILTER (WHERE session_ms IS NOT NULL) AS median_wait_ms,
  count(*) FILTER (WHERE outcome = 'left_queue')::int AS left_queue,
  count(*) FILTER (WHERE outcome = 'start_failed')::int AS start_failed,
  bool_or(gpu) AS gpu`;

interface FiguresRow {
  project: string | null;
  visits: number;
  sessions: number;
  median_session_ms: number | null;
  median_wait_ms: number | null;
  left_queue: number;
  start_failed: number;
  gpu: boolean;
}

/** The figures of a period without visits. */
const NO_VISITS: VisitFigures = { visits: 0, sessions: 0, medianSessionMs: null, medianWaitMs: null, left: 0, failed: 0 };

/** Reads the report of `query` at `now`. */
async function readReport(q: Query, now: number, query: ReportQuery): Promise<ActivityReport> {
  const params = [now, query.timeZone, query.days, query.project ?? null];

  const [days, outcomes, figures] = await Promise.all([
    q<DayFigures>(
      `${PERIOD}
       SELECT to_char(d, 'YYYY-MM-DD') AS date,
         count(v.day)::int AS visits,
         count(v.session_ms)::int AS sessions
       FROM today t
       CROSS JOIN generate_series(t.day - ($3::int - 1), t.day, interval '1 day') AS d
       LEFT JOIN visits_in v ON v.day = d::date
       GROUP BY d ORDER BY d`,
      params,
    ),
    q<{ outcome: VisitOutcome; n: number }>(`${PERIOD} SELECT outcome, count(*)::int AS n FROM visits_in GROUP BY outcome`, params),
    q<FiguresRow>(`${PERIOD} SELECT project, ${FIGURES} FROM visits_in GROUP BY GROUPING SETS ((project), ()) ORDER BY project`, params),
  ]);

  const total = figures.find((f) => f.project === null);
  return {
    days,
    outcomes: countOutcomes(outcomes),
    total: total ? figuresOf(total) : NO_VISITS,
    projects: figures.filter((f) => f.project !== null).map((f) => ({ project: f.project!, gpu: f.gpu, ...figuresOf(f) })),
  };
}

/** Counts per outcome, with every outcome present. */
function countOutcomes(rows: { outcome: VisitOutcome; n: number }[]): Record<VisitOutcome, number> {
  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<VisitOutcome, number>;
  for (const r of rows) {
    if (Object.hasOwn(counts, r.outcome)) counts[r.outcome] = r.n;
  }
  return counts;
}

/** A figures row as the report gives it, medians rounded to the millisecond. */
function figuresOf(r: FiguresRow): VisitFigures {
  const round = (ms: number | null) => (ms === null ? null : Math.round(ms));

  return {
    visits: r.visits,
    sessions: r.sessions,
    medianSessionMs: round(r.median_session_ms),
    medianWaitMs: round(r.median_wait_ms),
    left: r.left_queue,
    failed: r.start_failed,
  };
}
