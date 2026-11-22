/* Organization helpers shared by sign-up, the admin actions, the seed and the migration. Server only. */

import { Types } from "mongoose";
import { connectDB } from "./mongodb";
import { Membership, Organization, Team, type OrganizationDoc } from "./models";
import type { Role } from "./types";

export const ORG_COLORS = ["#0b0b0b", "#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#6250d6", "#e34948"];

export function slugify(name: string): string {
  const s = name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.slice(0, 40) || "org";
}

/** A slug nobody else has: the plain one, else the plain one with -2, -3, … */
export async function uniqueSlug(name: string, exceptId?: Types.ObjectId): Promise<string> {
  await connectDB();
  const base = slugify(name);
  for (let i = 1; i < 1000; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const taken = await Organization.exists(exceptId ? { slug, _id: { $ne: exceptId } } : { slug });
    if (!taken) return slug;
  }
  return `${base}-${Date.now()}`;
}

/** Creates an organization with one person as its first admin. */
export async function createOrganization(name: string, color: string, creatorId: Types.ObjectId): Promise<OrganizationDoc> {
  await connectDB();
  const org = await Organization.create({ name: name.trim(), slug: await uniqueSlug(name), color, createdBy: creatorId });
  await Membership.create({ orgId: org._id, userId: creatorId, role: "admin", addedBy: creatorId });
  return org.toObject() as OrganizationDoc;
}

/** Adds a person to an organization, or updates their role if they are already in it. */
export async function addMember(orgId: Types.ObjectId, userId: Types.ObjectId, role: Role, addedBy: Types.ObjectId | null): Promise<void> {
  await connectDB();
  await Membership.updateOne({ orgId, userId }, { $set: { role }, $setOnInsert: { addedBy } }, { upsert: true });
}

/** Takes a person out of an organization and out of every team in it (an owner's team is left without an owner). */
export async function removeMember(orgId: Types.ObjectId, userId: Types.ObjectId): Promise<boolean> {
  await connectDB();
  const r = await Membership.deleteOne({ orgId, userId });
  await Team.updateMany({ orgId, members: userId }, { $pull: { members: userId } });
  await Team.updateMany({ orgId, owner: userId }, { $set: { owner: null } });
  return r.deletedCount > 0;
}
