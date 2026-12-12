<p align="center"><img src="assets/brand/product.svg" alt="Aion" width="64" height="64"></p>

# Aion

**English** | [العربية](README.ar.md)

[![TypeScript](https://img.shields.io/badge/TYPESCRIPT-3178c6?style=for-the-badge&logo=typescript&logoColor=white&labelColor=1b1f27)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/NODE-22%20%7C%2026-5fa04e?style=for-the-badge&logo=nodedotjs&logoColor=white&labelColor=1b1f27)](https://nodejs.org/)
[![CI](https://github.com/Sifr-Dev/Aion/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Aion/actions/workflows/ci.yml)

Aion is durable execution for TypeScript workflows that must survive process
crashes, retries and partial failure. Every step transition is written to an
append-only journal before it counts. After a crash another worker replays the
journal, skips finished steps, retries interrupted ones with the same
idempotency key, and runs compensations in reverse dependency order.

It is for backend engineers who already run multi-step work in Node and need
the workflow to finish or roll back cleanly when a process dies between two
external calls. That includes checkout and payment flows, order fulfilment,
provisioning, onboarding, and any job where a retry must not charge a card
twice. Aion runs embedded on one node with SQLite, or across workers with
PostgreSQL.

Aion is a library and a CLI, not a hosted service. It is not a drop-in
replacement for Temporal. The scoped packages in this repository are workspace
names; nothing is published to a package registry yet. Install from the
repository.

Requires Node 22.5 or newer. CI covers Node 22 and 26. Storage: in-memory,
SQLite and PostgreSQL journals.

## What it is

A workflow is a versioned DAG of typed steps. A run is one execution of that
DAG for a JSON input. Each step declares its dependencies, retry policy,
timeout, idempotency key, optional compensation, and whether it performs an
externally visible effect.

The runtime never treats in-memory state as the truth. Before a step runs, a
`step.started` event is durable. After it returns, its output is durable. Only
then can a dependent step become eligible. A different process can load the
journal, project the same run state, and continue from the last durable event.

The step plan is written once, in `run.created`. Replay uses that plan, not the
shape of the code currently deployed. Completed steps are read from their
journaled outputs and are never invoked again. A step with a start event and no
outcome is treated as interrupted and retried with the idempotency key recorded
in the plan.

## Install from the repository

```sh
git clone https://github.com/Sifr-Dev/Aion.git
cd Aion
npm ci
npm run build
```

`npm ci` installs the workspace and its native SQLite dependency. Build output
goes to each package's `dist/` directory. The root package is private and is
not published.

## Quick start

The quick start creates a temporary SQLite journal, runs a three-step checkout,
and prints the projected result and the journal it wrote:

```sh
npm run quickstart
```

Output from the run used for this README:

```text
run: quickstart-ord_1042
result: {"paymentId":"pay_ord_1042","tracking":"track_ord_1042"}
status: succeeded
journal: 9 events
  1  run.created
  2  run.started
  3  step.started validate-order
  4  step.succeeded validate-order
  5  step.started charge-card
  6  step.succeeded charge-card
  7  step.started ship-order
  8  step.succeeded ship-order
  9  run.succeeded
```

The source is [examples/quick-start.ts](examples/quick-start.ts). The core of it:

```ts
import { WorkflowRuntime, defineStep, defineWorkflow } from "@aion/core";
import { SqliteJournal } from "@aion/sqlite";

const charge = defineStep<{ orderId: string; amount: number }, { paymentId: string }>({
  name: "charge-card",
  needs: ["validate-order"],
  idempotencyKey: (input) => `charge:${input.orderId}`,
  retry: { attempts: 3, delayMs: 100 },
  execute: ({ input, idempotencyKey }) => {
    // The provider deduplicates on idempotencyKey.
    return { paymentId: `pay_${input.orderId}` };
  },
  compensate: ({ output }) => refund(output.paymentId),
});

const runtime = new WorkflowRuntime({
  journal: new SqliteJournal("./data/aion.db"),
  context: services,
});
runtime.registerWorkflow(checkoutWorkflow);
await runtime.recover();
```

## Crash recovery

`npm run crash:demo` starts a four-step workflow in one process, waits until
the payment effect exists, kills that process with `SIGKILL`, and starts a
fresh process that adopts the run. The complete transcript is in
[docs/verification.md](docs/verification.md). The journal around the kill:

```text
journal after the kill: 5 events
  1  run.created
  2  run.started
  3  step.started reserve-inventory attempt=1
  4  step.succeeded reserve-inventory attempt=1
  5  step.started charge-card attempt=1

phase 2: fresh worker adopts the run
  {"seq":6,"type":"step.interrupted","step":"charge-card","attempt":1}
  {"seq":7,"type":"step.started","step":"charge-card","attempt":2}
  {"seq":8,"type":"step.succeeded","step":"charge-card","attempt":2}
  {"seq":9,"type":"step.started","step":"ship-order","attempt":1}
  ...
  {"seq":13,"type":"run.succeeded"}

executions: {"reserve-inventory":1,"charge-card":2,"ship-order":1,"notify-customer":1}
appliedEffects: 1
```

`reserve-inventory` completed before the crash and was not executed by the new
worker. `charge-card` was interrupted after its external effect and was
executed again with the same idempotency key, so the effect was applied once.
The retry is visible in the journal as `step.interrupted` followed by a second
`step.started`.

## The journal

Every journal adapter stores the same event envelope:

| Field | Meaning |
| --- | --- |
| `seq` | Journal-local monotonically increasing sequence |
| `eventId` | Unique event identifier |
| `runId` | Workflow run identifier |
| `workflowName` | Workflow definition name |
| `type` | Event type |
| `at` | Millisecond timestamp |
| `data` | JSON-serializable payload |

`run.created` carries the workflow name, version, input and the step plan. The
plan records each step's dependencies, idempotency key, compensation presence,
side-effect flag, timer delay and signal name. Later events refer to steps by
name.

Run lifecycle events: `run.created`, `run.started`, `run.cancel_requested`,
`run.signaled`, `run.migrated`, `run.succeeded`, `run.failed`,
`run.cancelled`, `run.compensated`, `run.compensation_failed`.

Step events: `step.started`, `step.succeeded`, `step.failed`,
`step.interrupted`, `step.skipped`.

Compensation events: `compensation.started`, `compensation.step_started`,
`compensation.step_completed`, `compensation.step_failed`,
`compensation.step_interrupted`, `compensation.step_skipped`,
`compensation.completed`, `compensation.failed`.

Application events: `custom`, emitted by a step with `emit(name, payload)`.

Events are never updated or deleted by the runtime. Run state is derived by
folding the events in `seq` order. SQLite stores them in `aion_events` with a
JSON validity constraint; PostgreSQL stores them in `aion_events` with a JSONB
payload and run/type indexes. `IntegrityJournal` can wrap any adapter with a
SHA-256 chain and a durable head, so verification reports the exact broken
index and detects tail truncation.

## Guarantees

- **Journal before execution.** A step is not invoked until its
  `step.started` event is durable.
- **Outcome before dependents.** A dependency becomes eligible only after its
  success or skip is durable.
- **Completed steps are not replayed.** Their outputs come from the journal,
  so the step function does not run again.
- **Interrupted steps are explicit.** A start without an outcome becomes
  `step.interrupted`, with a retry decision and the same idempotency key. A
  crash does not consume the step's application retry budget.
- **Compensation is graph-aware.** Rollback runs in reverse dependency order
  and retries independently. An interrupted rollback is retried, never
  reported as complete.
- **Run identity is unique.** Journal adapters enforce `runId` uniqueness in
  the same transaction that writes `run.created`.
- **Ownership is fenced.** PostgreSQL and SQLite checks the lease fencing
  token when a worker appends, so a superseded worker cannot write an outcome
  after another worker adopts the run.
- **State transitions are JSON.** Inputs, outputs, signals and event payloads
  are validated before they enter the journal.

These are at-least-once guarantees for step code. External effects are
exactly-once only when the downstream system deduplicates on the supplied
idempotency key. That is the contract, and it is why every side-effecting step
should set one.

## What it does not do

- It does not make third-party effects exactly-once. A crash can happen after
  a provider applies an effect and before Aion records the outcome. The next
  attempt uses the same key; the provider must reject or collapse the
  duplicate.
- It does not provide distributed consensus. SQLite serialises writers on one
  file. PostgreSQL serialises through one database cluster. If that store is
  unavailable or split, Aion has no second consensus layer and no
  multi-region failover.
- It does not migrate in-flight runs automatically. A definition may opt in
  with `migratesFrom`, and adoption is refused when a live or compensable step
  is missing. Without that opt-in, the exact `name@version` must be deployed.
- It does not make a retried step deterministic. The journal preserves the
  output of an attempt that completed. If a step reads the clock, a random
  value or mutable external state and then fails, its next attempt may observe
  different values. Put such reads in durable inputs or completed steps.
- It does not compact history. Snapshots speed up reads, but events are never
  truncated, so storage grows with run length.
- It does not schedule outside UTC. Cron expressions are five-field and
  evaluated in UTC.
- It does not ship a hosted operations UI. The order-system console is a demo
  with a single operator token, not a multi-tenant product.
- It does not publish images, binaries, Helm charts or Terraform modules.

## Storage backends

| Backend | Use it for | Coordination |
| --- | --- | --- |
| `MemoryJournal` | tests and examples | none, in-process only |
| `SqliteJournal` | embedded apps, single node, demos | database file, WAL, immediate write transactions, leases and fencing |
| `PostgresJournal` | multiple workers, shared operations | one database cluster, advisory-locked migrations, leases and fencing |

SQLite lease expiry uses the database clock, not the worker's `Date.now()`.
PostgreSQL does the same with `statement_timestamp()`, so host clock skew
cannot steal a live lease.

## CLI

The `@aion/cli` workspace exposes `aion` after `npm run build`:

```sh
aion list --db ./data/aion.db
aion inspect checkout:ord_123 --db ./data/aion.db --events
aion start checkout --workflows ./dist/workflows.js --input '{"orderId":"ord_123"}'
aion signal checkout:ord_123 order.review --postgres "$DATABASE_URL" --payload '{"approved":true}'
aion worker --workflows ./dist/workflows.js --postgres "$DATABASE_URL" --metrics-port 9090
aion verify --db ./data/aion.db
aion export --db ./data/aion.db --out aion-events.json
```

The worker exposes `/health`, `/metrics` and `/runs` when `--metrics-port` is
set. `docs/operations.md` covers deployment shapes, recovery and operator
procedures.

## Architecture

```text
packages/core       workflow model, scheduler, replay projection, retries,
                    coordination, snapshots, integrity chain, memory journal
packages/sqlite     embedded SQLite journal adapter
packages/postgres   PostgreSQL journal with leases, fencing and migrations
packages/cli        operator CLI and rendering helpers
packages/bench      throughput, adoption and append benchmarks
examples/order-system  checkout demo, operations console, external-effect log
docs/               architecture, verification, limits, operations, benchmarks
```

Execution path: workflow definition, ready-set scheduler, lease and fencing
layer, append-only journal, projection, recovery scan. Recovery is not a
separate state machine; it runs the same scheduling loop over replayed state.
See [docs/architecture.md](docs/architecture.md).

## Verification

Run from a clean checkout:

```sh
npm ci
npm run lint
npm run typecheck
AION_POSTGRES_TEST_URL=postgres://user@127.0.0.1:5432/aion npm test
npm run build
npm run crash:demo
```

On Node 26.13.1 with PostgreSQL 18.7, `npm run lint`, `npm run typecheck`
and `npm run build` exit 0, and `npm test` runs **182 tests, 182 pass,
0 fail, 0 skipped** across six workspaces: bench 1, CLI 31, core 103, PostgreSQL 18, SQLite 26, order-system
demo 3. Without `AION_POSTGRES_TEST_URL` the same 182 tests are registered and
the 18 PostgreSQL cases report as skipped.

The crash proof is `packages/sqlite/test/process-crash.test.ts`; it kills a
real worker and asserts a single applied effect and a single execution of the
completed step. The deterministic replay tests are in
`packages/core/test/replay.test.ts`. [docs/verification.md](docs/verification.md)
explains what each test proves.

## Benchmarks

Workload: 100 concurrent runs of a 6-step DAG with parallel branches and
near-instant steps, so the numbers measure orchestration rather than
application work. Adoption drains 50 deferred runs with a fresh worker.
Environment: AMD Ryzen 7 7435HS, 15 GiB RAM, Linux, Node 26.13.1, PostgreSQL
18.7 on the same host.

| backend | runs/sec | steps/sec | run latency p50 | p95 |
| --- | --- | --- | --- | --- |
| memory | 592.5 | 3,554.8 | 112.44 ms | 114.82 ms |
| sqlite | 229.8 | 1,378.9 | 401.61 ms | 404.41 ms |
| postgres | 142.3 | 853.7 | 657.56 ms | 676.29 ms |

These are single-run observations on one host, used as regression baselines.
[docs/benchmarks.md](docs/benchmarks.md) has adoption and append latency,
methodology and reproduction steps.

## Limits

The design centre is a single durable store that every worker can reach.
SQLite covers one node. PostgreSQL covers one cluster. Aion does not attempt
to survive loss of that store, and it does not offer consensus across stores.
Replay can restore journaled state, but it cannot tell whether an external
effect happened during the crash window; the idempotency key is the only
defence. A retried step that depends on wall-clock time or randomness is not
deterministic. Storage grows with history because events are never truncated.
[docs/limits.md](docs/limits.md) covers each of these precisely.

## Documentation

- [Architecture](docs/architecture.md)
- [Verification](docs/verification.md)
- [Limits](docs/limits.md)
- [Operations](docs/operations.md)
- [Benchmarks](docs/benchmarks.md)
- [Core package](packages/core/README.md)
- [SQLite adapter](packages/sqlite/README.md)
- [PostgreSQL adapter](packages/postgres/README.md)
- [CLI](packages/cli/README.md)
- [Order-system demo](examples/order-system/README.md)

<p align="center"><picture><source media="(prefers-color-scheme: light)" srcset="assets/brand/lockup-horizontal-light.svg"><img src="assets/brand/lockup-horizontal-dark.svg" alt="Sifr" width="240"></picture><br><sub><a href="https://sifr.is-a.dev/p/aion/">Aion</a> · part of <a href="https://sifr.is-a.dev">Sifr</a> · <a href="assets/brand/README.md">Brand assets</a></sub></p>

## License

MIT. Copyright (c) 2026 Mohamed Salahy. See [LICENSE](LICENSE).

Author: Mohamed Salahy
