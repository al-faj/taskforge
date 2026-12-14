import { createRequire } from "node:module";

const executionId = Number(process.argv[2]);
if (!Number.isSafeInteger(executionId) || executionId < 1) {
  throw new Error("usage: node classify-execution.mjs <execution-id>");
}

const requireFromN8n = createRequire(
  "/usr/local/lib/node_modules/n8n/package.json",
);
const { Client } = requireFromN8n("pg");
const { parse } = requireFromN8n("flatted");

const client = new Client({
  host: process.env.DB_POSTGRESDB_HOST,
  port: Number(process.env.DB_POSTGRESDB_PORT),
  database: process.env.DB_POSTGRESDB_DATABASE,
  user: process.env.DB_POSTGRESDB_USER,
  password: process.env.DB_POSTGRESDB_PASSWORD,
});

await client.connect();
try {
  const result = await client.query(
    `SELECT data FROM execution_data WHERE "executionId" = $1`,
    [executionId],
  );
  if (result.rowCount !== 1) throw new Error("execution data not found");

  const data = parse(result.rows[0].data);
  const resultData = data?.resultData ?? {};
  const error = resultData.error ?? {};
  const runs = Object.entries(resultData.runData ?? {}).map(
    ([node, attempts]) => ({
      node,
      attempts: Array.isArray(attempts) ? attempts.length : 0,
      lastStatus:
        Array.isArray(attempts) && attempts.length > 0
          ? attempts.at(-1)?.executionStatus ??
            (attempts.at(-1)?.error ? "error" : "success")
          : "none",
    }),
  );

  console.log(
    JSON.stringify({
      lastNodeExecuted: resultData.lastNodeExecuted ?? null,
      errorNode: error.node?.name ?? null,
      errorType: error.name ?? error.constructor?.name ?? null,
      httpCode:
        typeof error.httpCode === "string" ||
        typeof error.httpCode === "number"
          ? error.httpCode
          : null,
      runs,
    }),
  );
} finally {
  await client.end();
}
