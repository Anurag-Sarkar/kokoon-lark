import { Types } from "mongoose";
import { connectDB } from "./mongodb";
import { BulletinPost, Membership, Organization, Task, Team, User } from "./models";
import { toBulletinPostDTO, toOrganizationDTO, toOrgMembershipDTO, toTaskDTO, toTeamDTO, toUserDTO } from "./serialize";
import type { BulletinPostDTO, OrganizationDTO, OrgMembershipDTO, Role, TaskDTO, TeamDTO, UserDTO } from "./types";

/*
 * Every read here is scoped to one organization: nothing crosses from one to another. The few
 * exceptions (an account by id, the organizations a person belongs to) say so in their name.
 */

export const isValidId = (id: string): boolean => Types.ObjectId.isValid(id) && String(new Types.ObjectId(id)) === id;
const oid = (id: string) => new Types.ObjectId(id);

/* ---------------- organizations ---------------- */

/** The organizations this person belongs to, with their role in each, by name. */
export async function listOrgsForUser(userId: string): Promise<OrgMembershipDTO[]> {
  await connectDB();
  const memberships = await Membership.find({ userId: oid(userId) }).lean();
  if (memberships.length === 0) return [];
  const byOrg = new Map(memberships.map((m) => [m.orgId.toString(), m]));
  const orgs = await Organization.find({ _id: { $in: memberships.map((m) => m.orgId) } }).sort({ name: 1 }).lean();
  return orgs.map((o) => toOrgMembershipDTO(o, byOrg.get(o._id.toString())!));
}

/** Every organization on the server, by name. For site admins. */
export async function listAllOrgs(): Promise<(OrganizationDTO & { members: number })[]> {
  await connectDB();
  const [orgs, counts] = await Promise.all([
    Organization.find({}).sort({ name: 1 }).lean(),
    Membership.aggregate<{ _id: Types.ObjectId; n: number }>([{ $group: { _id: "$orgId", n: { $sum: 1 } } }]),
  ]);
  const n = new Map(counts.map((c) => [c._id.toString(), c.n]));
  return orgs.map((o) => ({ ...toOrganizationDTO(o), members: n.get(o._id.toString()) ?? 0 }));
}

export async function getOrg(id: string): Promise<OrganizationDTO | null> {
  if (!isValidId(id)) return null;
  await connectDB();
  const o = await Organization.findById(id).lean();
  return o ? toOrganizationDTO(o) : null;
}

export async function countMembers(orgId: string): Promise<number> {
  await connectDB();
  return Membership.countDocuments({ orgId: oid(orgId) });
}

/* ---------------- people ---------------- */

/** Members of the organization, by name, each carrying their role in it. */
export async function listUsers(orgId: string, opts: { includeInactive?: boolean } = {}): Promise<UserDTO[]> {
  await connectDB();
  const memberships = await Membership.find({ orgId: oid(orgId) }).select("userId role").lean();
  if (memberships.length === 0) return [];
  const roles = new Map<string, Role>(memberships.map((m) => [m.userId.toString(), m.role]));
  const filter: Record<string, unknown> = { _id: { $in: memberships.map((m) => m.userId) } };
  if (!opts.includeInactive) filter.active = { $ne: false };
  const users = await User.find(filter).sort({ name: 1 }).lean();
  return users.map((u) => toUserDTO(u, roles.get(u._id.toString())));
}

/** One member of the organization, or null if the person isn't in it. */
export async function getMember(orgId: string, userId: string): Promise<UserDTO | null> {
  if (!isValidId(userId)) return null;
  await connectDB();
  const m = await Membership.findOne({ orgId: oid(orgId), userId: oid(userId) }).lean();
  if (!m) return null;
  const u = await User.findById(userId).lean();
  return u ? toUserDTO(u, m.role) : null;
}

/** An account by id, with no organization context (invite and reset pages). */
export async function getUser(id: string): Promise<UserDTO | null> {
  if (!isValidId(id)) return null;
  await connectDB();
  const u = await User.findById(id).lean();
  return u ? toUserDTO(u) : null;
}

/* ---------------- teams ---------------- */

export async function listTeams(orgId: string): Promise<TeamDTO[]> {
  await connectDB();
  const teams = await Team.find({ orgId: oid(orgId) }).sort({ name: 1 }).lean();
  return teams.map(toTeamDTO);
}

export async function getTeam(orgId: string, id: string): Promise<TeamDTO | null> {
  if (!isValidId(id)) return null;
  await connectDB();
  const t = await Team.findOne({ _id: oid(id), orgId: oid(orgId) }).lean();
  return t ? toTeamDTO(t) : null;
}

/* ---------------- tasks ---------------- */

export async function listAllTasks(orgId: string): Promise<TaskDTO[]> {
  await connectDB();
  const tasks = await Task.find({ orgId: oid(orgId) }).sort({ deadline: 1 }).lean();
  return tasks.map(toTaskDTO);
}

/** Tasks with a deadline change waiting for review. */
export async function listTasksWithPendingRequests(orgId: string): Promise<TaskDTO[]> {
  await connectDB();
  const tasks = await Task.find({ orgId: oid(orgId), "deadlineRequests.status": "pending" }).sort({ deadline: 1 }).lean();
  return tasks.map(toTaskDTO);
}

/** Dependencies of a task: the tasks whose parentId points at it. */
export async function listChildTasks(orgId: string, parentId: string): Promise<TaskDTO[]> {
  if (!isValidId(parentId)) return [];
  await connectDB();
  const tasks = await Task.find({ orgId: oid(orgId), parentId: oid(parentId) }).sort({ deadline: 1 }).lean();
  return tasks.map(toTaskDTO);
}

export async function getTask(orgId: string, id: string): Promise<TaskDTO | null> {
  if (!isValidId(id)) return null;
  await connectDB();
  const t = await Task.findOne({ _id: oid(id), orgId: oid(orgId) }).lean();
  return t ? toTaskDTO(t) : null;
}

/** Which organization a task belongs to, so a link from another organization can switch there first. */
export async function taskOrgId(id: string): Promise<string | null> {
  if (!isValidId(id)) return null;
  await connectDB();
  const t = await Task.findById(id).select("orgId").lean();
  return t?.orgId ? t.orgId.toString() : null;
}

export async function listTasksByIds(orgId: string, ids: string[]): Promise<TaskDTO[]> {
  const valid = ids.filter(isValidId);
  if (valid.length === 0) return [];
  await connectDB();
  const tasks = await Task.find({ orgId: oid(orgId), _id: { $in: valid.map(oid) } }).lean();
  return tasks.map(toTaskDTO);
}

/* ---------------- bulletin board ---------------- */

/** Open posts newest first, then the most recently picked-up ones (capped, so the board stays a board and not an archive). */
export async function listBulletinPosts(orgId: string, pickedLimit = 20): Promise<{ open: BulletinPostDTO[]; picked: BulletinPostDTO[] }> {
  await connectDB();
  const [open, picked] = await Promise.all([
    BulletinPost.find({ orgId: oid(orgId), status: "open" }).sort({ createdAt: -1 }).lean(),
    BulletinPost.find({ orgId: oid(orgId), status: "picked" }).sort({ pickedAt: -1 }).limit(pickedLimit).lean(),
  ]);
  return { open: open.map(toBulletinPostDTO), picked: picked.map(toBulletinPostDTO) };
}

export async function countOpenBulletinPosts(orgId: string): Promise<number> {
  await connectDB();
  return BulletinPost.countDocuments({ orgId: oid(orgId), status: "open" });
}

export async function getBulletinPost(orgId: string, id: string): Promise<BulletinPostDTO | null> {
  if (!isValidId(id)) return null;
  await connectDB();
  const p = await BulletinPost.findOne({ _id: oid(id), orgId: oid(orgId) }).lean();
  return p ? toBulletinPostDTO(p) : null;
}

export function userMap(users: UserDTO[]): Map<string, UserDTO> {
  return new Map(users.map((u) => [u.id, u]));
}
