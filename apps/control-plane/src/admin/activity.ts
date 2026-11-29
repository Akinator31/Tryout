// The admin API's activity route: the figures of past visits by day of arrival,
// for the Activity page. Visits hold no client address nor identifier, so
// neither does the report.
import { Refusal, type Reply, type Routes, type SignedIn } from "./request.ts";
import type { Activity, ActivityReport, VisitFigures } from "../activity/activity.ts";

export interface ActivityRoutesDeps {
  activity: Pick<Activity, "report">;
}

/** Longest period a report covers, in days; the page offers 7, 30 and 90. */
const MAX_DAYS = 366;

const DEFAULT_DAYS = 30;

/**
 * Whether `name` is an IANA time zone name this runtime knows, such as
 * Europe/Paris or UTC. Offsets such as +01:00 are refused: Intl accepts
 * them, but Postgres reads them as POSIX zones, with the sign flipped.
 */
function isTimeZone(name: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(name)) return false;

  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** Whether a database error says the time zone is unknown: a name Intl knows and Postgres's tzdata does not. */
function isUnknownZone(e: unknown): boolean {
  return e instanceof Error && /time zone .* not recognized/.test(e.message);
}

/** The period's length from `days`, 30 when absent; refused unless a whole number from 1 to MAX_DAYS. */
function parseDays(value: string | null): number {
  if (value === null) return DEFAULT_DAYS;

  const days = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(days >= 1 && days <= MAX_DAYS)) throw new Refusal(400, `days must be a whole number from 1 to ${MAX_DAYS}`);
  return days;
}

/** The time zone from `tz`, UTC when absent; refused when unknown. */
function parseTimeZone(value: string | null): string {
  if (value === null) return "UTC";

  if (!value || !isTimeZone(value)) throw new Refusal(400, "tz must be an IANA time zone, such as Europe/Paris");
  return value;
}

/** A figures object in the API's snake_case. */
function figuresView(f: VisitFigures): Record<string, unknown> {
  return {
    visits: f.visits,
    sessions: f.sessions,
    median_session_ms: f.medianSessionMs,
    median_wait_ms: f.medianWaitMs,
    left_queue: f.left,
    start_failed: f.failed,
  };
}

/** A report in the API's snake_case. */
function reportView(r: ActivityReport): Record<string, unknown> {
  return {
    days: r.days,
    outcomes: r.outcomes,
    total: figuresView(r.total),
    projects: r.projects.map(({ project, gpu, ...f }) => ({ project, gpu, ...figuresView(f) })),
  };
}

/**
 * The activity route, to mount on the admin handler:
 *
 * - `GET activity?days=30&tz=Europe/Paris&project=cli`: the visits that
 *   arrived during the last `days` days (today included) in time zone `tz`,
 *   for one project or, without `project`, all of them.
 */
export function activityRoutes({ activity }: ActivityRoutesDeps): Routes {
  /** The report of the period the query names. */
  async function readActivity({ req }: SignedIn): Promise<Reply> {
    const query = new URL(req.url ?? "/", "http://x").searchParams;
    const report = await activity.report({
      days: parseDays(query.get("days")),
      timeZone: parseTimeZone(query.get("tz")),
      project: query.get("project") || undefined,
    }).catch((e) => {
      throw isUnknownZone(e) ? new Refusal(400, "tz is not a time zone the database knows") : e;
    });

    return { status: 200, body: reportView(report) };
  }

  return { "GET activity": readActivity };
}
