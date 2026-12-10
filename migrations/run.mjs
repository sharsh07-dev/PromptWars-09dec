import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveConnectionString(explicitUrl) {
  const raw = explicitUrl || process.env.DATABASE_URL || process.env.POSTGRES_URL || "";
  if (!raw) {
    throw new Error("DATABASE_URL or POSTGRES_URL must be set to run PostgreSQL migrations.");
  }
  return raw.replace("postgresql+asyncpg://", "postgresql://").replace("postgresql+psycopg://", "postgresql://");
}

export async function runMigrations({ databaseUrl, pool, force = false } = {}) {
  const ownPool = !pool;
  const activePool = pool || new pg.Pool({ connectionString: resolveConnectionString(databaseUrl) });
  try {
    const entries = await fs.readdir(__dirname);
    const sqlFiles = entries.filter((f) => f.endsWith(".sql")).sort();
    const applied = [];

    for (const file of sqlFiles) {
      const fullPath = path.join(__dirname, file);
      const sql = await fs.readFile(fullPath, "utf8");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");

      if (!force) {
        try {
          const cur = await activePool.query(`SELECT checksum FROM schema_migrations WHERE version = $1`, [file]);
          if (cur.rows?.[0]?.checksum === checksum) {
            applied.push({ version: file, checksum, skipped: true });
            continue;
          }
        } catch {
          // schema_migrations not created yet; apply full migration under advisory lock
        }
      }

      const client = await activePool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(72819402)");
        await client.query(sql);
        await client.query(
          `INSERT INTO schema_migrations (version, checksum)
           VALUES ($1, $2)
           ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = NOW()`,
          [file, checksum]
        );
        await client.query("COMMIT");
        applied.push({ version: file, checksum });
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
    return applied;
  } finally {
    if (ownPool) {
      await activePool.end();
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runMigrations()
    .then((applied) => {
      console.log(`Applied ${applied.length} PostgreSQL migration(s): ${applied.map((a) => a.version).join(", ")}`);
    })
    .catch((err) => {
      console.error("PostgreSQL migration failed:", err.message);
      process.exit(1);
    });
}
