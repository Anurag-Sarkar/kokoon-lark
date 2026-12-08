import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Bot, Check, ShieldCheck } from "lucide-react";
import { consentGuard, findClient, pickRedirectUri } from "@/lib/ai/access";
import { getViewer, SESSION_COOKIE } from "@/lib/auth";
import { AuthShell } from "@/components/auth/AuthShell";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");

const CAN = [
  "See the people, teams, tasks and bulletin board in the organization you pick",
  "Create tasks and assign them, with deadlines, steps and dependencies",
  "Update tasks, tick off steps, comment, and ask to move deadlines",
];

function Problem({ title, body }: { title: string; body: string }) {
  return (
    <AuthShell title={title} subtitle={body} footer={<Link href="/dashboard" className="text-accent-deep hover:underline">Go to Kokoon Task</Link>}>
      <div className="rounded-xl border border-line bg-surface p-4 text-sm text-ink-2">Start connecting again from the AI app. If it keeps happening, remove the connector there and add it again.</div>
    </AuthShell>
  );
}

/**
 * OAuth consent: an AI app (Claude, ChatGPT…) wants to act as the signed-in person in one of their
 * organizations. Signs them in first if needed, then asks which organization and whether to allow it.
 */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const clientId = one(sp.client_id);
  const client = await findClient(clientId);
  if (!client) return <Problem title="Unknown app" body="This sign-in link names an app that hasn't registered with Kokoon Task." />;
  const redirectUri = pickRedirectUri(client, one(sp.redirect_uri) || null);
  if (!redirectUri) return <Problem title="Unexpected return address" body={`${client.clientName} asked to be sent somewhere it didn't register.`} />;

  // From here, problems go back to the app as OAuth errors.
  const state = one(sp.state);
  const fail = (error: string, description: string) => {
    const u = new URL(redirectUri);
    u.searchParams.set("error", error);
    u.searchParams.set("error_description", description);
    if (state) u.searchParams.set("state", state);
    redirect(u.toString());
  };
  if (one(sp.response_type) !== "code") fail("unsupported_response_type", "Only response_type=code is supported.");
  if (!one(sp.code_challenge) || one(sp.code_challenge_method) !== "S256") fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");

  const viewer = await getViewer();
  if (!viewer) {
    const here = `/oauth/authorize?${new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (v === undefined ? [] : [[k, one(v)]]))).toString()}`;
    redirect(`/login?next=${encodeURIComponent(here)}`);
  }
  const session = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
  const host = (() => { try { const u = new URL(redirectUri); return u.protocol.startsWith("http") ? u.host : u.protocol.replace(/:$/, " app"); } catch { return redirectUri; } })();
  const hidden = {
    client_id: client.clientId, redirect_uri: redirectUri, state,
    code_challenge: one(sp.code_challenge), code_challenge_method: "S256", guard: consentGuard(session),
  };

  return (
    <AuthShell
      title={`Connect ${client.clientName}`}
      subtitle={<>{client.clientName} wants to work in Kokoon Task as <span className="font-medium text-ink">{viewer.user.name}</span> ({viewer.user.email}).</>}
      footer={<span className="text-xs text-ink-3">You'll go back to {host}. You can disconnect it any time under Connect AI.</span>}
    >
      {viewer.orgs.length === 0 ? (
        <div className="grid gap-4">
          <div className="rounded-xl border border-line bg-surface p-4 text-sm text-ink-2">You're not in an organization yet, so there's nothing for {client.clientName} to work in. Ask an admin to add {viewer.user.email}, then connect again.</div>
          <form method="post" action="/api/oauth/authorize">
            {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <button type="submit" name="decision" value="deny" className="btn btn-secondary w-full h-10">Go back</button>
          </form>
        </div>
      ) : (
        <form method="post" action="/api/oauth/authorize" className="grid gap-4">
          {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <div className="rounded-xl border border-line bg-surface p-4 grid gap-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold"><Bot className="size-4" />It will be able to</div>
            <ul className="grid gap-1.5 text-sm text-ink-2">
              {CAN.map((c) => <li key={c} className="flex gap-2"><Check className="size-4 shrink-0 text-good-text mt-0.5" />{c}</li>)}
            </ul>
            <p className="text-xs text-ink-3 flex gap-1.5"><ShieldCheck className="size-3.5 shrink-0 mt-px" />It gets exactly your permissions there, nothing more. Everything it does shows as you, marked “via {client.clientName}”.</p>
          </div>
          <div>
            <label className="label" htmlFor="org">Organization</label>
            <select id="org" name="org" defaultValue={viewer.org?.id ?? viewer.orgs[0]!.id} className="select">
              {viewer.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}{o.role === "admin" ? " (admin)" : ""}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="submit" name="decision" value="deny" className="btn btn-secondary h-10">Cancel</button>
            <button type="submit" name="decision" value="allow" className="btn btn-primary h-10">Allow</button>
          </div>
        </form>
      )}
    </AuthShell>
  );
}
