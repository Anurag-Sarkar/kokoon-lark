"use server";

import { Types } from "mongoose";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getViewer, selectOrg } from "./auth";
import { connectDB } from "./mongodb";
import { Membership, Organization } from "./models";
import { ORG_COLORS, addMember, createOrganization, uniqueSlug } from "./orgs";
import { isValidId } from "./queries";
import type { ActionResult } from "./types";

export type OrgFormState = { error?: string } | undefined;

const isHexColor = (s: string) => /^#[0-9a-f]{6}$/i.test(s);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function nameTaken(name: string, exceptId?: string): Promise<boolean> {
  await connectDB();
  const filter: Record<string, unknown> = { name: new RegExp(`^${escapeRegex(name)}$`, "i") };
  if (exceptId) filter._id = { $ne: new Types.ObjectId(exceptId) };
  return !!(await Organization.exists(filter));
}

/** Site admins create organizations and become their first admin; the new one becomes the current one. */
export async function createOrg(_prev: OrgFormState, formData: FormData): Promise<OrgFormState> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (!viewer.user.siteAdmin) return { error: "Only a site admin can create organizations." };
  const name = String(formData.get("name") ?? "").trim();
  const color = String(formData.get("color") ?? "").trim();
  if (name.length < 2) return { error: "Give the organization a name." };
  if (name.length > 80) return { error: "That name is too long (80 characters max)." };
  if (await nameTaken(name)) return { error: "An organization with that name already exists." };
  const org = await createOrganization(name, isHexColor(color) ? color : ORG_COLORS[0], new Types.ObjectId(viewer.user.id));
  await selectOrg(org._id.toString());
  revalidatePath("/", "layout");
  redirect("/dashboard");
}

/** An admin of the current organization renames it or changes its colour. */
export async function updateOrg(input: { name: string; color: string }): Promise<ActionResult> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (!viewer.org || viewer.user.role !== "admin") return { ok: false, error: "Admins only." };
  const name = String(input.name ?? "").trim();
  if (name.length < 2) return { ok: false, error: "Give the organization a name." };
  if (name.length > 80) return { ok: false, error: "That name is too long (80 characters max)." };
  if (await nameTaken(name, viewer.org.id)) return { ok: false, error: "An organization with that name already exists." };
  const update: Record<string, unknown> = { name };
  if (name !== viewer.org.name) update.slug = await uniqueSlug(name, new Types.ObjectId(viewer.org.id));
  if (isHexColor(input.color)) update.color = input.color;
  await Organization.updateOne({ _id: viewer.org.id }, { $set: update });
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Site admins can step into any organization on the server; it adds them as one of its admins. */
export async function enterOrg(orgId: string): Promise<ActionResult> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (!viewer.user.siteAdmin) return { ok: false, error: "Only a site admin can do this." };
  if (!isValidId(orgId)) return { ok: false, error: "Organization not found." };
  await connectDB();
  const org = await Organization.findById(orgId).lean();
  if (!org) return { ok: false, error: "Organization not found." };
  const already = await Membership.exists({ orgId: org._id, userId: viewer.user.id });
  if (!already) await addMember(org._id, new Types.ObjectId(viewer.user.id), "admin", new Types.ObjectId(viewer.user.id));
  await selectOrg(org._id.toString());
  revalidatePath("/", "layout");
  return { ok: true };
}
