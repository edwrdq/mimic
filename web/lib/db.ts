import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { migrations } from "./migrations";

export type DB = Database.Database;

/** Open (creating if needed) and migrate a database. */
export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  return db;
}

export function migrate(db: DB): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  for (let v = current; v < migrations.length; v++) {
    db.transaction(() => {
      db.exec(migrations[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

const g = globalThis as unknown as { __mimicDb?: DB };

/** The app's database: MIMIC_DB, or data/mimic.db next to the app. One connection per process. */
export function getDb(): DB {
  if (!g.__mimicDb) {
    g.__mimicDb = openDb(process.env.MIMIC_DB || path.join(process.cwd(), "data", "mimic.db"));
  }
  return g.__mimicDb;
}

/** Tests: start over with a fresh database. */
export function resetDbForTests(): DB {
  g.__mimicDb?.close();
  g.__mimicDb = openDb(":memory:");
  return g.__mimicDb;
}

export const now = () => Date.now();
