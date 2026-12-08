/*
 * What an AI assistant can do in Kokoon Task. One registry serves the MCP server (/api/mcp) and the
 * plain HTTP API (/api/v1/tools). Every tool acts as the signed-in person inside one organization, under
 * exactly the rules the web app applies to them.
 */

import { BulletinPost } from "../models";
import { connectDB } from "../mongodb";
import { changesApplyDirectly, pendingDeadlineRequest, reviewerLabel, reviewersFor } from "../approvals";
import { activeFlag } from "../integrity";
import { getTask, listAllTasks, listBulletinPosts, listChildTasks, listTeams, listUsers, userMap } from "../queries";
import { computeUserStats, taskHealth, LEVEL_META } from "../stats";
import { appTimeZone } from "../timezone";
import { PRIORITIES, STATUSES, STATUS_LABEL, type Priority, type Status, type TaskDTO, type TeamDTO, type UserDTO } from "../types";
import * as svc from "../taskService";
import type { Actor } from "../taskService";
import { localIso, localLabel, parseWhen, WHEN_HELP } from "./time";

/** A problem the caller can fix: shown to the AI as a tool error, not a protocol failure. */
export class ToolError extends Error {}

export interface ToolContext {
  /** https://… origin, for links back into the app */
  base: string;
  now: Date;
}

type JsonSchema = Record<string, unknown>;

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (actor: Actor, args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
}

/* ---------------- argument helpers ---------------- */

type Args = Record<string, unknown>;

function str(a: Args, key: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  const v = a[key];
  if (v === undefined || v === null || v === "") {
    if (opts.required) throw new ToolError(`"${key}" is required.`);
    return undefined;
  }
  if (typeof v !== "string") throw new ToolError(`"${key}" must be a string.`);
  const s = v.trim();
  if (opts.required && !s) throw new ToolError(`"${key}" is required.`);
  if (opts.max && s.length > opts.max) throw new ToolError(`"${key}" is too long (${opts.max} characters max).`);
  return s;
}

function strList(a: Args, key: string, opts: { required?: boolean; max?: number } = {}): string[] | undefined {
  const v = a[key];
  if (v === undefined || v === null) {
    if (opts.required) throw new ToolError(`"${key}" is required.`);
    return undefined;
  }
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : null;
  if (!list) throw new ToolError(`"${key}" must be a list of strings.`);
  const out = list.map((x) => String(x).trim()).filter(Boolean);
  if (opts.required && out.length === 0) throw new ToolError(`"${key}" needs at least one entry.`);
  if (opts.max && out.length > opts.max) throw new ToolError(`"${key}" takes at most ${opts.max} entries.`);
  return out;
}

function priority(a: Args, key = "priority"): Priority | undefined {
  const v = str(a, key);
  if (v === undefined) return undefined;
  const p = v.toLowerCase() as Priority;
  if (!PRIORITIES.includes(p)) throw new ToolError(`"${key}" must be one of ${PRIORITIES.join(", ")}.`);
  return p;
}

function when(a: Args, key: string, ctx: ToolContext, opts: { required?: boolean; future?: boolean } = {}): Date | undefined {
  const raw = a[key];
  if (raw === undefined || raw === null || raw === "") {
    if (opts.required) throw new ToolError(`"${key}" is required. ${WHEN_HELP}`);
    return undefined;
  }
  const d = parseWhen(raw);
  if (!d) throw new ToolError(`"${key}" (${String(raw)}) isn't a date I can read. ${WHEN_HELP}`);
  if (opts.future && d.getTime() < ctx.now.getTime() - 60_000) {
    throw new ToolError(`"${key}" is ${localLabel(d)}, which is in the past. It is now ${localLabel(ctx.now)} (${appTimeZone()}).`);
  }
  return d;
}

function obj(v: unknown, what: string): Args {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ToolError(`${what} must be an object.`);
  return v as Args;
}

/* ---------------- people ---------------- */

const ME = new Set(["me", "myself", "self", "i"]);

/**
 * Turns what an AI writes for a person ("me", an id, an email, "Priya Nair", "Priya") into a member of the
 * organization. Unknown or ambiguous names fail with the list to choose from, so the AI can ask or fix it.
 */
function resolvePeople(refs: string[], people: UserDTO[], actor: Actor): UserDTO[] {
  const active = people.filter((p) => p.active);
  const out: UserDTO[] = [];
  for (const ref of refs) {
    const r = ref.trim();
    const lower = r.toLowerCase();
    let hits: UserDTO[];
    if (ME.has(lower)) hits = active.filter((p) => p.id === actor.id);
    else {
      hits = active.filter((p) => p.id === r || p.email.toLowerCase() === lower);
      if (hits.length === 0) hits = active.filter((p) => p.name.toLowerCase() === lower);
      if (hits.length === 0) hits = active.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === lower);
      if (hits.length === 0) hits = active.filter((p) => p.name.toLowerCase().includes(lower));
    }
    if (hits.length === 1) {
      if (!out.some((o) => o.id === hits[0]!.id)) out.push(hits[0]!);
      continue;
    }
    if (hits.length > 1) throw new ToolError(`"${r}" could be ${hits.map((h) => `${h.name} <${h.email}>`).join(" or ")}. Use the email or id.`);
    throw new ToolError(`Nobody in ${actor.orgName} matches "${r}". People: ${active.map((p) => `${p.name} <${p.email}>`).join(", ")}. Use list_people for titles and workload.`);
  }
  return out;
}

/* ---------------- shapes returned to the AI ---------------- */

const link = (ctx: ToolContext, path: string) => `${ctx.base}${path}`;
const names = (ids: string[], umap: Map<string, UserDTO>) => ids.map((id) => umap.get(id)?.name ?? "someone");

function taskSummary(t: TaskDTO, umap: Map<string, UserDTO>, ctx: ToolContext, titles?: Map<string, string>) {
  const done = t.subtasks.filter((s) => s.isDone).length;
  const pending = pendingDeadlineRequest(t);
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    deadline: localIso(t.deadline),
    deadline_label: localLabel(t.deadline),
    health: taskHealth(t, ctx.now),
    owners: names(t.assignees, umap),
    created_by: umap.get(t.createdBy)?.name ?? "someone",
    ...(t.parentId ? { feeds: titles?.get(t.parentId) ?? t.parentId } : {}),
    ...(t.subtasks.length ? { subtasks: `${done}/${t.subtasks.length} done` } : {}),
    ...(pending ? { pending_deadline_change: localIso(pending.newDeadline) } : {}),
    ...(activeFlag(t) ? { flagged: "marked done but the work wasn't done" } : {}),
    ...(t.tags.length ? { tags: t.tags } : {}),
    url: link(ctx, `/tasks/${t.id}`),
  };
}

async function load(actor: Actor) {
  const [people, teams] = await Promise.all([listUsers(actor.orgId, { includeInactive: true }), listTeams(actor.orgId)]);
  return { people, teams, umap: userMap(people) };
}

/* ---------------- schemas shared by several tools ---------------- */

const WHEN_DESC = `${WHEN_HELP} Call whoami first if you don't know today's date.`;
const OWNERS_DESC = `Who owns the work: emails (best), full names, first names, user ids, or "me". Everyone must be in the organization; see list_people.`;

const subtaskSchema = {
  type: "array",
  description: "Checklist steps inside the task. Strings, or objects with a planned_for date (a pacing plan, never a deadline; must be on or before the task's deadline).",
  items: { anyOf: [{ type: "string" }, { type: "object", properties: { title: { type: "string" }, planned_for: { type: "string", description: WHEN_HELP } }, required: ["title"] }] },
};

const dependencySchema = {
  type: "array",
  description: "Work from other people this task can't finish without. Each becomes a real task of their own, due on or before this task's deadline, and they are notified.",
  items: {
    type: "object",
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      deadline: { type: "string", description: WHEN_DESC },
      owners: { type: "array", items: { type: "string" }, description: OWNERS_DESC },
    },
    required: ["title", "deadline", "owners"],
  },
};

const newTaskProps = {
  title: { type: "string", description: "Short, specific, starts with a verb: \"Write the 2.4 release notes\"." },
  description: { type: "string", description: "What done looks like, links, context. Plain text." },
  deadline: { type: "string", description: `When it must be done. ${WHEN_DESC}` },
  owners: { type: "array", items: { type: "string" }, description: OWNERS_DESC },
  priority: { type: "string", enum: PRIORITIES, description: "Default medium. Use urgent sparingly." },
  tags: { type: "array", items: { type: "string" } },
  subtasks: subtaskSchema,
  dependencies: dependencySchema,
};

/** Parses one new-task object into the service's input, resolving people and dates. */
function newTaskInput(a: Args, people: UserDTO[], actor: Actor, ctx: ToolContext): svc.NewTaskInput {
  const title = str(a, "title", { required: true, max: 200 })!;
  const deadline = when(a, "deadline", ctx, { required: true, future: true })!;
  const owners = resolvePeople(strList(a, "owners", { required: true, max: 20 })!, people, actor);
  const subtasks = (Array.isArray(a.subtasks) ? a.subtasks : []).map((s, i) => {
    if (typeof s === "string") return { title: s, plannedFor: null };
    const o = obj(s, `subtasks[${i}]`);
    return { title: str(o, "title", { required: true, max: 200 })!, plannedFor: when(o, "planned_for", ctx) ?? null };
  });
  const dependencies = (Array.isArray(a.dependencies) ? a.dependencies : []).map((d, i) => {
    const o = obj(d, `dependencies[${i}]`);
    const due = when(o, "deadline", ctx, { required: true, future: true })!;
    return {
      title: str(o, "title", { required: true, max: 200 })!,
      description: str(o, "description", { max: 10000 }) ?? "",
      deadline: due.toISOString(),
      assigneeIds: resolvePeople(strList(o, "owners", { required: true, max: 20 })!, people, actor).map((p) => p.id),
    };
  });
  return {
    title,
    description: str(a, "description", { max: 10000 }) ?? "",
    priority: priority(a) ?? "medium",
    deadline,
    assignees: owners.map((o) => o.id),
    tags: svc.parseTags(strList(a, "tags") ?? []),
    subtasks,
    dependencies,
  };
}

async function createdSummary(actor: Actor, id: string, ctx: ToolContext) {
  const { umap } = await load(actor);
  const [t, children] = await Promise.all([getTask(actor.orgId, id), listChildTasks(actor.orgId, id)]);
  if (!t) throw new ToolError("The task was created but couldn't be read back.");
  const parent = t.parentId ? await getTask(actor.orgId, t.parentId) : null;
  return {
    ...taskSummary(t, umap, ctx, parent ? new Map([[parent.id, parent.title]]) : undefined),
    ...(t.subtasks.length ? { subtask_list: t.subtasks.map((s) => s.title) } : {}),
    ...(children.length ? { dependencies: children.map((c) => taskSummary(c, umap, ctx)) } : {}),
  };
}

function must<T extends { ok: boolean }>(r: T): asserts r is T & { ok: true } {
  if (!r.ok) throw new ToolError((r as unknown as { error: string }).error);
}

/* ---------------- the tools ---------------- */

export const TOOLS: ToolDef[] = [
  {
    name: "whoami",
    title: "Who am I, and what time is it",
    description: "The person you act as, their role, the organization, the team's timezone and the current date and time there. Call this first in a conversation: you need today's date to set deadlines.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(actor, _a, ctx) {
      const { people, teams } = await load(actor);
      const mine = teams.filter((t) => t.members.includes(actor.id));
      return {
        you: { id: actor.id, name: actor.name, email: actor.email, title: actor.title || null, role: actor.role },
        organization: { id: actor.orgId, name: actor.orgName, people: people.filter((p) => p.active).length, teams: teams.length },
        your_teams: mine.map((t) => ({ name: t.name, you_own_it: t.ownerId === actor.id })),
        timezone: appTimeZone(),
        now: localIso(ctx.now),
        now_label: localLabel(ctx.now),
        deadline_changes: changesApplyDirectly(actor) ? "You're an admin: deadline changes you make apply at once." : `Your deadline changes need approval from ${reviewerLabel(reviewersFor(actor.id, people, teams))}.`,
        app: ctx.base,
      };
    },
  },
  {
    name: "list_people",
    title: "List people and their workload",
    description: "Everyone in the organization: title, role, teams, and current load (open, overdue, due within 48 hours) plus their ownership score. Use it to pick owners: match the work to titles and teams, and prefer people with less open and overdue work.",
    inputSchema: { type: "object", properties: { team: { type: "string", description: "Only this team (name or id)." } } },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(actor, a, ctx) {
      const { people, teams } = await load(actor);
      const tasks = await listAllTasks(actor.orgId);
      const teamRef = str(a, "team");
      const team = teamRef ? findTeam(teams, teamRef) : null;
      const shown = people.filter((p) => p.active && (!team || team.members.includes(p.id)));
      return {
        organization: actor.orgName,
        ...(team ? { team: team.name } : {}),
        people: shown.map((p) => {
          const s = computeUserStats(p.id, tasks, ctx.now);
          return {
            id: p.id, name: p.name, email: p.email, title: p.title || null, role: p.role,
            ...(p.id === actor.id ? { is_you: true } : {}),
            teams: teams.filter((t) => t.members.includes(p.id)).map((t) => (t.ownerId === p.id ? `${t.name} (owner)` : t.name)),
            open: s.ongoing, overdue: s.overdue, due_48h: s.dueSoon,
            score: s.score, standing: LEVEL_META[s.level].label,
          };
        }),
      };
    },
  },
  {
    name: "list_teams",
    title: "List teams",
    description: "Teams in the organization with their owner (who approves members' deadline changes) and members.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(actor) {
      const { teams, umap } = await load(actor);
      return {
        teams: teams.map((t) => ({ id: t.id, name: t.name, description: t.description || null, owner: t.ownerId ? umap.get(t.ownerId)?.name ?? null : null, members: names(t.members, umap) })),
      };
    },
  },
  {
    name: "list_tasks",
    title: "Find tasks",
    description: "Tasks in the organization, soonest deadline first. Defaults to open tasks. Filter by owner, team, status, overdue, due soon, or a search word. Check here before creating something that may already exist.",
    inputSchema: {
      type: "object",
      properties: {
        owner: { type: "string", description: 'An email, name, id or "me".' },
        team: { type: "string", description: "Team name or id: tasks owned by its members." },
        status: { type: "string", enum: ["open", "todo", "in_progress", "review", "done", "all"], description: "Default open (everything not done)." },
        overdue_only: { type: "boolean" },
        due_within_days: { type: "number", description: "Only tasks due within this many days from now." },
        search: { type: "string", description: "Words in the title, description or tags." },
        limit: { type: "number", description: "Default 50, max 200." },
      },
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(actor, a, ctx) {
      const { people, teams, umap } = await load(actor);
      let tasks = await listAllTasks(actor.orgId);
      const titles = new Map(tasks.map((t) => [t.id, t.title]));
      const ownerRef = str(a, "owner");
      if (ownerRef) { const [o] = resolvePeople([ownerRef], people, actor); tasks = tasks.filter((t) => t.assignees.includes(o!.id)); }
      const teamRef = str(a, "team");
      if (teamRef) { const team = findTeam(teams, teamRef); tasks = tasks.filter((t) => t.assignees.some((x) => team.members.includes(x))); }
      const status = (str(a, "status") ?? "open").toLowerCase();
      if (status === "open") tasks = tasks.filter((t) => t.status !== "done");
      else if (STATUSES.includes(status as Status)) tasks = tasks.filter((t) => t.status === status);
      else if (status !== "all") throw new ToolError(`"status" must be open, all, or one of ${STATUSES.join(", ")}.`);
      if (a.overdue_only === true) tasks = tasks.filter((t) => taskHealth(t, ctx.now) === "overdue");
      if (typeof a.due_within_days === "number") { const until = ctx.now.getTime() + a.due_within_days * 86_400_000; tasks = tasks.filter((t) => t.status !== "done" && new Date(t.deadline).getTime() <= until); }
      const q = str(a, "search")?.toLowerCase();
      if (q) tasks = tasks.filter((t) => t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q) || t.tags.some((x) => x.includes(q)));
      const limit = Math.min(Math.max(Number(a.limit) || 50, 1), 200);
      return { matching: tasks.length, shown: Math.min(limit, tasks.length), tasks: tasks.slice(0, limit).map((t) => taskSummary(t, umap, ctx, titles)) };
    },
  },
  {
    name: "get_task",
    title: "Read a task",
    description: "Everything about one task: description, owners, subtasks (with ids), dependencies, the task it feeds, comments, deadline history, pending approval and recent activity.",
    inputSchema: { type: "object", properties: { task_id: { type: "string" } }, required: ["task_id"] },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(actor, a, ctx) {
      const id = str(a, "task_id", { required: true })!;
      const { umap } = await load(actor);
      const t = await getTask(actor.orgId, id);
      if (!t) throw new ToolError(`No task ${id} in ${actor.orgName}. Use list_tasks to find it.`);
      const [children, parent] = await Promise.all([listChildTasks(actor.orgId, t.id), t.parentId ? getTask(actor.orgId, t.parentId) : Promise.resolve(null)]);
      const pending = pendingDeadlineRequest(t);
      return {
        ...taskSummary(t, umap, ctx),
        description: t.description || null,
        original_deadline: t.originalDeadline !== t.deadline ? localIso(t.originalDeadline) : undefined,
        ...(parent ? { feeds: { id: parent.id, title: parent.title, deadline: localIso(parent.deadline) } } : {}),
        subtasks: t.subtasks.map((s) => ({ id: s.id, title: s.title, done: s.isDone, ...(s.plannedFor ? { planned_for: localIso(s.plannedFor) } : {}) })),
        dependencies: children.map((c) => taskSummary(c, umap, ctx)),
        deadline_changes: t.deadlineChanges.map((d) => ({ from: localIso(d.oldDeadline), to: localIso(d.newDeadline), reason: d.reason, by: umap.get(d.changedBy)?.name ?? "someone", when: localIso(d.createdAt) })),
        ...(pending ? { waiting_for_approval: { to: localIso(pending.newDeadline), reason: pending.reason, asked_by: umap.get(pending.requestedBy)?.name ?? "someone" } } : {}),
        comments: t.comments.slice(-20).map((c) => ({ by: umap.get(c.userId)?.name ?? "someone", when: localIso(c.createdAt), body: c.body })),
        recent_activity: t.activity.slice(-15).map((x) => ({ by: umap.get(x.userId)?.name ?? "someone", when: localIso(x.createdAt), what: x.detail })),
      };
    },
  },
  {
    name: "create_task",
    title: "Create and assign a task",
    description: "Creates one task with a deadline and owners. The owners get a push and an email. Optionally with subtasks (steps) and dependencies (other people's work it needs first, each a task of their own). Unless the person said to go ahead, show them the title, owners and deadline first.",
    inputSchema: { type: "object", properties: newTaskProps, required: ["title", "deadline", "owners"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(actor, a, ctx) {
      const { people } = await load(actor);
      const r = await svc.createTask(actor, newTaskInput(a, people, actor, ctx));
      must(r);
      return { created: await createdSummary(actor, r.id, ctx) };
    },
  },
  {
    name: "create_tasks",
    title: "Create a whole plan of tasks",
    description: "Creates several tasks at once, for a plan you worked out with the person. Every task is checked before any is created, so a mistake in one creates nothing. Same fields per task as create_task. Up to 25.",
    inputSchema: {
      type: "object",
      properties: { tasks: { type: "array", items: { type: "object", properties: newTaskProps, required: ["title", "deadline", "owners"] }, minItems: 1, maxItems: 25 } },
      required: ["tasks"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(actor, a, ctx) {
      if (!Array.isArray(a.tasks) || a.tasks.length === 0) throw new ToolError('"tasks" must be a non-empty list.');
      if (a.tasks.length > 25) throw new ToolError("At most 25 tasks at a time.");
      const { people } = await load(actor);
      const prepared: svc.PreparedTask[] = [];
      for (const [i, raw] of a.tasks.entries()) {
        try {
          const p = await svc.prepareTask(actor, newTaskInput(obj(raw, `tasks[${i}]`), people, actor, ctx));
          if (typeof p === "string") throw new ToolError(p);
          prepared.push(p);
        } catch (e) {
          if (e instanceof ToolError) throw new ToolError(`Task ${i + 1} (${String((raw as Args)?.title ?? "untitled")}): ${e.message} Nothing was created.`);
          throw e;
        }
      }
      const ids: string[] = [];
      for (const p of prepared) ids.push(await svc.insertTask(actor, p));
      svc.revalidateAll();
      return { created: await Promise.all(ids.map((id) => createdSummary(actor, id, ctx))) };
    },
  },
  {
    name: "update_task",
    title: "Update a task",
    description: "Changes a task's title, description, priority, tags, status or owners. Give only the fields to change. Status done marks it complete; owners replaces the whole owner list (new owners are notified). To move the deadline use change_deadline.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        priority: { type: "string", enum: PRIORITIES },
        tags: { type: "array", items: { type: "string" } },
        status: { type: "string", enum: STATUSES, description: STATUSES.map((s) => `${s} = ${STATUS_LABEL[s]}`).join(", ") },
        owners: { type: "array", items: { type: "string" }, description: OWNERS_DESC },
      },
      required: ["task_id"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(actor, a, ctx) {
      const id = str(a, "task_id", { required: true })!;
      const t = await getTask(actor.orgId, id);
      if (!t) throw new ToolError(`No task ${id} in ${actor.orgName}.`);
      const title = str(a, "title", { max: 200 });
      const description = typeof a.description === "string" ? a.description.trim() : undefined;
      const prio = priority(a);
      const tags = strList(a, "tags");
      const changed: string[] = [];
      if (title !== undefined || description !== undefined || prio !== undefined || tags !== undefined) {
        must(await svc.updateTaskDetails(actor, id, { title: title ?? t.title, description: description ?? t.description, priority: prio ?? t.priority, tags: (tags ?? t.tags).join(",") }));
        changed.push("details");
      }
      const ownerRefs = strList(a, "owners", { max: 20 });
      if (ownerRefs) {
        const { people } = await load(actor);
        must(await svc.setAssignees(actor, id, resolvePeople(ownerRefs, people, actor).map((p) => p.id)));
        changed.push("owners");
      }
      const status = str(a, "status");
      if (status !== undefined) {
        if (!STATUSES.includes(status as Status)) throw new ToolError(`"status" must be one of ${STATUSES.join(", ")}.`);
        must(await svc.setTaskStatus(actor, id, status as Status));
        changed.push("status");
      }
      if (changed.length === 0) throw new ToolError("Nothing to change: give at least one of title, description, priority, tags, status or owners.");
      const { umap } = await load(actor);
      return { updated: changed, task: taskSummary((await getTask(actor.orgId, id))!, umap, ctx) };
    },
  },
  {
    name: "change_deadline",
    title: "Move a deadline",
    description: "Moves a task's deadline, with a reason everyone will see. Admins' changes apply at once; anyone else's become a request their team owner or an admin approves, and the old deadline counts until then. Use the person's own reason; don't invent one.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string" }, new_deadline: { type: "string", description: WHEN_DESC }, reason: { type: "string", description: "Why it is moving. At least 5 characters." } },
      required: ["task_id", "new_deadline", "reason"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(actor, a, ctx) {
      const id = str(a, "task_id", { required: true })!;
      const d = when(a, "new_deadline", ctx, { required: true })!;
      const r = await svc.changeDeadline(actor, id, d.toISOString(), str(a, "reason", { required: true, max: 500 })!);
      must(r);
      return r.applied
        ? { applied: true, new_deadline: localIso(d), new_deadline_label: localLabel(d) }
        : { applied: false, waiting_for: r.reviewers, note: "Sent for approval. The current deadline counts until it's approved." };
    },
  },
  {
    name: "add_subtasks",
    title: "Add steps to a task",
    description: "Adds checklist steps to an existing task, each optionally with a planned_for date that fits inside the task's deadline.",
    inputSchema: { type: "object", properties: { task_id: { type: "string" }, subtasks: { ...subtaskSchema, minItems: 1 } }, required: ["task_id", "subtasks"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(actor, a, ctx) {
      const id = str(a, "task_id", { required: true })!;
      if (!Array.isArray(a.subtasks) || a.subtasks.length === 0) throw new ToolError('"subtasks" must be a non-empty list.');
      if (a.subtasks.length > 30) throw new ToolError("At most 30 subtasks at a time.");
      const items = a.subtasks.map((s, i) => (typeof s === "string" ? { title: s, plannedFor: undefined } : { title: str(obj(s, `subtasks[${i}]`), "title", { required: true, max: 200 })!, plannedFor: when(obj(s, `subtasks[${i}]`), "planned_for", ctx) }));
      for (const s of items) must(await svc.addSubtask(actor, id, s.title, s.plannedFor ? s.plannedFor.toISOString() : ""));
      const t = await getTask(actor.orgId, id);
      return { added: items.length, subtasks: t?.subtasks.map((s) => ({ id: s.id, title: s.title, done: s.isDone })) };
    },
  },
  {
    name: "set_subtask_done",
    title: "Tick or untick a step",
    description: "Marks one subtask done or not done. Get subtask ids from get_task.",
    inputSchema: { type: "object", properties: { task_id: { type: "string" }, subtask_id: { type: "string" }, done: { type: "boolean" } }, required: ["task_id", "subtask_id", "done"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(actor, a) {
      const r = await svc.toggleSubtask(actor, str(a, "task_id", { required: true })!, str(a, "subtask_id", { required: true })!, a.done === true);
      must(r);
      return { ok: true };
    },
  },
  {
    name: "add_comment",
    title: "Comment on a task",
    description: "Adds a comment to a task, posted as the person you act for. Keep it in their voice and only post what they asked you to.",
    inputSchema: { type: "object", properties: { task_id: { type: "string" }, body: { type: "string" } }, required: ["task_id", "body"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(actor, a) {
      must(await svc.addComment(actor, str(a, "task_id", { required: true })!, str(a, "body", { required: true, max: 2000 })!));
      return { ok: true };
    },
  },
  {
    name: "add_dependency",
    title: "Add a dependency to a task",
    description: "Adds work from other people that an existing task needs first. It becomes a task of their own, due on or before the parent's deadline, linked to it; they're notified.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string", description: "The task that is waiting." }, title: { type: "string" }, description: { type: "string" }, deadline: { type: "string", description: WHEN_DESC }, owners: { type: "array", items: { type: "string" }, description: OWNERS_DESC } },
      required: ["task_id", "title", "deadline", "owners"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(actor, a, ctx) {
      const parentId = str(a, "task_id", { required: true })!;
      const { people } = await load(actor);
      const due = when(a, "deadline", ctx, { required: true, future: true })!;
      const r = await svc.createDependency(actor, parentId, {
        title: str(a, "title", { required: true, max: 200 })!,
        description: str(a, "description", { max: 10000 }) ?? "",
        deadline: due.toISOString(),
        assigneeIds: resolvePeople(strList(a, "owners", { required: true, max: 20 })!, people, actor).map((p) => p.id),
      });
      must(r);
      return { created: await createdSummary(actor, r.id, ctx) };
    },
  },
  {
    name: "list_bulletin",
    title: "Read the bulletin board",
    description: "Work posted with no owner yet, waiting for someone to pick it up.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(actor, _a, ctx) {
      const { umap } = await load(actor);
      const { open } = await listBulletinPosts(actor.orgId, 1);
      return {
        open: open.map((p) => ({
          id: p.id, title: p.title, description: p.description || null, suggested_priority: p.priority, tags: p.tags,
          ...(p.wantedBy ? { ideally_by: localIso(p.wantedBy) } : {}),
          posted_by: umap.get(p.postedBy)?.name ?? "someone", posted: localIso(p.createdAt),
        })),
        url: link(ctx, "/bulletin"),
      };
    },
  },
  {
    name: "post_to_bulletin",
    title: "Post unowned work to the bulletin board",
    description: "Puts work on the bulletin board when nobody is the obvious owner, so whoever has room picks it up and sets their own deadline. Everyone gets a push. Prefer create_task when you know who should do it.",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" }, description: { type: "string" }, priority: { type: "string", enum: PRIORITIES }, tags: { type: "array", items: { type: "string" } }, ideally_by: { type: "string", description: `A hint, not a deadline. ${WHEN_HELP}` } },
      required: ["title"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(actor, a, ctx) {
      const wanted = when(a, "ideally_by", ctx, { future: true });
      const r = await svc.createBulletinPost(actor, {
        title: str(a, "title", { required: true, max: 200 })!,
        description: str(a, "description", { max: 4000 }) ?? "",
        priority: priority(a) ?? "medium",
        tags: (strList(a, "tags") ?? []).join(","),
        wantedBy: wanted ? wanted.toISOString() : "",
      });
      must(r);
      return { posted: { id: r.id, url: link(ctx, "/bulletin") } };
    },
  },
  {
    name: "pick_up_bulletin_post",
    title: "Pick up a bulletin post",
    description: "Takes a bulletin post for the person you act as: it becomes their task with the deadline they choose. Only when they asked to take it.",
    inputSchema: { type: "object", properties: { post_id: { type: "string" }, deadline: { type: "string", description: WHEN_DESC }, priority: { type: "string", enum: PRIORITIES } }, required: ["post_id", "deadline"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(actor, a, ctx) {
      const postId = str(a, "post_id", { required: true })!;
      const due = when(a, "deadline", ctx, { required: true, future: true })!;
      await connectDB();
      const post = await BulletinPost.findOne({ _id: postId, orgId: actor.orgId }).select("priority").lean().catch(() => null);
      const r = await svc.pickUpBulletinPost(actor, postId, { deadline: due.toISOString(), priority: priority(a) ?? post?.priority ?? "medium" });
      must(r);
      return { created: await createdSummary(actor, r.id, ctx) };
    },
  },
];

function findTeam(teams: TeamDTO[], ref: string): TeamDTO {
  const lower = ref.trim().toLowerCase();
  const t = teams.find((x) => x.id === ref) ?? teams.find((x) => x.name.toLowerCase() === lower) ?? teams.find((x) => x.name.toLowerCase().includes(lower));
  if (!t) throw new ToolError(`No team matches "${ref}". Teams: ${teams.map((x) => x.name).join(", ") || "none yet"}.`);
  return t;
}

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Runs a tool; a ToolError comes back as { ok: false } with its message, anything else is rethrown. */
export async function runTool(name: string, actor: Actor, args: unknown, ctx: ToolContext): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) return { ok: false, error: `Unknown tool "${name}".` };
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Args) : {};
  try {
    return { ok: true, result: await tool.run(actor, a, ctx) };
  } catch (e) {
    if (e instanceof ToolError) return { ok: false, error: e.message };
    throw e;
  }
}

