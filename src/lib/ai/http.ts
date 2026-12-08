/* Shared bits for the AI-facing HTTP endpoints: CORS (bearer auth, never cookies, so any origin is fine) and 401s. */

import { appUrl } from "../mail";
import { authenticate, type Authed } from "./access";

export const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS, ...headers } });
}

export const preflight = (): Response => new Response(null, { status: 204, headers: CORS });

export async function baseUrl(): Promise<string> {
  return (await appUrl()).replace(/\/+$/, "");
}

export const MCP_PATH = "/api/mcp";

/** The person and organization a request acts for, or a 401 that points the client at OAuth discovery. */
export async function requireBearer(req: Request): Promise<Authed | Response> {
  const r = await authenticate(req);
  if ("actor" in r) return r;
  const base = await baseUrl();
  const challenge = `Bearer realm="kokoon-task", resource_metadata="${base}/.well-known/oauth-protected-resource${MCP_PATH}"${r.error === "invalid" ? `, error="invalid_token", error_description="${r.message.replace(/"/g, "'")}"` : ""}`;
  return json({ error: r.error === "invalid" ? "invalid_token" : "unauthorized", error_description: r.message }, 401, { "WWW-Authenticate": challenge });
}
