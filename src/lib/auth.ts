import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { randomBytes } from "node:crypto";
import { connectDB } from "./mongodb";
import { Session, User } from "./models";
import { listOrgsForUser } from "./queries";
import { toUserDTO } from "./serialize";
import type { OrgMembershipDTO, UserDTO } from "./types";

export const SESSION_COOKIE = "kt_session";
/** Which of the person's organizations they are working in. Falls back to their first one. */
export const ORG_COOKIE = "kt_org";
const SESSION_DAYS = 30;

export function orgCookieOptions() {
  return { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", maxAge: 365 * 24 * 3600, path: "/" };
}

/**
 * Who is signed in and which organization they are looking at. `user.role` is their role in that
 * organization (or "member" when they are in none); `orgs` is every organization they belong to.
 */
export interface Viewer {
  user: UserDTO;
  org: OrgMembershipDTO | null;
  orgs: OrgMembershipDTO[];
}

export const getViewer = cache(async (): Promise<Viewer | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    await connectDB();
    const session = await Session.findOne({ token }).lean();
    if (!session || session.expiresAt.getTime() < Date.now()) return null;
    const user = await User.findById(session.userId).lean();
    if (!user || user.active === false) return null;
    const orgs = await listOrgsForUser(user._id.toString());
    const wanted = jar.get(ORG_COOKIE)?.value;
    const org = orgs.find((o) => o.id === wanted) ?? orgs[0] ?? null;
    return { user: toUserDTO(user, org?.role ?? "member"), org, orgs };
  } catch {
    return null;
  }
});

export async function getCurrentUser(): Promise<UserDTO | null> {
  return (await getViewer())?.user ?? null;
}

/** Signed-in user, or a redirect to /login. Someone on a temporary password is sent to /account until they change it. */
export async function requireUser(opts: { allowPasswordChange?: boolean } = {}): Promise<UserDTO> {
  return (await requireViewer(opts)).user;
}

export async function requireViewer(opts: { allowPasswordChange?: boolean } = {}): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (viewer.user.mustChangePassword && !opts.allowPasswordChange) redirect("/account?change=required");
  return viewer;
}

/** Signed in and inside an organization. Someone in none is sent to /orgs, which explains what to do. */
export async function requireOrg(): Promise<{ user: UserDTO; org: OrgMembershipDTO; orgs: OrgMembershipDTO[] }> {
  const viewer = await requireViewer();
  if (!viewer.org) redirect("/orgs");
  return { user: viewer.user, org: viewer.org, orgs: viewer.orgs };
}

/** An admin of the current organization. */
export async function requireAdmin(): Promise<{ user: UserDTO; org: OrgMembershipDTO }> {
  const { user, org } = await requireOrg();
  if (user.role !== "admin") redirect("/dashboard");
  return { user, org };
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  await connectDB();
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
  await Session.create({ token, userId, expiresAt });
  return { token, expiresAt };
}

/** Creates a session and sets the cookie. Call from a server action, then redirect. */
export async function startSession(userId: string): Promise<void> {
  const { token, expiresAt } = await createSession(userId);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    expires: expiresAt,
    path: "/",
  });
}

/** Makes an organization the current one. Only from a server action or route handler. */
export async function selectOrg(orgId: string): Promise<void> {
  const jar = await cookies();
  jar.set(ORG_COOKIE, orgId, orgCookieOptions());
}

export async function destroySession(token: string): Promise<void> {
  await connectDB();
  await Session.deleteOne({ token });
}

/** Signs a person out everywhere, e.g. after a password reset. */
export async function destroyAllSessions(userId: string): Promise<void> {
  await connectDB();
  await Session.deleteMany({ userId });
}
