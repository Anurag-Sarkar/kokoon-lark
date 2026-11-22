/*
 * Dumps every collection to JSON files under backups/<timestamp>/ (not committed). Run before a migration:
 *   npm run backup                  (uses MONGODB_URI from .env.local)
 * Restore one collection with mongoimport --jsonArray, or by hand.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import mongoose from "mongoose";

const URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/kokoon-task";

async function main() {
  await mongoose.connect(URI);
  const db = mongoose.connection.db;
  if (!db) throw new Error("No database handle.");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(process.cwd(), "backups", stamp);
  mkdirSync(dir, { recursive: true });
  for (const c of await db.collections()) {
    const docs = await c.find({}).toArray();
    writeFileSync(join(dir, `${c.collectionName}.json`), JSON.stringify(docs, null, 1));
    console.log(`${c.collectionName}: ${docs.length} documents`);
  }
  console.log(`Backup written to ${dir}`);
  await mongoose.disconnect();
}

main().catch((err) => { console.error(err); process.exit(1); });
