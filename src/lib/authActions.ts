"use server";

import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { destroyAllSessions, getCurrentUser, getViewer, requireUser, selectOrg, startSession } from "./auth";
import { connectDB } from "./mongodb";
import { Membership, User } from "./models";
import { ORG_COLORS, createOrganization } from "./orgs";
import { consumeToken, INVITE_TTL_MS, issueToken, RESET_TTL_MS } from "./tokens";
import { appUrl, sendMail } from "./mail";
import { inviteEmail, resetLinkEmail } from "./emails";
import { isValidId } from "./queries";
import { AVATAR_COLORS } from "./palette";
import { allowedDomainsLabel, signupDisabled, signupEmailAllowed } from "./signupPolicy";
import type { ActionResult } from "./types";

export type AuthFormState = { error?: string; done?: boolean } | undefined;

const MIN_PASSWORD = 8;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function checkNewPassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password !== confirm) return "The two passwords don't match.";
  return null;
}

/* ---------------- first account ---------------- */

/**
 * The first account becomes the site admin and gets the first organization. After that anyone can sign up,
 * unless SIGNUP_DISABLED is set or SIGNUP_ALLOWED_DOMAINS doesn't include their email domain; a new account
 * belongs to no organization and sees nothing until an admin of one adds it.
 */
export async function signup(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  if (await getCurrentUser()) redirect("/dashboard");
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const orgName = String(formData.get("org") ?? "").trim();
  if (name.length < 2) return { error: "Enter your name." };
  if (!EMAIL_RE.test(email)) return { error: "Enter a valid email." };
  const bad = checkNewPassword(password, confirm);
  if (bad) return { error: bad };

  await connectDB();
  const count = await User.countDocuments();
  if (count === 0) {
    if (orgName.length < 2) return { error: "Name your organization." };
    const admin = await User.create({ name, email, role: "admin", title: "Admin", color: "#0b0b0b", passwordHash: await bcrypt.hash(password, 10) });
    const org = await createOrganization(orgName, ORG_COLORS[0], admin._id);
    await startSession(admin._id.toString());
    await selectOrg(org._id.toString());
    redirect("/dashboard");
  }
  if (signupDisabled()) return { error: "Sign-ups are turned off for this workspace. Ask an admin to invite you." };
  if (!signupEmailAllowed(email)) return { error: `Sign-ups are limited to ${allowedDomainsLabel()} email addresses.` };
  if (await User.exists({ email })) return { error: "There's already an account with that email. Sign in instead, or use “Forgot password”." };
  const user = await User.create({
    name, email, role: "member", title: "",
    color: AVATAR_COLORS[count % AVATAR_COLORS.length],
    passwordHash: await bcrypt.hash(password, 10),
  });
  await startSession(user._id.toString());
  redirect("/dashboard");
}

/* ---------------- forgot / reset ---------------- */

/** Always reports success so the form can't be used to discover which emails exist. */
export async function requestPasswordReset(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: "Enter your email." };
  await connectDB();
  const user = await User.findOne({ email, active: { $ne: false } }).lean();
  if (user) {
    const raw = await issueToken(user._id.toString(), "reset", RESET_TTL_MS);
    const link = `${await appUrl()}/reset-password/${raw}`;
    await sendMail({ to: user.email, ...resetLinkEmail({ name: user.name, link, minutes: 60 }) });
  }
  return { done: true };
}

export async function resetPasswordWithToken(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const bad = checkNewPassword(password, confirm);
  if (bad) return { error: bad };
  const t = await consumeToken(token, "reset");
  if (!t) return { error: "This link has expired or was already used. Request a new one." };
  await User.updateOne({ _id: t.userId }, { $set: { passwordHash: await bcrypt.hash(password, 10), mustChangePassword: false } });
  await destroyAllSessions(t.userId);
  await startSession(t.userId);
  redirect("/dashboard");
}

/* ---------------- invites ---------------- */

export async function acceptInvite(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const bad = checkNewPassword(password, confirm);
  if (bad) return { error: bad };
  const t = await consumeToken(token, "invite");
  if (!t) return { error: "This invite has expired or was already used. Ask your admin to send a new one." };
  const user = await User.findById(t.userId).lean();
  if (!user || user.active === false) return { error: "This account is no longer active." };
  await User.updateOne({ _id: t.userId }, { $set: { passwordHash: await bcrypt.hash(password, 10), mustChangePassword: false } });
  await startSession(t.userId);
  redirect("/dashboard");
}

export type InviteResult = { ok: true; link: string; delivered: boolean } | { ok: false; error: string };

/** Organization admin: new invite link for someone in it who hasn't set a password yet. */
export async function resendInvite(userId: string): Promise<InviteResult> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  const actor = viewer.user;
  if (!viewer.org || actor.role !== "admin") return { ok: false, error: "Admins only." };
  if (!isValidId(userId)) return { ok: false, error: "User not found." };
  await connectDB();
  if (!(await Membership.exists({ orgId: viewer.org.id, userId }))) return { ok: false, error: "That person isn't in this organization." };
  const user = await User.findById(userId).lean();
  if (!user || user.active === false) return { ok: false, error: "User not found." };
  if (user.passwordHash) return { ok: false, error: `${user.name} has already set a password. Use Reset password instead.` };
  const raw = await issueToken(userId, "invite", INVITE_TTL_MS);
  const link = `${await appUrl()}/invite/${raw}`;
  const r = await sendMail({ to: user.email, ...inviteEmail({ name: user.name, inviterName: actor.name, orgName: viewer.org.name, link, days: 7 }) });
  if (!r.ok) return { ok: false, error: `Email failed: ${r.error}` };
  return { ok: true, link, delivered: r.delivered };
}

/* ---------------- own account ---------------- */

export async function changePassword(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const user = await requireUser({ allowPasswordChange: true });
  const current = String(formData.get("current") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const bad = checkNewPassword(password, confirm);
  if (bad) return { error: bad };

  await connectDB();
  const doc = await User.findById(user.id).lean();
  if (!doc) return { error: "Account not found." };
  const forced = user.mustChangePassword;
  if (!forced && doc.passwordHash) {
    if (!current) return { error: "Enter your current password." };
    if (!(await bcrypt.compare(current, doc.passwordHash))) return { error: "Your current password is wrong." };
  }
  if (doc.passwordHash && (await bcrypt.compare(password, doc.passwordHash))) return { error: "Choose a password you haven't used here before." };

  await User.updateOne({ _id: user.id }, { $set: { passwordHash: await bcrypt.hash(password, 10), mustChangePassword: false } });
  revalidatePath("/", "layout");
  if (forced) redirect("/dashboard");
  return { done: true };
}

export async function setEmailNotifications(enabled: boolean): Promise<ActionResult> {
  const user = await requireUser({ allowPasswordChange: true });
  await connectDB();
  await User.updateOne({ _id: user.id }, { $set: { emailNotifications: !!enabled } });
  revalidatePath("/", "layout");
  return { ok: true };
}
