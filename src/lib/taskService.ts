/*
 * Task, dependency, bulletin and flag operations, acting as a given person inside a given organization.
 * The server actions (cookie session) and the AI connection (access token) both call these, so the
 * rules are the same whoever, or whatever, is asking. Not a "use server" module: nothing here is
 * callable from the browser directly.
 */

import { Types } from "mongoose";
import { revalidatePath } from "next/cache";
import { notifyAssigned, notifyBulletinPost, notifyDeadlineDecision, notifyDeadlineRequest, notifyDependency, notifyFlagged, notifyPickedUp } from "./notify";
import { toTeamDTO } from "./serialize";
import { canReview, changesApplyDirectly, reviewerLabel, reviewersFor } from "./approvals";
import { canFlag } from "./integrity";
import { connectDB } from "./mongodb";
import { BulletinPost, Membership, Task, Team, User, type BulletinPostDoc, type TaskDoc } from "./models";
import { isValidId, listUsers } from "./queries";
import { PRIORITIES, STATUSES, STATUS_LABEL, type ActionResult, type ActivityType, type Priority, type Status, type UserDTO } from "./types";
import { fmtShortDateTime, shiftLabel } from "./format";

/* ---------------- helpers ---------------- */

export function fail(error: string): ActionResult {
  return { ok: false, error };
}

export const oid = (id: string) => new Types.ObjectId(id);

export function revalidateAll() {
  revalidatePath("/", "layout");
}

/**
 * The person acting, inside the organization they are working in. `role` is their role there.
 * `via` names the app acting for them (an AI assistant), and is recorded on every activity line.
 */
export type Actor = UserDTO & { orgId: string; orgName: string; via?: string };

/** The given people, as long as they are active members of the organization; anyone else is dropped. */
export async function members(orgId: string, ids: string[]): Promise<{ _id: Types.ObjectId; name: string }[]> {
  const valid = [...new Set(ids.filter(isValidId))];
  if (valid.length === 0) return [];
  await connectDB();
  const ms = await Membership.find({ orgId: oid(orgId), userId: { $in: valid.map(oid) } }).select("userId").lean();
  if (ms.length === 0) return [];
  return User.find({ _id: { $in: ms.map((m) => m.userId) }, active: { $ne: false } }).select("name").lean();
}

export function canEdit(user: UserDTO, task: Pick<TaskDoc, "createdBy" | "assignees">): boolean {
  if (user.role === "admin") return true;
  if (task.createdBy.toString() === user.id) return true;
  return task.assignees.some((a) => a.toString() === user.id);
}

export async function loadEditableTask(taskId: string, user: Actor): Promise<TaskDoc | string> {
  if (!isValidId(taskId)) return "Task not found.";
  await connectDB();
  const task = await Task.findOne({ _id: oid(taskId), orgId: oid(user.orgId) }).lean();
  if (!task) return "Task not found.";
  if (!canEdit(user, task)) return "You don't have permission to change this task.";
  return task;
}

/** An activity line. Pass the actor (not just an id) so work done through an AI says so. */
export function activity(who: string | { id: string; via?: string }, type: ActivityType, detail: string) {
  const id = typeof who === "string" ? who : who.id;
  const via = typeof who === "string" ? undefined : who.via;
  return { userId: new Types.ObjectId(id), type, detail: via ? `${detail} (via ${via})` : detail, createdAt: new Date() };
}

export function parseDeadline(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function parseTags(raw: string | string[] | null | undefined): string[] {
  const list = Array.isArray(raw) ? raw : (raw ?? "").split(",");
  return list
    .map((t) => String(t).trim().toLowerCase())
    .filter((t, i, arr) => t.length > 0 && arr.indexOf(t) === i)
    .slice(0, 10);
}

/* ---------------- creating tasks ---------------- */

export interface NewTaskInput {
  title: string;
  description: string;
  priority: Priority;
  deadline: Date | null;
  /** user ids; each must be an active member of the organization */
  assignees: string[];
  tags: string[];
  subtasks: { title: string; plannedFor: Date | null }[];
  dependencies: DependencyInput[];
}

/** A task that passed every check and can be written. */
export interface PreparedTask {
  title: string;
  description: string;
  priority: Priority;
  deadline: Date;
  assignees: string[];
  names: string[];
  tags: string[];
  subtasks: { title: string; plannedFor: Date | null }[];
  deps: PreparedDependency[];
}

/** Checks a new task (and its dependencies) without writing anything. Returns the problem as a string. */
export async function prepareTask(user: Actor, input: NewTaskInput): Promise<PreparedTask | string> {
  const title = String(input.title ?? "").trim();
  const description = String(input.description ?? "").trim();
  const priority = (input.priority ?? "medium") as Priority;
  const deadline = input.deadline;
  const assignees = [...new Set((input.assignees ?? []).filter(isValidId))];
  if (title.length < 2) return "Give the task a title.";
  if (title.length > 200) return "Title is too long (200 characters max).";
  if (description.length > 10000) return "Description is too long (10,000 characters max).";
  if (!PRIORITIES.includes(priority)) return "Pick a valid priority.";
  if (!deadline || Number.isNaN(deadline.getTime())) return "Every task needs a deadline.";
  if (assignees.length === 0) return "Assign the task to at least one person.";
  const subtasks: { title: string; plannedFor: Date | null }[] = [];
  for (const s of input.subtasks ?? []) {
    const t = String(s.title ?? "").trim();
    if (!t) continue;
    if (t.length > 200) return "A subtask title is too long (200 characters max).";
    if (s.plannedFor && s.plannedFor.getTime() > deadline.getTime()) return `Subtask "${t}" is planned for after the deadline. A plan has to fit inside the task's deadline.`;
    subtasks.push({ title: t, plannedFor: s.plannedFor ?? null });
  }
  const owners = await members(user.orgId, assignees);
  if (owners.length !== assignees.length) return "One of the assignees isn't in this organization any more.";
  const deps: PreparedDependency[] = [];
  for (const d of input.dependencies ?? []) {
    const prepared = await prepareDependency(d, deadline, user.orgId);
    if (typeof prepared === "string") return prepared;
    deps.push(prepared);
  }
  // Keep the order the owners were given in, for the activity line and the email.
  const byId = new Map(owners.map((o) => [o._id.toString(), o.name]));
  return { title, description, priority, deadline, assignees, names: assignees.map((a) => byId.get(a) ?? ""), tags: input.tags ?? [], subtasks, deps };
}

/** Writes a prepared task, its dependencies and the notifications. Returns the new task's id. */
export async function insertTask(user: Actor, p: PreparedTask): Promise<string> {
  await connectDB();
  const created = await Task.create({
    orgId: oid(user.orgId),
    title: p.title,
    description: p.description,
    priority: p.priority,
    status: "todo",
    deadline: p.deadline,
    originalDeadline: p.deadline,
    createdBy: oid(user.id),
    assignees: p.assignees.map(oid),
    tags: p.tags,
    subtasks: p.subtasks,
    activity: [activity(user, "created", `Created the task and assigned it to ${p.names.join(", ")}. Deadline ${fmtShortDateTime(p.deadline.toISOString())}.`)],
  });
  await notifyAssigned(created, p.assignees, user, p.names);
  for (const dep of p.deps) await insertDependency(created, dep, user);
  return created._id.toString();
}

export async function createTask(user: Actor, input: NewTaskInput): Promise<CreateResult> {
  const prepared = await prepareTask(user, input);
  if (typeof prepared === "string") return { ok: false, error: prepared };
  const id = await insertTask(user, prepared);
  revalidateAll();
  return { ok: true, id };
}

/* ---------------- editing tasks ---------------- */

/* ---------------- tasks ---------------- */

export async function updateTaskDetails(
  user: Actor,
  taskId: string,
  input: { title: string; description: string; priority: Priority; tags: string }): Promise<ActionResult> {
  const task = await loadEditableTask(taskId, user);
  if (typeof task === "string") return fail(task);

  const title = input.title.trim();
  if (title.length < 2) return fail("Title can't be empty.");
  if (!PRIORITIES.includes(input.priority)) return fail("Invalid priority.");

  await Task.updateOne(
    { _id: task._id },
    {
      $set: { title, description: input.description.trim(), priority: input.priority, tags: parseTags(input.tags) },
      $push: { activity: activity(user, "edited", "Edited the task details.") },
    }
  );
  revalidateAll();
  return { ok: true };
}

export async function setTaskStatus(user: Actor, taskId: string, status: Status): Promise<ActionResult> {
  if (!STATUSES.includes(status)) return fail("Invalid status.");
  const task = await loadEditableTask(taskId, user);
  if (typeof task === "string") return fail(task);
  if (task.status === status) return { ok: true };

  const now = new Date();
  const set: Record<string, unknown> = { status };
  let act;
  if (status === "done") {
    set.completedAt = now;
    set.completedBy = new Types.ObjectId(user.id);
    const late = now.getTime() > new Date(task.deadline).getTime();
    act = activity(user, "completed", late ? "Marked the task done — after the deadline." : "Marked the task done — on time.");
  } else if (task.status === "done") {
    set.completedAt = null;
    set.completedBy = null;
    act = activity(user, "reopened", `Reopened the task and moved it to ${STATUS_LABEL[status]}.`);
  } else {
    act = activity(user, "status", `Moved from ${STATUS_LABEL[task.status]} to ${STATUS_LABEL[status]}.`);
  }

  await Task.updateOne({ _id: task._id }, { $set: set, $push: { activity: act } });
  revalidateAll();
  return { ok: true };
}

/**
 * A dependency can't be due after the task it feeds, and a task can't be due before its open dependencies.
 * Returns a message explaining the conflict, or null when the new deadline is fine.
 */
export async function deadlineConflict(task: Pick<TaskDoc, "_id" | "parentId">, newDeadline: Date): Promise<string | null> {
  if (task.parentId) {
    const parent = await Task.findById(task.parentId).select("title deadline").lean();
    if (parent && newDeadline.getTime() > new Date(parent.deadline).getTime()) {
      return `This is a dependency of "${parent.title}", which is due ${fmtShortDateTime(new Date(parent.deadline).toISOString())}. Pick a time on or before that, or move that task's deadline first.`;
    }
  }
  const blocking = await Task.find({ parentId: task._id, status: { $ne: "done" }, deadline: { $gt: newDeadline } }).select("title deadline").sort({ deadline: -1 }).lean();
  if (blocking.length > 0) {
    const list = blocking.map((b) => `"${b.title}" (${fmtShortDateTime(new Date(b.deadline).toISOString())})`).join(", ");
    return blocking.length === 1
      ? `An open dependency is due after that: ${list}. Move it earlier first.`
      : `${blocking.length} open dependencies are due after that: ${list}. Move them earlier first.`;
  }
  return null;
}

export type DeadlineResult = { ok: true; applied: boolean; reviewers: string[] } | { ok: false; error: string };

/**
 * Admins move deadlines directly. Everyone else files a request that their team owner (or an admin)
 * must approve; the current deadline keeps counting until then.
 */
export async function changeDeadline(user: Actor, taskId: string, newDeadlineRaw: string, reason: string): Promise<DeadlineResult> {
  const task = await loadEditableTask(taskId, user);
  if (typeof task === "string") return { ok: false, error: task };
  const newDeadline = parseDeadline(newDeadlineRaw);
  if (!newDeadline) return { ok: false, error: "Pick a valid date and time." };
  const trimmed = reason.trim();
  if (trimmed.length < 5) return { ok: false, error: "Give a real reason (at least 5 characters). It will be visible to the team." };
  if (newDeadline.getTime() === new Date(task.deadline).getTime()) return { ok: false, error: "That's already the deadline." };
  const conflict = await deadlineConflict(task, newDeadline);
  if (conflict) return { ok: false, error: conflict };
  const oldIso = new Date(task.deadline).toISOString();
  const newIso = newDeadline.toISOString();
  const shift = `${shiftLabel(oldIso, newIso)}: ${fmtShortDateTime(oldIso)} → ${fmtShortDateTime(newIso)}`;

  if (changesApplyDirectly(user)) {
    await Task.updateOne(
      { _id: task._id },
      {
        $set: { deadline: newDeadline },
        $push: {
          deadlineChanges: { oldDeadline: task.deadline, newDeadline, reason: trimmed, changedBy: oid(user.id), approvedBy: oid(user.id) },
          activity: activity(user, "deadline", `Deadline ${shift}. Reason: ${trimmed}`),
        },
      }
    );
    revalidateAll();
    return { ok: true, applied: true, reviewers: [] };
  }

  if ((task.deadlineRequests ?? []).some((r) => r.status === "pending")) {
    return { ok: false, error: "A deadline change for this task is already waiting for approval. Withdraw it first to ask for a different date." };
  }
  const [teamDocs, people] = await Promise.all([Team.find({ orgId: oid(user.orgId) }).lean(), listUsers(user.orgId)]);
  const reviewers = reviewersFor(user.id, people, teamDocs.map(toTeamDTO));
  if (reviewers.length === 0) return { ok: false, error: "Nobody can approve this yet. Ask an admin to set an owner for your team." };

  await Task.updateOne(
    { _id: task._id },
    {
      $push: {
        deadlineRequests: { requestedBy: oid(user.id), oldDeadline: task.deadline, newDeadline, reason: trimmed, status: "pending" },
        activity: activity(user, "deadline_requested", `Asked to move the deadline (${shift}). Reason: ${trimmed}${/[.!?]$/.test(trimmed) ? "" : "."} Waiting for ${reviewerLabel(reviewers)}.`),
      },
    }
  );
  await notifyDeadlineRequest(task, { oldDeadline: task.deadline, newDeadline, reason: trimmed }, user, reviewers.map((r) => r.id));
  revalidateAll();
  return { ok: true, applied: false, reviewers: reviewers.map((r) => r.name) };
}

/** Team owner or admin decides a pending request. Approving moves the deadline and logs the change under the requester's name. */
export async function reviewDeadlineRequest(user: Actor, taskId: string, requestId: string, decision: "approve" | "reject", note = ""): Promise<ActionResult> {
  if (!isValidId(taskId) || !isValidId(requestId)) return fail("Request not found.");
  await connectDB();
  const task = await Task.findOne({ _id: oid(taskId), orgId: oid(user.orgId) }).lean();
  if (!task) return fail("Task not found.");
  const req = (task.deadlineRequests ?? []).find((r) => r._id.toString() === requestId);
  if (!req) return fail("Request not found.");
  if (req.status !== "pending") return fail("This request has already been decided.");
  const teams = (await Team.find({ orgId: task.orgId }).lean()).map(toTeamDTO);
  const requesterId = req.requestedBy.toString();
  if (!canReview(user, requesterId, teams)) return fail("Only the owner of this person's team or an admin can decide this.");

  const cleanNote = note.trim().slice(0, 500);
  const oldIso = new Date(task.deadline).toISOString();
  const newIso = new Date(req.newDeadline).toISOString();
  const approve = decision === "approve";
  const reqSet: Record<string, unknown> = {
    "deadlineRequests.$.status": approve ? "approved" : "rejected",
    "deadlineRequests.$.reviewedBy": oid(user.id),
    "deadlineRequests.$.reviewedAt": new Date(),
    "deadlineRequests.$.note": cleanNote,
  };
  const noteText = cleanNote ? ` Note: ${cleanNote}` : "";
  if (approve) {
    const conflict = await deadlineConflict(task, new Date(req.newDeadline)); // things may have moved since it was asked
    if (conflict) return fail(`Can't approve this as it stands. ${conflict}`);
    await Task.updateOne(
      { _id: task._id, "deadlineRequests._id": req._id },
      {
        $set: { deadline: req.newDeadline, ...reqSet },
        $push: {
          deadlineChanges: { oldDeadline: task.deadline, newDeadline: req.newDeadline, reason: req.reason, changedBy: req.requestedBy, approvedBy: oid(user.id) },
          activity: activity(user, "deadline_approved", `Approved the deadline change ${shiftLabel(oldIso, newIso)}: ${fmtShortDateTime(oldIso)} → ${fmtShortDateTime(newIso)}.${noteText}`),
        },
      }
    );
  } else {
    await Task.updateOne(
      { _id: task._id, "deadlineRequests._id": req._id },
      { $set: reqSet, $push: { activity: activity(user, "deadline_rejected", `Turned down the request to move the deadline to ${fmtShortDateTime(newIso)}. It stays ${fmtShortDateTime(oldIso)}.${noteText}`) } }
    );
  }
  await notifyDeadlineDecision(task, { oldDeadline: task.deadline, newDeadline: req.newDeadline }, user, requesterId, approve, cleanNote);
  revalidateAll();
  return { ok: true };
}

/** The person who asked (or an admin) takes a pending request back. */
export async function withdrawDeadlineRequest(user: Actor, taskId: string, requestId: string): Promise<ActionResult> {
  if (!isValidId(taskId) || !isValidId(requestId)) return fail("Request not found.");
  await connectDB();
  const task = await Task.findOne({ _id: oid(taskId), orgId: oid(user.orgId) }).lean();
  if (!task) return fail("Task not found.");
  const req = (task.deadlineRequests ?? []).find((r) => r._id.toString() === requestId);
  if (!req || req.status !== "pending") return fail("This request has already been decided.");
  if (req.requestedBy.toString() !== user.id && user.role !== "admin") return fail("Only the person who asked can withdraw this.");
  await Task.updateOne(
    { _id: task._id, "deadlineRequests._id": req._id },
    {
      $set: { "deadlineRequests.$.status": "withdrawn", "deadlineRequests.$.reviewedBy": oid(user.id), "deadlineRequests.$.reviewedAt": new Date() },
      $push: { activity: activity(user, "deadline_withdrawn", `Withdrew the request to move the deadline to ${fmtShortDateTime(new Date(req.newDeadline).toISOString())}.`) },
    }
  );
  revalidateAll();
  return { ok: true };
}

export async function setAssignees(user: Actor, taskId: string, userIds: string[]): Promise<ActionResult> {
  const task = await loadEditableTask(taskId, user);
  if (typeof task === "string") return fail(task);
  const ids = [...new Set(userIds.filter(isValidId))];
  if (ids.length === 0) return fail("A task needs at least one owner.");
  const users = await members(user.orgId, ids);
  if (users.length !== ids.length) return fail("One of those people isn't in this organization.");

  await Task.updateOne(
    { _id: task._id },
    {
      $set: { assignees: ids.map((i) => new Types.ObjectId(i)) },
      $push: { activity: activity(user, "assignees", `Owners are now ${users.map((u) => u.name).join(", ")}.`) },
    }
  );
  const added = ids.filter((id) => !task.assignees.some((a) => a.toString() === id));
  await notifyAssigned(task, added, user, users.map((u) => u.name));
  revalidateAll();
  return { ok: true };
}

/** A subtask's planned date: "" clears it; otherwise it must parse and fit inside the task's deadline. */
export function parsePlannedFor(raw: string, task: Pick<TaskDoc, "deadline">): Date | null | string {
  if (!raw) return null;
  const d = parseDeadline(raw);
  if (!d) return "That date isn't valid.";
  if (d.getTime() > new Date(task.deadline).getTime()) return `A plan has to fit inside the task's deadline, ${fmtShortDateTime(new Date(task.deadline).toISOString())}.`;
  return d;
}

export async function addSubtask(user: Actor, taskId: string, title: string, plannedForRaw = ""): Promise<ActionResult> {
  const task = await loadEditableTask(taskId, user);
  if (typeof task === "string") return fail(task);
  const t = title.trim();
  if (!t) return fail("Subtask needs a title.");
  if (t.length > 200) return fail("Subtask title is too long (200 characters max).");
  const plannedFor = parsePlannedFor(plannedForRaw, task);
  if (typeof plannedFor === "string") return fail(plannedFor);
  await Task.updateOne(
    { _id: task._id },
    { $push: { subtasks: { title: t, plannedFor }, activity: activity(user, "subtask_added", `Added subtask "${t}"${plannedFor ? `, planned for ${fmtShortDateTime(plannedFor.toISOString())}` : ""}.`) } }
  );
  revalidateAll();
  return { ok: true };
}

export async function toggleSubtask(user: Actor, taskId: string, subtaskId: string, done: boolean): Promise<ActionResult> {
  const task = await loadEditableTask(taskId, user);
  if (typeof task === "string") return fail(task);
  if (!isValidId(subtaskId)) return fail("Subtask not found.");
  const sub = task.subtasks.find((s) => s._id.toString() === subtaskId);
  if (!sub) return fail("Subtask not found.");
  await Task.updateOne(
    { _id: task._id, "subtasks._id": new Types.ObjectId(subtaskId) },
    {
      $set: {
        "subtasks.$.isDone": done,
        "subtasks.$.completedAt": done ? new Date() : null,
        "subtasks.$.completedBy": done ? new Types.ObjectId(user.id) : null,
      },
      $push: { activity: activity(user, done ? "subtask_done" : "subtask_reopened", `${done ? "Completed" : "Reopened"} subtask "${sub.title}".`) },
    }
  );
  revalidateAll();
  return { ok: true };
}

/** Change a subtask's title and its planned date ("" clears the date). */
export async function updateSubtask(user: Actor, taskId: string, subtaskId: string, input: { title: string; plannedFor: string }): Promise<ActionResult> {
  const task = await loadEditableTask(taskId, user);
  if (typeof task === "string") return fail(task);
  const t = input.title.trim();
  if (!t) return fail("Subtask needs a title.");
  if (t.length > 200) return fail("Subtask title is too long (200 characters max).");
  const sub = task.subtasks.find((s) => s._id.toString() === subtaskId);
  if (!sub) return fail("Subtask not found.");
  const plannedFor = parsePlannedFor(input.plannedFor, task);
  if (typeof plannedFor === "string") return fail(plannedFor);
  const was = sub.plannedFor ? new Date(sub.plannedFor).getTime() : null;
  const now = plannedFor ? plannedFor.getTime() : null;
  const notes: string[] = [];
  if (sub.title !== t) notes.push(`Renamed subtask "${sub.title}" to "${t}".`);
  if (was !== now) notes.push(plannedFor ? `Planned subtask "${t}" for ${fmtShortDateTime(plannedFor.toISOString())}.` : `Removed the planned date from subtask "${t}".`);
  if (notes.length === 0) return { ok: true };
  await Task.updateOne(
    { _id: task._id, "subtasks._id": sub._id },
    { $set: { "subtasks.$.title": t, "subtasks.$.plannedFor": plannedFor }, $push: { activity: activity(user, "subtask_edited", notes.join(" ")) } }
  );
  revalidateAll();
  return { ok: true };
}

export async function removeSubtask(user: Actor, taskId: string, subtaskId: string): Promise<ActionResult> {
  const task = await loadEditableTask(taskId, user);
  if (typeof task === "string") return fail(task);
  const sub = task.subtasks.find((s) => s._id.toString() === subtaskId);
  if (!sub) return fail("Subtask not found.");
  await Task.updateOne(
    { _id: task._id },
    { $pull: { subtasks: { _id: sub._id } }, $push: { activity: activity(user, "subtask_removed", `Removed subtask "${sub.title}".`) } }
  );
  revalidateAll();
  return { ok: true };
}

export async function addComment(user: Actor, taskId: string, body: string): Promise<ActionResult> {
  if (!isValidId(taskId)) return fail("Task not found.");
  const text = body.trim();
  if (!text) return fail("Write something first.");
  if (text.length > 2000) return fail("Comment is too long.");
  await connectDB();
  const res = await Task.updateOne(
    { _id: oid(taskId), orgId: oid(user.orgId) },
    { $push: { comments: { userId: oid(user.id), body: text }, activity: activity(user, "comment", "Left a comment.") } }
  );
  if (res.matchedCount === 0) return fail("Task not found.");
  revalidateAll();
  return { ok: true };
}

export async function deleteTask(user: Actor, taskId: string): Promise<ActionResult> {
  if (!isValidId(taskId)) return fail("Task not found.");
  await connectDB();
  const task = await Task.findOne({ _id: oid(taskId), orgId: oid(user.orgId) }).lean();
  if (!task) return fail("Task not found.");
  if (user.role !== "admin" && task.createdBy.toString() !== user.id) return fail("Only the creator or an admin can delete a task.");
  await Task.deleteOne({ _id: task._id });
  await Task.updateMany({ parentId: task._id }, { $set: { parentId: null } }); // dependencies live on as ordinary tasks
  if (task.bulletinId) {
    // The work still needs doing: the post goes back on the board for someone else.
    await BulletinPost.updateOne({ _id: task.bulletinId, taskId: task._id }, { $set: { status: "open", pickedBy: null, pickedAt: null, taskId: null } });
  }
  revalidateAll();
  return { ok: true };
}

/* ---------------- dependencies ---------------- */

export type CreateResult = { ok: true; id: string } | { ok: false; error: string };

/**
 * Adds a dependency: a real task, owned by other people with its own deadline, that feeds this one.
 * It shows up for its owners like any other task and counts in their ownership score the same way.
 */
export interface DependencyInput { title: string; description: string; deadline: string; assigneeIds: string[] }
export interface PreparedDependency { title: string; description: string; deadline: Date; ids: string[]; names: string[] }

/** Checks a dependency's fields against the task it will feed, without creating anything. Returns the problem as a string. */
export async function prepareDependency(input: DependencyInput, parentDeadline: Date, orgId: string): Promise<PreparedDependency | string> {
  const title = String(input.title ?? "").trim();
  if (title.length < 2) return "Give the dependency a title.";
  if (title.length > 200) return `Dependency title "${title.slice(0, 40)}…" is too long (200 characters max).`;
  const deadline = parseDeadline(String(input.deadline ?? ""));
  if (!deadline) return `Pick a deadline for "${title}".`;
  if (deadline.getTime() > parentDeadline.getTime()) {
    return `A dependency has to land before the task it feeds. Pick a time on or before ${fmtShortDateTime(parentDeadline.toISOString())} for "${title}".`;
  }
  const ids = [...new Set((Array.isArray(input.assigneeIds) ? input.assigneeIds : []).map(String).filter(isValidId))];
  if (ids.length === 0) return `Pick at least one person to own "${title}".`;
  const owners = await members(orgId, ids);
  if (owners.length !== ids.length) return "One of those people isn't in this organization.";
  return { title, description: String(input.description ?? "").trim(), deadline, ids, names: owners.map((u) => u.name) };
}

/** Creates the dependency as a task of its own, records it on the parent and tells its owners. */
export async function insertDependency(parent: Pick<TaskDoc, "_id" | "orgId" | "title" | "deadline" | "priority">, dep: PreparedDependency, user: Actor): Promise<string> {
  const created = await Task.create({
    orgId: parent.orgId,
    title: dep.title,
    description: dep.description,
    priority: parent.priority,
    status: "todo",
    deadline: dep.deadline,
    originalDeadline: dep.deadline,
    createdBy: oid(user.id),
    parentId: parent._id,
    assignees: dep.ids.map(oid),
    tags: [],
    activity: [activity(user, "created", `Created this as a dependency of "${parent.title}" and assigned it to ${dep.names.join(", ")}. Deadline ${fmtShortDateTime(dep.deadline.toISOString())}.`)],
  });
  await Task.updateOne(
    { _id: parent._id },
    { $push: { activity: activity(user, "dependency_added", `Added dependency "${dep.title}" for ${dep.names.join(", ")}, due ${fmtShortDateTime(dep.deadline.toISOString())}.`) } }
  );
  await notifyDependency(created, parent, dep.ids, user, dep.names);
  return created._id.toString();
}

export async function createDependency(user: Actor, parentId: string, input: DependencyInput): Promise<CreateResult> {
  const parent = await loadEditableTask(parentId, user);
  if (typeof parent === "string") return { ok: false, error: parent };
  if (parent.status === "done") return { ok: false, error: "This task is already done, so it can't take new dependencies." };
  const prepared = await prepareDependency(input, new Date(parent.deadline), user.orgId);
  if (typeof prepared === "string") return { ok: false, error: prepared };
  const id = await insertDependency(parent, prepared, user);
  revalidateAll();
  return { ok: true, id };
}

/* ---------------- bulletin board ---------------- */

/**
 * A post is work with no owner and no deadline. Anyone can put one up and anyone can pick one up;
 * picking it up turns it into an ordinary task for that person with the deadline they choose.
 */
export interface BulletinInput { title: string; description: string; priority: Priority; tags: string; wantedBy: string }
export type ParsedPost = { title: string; description: string; priority: Priority; tags: string[]; wantedBy: Date | null };

export function parseBulletinInput(input: BulletinInput): ParsedPost | string {
  const title = String(input.title ?? "").trim();
  if (title.length < 2) return "Say what needs doing.";
  if (title.length > 200) return "Title is too long (200 characters max).";
  const description = String(input.description ?? "").trim();
  if (description.length > 4000) return "Details are too long (4000 characters max).";
  const priority = String(input.priority ?? "medium") as Priority;
  if (!PRIORITIES.includes(priority)) return "Pick a valid priority.";
  const rawWanted = String(input.wantedBy ?? "").trim();
  const wantedBy = rawWanted ? parseDeadline(rawWanted) : null;
  if (rawWanted && !wantedBy) return "That date isn't valid.";
  return { title, description, priority, tags: parseTags(String(input.tags ?? "")), wantedBy };
}

export async function createBulletinPost(user: Actor, input: BulletinInput): Promise<CreateResult> {
  const parsed = parseBulletinInput(input);
  if (typeof parsed === "string") return { ok: false, error: parsed };
  await connectDB();
  const post = await BulletinPost.create({ ...parsed, orgId: oid(user.orgId), postedBy: oid(user.id), status: "open" });
  await notifyBulletinPost(post, user, user.orgId);
  revalidateAll();
  return { ok: true, id: post._id.toString() };
}

/** An open post this person may change: their own, or any for an admin. */
export async function loadOpenPost(postId: string, user: Actor): Promise<BulletinPostDoc | string> {
  if (!isValidId(postId)) return "That post is no longer on the board.";
  await connectDB();
  const post = await BulletinPost.findOne({ _id: oid(postId), orgId: oid(user.orgId) }).lean();
  if (!post) return "That post is no longer on the board.";
  if (post.status !== "open") return "Someone has already picked this up.";
  if (post.postedBy.toString() !== user.id && user.role !== "admin") return "Only the person who posted this, or an admin, can change it.";
  return post;
}

export async function updateBulletinPost(user: Actor, postId: string, input: BulletinInput): Promise<ActionResult> {
  const post = await loadOpenPost(postId, user);
  if (typeof post === "string") return fail(post);
  const parsed = parseBulletinInput(input);
  if (typeof parsed === "string") return fail(parsed);
  // Guarded on the status, so an edit can't land on a post that was picked up a moment ago.
  const res = await BulletinPost.updateOne({ _id: post._id, status: "open" }, { $set: parsed });
  if (res.matchedCount === 0) return fail("Someone has already picked this up.");
  revalidateAll();
  return { ok: true };
}

export async function removeBulletinPost(user: Actor, postId: string): Promise<ActionResult> {
  const post = await loadOpenPost(postId, user);
  if (typeof post === "string") return fail(post);
  const res = await BulletinPost.deleteOne({ _id: post._id, status: "open" });
  if (res.deletedCount === 0) return fail("Someone has already picked this up.");
  revalidateAll();
  return { ok: true };
}

/**
 * Picks a post up: it becomes a real task owned by this person, with the deadline and priority they
 * choose, and the post keeps pointing at it. The claim is atomic on the post's status, so two people
 * tapping at the same moment can't both end up with it.
 */
export async function pickUpBulletinPost(user: Actor, postId: string, input: { deadline: string; priority: Priority }): Promise<CreateResult> {
  if (!isValidId(postId)) return { ok: false, error: "That post is no longer on the board." };
  const deadline = parseDeadline(String(input.deadline ?? ""));
  if (!deadline) return { ok: false, error: "Pick a deadline: it's your task from here." };
  if (!PRIORITIES.includes(input.priority)) return { ok: false, error: "Pick a valid priority." };
  await connectDB();
  const post = await BulletinPost.findOne({ _id: oid(postId), orgId: oid(user.orgId) }).lean();
  if (!post) return { ok: false, error: "That post is no longer on the board." };
  if (post.status !== "open") return { ok: false, error: "Someone has already picked this up." };
  const poster = await User.findById(post.postedBy).select("name").lean();
  const posterName = poster?.name ?? "someone";

  const created = await Task.create({
    orgId: post.orgId,
    title: post.title,
    description: post.description,
    priority: input.priority,
    status: "todo",
    deadline,
    originalDeadline: deadline,
    createdBy: oid(user.id),
    bulletinId: post._id,
    assignees: [oid(user.id)],
    tags: post.tags ?? [],
    activity: [activity(user, "created", `Picked this up from the bulletin board, where ${posterName} posted it. Deadline ${fmtShortDateTime(deadline.toISOString())}.`)],
  });
  const claimed = await BulletinPost.updateOne(
    { _id: post._id, status: "open" },
    { $set: { status: "picked", pickedBy: oid(user.id), pickedAt: new Date(), taskId: created._id } }
  );
  if (claimed.matchedCount === 0) {
    await Task.deleteOne({ _id: created._id });
    return { ok: false, error: "Someone picked this up a moment ago." };
  }
  await notifyPickedUp(created, post.postedBy.toString(), user);
  revalidateAll();
  return { ok: true, id: created._id.toString() };
}

/* ---------------- integrity flags ---------------- */

/**
 * Admin or the owner's team owner says a task was marked done without the work being done.
 * The task is reopened, the flag is logged, and it costs the owners score until it's cleared.
 */
export async function flagTask(user: Actor, taskId: string, reason: string): Promise<ActionResult> {
  if (!isValidId(taskId)) return fail("Task not found.");
  const trimmed = reason.trim();
  if (trimmed.length < 5) return fail("Say what's missing (at least 5 characters). The owner will see it.");
  await connectDB();
  const task = await Task.findOne({ _id: oid(taskId), orgId: oid(user.orgId) }).lean();
  if (!task) return fail("Task not found.");
  if (task.status !== "done") return fail("Only a task that's marked done can be flagged.");
  if ((task.flags ?? []).some((f) => !f.clearedAt)) return fail("This task is already flagged.");
  const teams = (await Team.find({ orgId: task.orgId }).lean()).map(toTeamDTO);
  const assigneeIds = task.assignees.map((a) => a.toString());
  if (!canFlag(user, { assignees: assigneeIds }, teams)) return fail("Only an admin or the owner's team owner can flag this, and never on their own task.");

  await Task.updateOne(
    { _id: task._id },
    {
      $set: { status: "in_progress", completedAt: null, completedBy: null },
      $push: {
        flags: { by: oid(user.id), reason: trimmed },
        activity: activity(user, "flagged", `Flagged this as marked done without the work being done, and reopened it. Reason: ${trimmed}`),
      },
    }
  );
  await notifyFlagged(task, assigneeIds, user, trimmed);
  revalidateAll();
  return { ok: true };
}

/** Lifts a flag (admin or team owner), e.g. once the work really is done or the flag was a mistake. */
export async function clearFlag(user: Actor, taskId: string, flagId: string, note = ""): Promise<ActionResult> {
  if (!isValidId(taskId) || !isValidId(flagId)) return fail("Flag not found.");
  await connectDB();
  const task = await Task.findOne({ _id: oid(taskId), orgId: oid(user.orgId) }).lean();
  if (!task) return fail("Task not found.");
  const flag = (task.flags ?? []).find((f) => f._id.toString() === flagId);
  if (!flag || flag.clearedAt) return fail("That flag is already cleared.");
  const teams = (await Team.find({ orgId: task.orgId }).lean()).map(toTeamDTO);
  if (!canFlag(user, { assignees: task.assignees.map((a) => a.toString()) }, teams)) return fail("Only an admin or the owner's team owner can clear this.");
  const cleanNote = note.trim().slice(0, 300);
  await Task.updateOne(
    { _id: task._id, "flags._id": flag._id },
    {
      $set: { "flags.$.clearedBy": oid(user.id), "flags.$.clearedAt": new Date(), "flags.$.clearNote": cleanNote },
      $push: { activity: activity(user, "flag_cleared", `Cleared the flag.${cleanNote ? ` Note: ${cleanNote}` : ""}`) },
    }
  );
  revalidateAll();
  return { ok: true };
}

