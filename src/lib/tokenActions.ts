"use server";

import { Types } from "mongoose";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getViewer } from "./auth";
import { createPersonalToken } from "./ai/access";
import { connectDB } from "./mongodb";
import { AccessToken } from "./models";
import { isValidId } from "./queries";
import type { ActionResult } from "./types";

export type NewTokenResult = { ok: true; token: string } | { ok: false; error: string };

/** A personal access token for the organization the person is working in. The raw value is returned once. */
export async function createAccessToken(name: string): Promise<NewTokenResult> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (!viewer.org) return { ok: false, error: "Join an organization first." };
  const clean = String(name ?? "").trim();
  if (clean.length < 2) return { ok: false, error: "Name it after where you'll use it, like “Claude Code on my laptop”." };
  if (clean.length > 60) return { ok: false, error: "Keep the name under 60 characters." };
  await connectDB();
  const live = await AccessToken.countDocuments({ userId: new Types.ObjectId(viewer.user.id), kind: "personal", revokedAt: null });
  if (live >= 20) return { ok: false, error: "You have 20 tokens already. Revoke one you don't use first." };
  const { raw } = await createPersonalToken(viewer.user.id, viewer.org.id, clean);
  revalidatePath("/connect");
  return { ok: true, token: raw };
}

/** Disconnects one of your own tokens or connected apps. It stops working at once. */
export async function revokeConnection(id: string): Promise<ActionResult> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (!isValidId(id)) return { ok: false, error: "Not found." };
  await connectDB();
  const r = await AccessToken.updateOne({ _id: new Types.ObjectId(id), userId: new Types.ObjectId(viewer.user.id), revokedAt: null }, { $set: { revokedAt: new Date() } });
  if (r.matchedCount === 0) return { ok: false, error: "That connection is already gone." };
  revalidatePath("/connect");
  return { ok: true };
}
