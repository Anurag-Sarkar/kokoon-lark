import { TOOLS } from "@/lib/ai/tools";
import { json, preflight, requireBearer } from "@/lib/ai/http";

export const dynamic = "force-dynamic";

/** The same tools as the MCP server, as plain JSON: name, description and a JSON Schema for the arguments. */
export async function GET(req: Request): Promise<Response> {
  const auth = await requireBearer(req);
  if (auth instanceof Response) return auth;
  return json({
    organization: auth.actor.orgName,
    acting_as: auth.actor.name,
    call: "POST /api/v1/tools/<name> with the arguments as a JSON object",
    tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, input_schema: t.inputSchema, read_only: !!t.annotations.readOnlyHint })),
  });
}

export const OPTIONS = preflight;
