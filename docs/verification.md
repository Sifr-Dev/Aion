# Verification

Aion makes a narrow promise: a process can die at any point, and a different
process can rebuild the run from the journal without executing a completed step
again. The test suite checks that promise at two levels.

- Deterministic replay tests seed a journal with known events and assert what
  the scheduler does with them.
- Process crash tests start a real worker, kill it with `SIGKILL` inside the
  crash window, and finish the run from another process.

## Deterministic replay tests

File: `packages/core/test/replay.test.ts`.

Run:

```sh
npm test --workspace @aion/core
```

The two replay cases are:

1. **A completed step is not invoked again.** The journal is seeded with
   `run.created`, `run.started`, `step.started` and `step.succeeded` for a
   first step. A second step is left pending. After `recover()`, the runtime
   calls only the second step, projects the first step's output from the
   journal, and finishes the run. The first step's execute counter stays at
   zero.
2. **A start without an outcome is an interruption.** The journal is seeded
   with `step.started` for a step that has an idempotency key but no outcome.
   After `recover()`, the runtime appends `step.interrupted` with
   `retryable: true`, appends a second `step.started` with attempt 2, and
   passes the original idempotency key to the retry. The step executes once
   after recovery.

These tests are deterministic: they do not depend on a kill signal, process
scheduling or a wall-clock race. They pin the projection rules that the crash
test depends on.

## Process crash test

File: `packages/sqlite/test/process-crash.test.ts`.

Run:

```sh
npm test --workspace @aion/sqlite
```

The test uses a real SQLite file and two operating-system processes. The first
worker starts a four-step workflow:

| Step | Depends on | Behaviour |
| --- | --- | --- |
| `reserve-inventory` | none | writes an execution row, succeeds |
| `charge-card` | `reserve-inventory` | applies a keyed effect, then hangs before the outcome is journaled |
| `ship-order` | `charge-card` | writes an execution row, succeeds |
| `notify-customer` | `ship-order` | writes an execution row, succeeds |

The test waits until the payment effect row exists. It then sends `SIGKILL` to
the worker process group, which also stops the lease heartbeat. It asserts the
journal state before adoption:

- one `step.started` and one `step.succeeded` for `reserve-inventory`;
- one `step.started` and no `step.succeeded` for `charge-card`.

A second process opens the same database, registers the same workflow, and
calls `recover()`. When the lease expires, it adopts the run. The test asserts:

- the projected state before recovery has `reserve-inventory` as `succeeded`
  and `charge-card` as `running`;
- the final status is `succeeded`;
- `reserve-inventory` executed once across both processes;
- `charge-card` executed twice, once before the kill and once after adoption;
- the downstream effect table contains one row;
- the attempt table contains two rows for the same idempotency key;
- the journal contains `step.interrupted` before the second `step.started`;
- both `charge-card` starts carry the same idempotency key.

The PostgreSQL adapter has an equivalent test at
`packages/postgres/test/process-crash.test.ts`. It is skipped unless
`AION_POSTGRES_TEST_URL` is set.

## Crash transcript

`npm run crash:demo` is the readable form of the same scenario. It prints the
journal after the kill, every event appended by the adopting worker, and the
final counters.

```text
Aion crash reclamation demo
run id: demo-d5b53270
database: /home/sifr/.cache/aion-tmp/aion-crash-demo-2M3MUA/journal.db

phase 1: worker pid 3988652 started
payment effect applied; the worker is hanging before journaling the outcome
phase 1: worker killed with SIGKILL

journal after the kill: 5 events
  1  run.created
  2  run.started
  3  step.started reserve-inventory attempt=1
  4  step.succeeded reserve-inventory attempt=1
  5  step.started charge-card attempt=1
projected status: running
projected steps: {"reserve-inventory":"succeeded","charge-card":"running","ship-order":"pending","notify-customer":"pending"}

phase 2: fresh worker adopts the run
replay-before: {"eventCount":5,"status":"running","steps":{"reserve-inventory":"succeeded","charge-card":"running","ship-order":"pending","notify-customer":"pending"}}
  {"seq":6,"type":"step.interrupted","step":"charge-card","attempt":1}
  {"seq":7,"type":"step.started","step":"charge-card","attempt":2}
  {"seq":8,"type":"step.succeeded","step":"charge-card","attempt":2}
  {"seq":9,"type":"step.started","step":"ship-order","attempt":1}
  {"seq":10,"type":"step.succeeded","step":"ship-order","attempt":1}
  {"seq":11,"type":"step.started","step":"notify-customer","attempt":1}
  {"seq":12,"type":"step.succeeded","step":"notify-customer","attempt":1}
  {"seq":13,"type":"run.succeeded"}

result:
{
  "status": "succeeded",
  "steps": {
    "reserve-inventory": "succeeded",
    "charge-card": "succeeded",
    "ship-order": "succeeded",
    "notify-customer": "succeeded"
  },
  "executions": {
    "charge-card": 2,
    "notify-customer": 1,
    "reserve-inventory": 1,
    "ship-order": 1
  },
  "appliedEffects": 1,
  "chargeAttempts": 2
}

proof: reserve-inventory ran once, charge-card ran twice with the same idempotency key, one payment effect exists.
```

Read the sequence carefully. The adopting worker appends no event for
`reserve-inventory`: the step is already `succeeded`, so its code is not
called. The crash window is visible as `step.started charge-card attempt=1`
without a matching outcome, followed by `step.interrupted` and a fresh
`step.started` at attempt 2. The effect row count stays at one because both
attempts used the same idempotency key.

## Full suite

Run from a clean checkout:

```sh
npm ci
npm run lint
npm run typecheck
AION_POSTGRES_TEST_URL=postgres://user@127.0.0.1:5432/aion npm test
npm run build
npm run crash:demo
```

On Node 26.13.1 with PostgreSQL 18.7:

| Workspace | Tests |
| --- | --- |
| bench | 1 |
| CLI | 31 |
| core | 103 |
| PostgreSQL | 18 |
| SQLite | 26 |
| order-system demo | 3 |
| **total** | **182** |

All 182 pass with no skips when `AION_POSTGRES_TEST_URL` is set. Without it,
the same 182 tests are registered and the 18 PostgreSQL cases report as
skipped. `npm run lint`, `npm run typecheck` and `npm run build` exit 0.

The process crash test needs permission to spawn child processes. It uses a
temporary directory, kills its own worker group, and removes the database on
exit. It does not touch an existing database.

## What the tests do not prove

The crash test proves the journal and replay path for one process and one
store. It does not prove behaviour under:

- loss or corruption of the store itself;
- a downstream system that ignores the idempotency key;
- a step that applies an effect without a key;
- a non-deterministic step whose second attempt observes different external
  state;
- network partitions between workers and PostgreSQL;
- long-running soak or fault-injection matrices.

Those are limits of the design and of the current test suite, not hidden
assumptions. `docs/limits.md` describes the consequences.
