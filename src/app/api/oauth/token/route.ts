import { clientAuthenticated, exchangeCode, findClient, refreshTokens } from "@/lib/ai/access";
import { json, preflight } from "@/lib/ai/http";

export const dynamic = "force-dynamic";

async function readParams(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)]));
  }
  return new URLSearchParams(await req.text());
}

/** Client id and secret from HTTP Basic, or from the body. */
function clientCredentials(req: Request, p: URLSearchParams): { id: string; secret: string | null } {
  const basic = /^Basic\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  if (basic) {
    const [id, secret] = Buffer.from(basic[1]!, "base64").toString("utf8").split(":");
    return { id: decodeURIComponent(id ?? ""), secret: secret !== undefined ? decodeURIComponent(secret) : null };
  }
  return { id: p.get("client_id") ?? "", secret: p.get("client_secret") };
}

export async function POST(req: Request): Promise<Response> {
  const p = await readParams(req);
  const creds = clientCredentials(req, p);
  const client = await findClient(creds.id);
  if (!client || !clientAuthenticated(client, creds.secret)) return json({ error: "invalid_client", error_description: "Unknown client, or the client secret is wrong." }, 401);
  const grant = p.get("grant_type");
  const r =
    grant === "authorization_code" ? await exchangeCode(client, p.get("code") ?? "", p.get("redirect_uri"), p.get("code_verifier") ?? "")
    : grant === "refresh_token" ? await refreshTokens(client, p.get("refresh_token") ?? "")
    : { error: "unsupported_grant_type", error_description: "Use authorization_code or refresh_token." };
  return json(r, "error" in r ? 400 : 200, { Pragma: "no-cache" });
}

export const OPTIONS = preflight;
