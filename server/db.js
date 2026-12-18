import pg from "pg";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const { Pool } = pg;
const here = path.dirname(fileURLToPath(import.meta.url));
export const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined });

export async function initializeDatabase() {
  const schema = fs.readFileSync(path.join(here, "../sql/schema.sql"), "utf8");
  await pool.query(schema);
}
