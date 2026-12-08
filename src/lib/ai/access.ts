/*
 * Access for AI assistants and scripts: personal tokens, OAuth (authorization code + PKCE, dynamic client
 * registration, refresh rotation), and turning a bearer token into the person it acts for.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Types } from "mongoose";
import { connectDB } from "../mongodb";
import { AccessToken, Membership, OAuthClient, OAuthCode, Organization, User, type AccessTokenDoc, type OAuthClientDoc } from "../models";
import { toUserDTO } from "../serialize";
import type { Actor } from "../taskService";

export const ACCESS_TTL_S = 3600;
export const REFRESH_TTL_S = 90 * 24 * 3600;
const CODE_TTL_MS = 10 * 60 * 1000;
export const SCOPE = "tasks";

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const b64url = (buf: Buffer): string => buf.toString("base64url");
const secret = (prefix: string): string => `${prefix}${b64url(randomBytes(32))}`;

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/* ---------------- who a token acts for ---------------- */

export type Authed = { actor: Actor; token: AccessTokenDoc };
export type AuthFailure = { error: "missing" | "invalid"; message: string };

/** Reads `Authorization: Bearer …` and returns the person and organization it acts for, checked against today's membership. */
export async function authenticate(req: Request): Promise<Authed | AuthFailure> {
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) return { error: "missing", message: "Send an access token: Authorization: Bearer <token>." };
  const raw = m[1]!.trim();
  await connectDB();
  const token = await AccessToken.findOne({ tokenHash: sha256(raw) }).lean();
  const now = new Date();
  if (!token || token.revokedAt) return { error: "invalid", message: "This token isn't valid. It may have been revoked." };
  if (token.expiresAt && token.expiresAt.getTime() <= now.getTime()) return { error: "invalid", message: "This token has expired." };
  const [user, membership, org] = await Promise.all([
    User.findById(token.userId).lean(),
    Membership.findOne({ orgId: token.orgId, userId: token.userId }).lean(),
    Organization.findById(token.orgId).lean(),
  ]);
  if (!user || user.active === false) return { error: "invalid", message: "The account behind this token is deactivated." };
  if (!membership || !org) return { error: "invalid", message: "The account behind this token is no longer in that organization." };
  // Record use at most once a minute, so a busy assistant doesn't write on every call.
  await AccessToken.updateOne(
    { _id: token._id, $or: [{ lastUsedAt: null }, { lastUsedAt: { $lt: new Date(now.getTime() - 60_000) } }] },
    { $set: { lastUsedAt: now } }
  );
  const actor: Actor = { ...toUserDTO(user, membership.role), orgId: org._id.toString(), orgName: org.name, via: token.name };
  return { actor, token };
}

/* ---------------- personal tokens ---------------- */

export async function createPersonalToken(userId: string, orgId: string, name: string): Promise<{ id: string; raw: string }> {
  await connectDB();
  const raw = secret("kt_pat_");
  const doc = await AccessToken.create({
    userId: new Types.ObjectId(userId), orgId: new Types.ObjectId(orgId), kind: "personal",
    name: name.trim().slice(0, 60) || "Personal token", tokenHash: sha256(raw), prefix: raw.slice(0, 12),
  });
  return { id: doc._id.toString(), raw };
}

/* ---------------- OAuth clients ---------------- */

/** https anywhere; http only on this machine; app schemes (cursor://, vscode://…) but never script or data URLs. */
export function redirectUriAllowed(uri: string): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && !["javascript:", "data:", "file:", "vbscript:", "blob:"].includes(u.protocol);
}

export type RegisterInput = { client_name?: unknown; redirect_uris?: unknown; token_endpoint_auth_method?: unknown; grant_types?: unknown; response_types?: unknown };

export async function registerClient(input: RegisterInput): Promise<Record<string, unknown> | { error: string; error_description: string }> {
  const uris = Array.isArray(input.redirect_uris) ? input.redirect_uris.map(String) : [];
  if (uris.length === 0 || uris.length > 10) return { error: "invalid_redirect_uri", error_description: "Give between 1 and 10 redirect_uris." };
  const bad = uris.find((u) => !redirectUriAllowed(u));
  if (bad) return { error: "invalid_redirect_uri", error_description: `Not an allowed redirect URI: ${bad}` };
  const method = String(input.token_endpoint_auth_method ?? "client_secret_basic");
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) return { error: "invalid_client_metadata", error_description: `Unsupported token_endpoint_auth_method: ${method}` };
  const name = String(input.client_name ?? "").trim().slice(0, 60) || "AI assistant";
  const clientId = `ktc_${b64url(randomBytes(16))}`;
  const clientSecret = method === "none" ? null : secret("kts_");
  await connectDB();
  const doc = await OAuthClient.create({
    clientId, clientName: name, redirectUris: uris,
    tokenEndpointAuthMethod: method as OAuthClientDoc["tokenEndpointAuthMethod"],
    clientSecretHash: clientSecret ? sha256(clientSecret) : null,
  });
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(doc.createdAt.getTime() / 1000),
    client_name: name,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
    scope: SCOPE,
    ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
  };
}

export async function findClient(clientId: string): Promise<OAuthClientDoc | null> {
  if (!clientId || clientId.length > 100) return null;
  await connectDB();
  return OAuthClient.findOne({ clientId }).lean();
}

/** The redirect URI to use: the one asked for if registered, or the only registered one when none is given. */
export function pickRedirectUri(client: OAuthClientDoc, asked: string | null): string | null {
  if (asked) return client.redirectUris.includes(asked) ? asked : null;
  return client.redirectUris.length === 1 ? client.redirectUris[0]! : null;
}

/** Client authentication at the token endpoint, for clients that registered with a secret. */
export function clientAuthenticated(client: OAuthClientDoc, presentedSecret: string | null): boolean {
  if (client.tokenEndpointAuthMethod === "none" || !client.clientSecretHash) return true;
  return !!presentedSecret && safeEqual(sha256(presentedSecret), client.clientSecretHash);
}

/* ---------------- authorization codes and tokens ---------------- */

export async function issueCode(p: { clientId: string; userId: string; orgId: string; redirectUri: string; codeChallenge: string }): Promise<string> {
  await connectDB();
  const raw = secret("ktk_");
  await OAuthCode.create({
    codeHash: sha256(raw), clientId: p.clientId, userId: new Types.ObjectId(p.userId), orgId: new Types.ObjectId(p.orgId),
    redirectUri: p.redirectUri, codeChallenge: p.codeChallenge, scope: SCOPE, expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return raw;
}

export type TokenResponse = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string };
export type OAuthError = { error: string; error_description: string };

function tokenPair() {
  const access = secret("kt_oat_");
  const refresh = secret("kt_ort_");
  const now = Date.now();
  return {
    access, refresh,
    set: { tokenHash: sha256(access), prefix: access.slice(0, 12), expiresAt: new Date(now + ACCESS_TTL_S * 1000), refreshHash: sha256(refresh), refreshExpiresAt: new Date(now + REFRESH_TTL_S * 1000) },
  };
}

/** authorization_code grant: one use, unexpired, same client and redirect URI, and the PKCE verifier must match. */
export async function exchangeCode(client: OAuthClientDoc, code: string, redirectUri: string | null, verifier: string): Promise<TokenResponse | OAuthError> {
  if (!code || !verifier) return { error: "invalid_request", error_description: "code and code_verifier are required." };
  await connectDB();
  const doc = await OAuthCode.findOneAndUpdate(
    { codeHash: sha256(code), usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } },
    { new: false }
  ).lean();
  if (!doc) return { error: "invalid_grant", error_description: "The code is invalid, expired or already used." };
  if (doc.clientId !== client.clientId) return { error: "invalid_grant", error_description: "The code was issued to another client." };
  if (redirectUri && redirectUri !== doc.redirectUri) return { error: "invalid_grant", error_description: "redirect_uri doesn't match the one used to authorize." };
  if (!safeEqual(b64url(createHash("sha256").update(verifier).digest()), doc.codeChallenge)) return { error: "invalid_grant", error_description: "code_verifier doesn't match the code_challenge." };
  if (!(await Membership.exists({ orgId: doc.orgId, userId: doc.userId }))) return { error: "invalid_grant", error_description: "The person is no longer in that organization." };
  const pair = tokenPair();
  await AccessToken.create({ userId: doc.userId, orgId: doc.orgId, kind: "oauth", name: client.clientName, clientId: client.clientId, ...pair.set });
  return { access_token: pair.access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: pair.refresh, scope: SCOPE };
}

/** refresh_token grant: rotates both tokens on the same connection, so it stays one row the person can revoke. */
export async function refreshTokens(client: OAuthClientDoc, refresh: string): Promise<TokenResponse | OAuthError> {
  if (!refresh) return { error: "invalid_request", error_description: "refresh_token is required." };
  await connectDB();
  const doc = await AccessToken.findOne({ refreshHash: sha256(refresh), kind: "oauth" }).lean();
  if (!doc || doc.revokedAt || !doc.refreshExpiresAt || doc.refreshExpiresAt.getTime() <= Date.now()) return { error: "invalid_grant", error_description: "The refresh token is invalid, expired or revoked." };
  if (doc.clientId !== client.clientId) return { error: "invalid_grant", error_description: "The refresh token was issued to another client." };
  if (!(await Membership.exists({ orgId: doc.orgId, userId: doc.userId }))) return { error: "invalid_grant", error_description: "The person is no longer in that organization." };
  const pair = tokenPair();
  const r = await AccessToken.updateOne({ _id: doc._id, refreshHash: doc.refreshHash, revokedAt: null }, { $set: pair.set });
  if (r.modifiedCount !== 1) return { error: "invalid_grant", error_description: "The refresh token was already used." };
  return { access_token: pair.access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: pair.refresh, scope: SCOPE };
}

/** RFC 7009: revokes the connection an access or refresh token belongs to. Unknown tokens are not an error. */
export async function revokeByToken(raw: string): Promise<void> {
  if (!raw) return;
  await connectDB();
  const h = sha256(raw);
  await AccessToken.updateOne({ $or: [{ tokenHash: h }, { refreshHash: h }], revokedAt: null }, { $set: { revokedAt: new Date() } });
}

/** Anti-forgery value for the consent form, derived from the session so another site can't produce it. */
export function consentGuard(sessionToken: string): string {
  return sha256(`oauth-consent:${sessionToken}`);
}
