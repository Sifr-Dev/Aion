import Database from "better-sqlite3";
import { WorkflowRuntime, defineStep, defineWorkflow } from "@aion/core";
import type { AionEvent, RunState } from "@aion/core";
import { SqliteJournal } from "../src/index.js";

// Helper process for process-crash.test.ts and scripts/crash-demo.ts.
//
//   run     starts the workflow, applies the external effect, then hangs before
//           the outcome can be journaled so the parent can SIGKILL the process
//           inside the crash window.
//   adopt   opens the same database, recovers orphaned runs, finishes the run,
//           and prints the replay transcript as JSON.
//   inspect prints the journal and projected state without executing anything.

const databaseFile = process.env.AION_CRASH_DB;
const mode = process.env.AION_CRASH_MODE;
const runId = process.env.AION_CRASH_RUN_ID ?? "crash-demo-run";
const workerId = process.env.AION_CRASH_WORKER_ID ?? `${mode}-${process.pid}`;

if (!databaseFile || !mode) {
  throw new Error("AION_CRASH_DB and AION_CRASH_MODE are required");
}

const database = new Database(databaseFile);
database.pragma("busy_timeout = 5000");

function prepareEffectTables(): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS demo_effects (
      key TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS demo_attempts (
      key TEXT NOT NULL,
      step TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS demo_executions (
      step TEXT NOT NULL,
      at INTEGER NOT NULL
    );
  `);
}

function recordExecution(step: string): void {
  database.prepare(`INSERT INTO demo_executions (step, at) VALUES (?, ?)`).run(step, Date.now());
}

function applyEffect(key: string, step: string): boolean {
  database.prepare(`INSERT INTO demo_attempts (key, step, at) VALUES (?, ?, ?)`).run(key, step, Date.now());
  const result = database
    .prepare(`INSERT INTO demo_effects (key, applied_at) VALUES (?, ?) ON CONFLICT DO NOTHING`)
    .run(key, Date.now());
  return result.changes > 0;
}

const reserve = defineStep<{}, string>({
  name: "reserve-inventory",
  sideEffect: true,
  idempotencyKey: "reserve-inventory",
  execute: () => {
    recordExecution("reserve-inventory");
    return "reserved";
  },
});

const charge = defineStep<{}, string>({
  name: "charge-card",
  needs: ["reserve-inventory"],
  sideEffect: true,
  retry: { attempts: 3, delayMs: 20, strategy: "fixed", jitter: false },
  execute: async ({ idempotencyKey }) => {
    recordExecution("charge-card");
    const appliedNow = applyEffect(idempotencyKey ?? "missing-key", "charge-card");
    if (appliedNow && mode === "run") {
      // The external effect exists; the outcome is deliberately not journaled.
      // The parent kills this process while it hangs in this window.
      await new Promise(() => {});
    }
    return "charged";
  },
});

const ship = defineStep<{}, string>({
  name: "ship-order",
  needs: ["charge-card"],
  sideEffect: true,
  execute: () => {
    recordExecution("ship-order");
    return "shipped";
  },
});

const notify = defineStep<{}, string>({
  name: "notify-customer",
  needs: ["ship-order"],
  sideEffect: true,
  execute: () => {
    recordExecution("notify-customer");
    return "notified";
  },
});

const workflow = defineWorkflow<{}, [typeof reserve, typeof charge, typeof ship, typeof notify]>({
  name: "crash-demo-order",
  version: 1,
  steps: [reserve, charge, ship, notify],
  output: ({ outputs }) => ({
    inventory: outputs["reserve-inventory"],
    payment: outputs["charge-card"],
    shipment: outputs["ship-order"],
    notification: outputs["notify-customer"],
  }),
});

function journalTranscript(events: readonly AionEvent[]): Array<Record<string, unknown>> {
  return events.map((event) => ({
    seq: event.seq,
    type: event.type,
    step: typeof event.data.step === "string" ? event.data.step : undefined,
    attempt: typeof event.data.attempt === "number" ? event.data.attempt : undefined,
  }));
}

function stepStatuses(state: RunState | undefined): Record<string, string> {
  if (!state) return {};
  return Object.fromEntries(Object.values(state.steps).map((step) => [step.name, step.status]));
}

async function main(): Promise<void> {
  prepareEffectTables();
  const journal = new SqliteJournal({ filename: databaseFile as string, database, busyTimeoutMs: 5_000 });

  if (mode === "inspect") {
    const events = await journal.events(runId);
    const runtime = new WorkflowRuntime({ journal, context: {} });
    runtime.registerWorkflow(workflow);
    const state = await runtime.getRun(runId);
    process.stdout.write(`${JSON.stringify({
      phase: "inspect",
      eventCount: events.length,
      events: journalTranscript(events),
      status: state?.status,
      steps: stepStatuses(state),
    })}\n`);
    database.close();
    return;
  }

  const runtime = new WorkflowRuntime({
    journal,
    context: {},
    workerId,
    leaseTtlMs: 750,
    random: () => 0.5,
    observers: [{
      onEvent: (event) => {
        if (mode !== "adopt") return;
        const payload = journalTranscript([event])[0];
        process.stdout.write(`replay-event ${JSON.stringify(payload)}\n`);
      },
    }],
  });
  runtime.registerWorkflow(workflow);

  if (mode === "run") {
    await runtime.startWorkflow(workflow, {}, { runId });
    process.stdout.write(`${JSON.stringify({ phase: "run", pid: process.pid, runId })}\n`);
    // The charge step hangs after the effect, so this promise never settles.
    await new Promise(() => {});
  }

  if (mode !== "adopt") throw new Error(`unknown mode: ${mode}`);

  const before = await runtime.getRun(runId);
  process.stdout.write(`replay-before ${JSON.stringify({
    eventCount: (await journal.events(runId)).length,
    status: before?.status,
    steps: stepStatuses(before),
  })}\n`);

  await runtime.recover();
  const state = await runtime.waitForRun(runId, 30_000);
  const events = await journal.events(runId);
  const executions = database
    .prepare(`SELECT step, count(*) AS count FROM demo_executions GROUP BY step ORDER BY step`)
    .all() as Array<{ step: string; count: number }>;
  const effectRows = database.prepare(`SELECT count(*) AS count FROM demo_effects`).get() as { count: number };
  const attemptRows = database.prepare(`SELECT count(*) AS count FROM demo_attempts`).get() as { count: number };

  process.stdout.write(`${JSON.stringify({
    phase: "adopt",
    status: state.status,
    output: state.output,
    steps: stepStatuses(state),
    eventCount: events.length,
    events: journalTranscript(events),
    executions: Object.fromEntries(executions.map((row) => [row.step, row.count])),
    appliedEffects: effectRows.count,
    chargeAttempts: attemptRows.count,
  })}\n`);

  await runtime.close();
  database.close();
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
