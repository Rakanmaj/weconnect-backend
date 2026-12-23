import pg from "pg";
import { setTimeout as delay } from "node:timers/promises";

const connectionErrors = new Set([
  "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH",
  "08000", "08001", "08003", "08006", "57P01", "57P02", "57P03", "53300",
]);
// pg-pool emits these errors without a code. Keep the two timeout paths visible in the logs.
const pgConnectionErrors = new Map([
  ["timeout exceeded when trying to connect", "PG_POOL_WAIT_TIMEOUT"],
  ["Connection terminated due to connection timeout", "PG_CONNECT_TIMEOUT"],
  ["Connection terminated unexpectedly", "PG_CONNECTION_LOST"],
  ["Connection terminated", "PG_CONNECTION_LOST"],
  ["Client has encountered a connection error and is not queryable", "PG_CONNECTION_LOST"],
]);

export function databaseConnectionFailure(error) {
  return pgConnectionErrors.get(error?.message) || (connectionErrors.has(error?.code) ? error.code : undefined);
}

export async function retryDatabaseConnection(operation) {
  try {
    return await operation();
  } catch (error) {
    if (!databaseConnectionFailure(error)) throw error;
  }
  // One retry with jitter so simultaneous requests do not reconnect in lockstep.
  await delay(100 + Math.random() * 150);
  return operation();
}

export function createPool(connectionString) {
  if (!connectionString) {
    // Do not silently connect to an unrelated local database using pg defaults.
    const unavailable = async () => {
      const error = new Error("DATABASE_URL is not configured.");
      error.code = "DATABASE_NOT_CONFIGURED";
      throw error;
    };
    return { query: unavailable, connect: unavailable, end: async () => {} };
  }
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000 });
  pool.on("error", error => console.error("PostgreSQL pool error:", databaseConnectionFailure(error) || error.code || "connection error"));
  return pool;
}

export async function transaction(pool, operation, { retryConnection = false } = {}) {
  // Retrying checkout is safe. Never repeat a transaction after a possibly committed write.
  const client = retryConnection ? await retryDatabaseConnection(() => pool.connect()) : await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}
