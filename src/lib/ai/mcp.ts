/*
 * A Model Context Protocol server over Streamable HTTP, stateless: every POST carries one JSON-RPC message
 * (or a batch) and gets a JSON answer. No sessions and no server-sent stream, which the spec allows and
 * which every MCP client handles. https://modelcontextprotocol.io/specification
 */

import type { Actor } from "../taskService";
import { appTimeZone } from "../timezone";
import { TOOLS, runTool, type ToolContext } from "./tools";

export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST = "2025-06-18";

export const SERVER_INFO = { name: "kokoon-task", title: "Kokoon Task", version: "1.0.0" };

/** Read by the assistant when it connects: how this app works and how to plan and assign well in it. */
export function instructions(actor: Actor): string {
  return `Kokoon Task is ${actor.orgName}'s task manager, built around ownership: every task has owners and a real deadline, and every deadline change has a reason. You act as ${actor.name} (${actor.role} in ${actor.orgName}); everything you do is shown as theirs, marked "via" this app, and owners are notified by push and email.

How to work:
1. Start with whoami for today's date and the timezone (${appTimeZone()}). Dates without an offset are read in that timezone; a bare date means 5:00 PM that day.
2. Before planning, look: list_people (titles, teams, open and overdue work), list_teams, and list_tasks to avoid duplicating something that exists.
3. Turn the goal into concrete tasks: a verb-first title, what done looks like, one or more owners, a realistic deadline, priority. Break big work into subtasks (steps for the same owner) or dependencies (another person's work this task waits on; it gets its own earlier deadline).
4. Choosing owners: match the work to titles and teams; prefer people with fewer overdue and open tasks; don't pile everything on one person; give each task a clear primary owner. If nobody fits, ask, or post it to the bulletin board for someone to pick up.
5. Choosing deadlines: use the date the person gives. Otherwise propose one that fits the workload, sequences dependencies before the work that needs them, and leaves review time. Never set a deadline in the past.
6. Show the plan (titles, owners, deadlines) and get a yes before creating, unless the person already said to go ahead. Then use create_tasks for a plan, create_task for one item. Share the links you get back.
7. Moving a deadline needs the person's real reason; for non-admins it becomes a request someone approves. Don't move deadlines, reassign work or post comments the person didn't ask for.`;
}

const PROMPTS = [
  {
    name: "plan_work",
    title: "Plan work and assign it",
    description: "Break a goal into tasks with owners and deadlines in Kokoon Task, check it with you, then create and assign it.",
    arguments: [
      { name: "goal", description: "What needs to get done.", required: true },
      { name: "by", description: "When the whole thing should be done, if there's a date.", required: false },
    ],
  },
  {
    name: "my_week",
    title: "What's on my plate",
    description: "Summarise your open, overdue and due-soon work and what to do first.",
    arguments: [],
  },
];

function promptMessages(name: string, args: Record<string, string>): { description: string; messages: unknown[] } | null {
  if (name === "plan_work") {
    const goal = (args.goal ?? "").trim();
    const by = (args.by ?? "").trim();
    return {
      description: "Plan work and assign it",
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: `Help me plan this and put it into Kokoon Task.\n\nGoal: ${goal || "(ask me)"}${by ? `\nEverything done by: ${by}` : ""}\n\nFirst call whoami, list_people, list_teams and list_tasks so you know today's date, who does what, how loaded everyone is, and what already exists. Then propose a plan as a short table: task, owner(s), deadline, priority, and any dependencies, with one line on why each owner. Ask me anything you need to decide. Don't create anything until I say yes; then create it all with create_tasks and give me the links.`,
        },
      }],
    };
  }
  if (name === "my_week") {
    return {
      description: "What's on my plate",
      messages: [{ role: "user", content: { type: "text", text: "Use whoami, then list_tasks with owner \"me\". Tell me what's overdue, what's due in the next few days, and what to do first, in a few lines. Suggest a deadline change only where one is clearly needed, and don't make it unless I ask." } }],
    };
  }
  return null;
}

/* ---------------- JSON-RPC ---------------- */

type Id = string | number | null;
type RpcRequest = { jsonrpc: "2.0"; id?: Id; method?: string; params?: Record<string, unknown> };
type RpcResponse = { jsonrpc: "2.0"; id: Id; result?: unknown; error?: { code: number; message: string; data?: unknown } };

const ok = (id: Id, result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
const err = (id: Id, code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

async function handleOne(msg: RpcRequest, actor: Actor, ctx: ToolContext): Promise<RpcResponse | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return err(null, -32600, "Invalid request: expected a JSON-RPC 2.0 message.");
  const isRequest = typeof msg.method === "string" && msg.id !== undefined && msg.id !== null;
  if (!isRequest) return null; // notifications (initialized, cancelled…) and stray responses need no answer
  const id = msg.id as Id;
  const params = (msg.params ?? {}) as Record<string, unknown>;
  switch (msg.method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return ok(id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : LATEST,
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: instructions(actor),
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...t.annotations } })) });
    case "tools/call": {
      const name = String(params.name ?? "");
      if (!TOOLS.some((t) => t.name === name)) return err(id, -32602, `Unknown tool: ${name}`);
      try {
        const r = await runTool(name, actor, params.arguments ?? {}, ctx);
        return ok(id, r.ok
          ? { content: [{ type: "text", text: JSON.stringify(r.result, null, 1) }] }
          : { content: [{ type: "text", text: r.error }], isError: true });
      } catch (e) {
        console.error(`[mcp] ${name} failed:`, e);
        return ok(id, { content: [{ type: "text", text: "Something went wrong on the Kokoon Task server. Try again, or check the app." }], isError: true });
      }
    }
    case "prompts/list":
      return ok(id, { prompts: PROMPTS });
    case "prompts/get": {
      const p = promptMessages(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, string>);
      return p ? ok(id, p) : err(id, -32602, `Unknown prompt: ${String(params.name ?? "")}`);
    }
    case "resources/list":
      return ok(id, { resources: [] });
    case "resources/templates/list":
      return ok(id, { resourceTemplates: [] });
    case "logging/setLevel":
      return ok(id, {});
    default:
      return err(id, -32601, `Method not found: ${msg.method}`);
  }
}

/** Handles a parsed POST body. Returns null when nothing needs answering (only notifications). */
export async function handleRpc(body: unknown, actor: Actor, ctx: ToolContext): Promise<RpcResponse | RpcResponse[] | null> {
  if (Array.isArray(body)) {
    if (body.length === 0) return err(null, -32600, "Empty batch.");
    const out = (await Promise.all(body.map((m) => handleOne(m as RpcRequest, actor, ctx)))).filter((r): r is RpcResponse => !!r);
    return out.length ? out : null;
  }
  return handleOne(body as RpcRequest, actor, ctx);
}
