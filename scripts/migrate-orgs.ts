/*
 * One-time migration for a database from before organizations existed. Puts every person, team, task and
 * bulletin post into one organization (ORG_NAME, default "Kokoon"); people who were admins become its
 * admins. Safe to run again: it only touches documents that have no organization yet.
 *
 *   npm run migrate:orgs            (uses MONGODB_URI from .env.local)
 *   ORG_NAME="Acme" npm run migrate:orgs
 */
import mongoose from "mongoose";
import { BulletinPost, Membership, Organization, Task, Team, User } from "../src/lib/models";
import { slugify } from "../src/lib/orgs";

const URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/kokoon-task";
const NAME = (process.env.ORG_NAME ?? "Kokoon").trim();

async function main() {
  await mongoose.connect(URI);
  console.log(`Connected to ${URI.replace(/\/\/[^@]*@/, "//…@")}`);

  const noOrg = { $or: [{ orgId: { $exists: false } }, { orgId: null }] };
  const [teams, tasks, posts, users, memberships] = await Promise.all([
    Team.countDocuments(noOrg), Task.countDocuments(noOrg), BulletinPost.countDocuments(noOrg), User.countDocuments({}), Membership.countDocuments({}),
  ]);
  console.log(`Before: ${users} people (${memberships} memberships), ${teams} teams, ${tasks} tasks and ${posts} posts without an organization.`);
  if (teams + tasks + posts === 0 && (users === 0 || memberships > 0)) {
    console.log("Nothing to migrate.");
    await mongoose.disconnect();
    return;
  }

  let org = await Organization.findOne({}).sort({ createdAt: 1 }).lean();
  if (!org) {
    const creator = (await User.findOne({ role: "admin" }).sort({ createdAt: 1 }).lean()) ?? (await User.findOne({}).sort({ createdAt: 1 }).lean());
    if (!creator) throw new Error("No users in the database, so there is nobody to own the organization.");
    org = (await Organization.create({ name: NAME, slug: slugify(NAME), color: "#0b0b0b", createdBy: creator._id })).toObject();
    console.log(`Created organization "${NAME}" (${org._id}).`);
  } else {
    console.log(`Using existing organization "${org.name}" (${org._id}).`);
  }
  const orgId = org._id;

  // Everyone without a membership joins, keeping their old role.
  const people = await User.find({}).select("_id role").lean();
  let joined = 0;
  for (const u of people) {
    const r = await Membership.updateOne({ orgId, userId: u._id }, { $setOnInsert: { role: u.role === "admin" ? "admin" : "member", addedBy: null } }, { upsert: true });
    if (r.upsertedCount) joined++;
  }
  const [t1, t2, t3] = await Promise.all([
    Team.updateMany(noOrg, { $set: { orgId } }),
    Task.updateMany(noOrg, { $set: { orgId } }),
    BulletinPost.updateMany(noOrg, { $set: { orgId } }),
  ]);
  console.log(`After: ${joined} people joined, ${t1.modifiedCount} teams, ${t2.modifiedCount} tasks and ${t3.modifiedCount} posts moved into "${org.name}".`);
  await mongoose.disconnect();
}

main().catch((err) => { console.error(err); process.exit(1); });
