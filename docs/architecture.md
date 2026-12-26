# Aion architecture

Aion is built around one rule: the journal is the source of truth, and workers
are replaceable consumers of that journal. A worker can die at any point.
Another worker rebuilds the same state from the journal and continues without
application-specific recovery glue.

The design has two consequences that shape every other decision:

- the scheduling loop never reads mutable in-memory state as the authority;
- recovery is the normal loop over replayed state, not a second implementation
  that only runs after a crash.

## Workflow model

A workflow is a versioned DAG of steps. Each step declares:

- a unique name and dependency names (`needs`);
- an `execute` function;
- an optional `compensate` function;
- retry and timeout policies;
- an optional idempotency key, either a string or a function of the input;
- an optional durable delay (`delayMs`), external signal (`waitForSignal`) and
  conditional gate (`when`);
- whether it represents an externally visible side effect (`sideEffect`).

Definitions are validated before execution. Duplicate names, missing
dependencies, self-dependencies, cycles, invalid delays, invalid schedules and
invalid versions are rejected before any journal write. Topological order
determines scheduling eligibility. Reverse topological order determines
compensation order.

A run is one execution of a definition for a JSON input. A caller-provided run
ID such as `checkout:ord_123` is a natural domain deduplication handle. Journal
adapters enforce run ID uniqueness in the transaction that writes
`run.created`.

## Journal format

The journal is append-only. The runtime never updates or deletes an event.

### Envelope

| Field | Meaning |
| --- | --- |
| `seq` | Journal-local monotonically increasing sequence |
| `eventId` | Unique event identifier |
| `runId` | Workflow run identifier |
| `workflowName` | Definition name |
| `type` | Event type |
| `at` | Millisecond timestamp |
| `data` | JSON-serializable event payload |

SQLite assigns `seq` from an `INTEGER PRIMARY KEY AUTOINCREMENT` column and
enforces `json_valid(data)`. PostgreSQL uses a `BIGSERIAL` sequence and a JSONB
payload. Memory uses an in-process counter. The envelope is identical across
adapters.

### Run creation and the plan

`run.created` carries the definition name, version, input and the step plan.
The plan is computed once, before execution, and records for every step:

- name and dependencies;
- idempotency key;
- whether compensation exists;
- whether the step has an external side effect;
- timer delay and signal name when present.

Later events refer to a step by name. They do not repeat the graph. This is
what makes replay independent of a later code deployment: the graph that will
run is the graph that was journaled at creation.

### Event types

Run lifecycle:

- `run.created`: input, version and step plan are durable;
- `run.started`: execution was initialized;
- `run.cancel_requested`: an operator requested cancellation;
- `run.signaled`: a durable external signal and payload were recorded;
- `run.migrated`: an in-flight run was adopted by a newer definition;
- `run.succeeded`: every required step completed;
- `run.failed`: execution failed before compensable output existed;
- `run.cancelled`: cancellation completed, including rollback;
- `run.compensated`: failure rollback completed;
- `run.compensation_failed`: rollback itself exhausted retries.

Step execution:

- `step.started`;
- `step.succeeded`;
- `step.failed`;
- `step.interrupted`;
- `step.skipped`, used for rollback skips and conditional branches.

Compensation:

- `compensation.started`;
- `compensation.step_started`;
- `compensation.step_completed`;
- `compensation.step_failed`;
- `compensation.step_interrupted`;
- `compensation.step_skipped`;
- `compensation.completed`;
- `compensation.failed`.

Application events:

- `custom`, emitted by a step through `emit(name, payload)`.

## Projection and replay

`projectRun` folds events in `seq` order into a `RunState`. Run statuses are
`running`, `compensating`, `succeeded`, `failed`, `cancelled`, `compensated`
and `compensation_failed`. Step statuses include `pending`, `running`,
`succeeded`, `failed`, `skipped`, `compensating`, `compensated`,
`compensation_pending`, `compensation_failed` and `compensation_skipped`.

Replay has three rules:

1. A completed step stays completed. Its output is read from
   `step.succeeded`, and its code is not invoked again.
2. A step with a `step.started` event and no outcome is ambiguous. The runtime
   appends `step.interrupted` and schedules another attempt with the
   idempotency key from the plan.
3. A terminal run is not scheduled. A terminal projection is returned as is.

The runtime loads the journal on every scheduling iteration. An in-flight run
can therefore be adopted by another process without an explicit takeover protocol: the
new process sees the same plan, the same step statuses and the same outputs.

Snapshots are an optimization, not a second source of truth. A snapshot stores
the projected state plus the last sequence it covers. A reader folds the
journal tail after that sequence onto a clone of the snapshot. Event history is
never truncated.

## Scheduling loop

Each run has at most one lease owner. The owner repeats:

1. Acquire or confirm the database-backed run lease.
2. Load and project the run journal.
3. Stop if the projected state is terminal.
4. Find steps marked `running` with no live in-memory task. These are
   interruptions and receive retry decisions.
5. If cancellation or terminal failure is present, stop new work and run
   compensation and finalization.
6. Otherwise find `pending` steps whose dependencies succeeded or were
   conditionally skipped, and whose retry or timer deadline is due.
7. Evaluate pure `when` gates. A false gate appends `step.skipped`.
8. Require durable signal payloads for `waitForSignal` steps.
9. Start eligible steps up to the configured concurrency limits.
10. Wait for task completion, a retry or timer deadline, a signal, cancellation
    or a periodic external wake.
11. When every step is successful or conditionally skipped, compose the
    workflow output and append `run.succeeded`.

Eligibility is derived from the journal, so recovery uses the same loop as
normal execution.

## Coordination primitives

### Durable timers

`delayMs` makes a step eligible only after its dependencies complete plus the
configured delay. No worker promise or memory timer is required while waiting.
The deadline is recomputed from durable timestamps after a restart, so a timer
survives a deploy.

### External signals

`waitForSignal` blocks eligibility until a matching `run.signaled` event
exists. The latest payload is projected into run state and passed to the step
as `signalPayload`. Signals are durable, JSON-validated and safe to send from a
separate process.

### Conditional branches

`when` is evaluated after ordering dependencies complete. A false result
records `step.skipped` with `conditional: true`. Downstream ordering
dependencies treat a conditional skip as satisfied. A step that needs an
output should declare its data dependency explicitly and handle an absent
output.

### Queries

A workflow may declare named `queries`: pure functions of projected state,
including input, step outputs, signals, status and step states. Queries never
mutate the journal and never replay step code. They can be evaluated from any
process that can read the journal, including while another worker owns the run.
Results must be JSON-serializable.

### Child workflows

`startChildWorkflow` uses a deterministic child run ID, by default
`parentRunId:parentStepName`. If the parent worker crashes or retries, the
helper catches the duplicate-run conflict and reattaches to the existing child
instead of starting another. Cancellation propagation to the child is enabled
by default.

### Schedules

A workflow may declare a fixed `schedule.intervalMs` or a standard five-field
`schedule.cron` expression evaluated in UTC, plus static input. Workers compute
deterministic window IDs:

```text
scheduled:<workflow>:<version>:<window-start-ms>
```

For interval schedules the window start is the interval boundary. For cron
schedules it is the most recent cron occurrence at or before the tick. Every
worker may attempt the same window; transactional run uniqueness ensures one
run exists. `catchupWindows` optionally backfills a bounded number of missed
windows. Cron math is deterministic and UTC-based, so every worker derives the
same boundaries.

## Ownership and fencing

Aion uses lease ownership plus fencing tokens.

A lease row contains `run_id`, `worker_id`, `fencing_token` and `expires_at`.
Acquisition is atomic in the database:

- if no lease exists, the worker creates token 1;
- if the lease is expired, the worker increments the token and takes ownership;
- if a live worker owns it, acquisition fails;
- release expires the lease but preserves the row, keeping tokens monotonic.

The owner renews in the background. If renewal fails, the runtime stops
reconciliation and aborts local tasks. Lease expiry is the liveness backstop
when a process crashes or is partitioned.

Execution writes carry the lease fencing token. PostgreSQL verifies the token
with `SELECT ... FOR UPDATE` inside the transaction that inserts events. SQLite
applies the same ownership check inside its immediate write transaction. The
ordering matters:

- if the owner commits first, a successor can only acquire afterward;
- if the successor acquires first, the old token no longer matches and the
  zombie write rolls back.

Fencing protects journal ownership. It does not make an external side effect
exactly-once. A worker can crash after calling a third-party API and before
recording the outcome; the idempotency key is what makes the next attempt safe.

Lease expiry is evaluated against the store clock, not the worker clock.
SQLite uses `unixepoch('subsec')`, PostgreSQL uses `statement_timestamp()`, so
host clock skew cannot steal or extend a live lease.

## Recovery semantics

A worker interruption is detected structurally:

```text
step.started exists
AND no outcome event exists
AND no live task in this runtime owns the step
```

Recovery appends `step.interrupted` and reschedules the step with backoff
derived from its retry policy. Interruptions are infrastructure, not
application failure: they never consume the step's failure retry budget, so a
deploy or crash cannot kill an otherwise healthy workflow. Operator
cancellation is the exception: interrupted work under a cancellation request
does not retry.

This is intentionally conservative. The external effect may or may not have
happened before the crash. The runtime records the ambiguity instead of
guessing, and the stable idempotency key is the framework contract that makes
the retry safe.

## Retry, timeout and cancellation

Retry deadlines are calculated when a failure is observed and persisted in the
journal. `attempts` includes the first attempt. Backoff can be fixed or
exponential, with optional jitter and a maximum delay.

Every step receives an `AbortSignal`:

- a timeout aborts the signal and records `step.failed` with a timeout error;
- operator cancellation aborts live tasks and moves the run toward rollback;
- lease loss aborts local tasks so the new owner becomes the authoritative
  writer;
- shutdown aborts forward work, while an in-flight compensation is journaled
  as interrupted rather than cancelled.

JavaScript cannot forcefully stop arbitrary synchronous user code. Cooperative
cancellation is part of the framework contract.

## Persistence adapters

### `WorkflowJournal`

The storage contract is small:

```ts
interface WorkflowJournal {
  append(events: NewAionEvent[], options?: { lease?: RunLease }): Promise<AionEvent[]>;
  events(runId: string): Promise<AionEvent[]>;
  allEvents(): Promise<AionEvent[]>;
  runIds(): Promise<string[]>;
  acquireRunLease?(runId: string, workerId: string, ttlMs: number): Promise<RunLease | undefined>;
  renewRunLease?(lease: RunLease, ttlMs: number): Promise<boolean>;
  releaseRunLease?(lease: RunLease): Promise<void>;
  listRunLeases?(): Promise<RunLease[]>;
  close?(): Promise<void> | void;
}
```

Optional snapshot and transaction methods extend this contract without
requiring every adapter to implement them.

### PostgreSQL

`PostgresJournal` uses:

- `aion_events` with `BIGSERIAL` ordering, JSONB payload and run/type indexes;
- `aion_runs` for transactional run ID uniqueness;
- `aion_leases` for atomic ownership and fencing;
- an advisory lock during idempotent migrations.

This is the multi-worker deployment backend.

### SQLite

`SqliteJournal` uses equivalent tables in a local database with WAL mode,
JSON validation, immediate write transactions and the same lease and fencing
semantics. It is appropriate for embedded applications, single-node services,
edge nodes, demos and tests.

### Memory

`MemoryJournal` implements the same contract in process for tests and
examples. It clones stored and returned payloads so later workflow mutation
cannot rewrite history.

### Integrity

`IntegrityJournal` wraps any adapter with a SHA-256 chain. Each event commits
to its content and to the previous link. A durable head is advanced in the same
transaction as the events, which makes tail truncation detectable. Verification
reports the exact broken index.

## Observability

The journal is the audit log. Observers receive every appended event and every
terminal projected state. Observer failures are isolated from workflow
correctness.

The CLI worker can expose:

- `GET /health`: worker identity and liveness;
- `GET /metrics`: Prometheus text metrics;
- `GET /runs`: JSON run summaries.

Metrics include run counts by status, active leases, worker identity, per-step
execution counters, step duration histograms and terminal run counters.

## Versioning

Workflow identity is `name@version`. The step plan is journaled at
`run.created`, so replay never depends on the shape of the code currently
deployed.

In-flight migration is explicit. A definition may declare
`migratesFrom: [<earlier versions>]`. A worker may adopt an in-flight run of
one of those versions when every step that can still execute or compensate
exists under the same name in the new definition. Steps already terminal in the
journal may be absent, which is what makes removing a completed step legal.
Adoption is journaled as `run.migrated` with the from and to versions, and the
run finishes its original graph using the new code. Migration never adds new
steps to an in-flight run: the plan is fixed at creation. Without the opt-in,
exact-version matching applies and adoption is refused.

## Worker lifecycle

Graceful shutdown is a bounded drain, distinct from a crash. In-flight steps
finish and journal their outcomes within the grace window. Remaining tasks are
aborted, leases are released for immediate adoption, and non-cooperative tasks
are abandoned to fencing rather than allowed to hang the shutdown.

A crash differs only by skipping the drain. The same interruption recovery path
converges both cases.

## Design invariants

1. **Journal before execution.** A step is never invoked before its start event
   is durable.
2. **Outcome before dependent work.** A dependency becomes eligible only after
   its outcome is durable.
3. **No silent loss of ambiguity.** Interrupted work is explicitly marked and
   retried with the same idempotency key.
4. **Compensation order is graph-aware.** Rollback runs in reverse topological
   order.
5. **Recovery is replay of the same state machine.** There is no separate
   recovery implementation.
6. **Observers cannot corrupt execution.** Observer failures are isolated.
7. **Leases are enforced at write time.** Ownership is verified transactionally
   with fenced appends, not assumed from memory.
8. **No exactly-once claim.** The framework provides idempotent at-least-once
   execution and explicit rollback semantics.
