import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkflowRuntime, defineStep, defineWorkflow } from "@aion/core";
import { SqliteJournal } from "@aion/sqlite";

// Quick start for the README. Run with: npm run quickstart

const directory = mkdtempSync(join(tmpdir(), "aion-quickstart-"));
const journal = new SqliteJournal(join(directory, "aion.db"));

const validateOrder = defineStep<{ orderId: string; amount: number }, { valid: true }>({
  name: "validate-order",
  sideEffect: false,
  execute: ({ input }) => {
    if (input.amount <= 0) throw new Error("order amount must be positive");
    return { valid: true };
  },
});

const charge = defineStep<{ orderId: string; amount: number }, { paymentId: string }>({
  name: "charge-card",
  needs: ["validate-order"],
  idempotencyKey: (input) => `charge:${input.orderId}`,
  retry: { attempts: 3, delayMs: 100, strategy: "exponential", jitter: true },
   execute: ({ input }) => ({
    // A real integration passes idempotencyKey to the payment provider.
    paymentId: `pay_${input.orderId}`,
  }),
  compensate: ({ output }) => {
    console.log(`refund ${output.paymentId}`);
  },
});

const ship = defineStep<{ orderId: string }, { tracking: string }>({
  name: "ship-order",
  needs: ["charge-card"],
  execute: ({ input }) => ({ tracking: `track_${input.orderId}` }),
});

const checkout = defineWorkflow<
  { orderId: string; amount: number },
  [typeof validateOrder, typeof charge, typeof ship]
>({
  name: "checkout",
  version: 1,
  steps: [validateOrder, charge, ship],
  output: ({ outputs }) => ({
    paymentId: outputs["charge-card"]?.paymentId,
    tracking: outputs["ship-order"]?.tracking,
  }),
});

const runtime = new WorkflowRuntime({ journal, context: {} });
runtime.registerWorkflow(checkout);

try {
  const handle = await runtime.runWorkflow(
    checkout,
    { orderId: "ord_1042", amount: 4200 },
    { runId: "quickstart-ord_1042" },
  );
  console.log(`run: ${handle.runId}`);
  console.log(`result: ${JSON.stringify(await handle.result)}`);

  const state = await runtime.getRun(handle.runId);
  console.log(`status: ${state?.status}`);
  const events = await runtime.getEvents(handle.runId);
  console.log(`journal: ${events.length} events`);
  for (const event of events) {
    const step = typeof event.data.step === "string" ? ` ${event.data.step}` : "";
    console.log(`  ${event.seq}  ${event.type}${step}`);
  }
} finally {
  await runtime.close();
  rmSync(directory, { recursive: true, force: true });
}
