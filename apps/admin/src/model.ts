// What the admin API answers, in its own snake_case; see the control plane's
// admin/http.ts, admin/sessions.ts, admin/activity.ts and admin/settings.ts.
import type { SettingsDocument } from "./settings/document.ts";

/** `GET me`: the signed-in account, the control plane's version, and what the project preview needs. */
export interface Me {
  name: string;
  version: string;
  /** The origin visitors reach the control plane at; null when tryout.yaml has no public_url. */
  public_url: string | null;
  /** Whether the project preview is on: public_url set and admin_preview not false. */
  preview: boolean;
}

/** One live ticket of `GET sessions`; times in ms since the epoch. */
export interface Session {
  ticket: string;
  project: string;
  node: string;
  state: "waiting" | "starting" | "active";
  /** 1 for the first in line; waiting tickets only. */
  position?: number;
  created_at: number;
  /** Active tickets only. */
  started_at?: number;
  /** Active tickets only. */
  ends_at?: number;
}

/** How a visit ended; see the control plane's queue.ts. */
export type VisitOutcome = "visitor_ended" | "time_limit" | "left_queue" | "start_failed" | "stopped";

/** Figures of a set of visits; medians in ms, null when no visit started. */
export interface VisitFigures {
  visits: number;
  sessions: number;
  median_session_ms: number | null;
  /** Over the visits that started. */
  median_wait_ms: number | null;
  left_queue: number;
  start_failed: number;
}

/** `GET activity`: the finished visits that arrived during the period, in the browser's time zone. */
export interface ActivityReport {
  /** Every day of the period as YYYY-MM-DD, oldest first, today last. */
  days: { date: string; visits: number; sessions: number }[];
  outcomes: Record<VisitOutcome, number>;
  total: VisitFigures;
  /** Projects with at least one visit, by name; `gpu` when any of its visits took a GPU. */
  projects: (VisitFigures & { project: string; gpu: boolean })[];
}

/** One account of `GET accounts`. */
export interface Account {
  name: string;
  created_at: number;
}

/** `GET settings`: the active revision's number and document; null and empty before the first. */
export interface ActiveSettings {
  revision: number | null;
  document: SettingsDocument;
}

/** One revision of `GET revisions`, without its document; this one field is camelCase. */
export interface RevisionSummary {
  id: number;
  /** The revision it was edited from; null for the first. */
  parent: number | null;
  author: string;
  note: string | null;
  /** In ms since the epoch. */
  createdAt: number;
}

/** `GET revisions/:id`. */
export interface Revision extends RevisionSummary {
  document: SettingsDocument;
}

/** `POST config/validate` when the document passes: what does not prevent applying it. */
export interface Validation {
  warnings: string[];
}

/** What an agent's /healthz said about itself; each field only when the agent sent it. */
export interface AgentReport {
  version?: string;
  profile?: string;
  arch?: string;
  default_runtime?: string;
  runtimes?: string[];
  sessions?: number;
  max_sessions?: number;
  /** How the node's gateway routes: empty by path, else sessions at <id>.<session_domain>. Absent from older agents. */
  session_domain?: string;
  /** Only on a node with GPU_DEVICES: its CDI devices, GPU_SESSIONS and the GPU sessions in use. */
  gpu?: { devices: string[]; sessions: number; in_use: number };
}

/** One node of `GET nodes`: a node of the applied settings, its last health check and live tickets. */
export interface NodeView {
  name: string;
  up: boolean;
  /** When the last check ended, in ms since the epoch; null before the first. */
  checked_at: number | null;
  agent?: AgentReport;
  error?: string;
  tickets: { waiting: number; starting: number; active: number };
}
