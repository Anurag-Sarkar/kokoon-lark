import { baseUrl, json, preflight } from "@/lib/ai/http";
import { authorizationServer } from "@/lib/ai/oauthMeta";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return json(authorizationServer(await baseUrl()), 200, { "Cache-Control": "public, max-age=3600" });
}

export const OPTIONS = preflight;
