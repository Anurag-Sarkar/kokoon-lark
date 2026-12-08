import { registerClient, type RegisterInput } from "@/lib/ai/access";
import { json, preflight } from "@/lib/ai/http";

export const dynamic = "force-dynamic";

/** RFC 7591 dynamic client registration: how Claude, ChatGPT and other MCP clients introduce themselves. */
export async function POST(req: Request): Promise<Response> {
  let body: RegisterInput;
  try {
    body = (await req.json()) as RegisterInput;
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "The body must be JSON." }, 400);
  }
  const r = await registerClient(body ?? {});
  return "error" in r ? json(r, 400) : json(r, 201);
}

export const OPTIONS = preflight;
