import pg from "pg";

export type Db = pg.Pool | pg.PoolClient;

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({
    connectionString,
    max: 5,
    // Use the role whose grants are defined in the migrations for every runtime query.
    // Migration tooling uses its own owner connection so it can manage the schema.
    onConnect: async (client) => {
      await client.query("SET ROLE medialert_app");
    },
  });
}

/** Runs fn inside a transaction. Commits on success and rolls back if fn throws. */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
