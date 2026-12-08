import { handleRpc } from "@/lib/ai/mcp";
import { baseUrl, json, preflight, requireBearer, CORS } from "@/lib/ai/http";

export const dynamic = "force-dynamic";

/** MCP over Streamable HTTP. Point any MCP client here; it signs in with OAuth or a personal access token. */
export async function POST(req: Request): Promise<Response> {
  const auth = await requireBearer(req);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: the body must be JSON." } }, 400);
  }
  const out = await handleRpc(body, auth.actor, { base: await baseUrl(), now: new Date() });
  if (out === null) return new Response(null, { status: 202, headers: CORS });
  return json(out);
}

/** No server-initiated stream and no sessions: GET and DELETE are not offered, as the spec allows. */
export async function GET(): Promise<Response> {
  return new Response("This MCP server answers POST requests only.", { status: 405, headers: { Allow: "POST, OPTIONS", ...CORS } });
}

export async function DELETE(): Promise<Response> {
  return new Response(null, { status: 405, headers: { Allow: "POST, OPTIONS", ...CORS } });
}

export const OPTIONS = preflight;
