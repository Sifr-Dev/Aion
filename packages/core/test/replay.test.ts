import assert from "node:assert/strict";
import test from "node:test";
import { MemoryJournal, WorkflowRuntime, defineStep, defineWorkflow } from "../src/index.js";

test("replay skips a completed step and never invokes it again", async () => {
  const journal = new MemoryJournal();
  const runId = "replay-completed";
  const executed: string[] = [];

  const reserve = defineStep<{}, string>({
    name: "reserve",
    sideEffect: false,
    execute: () => {
      executed.push("reserve");
      return "reserved";
    },
  });
  const ship = defineStep<{}, string>({
    name: "ship",
    needs: ["reserve"],
    execute: () => {
      executed.push("ship");
      return "shipped";
    },
  });
  const workflow = defineWorkflow<{}, [typeof reserve, typeof ship]>({
    name: "replay-completed-order",
    version: 1,
    steps: [reserve, ship],
  });

  await journal.append([
    {
      runId,
      workflowName: workflow.name,
      type: "run.created",
      data: {
        workflowName: workflow.name,
        version: 1,
        input: {},
        steps: [
          { name: "reserve", needs: [], idempotencyKey: `${runId}:reserve`, hasCompensation: false, sideEffect: false },
          { name: "ship", needs: ["reserve"], idempotencyKey: `${runId}:ship`, hasCompensation: false, sideEffect: true },
        ],
      },
    },
    { runId, workflowName: workflow.name, type: "run.started", data: {} },
    { runId, workflowName: workflow.name, type: "step.started", data: { step: "reserve", attempt: 1 } },
    { runId, workflowName: workflow.name, type: "step.succeeded", data: { step: "reserve", attempt: 1, output: "reserved" } },
  ]);

  const runtime = new WorkflowRuntime({ journal, context: {}, random: () => 0.5 });
  runtime.registerWorkflow(workflow);
  const recovered = await runtime.recover();
  assert.deepEqual(recovered, [runId]);

  const state = await runtime.waitForRun(runId, 5_000);
  assert.equal(state.status, "succeeded");
  assert.deepEqual(state.output, { reserve: "reserved", ship: "shipped" });
  assert.deepEqual(executed, ["ship"]);

  const events = await journal.events(runId);
  assert.equal(events.filter((event) => event.type === "step.started" && event.data.step === "reserve").length, 1);
  assert.equal(events.filter((event) => event.type === "step.succeeded" && event.data.step === "reserve").length, 1);
  await runtime.close();
});

test("replay marks a started step without an outcome as interrupted and reuses its idempotency key", async () => {
  const journal = new MemoryJournal();
  const runId = "replay-interrupted";
  const keys: Array<string | undefined> = [];

  const charge = defineStep<{}, string>({
    name: "charge",
    retry: { attempts: 3, delayMs: 1, strategy: "fixed", jitter: false },
    execute: ({ idempotencyKey }) => {
      keys.push(idempotencyKey);
      return "charged";
    },
  });
  const workflow = defineWorkflow<{}, [typeof charge]>({
    name: "replay-interrupted-order",
    version: 1,
    steps: [charge],
  });

  await journal.append([
    {
      runId,
      workflowName: workflow.name,
      type: "run.created",
      data: {
        workflowName: workflow.name,
        version: 1,
        input: {},
        steps: [
          { name: "charge", needs: [], idempotencyKey: "charge:order-1", hasCompensation: false, sideEffect: true },
        ],
      },
    },
    { runId, workflowName: workflow.name, type: "run.started", data: {} },
    {
      runId,
      workflowName: workflow.name,
      type: "step.started",
      data: { step: "charge", attempt: 1, idempotencyKey: "charge:order-1" },
    },
  ]);

  const runtime = new WorkflowRuntime({ journal, context: {}, random: () => 0.5 });
  runtime.registerWorkflow(workflow);
  await runtime.recover();

  const state = await runtime.waitForRun(runId, 5_000);
  assert.equal(state.status, "succeeded");
  assert.deepEqual(keys, ["charge:order-1"]);

  const events = await journal.events(runId);
  const interrupted = events.find((event) => event.type === "step.interrupted" && event.data.step === "charge");
  assert.ok(interrupted, "the crash window must be journaled as an interruption");
  assert.equal(interrupted.data.retryable, true);
  assert.equal(typeof interrupted.data.nextAttemptAt, "number");

  const starts = events.filter((event) => event.type === "step.started" && event.data.step === "charge");
  assert.equal(starts.length, 2);
  assert.equal(starts[1]?.data.attempt, 2);
  assert.equal(starts[1]?.data.idempotencyKey, "charge:order-1");
  await runtime.close();
});
