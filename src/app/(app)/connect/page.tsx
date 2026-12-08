import { Types } from "mongoose";
import { Bot, MessageSquareText, Plug, Terminal } from "lucide-react";
import { requireOrg } from "@/lib/auth";
import { connectDB } from "@/lib/mongodb";
import { AccessToken } from "@/lib/models";
import { baseUrl, MCP_PATH } from "@/lib/ai/http";
import { TOOLS } from "@/lib/ai/tools";
import { timeAgo } from "@/lib/format";
import { PageHeader, SectionTitle } from "@/components/shell/PageHeader";
import { CopyField } from "@/components/ui/CopyField";
import { Connections, type ConnectionRow } from "@/components/connect/Connections";

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-ink text-white text-[11px] font-semibold tnum mt-0.5">{n}</span>
      <div className="min-w-0 flex-1 text-sm text-ink-2 leading-relaxed">{children}</div>
    </li>
  );
}

function Guide({ icon: Icon, title, hint, children }: { icon: React.ComponentType<{ className?: string }>; title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="card p-5 grid grid-cols-[minmax(0,1fr)] gap-4 min-w-0">
      <div className="flex items-start gap-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2"><Icon className="size-4" /></span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-xs text-ink-3">{hint}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

const ASK = [
  "Plan the website relaunch with me. It has to ship by the 20th; split it across the product team and assign it.",
  "What's overdue in Growth & Ops, and who is carrying the most?",
  "Turn these meeting notes into tasks with owners and deadlines.",
  "Move my onboarding task to Friday; the copy review slipped.",
];

/**
 * How to let an AI assistant plan and assign work here: the MCP server URL, setup steps for the common apps,
 * a plain HTTP API for anything else, and the person's own tokens and connected apps.
 */
export default async function ConnectPage() {
  const { user, org } = await requireOrg();
  const base = await baseUrl();
  const url = `${base}${MCP_PATH}`;
  await connectDB();
  const now = new Date();
  const docs = await AccessToken.find({
    userId: new Types.ObjectId(user.id), orgId: new Types.ObjectId(org.id), revokedAt: null,
    $or: [{ kind: "personal" }, { kind: "oauth", refreshExpiresAt: { $gt: now } }],
  }).sort({ createdAt: -1 }).lean();
  const rows: ConnectionRow[] = docs.map((d) => ({
    id: d._id.toString(), kind: d.kind, name: d.name, prefix: d.prefix,
    created: timeAgo(d.createdAt.toISOString(), now), lastUsed: d.lastUsedAt ? timeAgo(d.lastUsedAt.toISOString(), now) : null,
  }));

  const claudeCode = `claude mcp add --transport http kokoon-task ${url}`;
  const claudeCodeToken = `claude mcp add --transport http kokoon-task ${url} \\\n  --header "Authorization: Bearer <your access token>"`;
  const jsonConfig = JSON.stringify({ mcpServers: { "kokoon-task": { url, headers: { Authorization: "Bearer <your access token>" } } } }, null, 2);
  const curl = `curl -H "Authorization: Bearer <your access token>" ${base}/api/v1/tools\n\ncurl -X POST ${base}/api/v1/tools/create_task \\\n  -H "Authorization: Bearer <your access token>" -H "Content-Type: application/json" \\\n  -d '{"title":"Write the release notes","deadline":"2026-12-12","owners":["me"]}'`;

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        eyebrow={org.name}
        title="Connect an AI"
        subtitle={`Plan work by talking to Claude, ChatGPT or any assistant that speaks MCP, and it lands here as real tasks with owners and deadlines. It sees ${org.name}'s people, teams and tasks, and acts as you with your permissions. Everything it does is logged as yours, marked “via” the app.`}
      />

      <section className="card p-5 grid gap-3 border-l-4 border-l-violet">
        <div className="flex items-center gap-2 text-sm font-semibold"><Plug className="size-4 text-violet" />Server URL</div>
        <CopyField value={url} label="MCP server URL" />
        <p className="text-xs text-ink-3">Paste this into your AI app as a custom connector or MCP server. Apps that support sign-in (Claude, ChatGPT, Claude Code) open Kokoon Task to ask which organization and get your OK. Apps that want a key use an access token from Your connections.</p>
      </section>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_380px] gap-6 items-start">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 min-w-0">
          <Guide icon={Bot} title="Claude: web, desktop and phone" hint="One setup works everywhere you use Claude.">
            <ol className="grid gap-2.5">
              <Step n={1}>In Claude, open <span className="font-medium text-ink">Settings → Connectors</span> and choose <span className="font-medium text-ink">Add custom connector</span>. On a Team or Enterprise plan an owner adds it once for everyone, under Organization settings.</Step>
              <Step n={2}>Name it <span className="font-medium text-ink">Kokoon Task</span>, paste the server URL above, and add it.</Step>
              <Step n={3}>Choose <span className="font-medium text-ink">Connect</span>. Kokoon Task opens: sign in, pick {org.name}, and allow it.</Step>
              <Step n={4}>In a chat, turn the connector on from the tools menu and just ask. The <span className="font-medium text-ink">Plan work and assign it</span> prompt walks Claude through planning with you first.</Step>
            </ol>
          </Guide>

          <Guide icon={Terminal} title="Claude Code" hint="In a terminal, from any folder.">
            <CopyField value={claudeCode} label="Claude Code command" block />
            <p className="text-xs text-ink-3">Then run <span className="font-mono">/mcp</span> in Claude Code and choose kokoon-task to sign in. To use an access token instead of signing in:</p>
            <CopyField value={claudeCodeToken} label="Claude Code command with a token" block />
          </Guide>

          <Guide icon={MessageSquareText} title="ChatGPT, Cursor, VS Code and other MCP apps" hint="Anything that can add a remote MCP server.">
            <p className="text-sm text-ink-2">Apps with a connector screen (ChatGPT's developer mode, for one) take the server URL and sign in like Claude. Apps configured with JSON, like Cursor, take the URL and a token:</p>
            <CopyField value={jsonConfig} label="MCP JSON config" block />
          </Guide>

          <Guide icon={Terminal} title="Scripts and other AIs: plain HTTP" hint="The same tools as JSON, for function calling or automation.">
            <p className="text-sm text-ink-2"><span className="font-mono text-xs">GET /api/v1/tools</span> lists every tool with a JSON Schema for its arguments. <span className="font-mono text-xs">POST /api/v1/tools/&lt;name&gt;</span> runs one.</p>
            <CopyField value={curl} label="HTTP examples" block />
          </Guide>
        </div>

        <div className="grid gap-4 min-w-0 lg:sticky lg:top-6">
          <Connections rows={rows} orgName={org.name} />
          <section className="card p-4 grid gap-2">
            <h2 className="text-sm font-semibold">Things to ask</h2>
            <ul className="grid gap-2">
              {ASK.map((a) => <li key={a} className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink-2 leading-relaxed">“{a}”</li>)}
            </ul>
            <p className="text-[11px] text-ink-3">It checks who does what and how loaded people are, proposes owners and deadlines, and creates nothing until you say yes.</p>
          </section>
        </div>
      </div>

      <section>
        <SectionTitle hint="The same rules as the app: it can do what you can do, and nothing more. It can't delete tasks or manage people.">What it can do</SectionTitle>
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {TOOLS.map((t) => (
            <li key={t.name} className="card p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{t.title}</span>
                <span className={`pill h-5 text-[10px] ${t.annotations.readOnlyHint ? "bg-surface-2 text-ink-3" : "bg-violet-soft text-violet"}`}>{t.annotations.readOnlyHint ? "reads" : "changes"}</span>
              </div>
              <p className="mt-1 text-xs text-ink-3 leading-relaxed line-clamp-3">{t.description}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
