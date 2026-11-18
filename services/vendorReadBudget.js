// Request-local budgets; never alter global pool settings or schema.
export async function withVendorRead(pool, read, { acquireMs = 5000 } = {}) {
  let timer;
  let expired = false;
  const pending = pool.connect();
  const client = await Promise.race([
    pending.then(client => { if (expired) { client.release(); return; } return client; }),
    new Promise((_, reject) => { timer = setTimeout(() => {
      expired = true;
      reject(Object.assign(new Error("Vendor database busy"), { code: "VENDOR_DB_BUSY" }));
    }, acquireMs); })
  ]).finally(() => clearTimeout(timer));
  let releaseError;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '8s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '15s'");
    const result = await read(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) { releaseError = rollbackError; }
    throw error;
  } finally {
    client.release(releaseError);
  }
}
export function vendorReadFailure(error) {
  const code = error?.code;
  if (["57014", "55P03", "VENDOR_DB_BUSY"].includes(code)) return {
    status: 503, body: { code: "VENDOR_READ_BUSY", error: "Vendor spending is temporarily unavailable. Please retry shortly." }
  };
  if (["42P01", "42703"].includes(code)) return {
    status: 503, body: { code: "VENDOR_SCHEMA_UNAVAILABLE", error: "Vendor spending storage needs administrator review." }
  };
  return { status: 503, body: { code: "VENDOR_READ_UNAVAILABLE", error: "Vendor spending could not be loaded. Please retry shortly." } };
}
