import { baseUrl, json, preflight } from "@/lib/ai/http";
import { protectedResource } from "@/lib/ai/oauthMeta";

export const dynamic = "force-dynamic";

/** Served at the root and at /.well-known/oauth-protected-resource/api/mcp, where MCP clients look first. */
export async function GET(): Promise<Response> {
  return json(protectedResource(await baseUrl()), 200, { "Cache-Control": "public, max-age=3600" });
}

export const OPTIONS = preflight;
