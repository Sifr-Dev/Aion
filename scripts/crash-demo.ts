import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { projectRun } from "@aion/core";
import { SqliteJournal } from "../packages/sqlite/src/index.js";

// Reproducible proof of the core promise. Starts a four-step workflow, kills
// the worker with SIGKILL after the payment effect exists but before the
// outcome is journaled, then starts a fresh process that replays the journal
// and finishes the run. Run with: npm run crash:demo

const repoRoot = path.resolve(import.meta.dirname, "..");
const workerFile = path.join(repoRoot, "packages/sqlite/test/crash-worker.ts");
const directory = mkdtempSync(path.join(tmpdir(), "aion-crash-demo-"));
const databaseFile = path.join(directory, "journal.db");
const runId = `demo-${randomUUID().slice(0, 8)}`;

function spawnWorker(mode: "run" | "adopt") {
  return spawn("npx", ["tsx", workerFile], {
    cwd: repoRoot,
    env: {
      ...process.env,
      AION_CRASH_DB: databaseFile,
      AION_CRASH_MODE: mode,
      AION_CRASH_RUN_ID: runId,
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  try {
    if (child.pid) process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function waitForExit(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      killProcessTree(child);
      reject(new Error(`process did not exit within ${timeoutMs}ms`));
    }, timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code ?? -1);
    });
  });
}

async function waitForEffect(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const db = new Database(databaseFile);
  db.pragma("busy_timeout = 1000");
  try {
    for (;;) {
      let count = 0;
      try {
        count = (db.prepare(`SELECT count(*) AS count FROM demo_effects`).get() as { count: number }).count;
      } catch {
        count = 0;
      }
      if (count === 1) return;
      if (Date.now() > deadline) throw new Error("the external effect was never applied");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  console.log("Aion crash reclamation demo");
  console.log(`run id: ${runId}`);
  console.log(`database: ${databaseFile}`);
  console.log("");

  const first = spawnWorker("run");
  console.log(`worker 1: worker pid ${first.pid} started`);
  await waitForEffect(20_000);
  console.log("payment effect applied; the worker is hanging before journaling the outcome");
  killProcessTree(first);
  await waitForExit(first, 5_000);
  console.log("worker 1: worker killed with SIGKILL");
  console.log("");

  const journal = new SqliteJournal(databaseFile);
  const crashedEvents = await journal.events(runId);
  const crashedState = projectRun(crashedEvents);
  console.log(`journal after the kill: ${crashedEvents.length} events`);
  for (const event of crashedEvents) {
    const step = typeof event.data.step === "string" ? ` ${event.data.step}` : "";
    const attempt = typeof event.data.attempt === "number" ? ` attempt=${event.data.attempt}` : "";
    console.log(`  ${event.seq}  ${event.type}${step}${attempt}`);
  }
  console.log(`projected status: ${crashedState?.status}`);
  console.log(`projected steps: ${JSON.stringify(
    Object.fromEntries(Object.values(crashedState?.steps ?? {}).map((step) => [step.name, step.status])),
  )}`);
  await journal.close();
  console.log("");

  console.log("worker 2: fresh worker adopts the run");
  const adopter = spawnWorker("adopt");
  let stdout = "";
  let stderr = "";
  adopter.stdout.on("data", (chunk) => { stdout += chunk; });
  adopter.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await waitForExit(adopter, 60_000);
  if (exitCode !== 0) throw new Error(`adopter failed (exit ${exitCode}): ${stderr}`);

  const lines = stdout.trim().split("\n");
  for (const line of lines) {
    if (line.startsWith("replay-before ")) {
      console.log(`replay-before: ${line.slice("replay-before ".length)}`);
    } else if (line.startsWith("replay-event ")) {
      console.log(`  ${line.slice("replay-event ".length)}`);
    }
  }

  const result = JSON.parse(lines.at(-1) ?? "{}");
  const proof = {
    status: result.status,
    steps: result.steps,
    executions: result.executions,
    appliedEffects: result.appliedEffects,
    chargeAttempts: result.chargeAttempts,
  };
  console.log("");
  console.log("result:");
  console.log(JSON.stringify(proof, null, 2));

  const failures = [
    result.status !== "succeeded" ? "run did not succeed" : undefined,
    result.executions?.["reserve-inventory"] !== 1 ? "completed step executed more than once" : undefined,
    result.executions?.["charge-card"] !== 2 ? "interrupted step did not retry exactly once" : undefined,
    result.appliedEffects !== 1 ? "payment effect was applied more than once" : undefined,
    result.chargeAttempts !== 2 ? "payment attempts do not match the two executions" : undefined,
  ].filter((failure): failure is string => failure !== undefined);
  if (failures.length > 0) throw new Error(failures.join("; "));
  console.log("");
  console.log("proof: reserve-inventory ran once, charge-card ran twice with the same idempotency key, one payment effect exists.");
}

try {
  await main();
} finally {
  rmSync(directory, { recursive: true, force: true });
}
