import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { SqliteJournal } from "../src/index.js";

const packageDir = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));

function spawnWorker(mode: "run" | "adopt", databaseFile: string, runId: string) {
  const child = spawn("npx", ["tsx", "test/crash-worker.ts"], {
    cwd: packageDir,
    env: {
      ...process.env,
      AION_CRASH_DB: databaseFile,
      AION_CRASH_MODE: mode,
      AION_CRASH_RUN_ID: runId,
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return { child, output: () => ({ stdout, stderr }) };
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  // The worker is a grandchild of the npx wrapper. Kill the process group so a
  // lease heartbeat cannot keep running after the worker is gone.
  try {
    if (child.pid) process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

async function waitForExit(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<number> {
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

async function waitForEffect(databaseFile: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const db = new Database(databaseFile);
  db.pragma("busy_timeout = 1000");
  try {
    for (;;) {
      let count = 0;
      try {
        const row = db.prepare(`SELECT count(*) AS count FROM demo_effects`).get() as { count: number } | undefined;
        count = row?.count ?? 0;
      } catch {
        // The worker creates the effect tables before it starts the workflow.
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

function countEvents(events: readonly { type: string; step?: string }[], type: string, step: string): number {
  return events.filter((event) => event.type === type && event.step === step).length;
}

test("a SIGKILLed worker is recovered from the SQLite journal without repeating a completed step or applying the effect twice", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "aion-crash-"));
  const databaseFile = path.join(directory, "journal.db");
  const runId = `crash-${randomUUID()}`;
  const first = spawnWorker("run", databaseFile, runId);

  try {
    await waitForEffect(databaseFile, 20_000);
    killProcessTree(first.child);
    await waitForExit(first.child, 5_000);

    // The journal survives the kill and records the crash window: charge.started
    // exists, charge.succeeded does not.
    const journal = new SqliteJournal(databaseFile);
    const before = (await journal.events(runId)).map((event) => ({
      type: event.type,
      ...(typeof event.data.step === "string" ? { step: event.data.step } : {}),
    }));
    await journal.close();
    assert.equal(countEvents(before, "step.started", "reserve-inventory"), 1);
    assert.equal(countEvents(before, "step.succeeded", "reserve-inventory"), 1);
    assert.equal(countEvents(before, "step.started", "charge-card"), 1);
    assert.equal(countEvents(before, "step.succeeded", "charge-card"), 0);

    // A fresh process adopts the run, replays the journal, and finishes it.
    const adopter = spawnWorker("adopt", databaseFile, runId);
    const exitCode = await waitForExit(adopter.child, 60_000);
    const { stdout, stderr } = adopter.output();
    assert.equal(exitCode, 0, `adopter failed: ${stderr}`);

    const beforeLine = stdout.split("\n").find((line) => line.startsWith("replay-before "));
    assert.ok(beforeLine, `missing replay-before line: ${stdout}`);
    const beforeState = JSON.parse(beforeLine.slice("replay-before ".length));
    assert.equal(beforeState.steps["reserve-inventory"], "succeeded");
    assert.equal(beforeState.steps["charge-card"], "running");

    const finalState = JSON.parse(stdout.trim().split("\n").pop() ?? "{}");
    assert.equal(finalState.status, "succeeded");
    assert.deepEqual(finalState.steps, {
      "reserve-inventory": "succeeded",
      "charge-card": "succeeded",
      "ship-order": "succeeded",
      "notify-customer": "succeeded",
    });

    // Completed step executed once. Interrupted step executed twice, but the
    // downstream effect was applied once because both attempts reused the key.
    assert.deepEqual(finalState.executions, {
      "charge-card": 2,
      "notify-customer": 1,
      "reserve-inventory": 1,
      "ship-order": 1,
    });
    assert.equal(finalState.chargeAttempts, 2);
    assert.equal(finalState.appliedEffects, 1);

    const events: Array<{ type: string; step?: string }> = finalState.events;
    assert.equal(countEvents(events, "step.started", "reserve-inventory"), 1);
    assert.equal(countEvents(events, "step.started", "charge-card"), 2);
    assert.equal(countEvents(events, "step.interrupted", "charge-card"), 1);
    assert.equal(countEvents(events, "step.succeeded", "charge-card"), 1);
    const interruptedAt = events.findIndex((event) => event.type === "step.interrupted" && event.step === "charge-card");
    const secondStartAt = events.findIndex(
      (event, index) => index > interruptedAt && event.type === "step.started" && event.step === "charge-card",
    );
    assert.ok(interruptedAt >= 0 && secondStartAt > interruptedAt, "interruption must precede the retry");

    const attempts = stdout
      .split("\n")
      .filter((line) => line.startsWith("replay-event "))
      .map((line) => JSON.parse(line.slice("replay-event ".length)) as { type: string; step?: string });
    assert.ok(
      attempts.some((event) => event.type === "step.interrupted" && event.step === "charge-card"),
      "adopter must journal the interruption",
    );
  } finally {
    if (first.child.exitCode === null && first.child.signalCode === null) killProcessTree(first.child);
    rmSync(directory, { recursive: true, force: true });
  }
});
