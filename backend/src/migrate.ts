import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

const migrationDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
const lockId = 1_097_101_001;
const baselineRequested = process.argv.includes("--baseline-existing");

async function createMigrationHistoryTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function baselineExistingSchema(client: pg.PoolClient): Promise<void> {
  const state = await client.query<{
    history_table: string | null;
    initial_tables: boolean;
    audit_function: boolean;
    audit_triggers: boolean;
    alerts_index: boolean;
    dose_events_unique: boolean;
    app_role: boolean;
    app_role_membership: boolean;
    audit_select_insert: boolean;
    audit_mutations_denied: boolean;
  }>(`
    SELECT
      to_regclass('public.schema_migrations') AS history_table,
      (SELECT count(*) = 9 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
          AND table_name = ANY(ARRAY['users','consents','caregiver_links','medicines','schedules',
                                    'dose_events','inbound_messages','alerts','audit_logs'])) AS initial_tables,
      to_regprocedure('public.forbid_audit_log_changes()') IS NOT NULL AS audit_function,
      (SELECT count(*) = 2 FROM pg_trigger
        WHERE tgrelid = 'public.audit_logs'::regclass AND NOT tgisinternal
          AND tgname = ANY(ARRAY['audit_logs_no_update','audit_logs_no_truncate'])) AS audit_triggers,
      to_regclass('public.alerts_one_open_per_medicine') IS NOT NULL AS alerts_index,
      to_regclass('public.dose_events_schedule_id_scheduled_time_key') IS NOT NULL AS dose_events_unique,
      EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medialert_app' AND NOT rolcanlogin) AS app_role,
      pg_has_role(current_user, 'medialert_app', 'member') AS app_role_membership,
      has_table_privilege('medialert_app', 'public.audit_logs', 'SELECT,INSERT') AS audit_select_insert,
      NOT has_table_privilege('medialert_app', 'public.audit_logs', 'UPDATE,DELETE,TRUNCATE') AS audit_mutations_denied
  `);
  const verified = state.rows[0];
  if (!verified || verified.history_table) {
    throw new Error("--baseline-existing requires a database with no schema_migrations table");
  }
  const checks = [
    verified.initial_tables,
    verified.audit_function,
    verified.audit_triggers,
    verified.alerts_index,
    verified.dose_events_unique,
    verified.app_role,
    verified.app_role_membership,
    verified.audit_select_insert,
    verified.audit_mutations_denied,
  ];
  if (checks.some((check) => !check)) {
    throw new Error(
      "Existing schema did not pass the Day 1 baseline checks; no baseline was recorded",
    );
  }

  await createMigrationHistoryTable(client);
  for (const file of ["001_init.sql", "002_app_role.sql"]) {
    const sql = await readFile(path.join(migrationDirectory, file), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    await client.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [
      file,
      checksum,
    ]);
  }
  console.log("Recorded verified existing schema as migrations 001 and 002");
}

async function migrate(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required to run migrations");

  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  let client: pg.PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("SELECT pg_advisory_lock($1)", [lockId]);
    const databaseState = await client.query<{
      history_table: string | null;
      users_table: string | null;
      audit_table: string | null;
    }>(
      "SELECT to_regclass('public.schema_migrations') AS history_table, " +
        "to_regclass('public.users') AS users_table, to_regclass('public.audit_logs') AS audit_table",
    );
    if (baselineRequested) {
      await baselineExistingSchema(client);
    }
    if (
      !baselineRequested &&
      !databaseState.rows[0]?.history_table &&
      (databaseState.rows[0]?.users_table || databaseState.rows[0]?.audit_table)
    ) {
      throw new Error(
        "This database already has MediAlert tables but no migration history. Refusing to replay migrations; verify its schema and migration history first.",
      );
    }
    await createMigrationHistoryTable(client);

    const files = (await readdir(migrationDirectory))
      .filter((file) => /^\d+_[a-z0-9_]+\.sql$/i.test(file))
      .sort((a, b) => a.localeCompare(b));
    if (files.length === 0) throw new Error(`No SQL migrations found in ${migrationDirectory}`);

    const applied = await client.query<{ version: string; checksum: string }>(
      "SELECT version, checksum FROM schema_migrations ORDER BY version",
    );
    if (
      applied.rows.length === 0 &&
      (databaseState.rows[0]?.users_table || databaseState.rows[0]?.audit_table)
    ) {
      throw new Error(
        "This database has MediAlert tables but an empty migration history. Refusing to replay migrations; verify its schema and migration history first.",
      );
    }
    const checksums = new Map(applied.rows.map((row) => [row.version, row.checksum]));

    for (const file of files) {
      const sql = await readFile(path.join(migrationDirectory, file), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const recordedChecksum = checksums.get(file);
      if (recordedChecksum) {
        if (recordedChecksum !== checksum) {
          throw new Error(`Applied migration ${file} was modified; add a new migration instead`);
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [
          file,
          checksum,
        ]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      console.log(`Applied ${file}`);
    }
  } finally {
    try {
      if (client) await client.query("SELECT pg_advisory_unlock($1)", [lockId]);
    } finally {
      client?.release();
      await pool.end();
    }
  }
}

void migrate().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown migration error";
  console.error(`Migration failed: ${message}`);
  process.exitCode = 1;
});
