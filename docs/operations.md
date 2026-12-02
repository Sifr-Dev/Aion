# Operating Aion workflows

This document covers deployment shapes, inspection, recovery and the limits an
operator needs to know. Architecture and guarantees are in
`docs/architecture.md`; test evidence is in `docs/verification.md`.

## Deployment shapes

### Embedded single service

Use `SqliteJournal` and construct `WorkflowRuntime` inside the service that owns
the workflow. This is the simplest shape and the one used by the order-system
demo.

```ts
const runtime = new WorkflowRuntime({
  journal: new SqliteJournal("./data/aion.db"),
  context: services,
  concurrency: 8,
});
runtime.registerWorkflow(checkoutWorkflow);
await runtime.recover();
```

Use this shape when one process owns execution and SQLite is sufficient. One
node, one file, one writer at a time. SQLite WAL mode still allows concurrent
readers.

### Deferred enqueue plus worker

A web process can enqueue without executing:

```ts
await runtime.startWorkflow(checkoutWorkflow, input, {
  runId: `checkout:${input.orderId}`,
  defer: true,
});
```

Worker processes adopt deferred, scheduled or interrupted runs:

```bash
aion worker \
  --workflows ./dist/workflows.js \
  --db ./data/aion.db
```

For horizontally scaled workers, use PostgreSQL:

```bash
aion worker \
  --workflows ./dist/workflows.js \
  --postgres postgres://postgres:aion@localhost:5432/aion \
  --lease-ttl 10000 \
  --metrics-port 9090
```

Each run has one lease owner at a time. Workers renew leases continuously,
expired leases are recoverable by another worker, and execution writes carry
fencing tokens. A superseded worker cannot write an outcome after another worker
takes ownership.

The worker polls recovery approximately once per second, so worst-case adoption
latency is the lease TTL plus one polling interval. `runtime.close` releases
leases immediately for a planned shutdown.

### Worker observability

With `--metrics-port 9090`, the worker exposes localhost endpoints:

- `GET /health`: worker identity and liveness;
- `GET /metrics`: Prometheus text metrics;
- `GET /runs`: JSON run summaries.

Metrics include run counts by status, active leases, worker identity, per-step
execution counters (`aion_step_executions_total` by workflow, step and outcome),
step duration histograms (`aion_step_duration_ms`) and terminal run counters
(`aion_runs_completed_total`). Alert on failed outcome rates, interruptions
after a deploy or crash, and duration regressions per step.

Use `aion leases` to inspect ownership and fencing tokens:

```bash
aion leases --postgres "$DATABASE_URL"
```

## Operator procedures

### Inspect runs

```bash
aion list --db ./data/aion.db
```

Statuses and their meaning:

- `running`: forward execution is active or waiting for a retry or timer;
- `compensating`: rollback is active;
- `succeeded`: every required step completed;
- `failed`: execution failed before any compensable output existed;
- `compensated`: failure rollback completed;
- `cancelled`: operator cancellation completed;
- `compensation_failed`: rollback needs engineering attention.

### Inspect one run

```bash
aion inspect checkout:ord_123 --db ./data/aion.db
aion inspect checkout:ord_123 --db ./data/aion.db --events
```

Look for:

- repeated attempts on the same step;
- `nextAttemptAt` in failure events;
- side-effecting steps with no compensation;
- interrupted steps after deploys or crashes.

### Cancel a run

```bash
aion cancel checkout:ord_123 \
  --workflows ./dist/workflows.js \
  --db ./data/aion.db \
  --reason "customer requested cancellation"
```

Cancellation is cooperative. Steps should finish quickly or abort when the
signal fires. An interrupted step under cancellation does not retry; completed
compensable steps are rolled back.

### Send a durable signal

Human approvals and asynchronous callbacks use `run.signaled` events:

```bash
aion signal checkout:ord_123 order.review \
  --postgres "$DATABASE_URL" \
  --payload '{"approved":true,"reviewer":"ops@example.com"}'
```

A signal is durable before the workflow reacts to it. Re-sending the same signal
replaces the latest projected payload for that name but preserves every event in
the journal.

### Run schedules

Workflows may declare fixed-interval (`intervalMs`) or cron (`cron`, five-field,
UTC) schedules in code. Workers create deterministic window run IDs, so multiple
workers can race safely and transactional uniqueness prevents duplicates. Use
bounded `catchupWindows` when a deployment should backfill recent missed windows
after downtime.

### Export an audit trail

```bash
aion export --db ./data/aion.db --out aion-events.json
```

The export contains the journal events and is suitable for incident analysis,
compliance review or replay tooling.

### Verify history

```bash
aion verify --db ./data/aion.db
```

When the journal is wrapped in `IntegrityJournal`, verification reports the
exact broken index and detects a truncated tail through the durable head.

## Failure interpretation

### Transient dependency failure

Symptoms:

- repeated `step.started` and `step.failed` pairs;
- increasing `attempt`;
- the run remains `running`.

The step retries until it succeeds or exhausts its policy. A timeout only proves
that this worker stopped waiting, not that the downstream effect did not happen.

### Deploys and graceful shutdown

`runtime.close({ graceMs })` is a bounded drain. In-flight steps get `graceMs`
(default 5 seconds) to finish and journal their outcomes. Remaining work is
aborted, run leases are released so replacement workers adopt immediately, and
the journal closes. Steps that ignore cancellation are abandoned after a bounded
window; fencing turns their late writes into rejected no-ops. A closing runtime
rejects new runs.

The CLI worker wires this to process signals: `SIGTERM` and `SIGINT` start the
drain, tunable with `--shutdown-grace ms`. Set the orchestrator termination grace
above `--shutdown-grace` plus a few seconds of slack.

### Worker crash

Before recovery, the journal has a `step.started` event with no outcome. After
recovery it has `step.interrupted` and another attempt if the definition is
registered. The second attempt uses the same idempotency key, so downstream
systems must deduplicate by that key.

### Terminal forward failure with rollback

Symptoms:

- a step becomes `failed`;
- later pending steps become `skipped`;
- compensation events appear in reverse graph order;
- the terminal status becomes `compensated`.

### Compensation failure

Symptoms:

- `compensation.step_failed` retries;
- eventually `run.compensation_failed`.

This state needs a human. The system is telling you that forward execution
failed and rollback could not be proven complete.

## Idempotency requirements

Every externally visible effect should accept the step idempotency key:

```ts
execute: ({ input, context, idempotencyKey }) =>
  context.payments.charge(idempotencyKey!, input)
```

Recommended downstream behaviour:

- if a completed effect exists for the key, return the original result;
- if the key is new, perform the effect once and store the result with the key;
- if a crash leaves ambiguity, prefer manual reconciliation over blind
  duplication.

Never put the attempt number in the key. Retries must collapse to the same
logical effect.

## Retry policy guidance

| Failure type | Recommended policy |
| --- | --- |
| Network blip | exponential backoff, 3 to 5 attempts, jitter |
| Rate limit | larger initial delay, honour downstream retry-after when available |
| Invalid input | 1 attempt; retrying cannot help |
| Scarce resource conflict | exponential backoff with jitter |
| Compensation | more attempts and a lower maximum delay than normal work |

## Timeout guidance

Choose a timeout slightly above the downstream system's expected p99 latency.
Pass `signal` into HTTP clients, database drivers, subprocesses and cloud SDKs.

A timeout does not prove the downstream effect did not happen. It only proves
this worker stopped waiting. The idempotency key is what makes the retry safe.

## Capacity and backpressure

Two independent bounds govern execution:

- `concurrency` (default 4) caps forward steps executing concurrently within one
  run;
- `maxConcurrentSteps` (default 100, `--max-concurrent-steps` on the CLI worker)
  caps step executions across all runs on one worker.

The global cap is the operational backpressure bound. When a node dies and its
leased runs are adopted by survivors, each survivor never executes more than its
configured budget, so mass adoption cannot exhaust a replacement worker.
Saturated runs wait for capacity rather than failing. Size the budget against
the resource cost of your steps and scale horizontally by adding workers.

## Production readiness

The properties to establish before customer traffic are concrete. Every external
integration needs a stable idempotency key and a downstream deduplication rule.
Every reversible effect needs an idempotent compensation. IO clients should
accept the abort signal. Recovery should be exercised with a process kill, not
only with a thrown exception. `compensation_failed` should page a human. The
store needs backup, retention and failover appropriate to the business.

Aion does not supply those deployment properties. It supplies the journal,
replay and fencing that make them possible. `docs/limits.md` lists what the
library cannot guarantee.
