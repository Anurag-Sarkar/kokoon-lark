import { runTool, TOOL_BY_NAME } from "@/lib/ai/tools";
import { baseUrl, json, preflight, requireBearer } from "@/lib/ai/http";

export const dynamic = "force-dynamic";

/** Runs one tool with a JSON object of arguments. 200 { ok: true, result } or 400 { ok: false, error }. */
export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const auth = await requireBearer(req);
  if (auth instanceof Response) return auth;
  const { name } = await params;
  if (!TOOL_BY_NAME.has(name)) return json({ ok: false, error: `Unknown tool "${name}". GET /api/v1/tools lists them.` }, 404);
  let args: unknown = {};
  const text = await req.text();
  if (text.trim()) {
    try { args = JSON.parse(text); } catch { return json({ ok: false, error: "The body must be a JSON object of arguments." }, 400); }
  }
  try {
    const r = await runTool(name, auth.actor, args, { base: await baseUrl(), now: new Date() });
    return json(r, r.ok ? 200 : 400);
  } catch (e) {
    console.error(`[api] ${name} failed:`, e);
    return json({ ok: false, error: "Something went wrong on the server." }, 500);
  }
}

/** A read-only tool can also be called with GET and query-string arguments, for quick checks. */
export async function GET(req: Request, ctx: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await ctx.params;
  const tool = TOOL_BY_NAME.get(name);
  if (tool && !tool.annotations.readOnlyHint) return json({ ok: false, error: `${name} changes data: use POST.` }, 405);
  const url = new URL(req.url);
  const args: Record<string, unknown> = {};
  for (const [k, v] of url.searchParams) args[k] = v === "true" ? true : v === "false" ? false : /^\d+$/.test(v) ? Number(v) : v;
  return POST(new Request(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(args) }), ctx);
}

export const OPTIONS = preflight;
