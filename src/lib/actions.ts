"use server";

import bcrypt from "bcryptjs";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { ORG_COOKIE, SESSION_COOKIE, destroySession, getViewer, startSession } from "./auth";
import { INVITE_TTL_MS, issueToken } from "./tokens";
import { appUrl, mailConfigured, sendMail } from "./mail";
import { inviteEmail, tempPasswordEmail } from "./emails";
import { notifyAddedToOrg } from "./notify";
import { addMember, removeMember } from "./orgs";
import { AVATAR_COLORS } from "./palette";
import { connectDB } from "./mongodb";
import { Membership, Team, User } from "./models";
import { isValidId } from "./queries";
import { type ActionResult, type Priority, type Role, type Status } from "./types";
import * as svc from "./taskService";
import { fail, members, oid, parseDeadline, parseTags, revalidateAll, type Actor, type BulletinInput, type CreateResult, type DeadlineResult, type DependencyInput } from "./taskService";

export type { Actor, BulletinInput, CreateResult, DeadlineResult, DependencyInput } from "./taskService";

/* ---------------- helpers ---------------- */

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isHexColor = (s: string) => /^#[0-9a-f]{6}$/i.test(s);

async function requireActor(): Promise<Actor> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (!viewer.org) redirect("/orgs");
  return { ...viewer.user, orgId: viewer.org.id, orgName: viewer.org.name };
}

/* ---------------- auth ---------------- */

export type FormState = { error?: string; message?: string; link?: string; delivered?: boolean } | undefined;

export async function login(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const wanted = String(formData.get("next") ?? "");
  const next = wanted.startsWith("/") && !wanted.startsWith("//") ? wanted : "/dashboard";
  if (!email || !password) return { error: "Enter your email and password." };

  let userId: string | null = null;
  let mustChange = false;
  try {
    await connectDB();
    const user = await User.findOne({ email }).lean();
    if (!user) return { error: "That email and password don't match." };
    if (!user.passwordHash) return { error: "This account hasn't been set up yet. Use the invite link from your email, or ask your admin to resend it." };
    if (!(await bcrypt.compare(password, user.passwordHash))) return { error: "That email and password don't match." };
    if (user.active === false) return { error: "This account has been deactivated. Ask your admin." };
    userId = user._id.toString();
    mustChange = !!user.mustChangePassword;
  } catch {
    return { error: "Could not reach the database. Is MongoDB running?" };
  }

  await startSession(userId);
  redirect(mustChange ? "/account?change=required" : next);
}

export async function logout(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await destroySession(token).catch(() => undefined);
  jar.delete(SESSION_COOKIE);
  jar.delete(ORG_COOKIE);
  redirect("/login");
}


/* ---------------- tasks (thin wrappers over taskService) ---------------- */

export async function createTask(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireActor();
  const deadline = parseDeadline(String(formData.get("deadline") ?? ""));
  // Subtasks arrive as two parallel lists: a title and an optional planned date per row.
  const subtaskTitles = formData.getAll("subtasks").map(String);
  const subtaskPlans = formData.getAll("subtaskPlans").map(String);
  const subtasks: { title: string; plannedFor: Date | null }[] = [];
  for (let i = 0; i < subtaskTitles.length; i++) {
    const t = subtaskTitles[i].trim();
    if (!t) continue;
    const raw = subtaskPlans[i] ?? "";
    const plannedFor = raw ? parseDeadline(raw) : null;
    if (raw && !plannedFor) return { error: `The date on subtask "${t}" isn't valid.` };
    subtasks.push({ title: t, plannedFor });
  }
  // Dependencies come as one JSON field built on the client; every one is checked before anything is created.
  let dependencies: svc.DependencyInput[] = [];
  const depsRaw = String(formData.get("dependencies") ?? "").trim();
  if (depsRaw) {
    try {
      const parsed: unknown = JSON.parse(depsRaw);
      if (Array.isArray(parsed)) dependencies = parsed as svc.DependencyInput[];
    } catch {
      return { error: "The dependencies couldn't be read. Remove them and try again." };
    }
  }
  const r = await svc.createTask(user, {
    title: String(formData.get("title") ?? ""),
    description: String(formData.get("description") ?? ""),
    priority: String(formData.get("priority") ?? "medium") as Priority,
    deadline,
    assignees: formData.getAll("assignees").map(String),
    tags: parseTags(String(formData.get("tags") ?? "")),
    subtasks,
    dependencies,
  });
  if (!r.ok) return { error: r.error };
  redirect(`/tasks/${r.id}`);
}

export async function updateTaskDetails(taskId: string, input: { title: string; description: string; priority: Priority; tags: string }): Promise<ActionResult> {
  return svc.updateTaskDetails(await requireActor(), taskId, input);
}

export async function setTaskStatus(taskId: string, status: Status): Promise<ActionResult> {
  return svc.setTaskStatus(await requireActor(), taskId, status);
}

export async function changeDeadline(taskId: string, newDeadlineRaw: string, reason: string): Promise<DeadlineResult> {
  return svc.changeDeadline(await requireActor(), taskId, newDeadlineRaw, reason);
}

export async function reviewDeadlineRequest(taskId: string, requestId: string, decision: "approve" | "reject", note = ""): Promise<ActionResult> {
  return svc.reviewDeadlineRequest(await requireActor(), taskId, requestId, decision, note);
}

export async function withdrawDeadlineRequest(taskId: string, requestId: string): Promise<ActionResult> {
  return svc.withdrawDeadlineRequest(await requireActor(), taskId, requestId);
}

export async function setAssignees(taskId: string, userIds: string[]): Promise<ActionResult> {
  return svc.setAssignees(await requireActor(), taskId, userIds);
}

export async function addSubtask(taskId: string, title: string, plannedForRaw = ""): Promise<ActionResult> {
  return svc.addSubtask(await requireActor(), taskId, title, plannedForRaw);
}

export async function toggleSubtask(taskId: string, subtaskId: string, done: boolean): Promise<ActionResult> {
  return svc.toggleSubtask(await requireActor(), taskId, subtaskId, done);
}

export async function updateSubtask(taskId: string, subtaskId: string, input: { title: string; plannedFor: string }): Promise<ActionResult> {
  return svc.updateSubtask(await requireActor(), taskId, subtaskId, input);
}

export async function removeSubtask(taskId: string, subtaskId: string): Promise<ActionResult> {
  return svc.removeSubtask(await requireActor(), taskId, subtaskId);
}

export async function addComment(taskId: string, body: string): Promise<ActionResult> {
  return svc.addComment(await requireActor(), taskId, body);
}

export async function deleteTask(taskId: string): Promise<ActionResult> {
  const r = await svc.deleteTask(await requireActor(), taskId);
  if (r.ok) redirect("/tasks");
  return r;
}

export async function createDependency(parentId: string, input: DependencyInput): Promise<CreateResult> {
  return svc.createDependency(await requireActor(), parentId, input);
}

export async function createBulletinPost(input: BulletinInput): Promise<CreateResult> {
  return svc.createBulletinPost(await requireActor(), input);
}

export async function updateBulletinPost(postId: string, input: BulletinInput): Promise<ActionResult> {
  return svc.updateBulletinPost(await requireActor(), postId, input);
}

export async function removeBulletinPost(postId: string): Promise<ActionResult> {
  return svc.removeBulletinPost(await requireActor(), postId);
}

export async function pickUpBulletinPost(postId: string, input: { deadline: string; priority: Priority }): Promise<CreateResult> {
  return svc.pickUpBulletinPost(await requireActor(), postId, input);
}

export async function flagTask(taskId: string, reason: string): Promise<ActionResult> {
  return svc.flagTask(await requireActor(), taskId, reason);
}

export async function clearFlag(taskId: string, flagId: string, note = ""): Promise<ActionResult> {
  return svc.clearFlag(await requireActor(), taskId, flagId, note);
}

/* ---------------- admin: people ---------------- */

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Adds someone to the organization. If they already have an account on this server (from another
 * organization, or from signing up on their own) they are simply added, with no new password. Otherwise
 * an account is created for them and they get an invite link or a temporary password.
 */
export async function addPerson(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireActor();
  if (actor.role !== "admin") return { error: "Admins only." };
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const title = String(formData.get("title") ?? "").trim();
  const role: Role = (String(formData.get("role") ?? "member") as Role) === "admin" ? "admin" : "member";
  const onboarding = String(formData.get("onboarding") ?? "invite") === "temp" ? "temp" : "invite";
  const password = String(formData.get("password") ?? "");
  const teamIds = formData.getAll("teams").map(String).filter(isValidId);
  if (!EMAIL_RE.test(email)) return { error: "Enter a valid email." };

  await connectDB();
  const orgId = oid(actor.orgId);
  const teams = teamIds.length > 0 ? await Team.find({ _id: { $in: teamIds.map(oid) }, orgId }).select("_id").lean() : [];
  const existing = await User.findOne({ email }).lean();

  if (existing) {
    if (existing.active === false) return { error: `${existing.name}'s account is deactivated. Reactivate it first.` };
    if (await Membership.exists({ orgId, userId: existing._id })) return { error: `${existing.name} is already in ${actor.orgName}.` };
    await addMember(orgId, existing._id, role, oid(actor.id));
    if (teams.length > 0) await Team.updateMany({ _id: { $in: teams.map((t) => t._id) } }, { $addToSet: { members: existing._id } });
    await notifyAddedToOrg(existing._id.toString(), { id: actor.orgId, name: actor.orgName }, actor);
    revalidateAll();
    return { message: `${existing.name} already has an account here, so they're in ${actor.orgName} straight away with the sign-in they have.`, delivered: true };
  }

  if (name.length < 2) return { error: "Enter the person's name." };
  if (onboarding === "temp" && password.length < 6) return { error: "Temporary password needs at least 6 characters." };
  const count = await User.countDocuments();
  const created = await User.create({
    name, email, title, role: "member",
    passwordHash: onboarding === "temp" ? await bcrypt.hash(password, 10) : "",
    mustChangePassword: onboarding === "temp",
    color: AVATAR_COLORS[count % AVATAR_COLORS.length],
  });
  await addMember(orgId, created._id, role, oid(actor.id));
  if (teams.length > 0) await Team.updateMany({ _id: { $in: teams.map((t) => t._id) } }, { $addToSet: { members: created._id } });
  const base = await appUrl();

  if (onboarding === "invite") {
    const raw = await issueToken(created._id.toString(), "invite", INVITE_TTL_MS);
    const link = `${base}/invite/${raw}`;
    const r = await sendMail({ to: email, ...inviteEmail({ name, inviterName: actor.name, orgName: actor.orgName, link, days: 7 }) });
    revalidateAll();
    if (!r.ok) return { message: `${name} was added, but the invite email failed (${r.error}). Share this link with them instead; it works for 7 days.`, link, delivered: false };
    if (!r.delivered) return { message: `${name} was added. Email isn't set up yet, so share this invite link with them yourself; it works for 7 days.`, link, delivered: false };
    return { message: `Invite sent to ${email}. The link works for 7 days.`, link, delivered: true };
  }

  const r = await sendMail({ to: email, ...tempPasswordEmail({ name, email, tempPassword: password, loginUrl: `${base}/login`, byName: actor.name, orgName: actor.orgName, reason: "created" }) });
  revalidateAll();
  if (!r.ok) return { message: `${name} was added, but the email failed (${r.error}). Share the temporary password with them yourself; they'll be asked to change it on first sign-in.`, delivered: false };
  if (!r.delivered) return { message: `${name} was added. Email isn't set up yet, so share the temporary password with them yourself; they'll be asked to change it on first sign-in.`, delivered: false };
  return { message: `Account created. The temporary password was emailed to ${email}; they'll be asked to change it on first sign-in.`, delivered: true };
}

/** Changes someone's role in this organization. Nobody changes their own, so there is always an admin left. */
export async function setMemberRole(userId: string, role: Role): Promise<ActionResult> {
  const actor = await requireActor();
  if (actor.role !== "admin") return fail("Admins only.");
  if (actor.id === userId) return fail("You can't change your own role.");
  if (!isValidId(userId)) return fail("User not found.");
  await connectDB();
  const r = await Membership.updateOne({ orgId: oid(actor.orgId), userId: oid(userId) }, { $set: { role: role === "admin" ? "admin" : "member" } });
  if (r.matchedCount === 0) return fail("That person isn't in this organization.");
  revalidateAll();
  return { ok: true };
}

/** Takes someone out of this organization and its teams. Their account and their other organizations are untouched. */
export async function removeFromOrg(userId: string): Promise<ActionResult> {
  const actor = await requireActor();
  if (actor.role !== "admin") return fail("Admins only.");
  if (actor.id === userId) return fail("You can't remove yourself. Ask another admin.");
  if (!isValidId(userId)) return fail("User not found.");
  const removed = await removeMember(oid(actor.orgId), oid(userId));
  if (!removed) return fail("That person isn't in this organization.");
  revalidateAll();
  return { ok: true };
}

/** Site admins only: a deactivated account can't sign in anywhere. Their history stays. */
export async function setUserActive(userId: string, active: boolean): Promise<ActionResult> {
  const actor = await requireActor();
  if (!actor.siteAdmin) return fail("Only a site admin can deactivate accounts.");
  if (actor.id === userId) return fail("You can't deactivate yourself.");
  if (!isValidId(userId)) return fail("User not found.");
  await connectDB();
  await User.updateOne({ _id: userId }, { $set: { active } });
  revalidateAll();
  return { ok: true };
}

export type ResetResult = { ok: true; delivered: boolean; configured: boolean } | { ok: false; error: string };

/** Admin sets a temporary password for someone in their organization; they must change it on their next sign-in. */
export async function resetPassword(userId: string, password: string, notify = true): Promise<ResetResult> {
  const actor = await requireActor();
  if (actor.role !== "admin") return { ok: false, error: "Admins only." };
  if (password.length < 6) return { ok: false, error: "Password needs at least 6 characters." };
  if (!isValidId(userId)) return { ok: false, error: "User not found." };
  await connectDB();
  const self = actor.id === userId;
  if (!self && !(await Membership.exists({ orgId: oid(actor.orgId), userId: oid(userId) }))) return { ok: false, error: "That person isn't in this organization." };
  const user = await User.findById(userId).lean();
  if (!user) return { ok: false, error: "User not found." };
  await User.updateOne({ _id: userId }, { $set: { passwordHash: await bcrypt.hash(password, 10), mustChangePassword: !self } });
  revalidateAll();
  if (self || !notify) return { ok: true, delivered: false, configured: mailConfigured() };
  const r = await sendMail({ to: user.email, ...tempPasswordEmail({ name: user.name, email: user.email, tempPassword: password, loginUrl: `${await appUrl()}/login`, byName: actor.name, orgName: actor.orgName, reason: "reset" }) });
  if (!r.ok) return { ok: false, error: `Password was changed, but the email failed: ${r.error}` };
  return { ok: true, delivered: r.delivered, configured: mailConfigured() };
}

/* ---------------- teams ---------------- */

export async function createTeam(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireActor();
  if (actor.role !== "admin") return { error: "Admins only." };
  const name = String(formData.get("name") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const color = String(formData.get("color") ?? "").trim();
  const ownerRaw = String(formData.get("owner") ?? "");
  const owner = isValidId(ownerRaw) ? ownerRaw : null;
  const wanted = new Set(formData.getAll("members").map(String).filter(isValidId));
  if (owner) wanted.add(owner);
  if (name.length < 2) return { error: "Give the team a name." };

  await connectDB();
  const orgId = oid(actor.orgId);
  if (await Team.exists({ orgId, name: new RegExp(`^${escapeRegex(name)}$`, "i") })) return { error: "A team with that name already exists." };
  const people = await members(actor.orgId, [...wanted]);
  if (owner && !people.some((u) => u._id.toString() === owner)) return { error: "That owner isn't in this organization." };
  const count = await Team.countDocuments({ orgId });
  const team = await Team.create({
    orgId, name, description,
    color: isHexColor(color) ? color : AVATAR_COLORS[count % AVATAR_COLORS.length],
    owner: owner ? oid(owner) : null,
    members: people.map((u) => u._id),
  });
  revalidateAll();
  redirect(`/admin/teams/${team._id.toString()}`);
}

/** Edits name, description, colour and owner. The owner is always kept in the member list. */
export async function updateTeam(teamId: string, name: string, description: string, color: string, ownerId: string | null = null): Promise<ActionResult> {
  const actor = await requireActor();
  if (actor.role !== "admin") return fail("Admins only.");
  if (!isValidId(teamId)) return fail("Team not found.");
  const cleanName = name.trim();
  if (cleanName.length < 2) return fail("Give the team a name.");
  const owner = ownerId && isValidId(ownerId) ? ownerId : null;
  await connectDB();
  const orgId = oid(actor.orgId);
  if (!(await Team.exists({ _id: oid(teamId), orgId }))) return fail("Team not found.");
  if (await Team.exists({ _id: { $ne: teamId }, orgId, name: new RegExp(`^${escapeRegex(cleanName)}$`, "i") })) return fail("A team with that name already exists.");
  if (owner && (await members(actor.orgId, [owner])).length === 0) return fail("That owner isn't in this organization.");
  const update: Record<string, unknown> = { name: cleanName, description: description.trim(), owner: owner ? oid(owner) : null };
  if (isHexColor(color)) update.color = color;
  await Team.updateOne({ _id: teamId, orgId }, owner ? { $set: update, $addToSet: { members: oid(owner) } } : { $set: update });
  revalidateAll();
  return { ok: true };
}

export async function setTeamMembers(teamId: string, userIds: string[]): Promise<ActionResult> {
  const actor = await requireActor();
  if (actor.role !== "admin") return fail("Admins only.");
  if (!isValidId(teamId)) return fail("Team not found.");
  await connectDB();
  const team = await Team.findOne({ _id: oid(teamId), orgId: oid(actor.orgId) }).lean();
  if (!team) return fail("Team not found.");
  // People who were deactivated keep their place; everyone added must be an active member of the organization.
  const keep = team.members.filter((m) => userIds.includes(m.toString()));
  const added = userIds.filter((id) => !team.members.some((m) => m.toString() === id));
  const valid = await members(actor.orgId, added);
  const ids = [...keep, ...valid.map((u) => u._id)];
  if (team.owner && !ids.some((i) => i.equals(team.owner!))) ids.push(team.owner); // the owner always stays a member
  await Team.updateOne({ _id: team._id }, { $set: { members: ids } });
  revalidateAll();
  return { ok: true };
}

export async function deleteTeam(teamId: string): Promise<ActionResult> {
  const actor = await requireActor();
  if (actor.role !== "admin") return fail("Admins only.");
  if (!isValidId(teamId)) return fail("Team not found.");
  await connectDB();
  const r = await Team.deleteOne({ _id: oid(teamId), orgId: oid(actor.orgId) });
  if (r.deletedCount === 0) return fail("Team not found.");
  revalidateAll();
  return { ok: true };
}
