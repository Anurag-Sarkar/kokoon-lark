import mongoose, { Schema, Types, type Model } from "mongoose";
import type { ActivityType, BulletinStatus, DeadlineRequestStatus, Priority, Role, Status } from "./types";

/* ---------- Raw document shapes (what .lean() returns) ---------- */

export interface UserDoc {
  _id: Types.ObjectId;
  name: string;
  email: string;
  /** empty string until an invited person sets a password */
  passwordHash: string;
  /** Site-level role: an admin may create organizations. Roles inside an organization live on Membership. */
  role: Role;
  title: string;
  color: string;
  active: boolean;
  mustChangePassword: boolean;
  emailNotifications: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthTokenDoc {
  _id: Types.ObjectId;
  tokenHash: string;
  userId: Types.ObjectId;
  purpose: "invite" | "reset";
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export interface SessionDoc {
  _id: Types.ObjectId;
  token: string;
  userId: Types.ObjectId;
  expiresAt: Date;
  createdAt: Date;
}

export interface PushSubscriptionDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** A company or group on this server. People, teams, tasks and posts all hang off one. */
export interface OrganizationDoc {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  color: string;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

/** One person's place in one organization. A person can be in several, with a different role in each. */
export interface MembershipDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  userId: Types.ObjectId;
  role: Role;
  addedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TeamDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  name: string;
  description: string;
  color: string;
  /** Reviews deadline changes asked for by members; always also a member */
  owner: Types.ObjectId | null;
  members: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

export interface SubtaskDoc {
  _id: Types.ObjectId;
  title: string;
  isDone: boolean;
  /** when this step should be done, as a plan for pacing the work; never a deadline and never scored */
  plannedFor: Date | null;
  completedAt: Date | null;
  completedBy: Types.ObjectId | null;
  createdAt: Date;
}

export interface DeadlineChangeDoc {
  _id: Types.ObjectId;
  oldDeadline: Date;
  newDeadline: Date;
  reason: string;
  changedBy: Types.ObjectId;
  approvedBy: Types.ObjectId | null;
  createdAt: Date;
}

export interface DeadlineRequestDoc {
  _id: Types.ObjectId;
  requestedBy: Types.ObjectId;
  oldDeadline: Date;
  newDeadline: Date;
  reason: string;
  status: DeadlineRequestStatus;
  reviewedBy: Types.ObjectId | null;
  reviewedAt: Date | null;
  note: string;
  createdAt: Date;
}

export interface FlagDoc {
  _id: Types.ObjectId;
  by: Types.ObjectId;
  reason: string;
  createdAt: Date;
  clearedBy: Types.ObjectId | null;
  clearedAt: Date | null;
  clearNote: string;
}

export type ReminderKind = "48h" | "today";

/** A deadline reminder that went out, keyed by the deadline it was for so a moved deadline gets fresh ones. */
export interface ReminderDoc {
  kind: ReminderKind;
  deadline: Date;
  sentAt: Date;
  to: Types.ObjectId[];
}

export interface CommentDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  body: string;
  createdAt: Date;
}

export interface ActivityDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  type: ActivityType;
  detail: string;
  createdAt: Date;
}

export interface TaskDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  title: string;
  description: string;
  priority: Priority;
  status: Status;
  deadline: Date;
  originalDeadline: Date;
  createdBy: Types.ObjectId;
  parentId: Types.ObjectId | null;
  /** Set when this task was picked up from the bulletin board */
  bulletinId: Types.ObjectId | null;
  assignees: Types.ObjectId[];
  tags: string[];
  completedAt: Date | null;
  completedBy: Types.ObjectId | null;
  subtasks: SubtaskDoc[];
  deadlineChanges: DeadlineChangeDoc[];
  deadlineRequests: DeadlineRequestDoc[];
  flags: FlagDoc[];
  reminders: ReminderDoc[];
  comments: CommentDoc[];
  activity: ActivityDoc[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A note on the bulletin board: work that needs doing but has no owner and no deadline yet.
 * Anyone can pick it up; that creates a real task for them with the deadline they choose, and the
 * post keeps pointing at that task.
 */
export interface BulletinPostDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  title: string;
  description: string;
  /** the poster's suggestion; the person picking it up chooses the task's priority */
  priority: Priority;
  tags: string[];
  /** when the poster would ideally like it done; a hint, never a deadline */
  wantedBy: Date | null;
  postedBy: Types.ObjectId;
  status: BulletinStatus;
  pickedBy: Types.ObjectId | null;
  pickedAt: Date | null;
  taskId: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Lets an AI assistant or a script act as one person inside one organization. Either a personal token
 * the person created and pasted somewhere, or an OAuth sign-in an app (Claude, ChatGPT…) went through.
 * Only hashes are stored; the raw token is shown once.
 */
export interface AccessTokenDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  orgId: Types.ObjectId;
  kind: "personal" | "oauth";
  /** what the person called it, or the app's registered name; shown as "via <name>" on activity */
  name: string;
  /** the OAuth client, for kind "oauth" */
  clientId: string | null;
  tokenHash: string;
  /** first characters of the raw token, so a person can tell their tokens apart */
  prefix: string;
  /** null for personal tokens: they last until revoked */
  expiresAt: Date | null;
  refreshHash: string | null;
  refreshExpiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** An app that registered itself for OAuth (RFC 7591 dynamic client registration). */
export interface OAuthClientDoc {
  _id: Types.ObjectId;
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: "none" | "client_secret_post" | "client_secret_basic";
  clientSecretHash: string | null;
  createdAt: Date;
}

/** A one-time authorization code, waiting to be swapped for tokens. */
export interface OAuthCodeDoc {
  _id: Types.ObjectId;
  codeHash: string;
  clientId: string;
  userId: Types.ObjectId;
  orgId: Types.ObjectId;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

/* ---------- Schemas ---------- */

const UserSchema = new Schema<UserDoc>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, default: "" },
    role: { type: String, enum: ["admin", "member"], default: "member" },
    title: { type: String, default: "" },
    color: { type: String, default: "#2a78d6" },
    active: { type: Boolean, default: true },
    mustChangePassword: { type: Boolean, default: false },
    emailNotifications: { type: Boolean, default: true },
  },
  { timestamps: true }
);

const AuthTokenSchema = new Schema<AuthTokenDoc>(
  {
    tokenHash: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    purpose: { type: String, enum: ["invite", "reset"], required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
AuthTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 24 * 3600 });

const SessionSchema = new Schema<SessionDoc>(
  {
    token: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const PushSubscriptionSchema = new Schema<PushSubscriptionDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    endpoint: { type: String, required: true, unique: true },
    keys: { p256dh: { type: String, required: true }, auth: { type: String, required: true } },
    userAgent: { type: String, default: "" },
    lastUsedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
PushSubscriptionSchema.index({ userId: 1 });

const OrganizationSchema = new Schema<OrganizationDoc>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    color: { type: String, default: "#0b0b0b" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

const MembershipSchema = new Schema<MembershipDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String, enum: ["admin", "member"], default: "member" },
    addedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);
MembershipSchema.index({ orgId: 1, userId: 1 }, { unique: true });
MembershipSchema.index({ userId: 1 });

const TeamSchema = new Schema<TeamDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    color: { type: String, default: "#2a78d6" },
    owner: { type: Schema.Types.ObjectId, ref: "User", default: null },
    members: [{ type: Schema.Types.ObjectId, ref: "User" }],
  },
  { timestamps: true }
);
TeamSchema.index({ orgId: 1, name: 1 });
TeamSchema.index({ members: 1 });
TeamSchema.index({ owner: 1 });

const SubtaskSchema = new Schema<SubtaskDoc>({
  title: { type: String, required: true, trim: true },
  isDone: { type: Boolean, default: false },
  plannedFor: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  completedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  createdAt: { type: Date, default: () => new Date() },
});

const DeadlineChangeSchema = new Schema<DeadlineChangeDoc>({
  oldDeadline: { type: Date, required: true },
  newDeadline: { type: Date, required: true },
  reason: { type: String, required: true, trim: true },
  changedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  approvedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  createdAt: { type: Date, default: () => new Date() },
});

const DeadlineRequestSchema = new Schema<DeadlineRequestDoc>({
  requestedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  oldDeadline: { type: Date, required: true },
  newDeadline: { type: Date, required: true },
  reason: { type: String, required: true, trim: true },
  status: { type: String, enum: ["pending", "approved", "rejected", "withdrawn"], default: "pending" },
  reviewedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  reviewedAt: { type: Date, default: null },
  note: { type: String, default: "" },
  createdAt: { type: Date, default: () => new Date() },
});

const FlagSchema = new Schema<FlagDoc>({
  by: { type: Schema.Types.ObjectId, ref: "User", required: true },
  reason: { type: String, required: true, trim: true },
  createdAt: { type: Date, default: () => new Date() },
  clearedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  clearedAt: { type: Date, default: null },
  clearNote: { type: String, default: "" },
});

const ReminderSchema = new Schema<ReminderDoc>(
  {
    kind: { type: String, enum: ["48h", "today"], required: true },
    deadline: { type: Date, required: true },
    sentAt: { type: Date, required: true },
    to: [{ type: Schema.Types.ObjectId, ref: "User" }],
  },
  { _id: false }
);

const CommentSchema = new Schema<CommentDoc>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  body: { type: String, required: true, trim: true },
  createdAt: { type: Date, default: () => new Date() },
});

const ActivitySchema = new Schema<ActivityDoc>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  type: { type: String, required: true },
  detail: { type: String, default: "" },
  createdAt: { type: Date, default: () => new Date() },
});

const TaskSchema = new Schema<TaskDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    priority: {
      type: String,
      enum: ["low", "medium", "high", "urgent"],
      default: "medium",
    },
    status: {
      type: String,
      enum: ["todo", "in_progress", "review", "done"],
      default: "todo",
    },
    deadline: { type: Date, required: true },
    originalDeadline: { type: Date, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    parentId: { type: Schema.Types.ObjectId, ref: "Task", default: null },
    bulletinId: { type: Schema.Types.ObjectId, ref: "BulletinPost", default: null },
    assignees: [{ type: Schema.Types.ObjectId, ref: "User" }],
    tags: [{ type: String }],
    completedAt: { type: Date, default: null },
    completedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    subtasks: [SubtaskSchema],
    deadlineChanges: [DeadlineChangeSchema],
    deadlineRequests: [DeadlineRequestSchema],
    flags: [FlagSchema],
    reminders: [ReminderSchema],
    comments: [CommentSchema],
    activity: [ActivitySchema],
  },
  { timestamps: true }
);
TaskSchema.index({ orgId: 1, deadline: 1 });
TaskSchema.index({ orgId: 1, "deadlineRequests.status": 1 });
TaskSchema.index({ assignees: 1, status: 1 });
TaskSchema.index({ deadline: 1 });
TaskSchema.index({ createdBy: 1 });
TaskSchema.index({ "deadlineRequests.status": 1 });
TaskSchema.index({ parentId: 1 });

const BulletinPostSchema = new Schema<BulletinPostDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    priority: { type: String, enum: ["low", "medium", "high", "urgent"], default: "medium" },
    tags: [{ type: String }],
    wantedBy: { type: Date, default: null },
    postedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    status: { type: String, enum: ["open", "picked"], default: "open" },
    pickedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    pickedAt: { type: Date, default: null },
    taskId: { type: Schema.Types.ObjectId, ref: "Task", default: null },
  },
  { timestamps: true }
);
BulletinPostSchema.index({ orgId: 1, status: 1, createdAt: -1 });
BulletinPostSchema.index({ taskId: 1 });

const AccessTokenSchema = new Schema<AccessTokenDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    kind: { type: String, enum: ["personal", "oauth"], required: true },
    name: { type: String, required: true, trim: true },
    clientId: { type: String, default: null },
    tokenHash: { type: String, required: true, unique: true },
    prefix: { type: String, required: true },
    expiresAt: { type: Date, default: null },
    refreshHash: { type: String, default: null },
    refreshExpiresAt: { type: Date, default: null },
    lastUsedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
AccessTokenSchema.index({ refreshHash: 1 }, { unique: true, partialFilterExpression: { refreshHash: { $type: "string" } } });
AccessTokenSchema.index({ userId: 1, revokedAt: 1 });

const OAuthClientSchema = new Schema<OAuthClientDoc>(
  {
    clientId: { type: String, required: true, unique: true },
    clientName: { type: String, required: true, trim: true },
    redirectUris: [{ type: String }],
    tokenEndpointAuthMethod: { type: String, enum: ["none", "client_secret_post", "client_secret_basic"], default: "none" },
    clientSecretHash: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const OAuthCodeSchema = new Schema<OAuthCodeDoc>(
  {
    codeHash: { type: String, required: true, unique: true },
    clientId: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    redirectUri: { type: String, required: true },
    codeChallenge: { type: String, required: true },
    scope: { type: String, default: "tasks" },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
OAuthCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 });

/* ---------- Models (HMR-safe) ---------- */

export const User: Model<UserDoc> =
  (mongoose.models.User as Model<UserDoc>) ?? mongoose.model<UserDoc>("User", UserSchema);

export const Session: Model<SessionDoc> =
  (mongoose.models.Session as Model<SessionDoc>) ??
  mongoose.model<SessionDoc>("Session", SessionSchema);

export const Task: Model<TaskDoc> =
  (mongoose.models.Task as Model<TaskDoc>) ?? mongoose.model<TaskDoc>("Task", TaskSchema);

export const Organization: Model<OrganizationDoc> =
  (mongoose.models.Organization as Model<OrganizationDoc>) ??
  mongoose.model<OrganizationDoc>("Organization", OrganizationSchema);

export const Membership: Model<MembershipDoc> =
  (mongoose.models.Membership as Model<MembershipDoc>) ??
  mongoose.model<MembershipDoc>("Membership", MembershipSchema);

export const Team: Model<TeamDoc> =
  (mongoose.models.Team as Model<TeamDoc>) ?? mongoose.model<TeamDoc>("Team", TeamSchema);

export const PushSubscription: Model<PushSubscriptionDoc> =
  (mongoose.models.PushSubscription as Model<PushSubscriptionDoc>) ??
  mongoose.model<PushSubscriptionDoc>("PushSubscription", PushSubscriptionSchema);

export const BulletinPost: Model<BulletinPostDoc> =
  (mongoose.models.BulletinPost as Model<BulletinPostDoc>) ??
  mongoose.model<BulletinPostDoc>("BulletinPost", BulletinPostSchema);

export const AuthToken: Model<AuthTokenDoc> =
  (mongoose.models.AuthToken as Model<AuthTokenDoc>) ?? mongoose.model<AuthTokenDoc>("AuthToken", AuthTokenSchema);

export const AccessToken: Model<AccessTokenDoc> =
  (mongoose.models.AccessToken as Model<AccessTokenDoc>) ?? mongoose.model<AccessTokenDoc>("AccessToken", AccessTokenSchema);

export const OAuthClient: Model<OAuthClientDoc> =
  (mongoose.models.OAuthClient as Model<OAuthClientDoc>) ?? mongoose.model<OAuthClientDoc>("OAuthClient", OAuthClientSchema);

export const OAuthCode: Model<OAuthCodeDoc> =
  (mongoose.models.OAuthCode as Model<OAuthCodeDoc>) ?? mongoose.model<OAuthCodeDoc>("OAuthCode", OAuthCodeSchema);
