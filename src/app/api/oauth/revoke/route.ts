import { revokeByToken } from "@/lib/ai/access";
import { CORS, preflight } from "@/lib/ai/http";

export const dynamic = "force-dynamic";

/** RFC 7009. Always 200, whether or not the token was known. */
export async function POST(req: Request): Promise<Response> {
  const p = new URLSearchParams(await req.text());
  await revokeByToken(p.get("token") ?? "");
  return new Response(null, { status: 200, headers: CORS });
}

export const OPTIONS = preflight;
