// Whether a node's public_url matches how its gateway routes sessions. The
// node decides (SESSION_DOMAIN in its .env, read by the agent and the
// gateway); its agent reports it on /healthz as session_domain, empty for path
// routing. A mismatch would hand visitors URLs that the gateway answers with
// 404, so the node counts as down and the settings dry run refuses it.
import type { NodeConfig } from "../config/config.ts";
import type { HealthReport } from "./health.ts";

/** The session domain an agent reports; empty (path routing) when absent, as from agents older than the field. */
function sessionDomain(report: HealthReport): string {
  return typeof report.session_domain === "string" ? report.session_domain.toLowerCase() : "";
}

/** The host of a URL template (lowercase, without its port) and its path; `{session}` stays as written. */
function templateParts(template: string): { host: string; path: string } {
  const rest = template.split("://")[1];
  const slash = rest.indexOf("/");
  const authority = slash < 0 ? rest : rest.slice(0, slash);
  const path = slash < 0 ? "/" : rest.slice(slash).split(/[?#]/)[0];

  return { host: authority.toLowerCase().replace(/:\d+$/, ""), path };
}

/** Why `node`'s public_url does not fit the routing its agent reports; undefined when it does. */
export function routingMismatch(node: NodeConfig, report: HealthReport): string | undefined {
  const domain = sessionDomain(report);
  const { host, path } = templateParts(node.public_url);

  if (domain && (host !== `{session}.${domain}` || path !== "/")) {
    return `the node's SESSION_DOMAIN is ${domain}: public_url must be scheme://{session}.${domain}[:port]/, with no path: the gateway serves sessions at the root`;
  }
  if (!domain && host.includes("{session}")) {
    return "the node routes by path (no SESSION_DOMAIN): public_url must put {session} in the path, such as https://node.example/s/{session}/";
  }
  return undefined;
}

/** Returns the report of a node whose public_url fits its routing; throws the mismatch otherwise. */
export function checkRouting(node: NodeConfig, report: HealthReport): HealthReport {
  const mismatch = routingMismatch(node, report);
  if (mismatch) throw new Error(mismatch);
  return report;
}
