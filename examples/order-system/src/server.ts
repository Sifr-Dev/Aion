import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { WorkflowRuntime } from "@continuum/core";
import { SqliteJournal } from "@continuum/sqlite";
import { DemoServices, type OrderInput } from "./services.js";
import { createCheckoutWorkflow } from "./workflows.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const publicDir = resolve(__dirname, "../public");
const dataDir = resolve(process.env.CONTINUUM_DATA_DIR ?? join(process.cwd(), ".continuum"));
const port = Number(process.env.PORT ?? 4173);
const host = process.env.HOST ?? "127.0.0.1";

await mkdir(dataDir, { recursive: true });
const journal = new SqliteJournal(join(dataDir, "continuum.db"));
const services = new DemoServices();
const checkoutWorkflow = createCheckoutWorkflow(services);
const runtime = new WorkflowRuntime({ journal, context: services, concurrency: 4 });
runtime.registerWorkflow(checkoutWorkflow);
services.restoreFromEvents(await journal.allEvents());
const recovered = await runtime.recover();
if (recovered.length > 0) {
  console.log(`Recovered ${recovered.length} interrupted workflow run(s): ${recovered.join(", ")}`);
}

const server = createServer(async (request, response) => {
  try {
    await route(request, response);
  } catch (error) {
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

server.listen(port, host, () => {
  console.log(`Continuum order-system demo listening on http://${host}:${port}`);
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

async function shutdown(): Promise<void> {
  server.close();
  await journal.close();
  process.exit(0);
}

async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const method = request.method ?? "GET";

  if (method === "POST" && !trustedMutation(request)) {
    sendJson(response, 403, { error: "untrusted mutation request" });
    return;
  }

  if (method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, { ok: true, framework: "continuum", recoveredAtStartup: recovered });
    return;
  }

  if (method === "GET" && url.pathname === "/api/runs") {
    sendJson(response, 200, { runs: await runtime.listRuns() });
    return;
  }

  const runMatch = url.pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (method === "GET" && runMatch) {
    const runId = decodeURIComponent(runMatch[1] ?? "");
    const run = await runtime.getRun(runId);
    if (!run) {
      sendJson(response, 404, { error: "run not found" });
      return;
    }
    sendJson(response, 200, { run, events: await runtime.getEvents(runId) });
    return;
  }

  const cancelMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/cancel$/);
  if (method === "POST" && cancelMatch) {
    const runId = decodeURIComponent(cancelMatch[1] ?? "");
    const body = await readJson(request);
    await runtime.cancel(runId, typeof body.reason === "string" ? body.reason : "Cancelled from operations dashboard");
    sendJson(response, 202, { ok: true });
    return;
  }

  if (method === "POST" && url.pathname === "/api/orders") {
    const body = await readJson(request);
    const order = normalizeOrder(body);
    const runId = await runtime.startWorkflow(checkoutWorkflow, order, { runId: `checkout:${order.orderId}` });
    sendJson(response, 201, { runId, order });
    return;
  }

  if (method === "GET" && url.pathname === "/api/metrics") {
    const runs = await runtime.listRuns();
    const byStatus = Object.fromEntries(runs.map((run) => [run.status, 0]));
    for (const run of runs) byStatus[run.status] = (byStatus[run.status] ?? 0) + 1;
    sendJson(response, 200, {
      totalRuns: runs.length,
      byStatus,
      totalEvents: runs.reduce((total, run) => total + run.eventCount, 0),
      inventory: services.inventorySnapshot(),