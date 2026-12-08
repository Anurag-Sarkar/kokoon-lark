import { cookies } from "next/headers";
import { consentGuard, findClient, issueCode, pickRedirectUri } from "@/lib/ai/access";
import { baseUrl } from "@/lib/ai/http";
import { getViewer, SESSION_COOKIE } from "@/lib/auth";

export const dynamic = "force-dynamic";

function back(redirectUri: string, params: Record<string, string>): Response {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  return new Response(null, { status: 303, headers: { Location: url.toString(), "Cache-Control": "no-store" } });
}

/** The consent form posts here: Allow issues a one-time code and sends the browser back to the app; Cancel says no. */
export async function POST(req: Request): Promise<Response> {
  const f = await req.formData();
  const get = (k: string) => String(f.get(k) ?? "");
  const viewer = await getViewer();
  const session = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
  if (!viewer || !session || get("guard") !== consentGuard(session)) {
    return new Response("Your session ended or this form didn't come from Kokoon Task. Start connecting again from your AI app.", { status: 403 });
  }
  const client = await findClient(get("client_id"));
  const redirectUri = client ? pickRedirectUri(client, get("redirect_uri") || null) : null;
  if (!client || !redirectUri) return new Response("Unknown app or redirect address.", { status: 400 });
  const state = get("state");
  const iss = await baseUrl();
  if (get("decision") !== "allow") return back(redirectUri, { error: "access_denied", error_description: "The person declined.", state, iss });
  const challenge = get("code_challenge");
  if (!challenge || get("code_challenge_method") !== "S256") return back(redirectUri, { error: "invalid_request", error_description: "PKCE with S256 is required.", state, iss });
  const org = viewer.orgs.find((o) => o.id === get("org"));
  if (!org) return back(redirectUri, { error: "access_denied", error_description: "Pick an organization you belong to.", state, iss });
  const code = await issueCode({ clientId: client.clientId, userId: viewer.user.id, orgId: org.id, redirectUri, codeChallenge: challenge });
  return back(redirectUri, { code, state, iss });
}
