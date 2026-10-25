# Limits

Aion is honest about the boundary between durable execution and the rest of a
distributed system. The journal makes workflow state durable and replayable. It
does not make external effects transactional, and it does not turn one database
into a consensus system.

## One durable store

Every worker that owns a run must reach the same journal. There is one store:

- one SQLite database file for a single node;
- one PostgreSQL cluster for multiple workers;
- one in-memory journal for tests and examples.

SQLite serialises writers on the file. PostgreSQL serialises through one
primary and its transaction log. Aion has no second consensus layer, no
cross-store replication protocol and no multi-region failover. If the store is
unavailable, work stops until it returns. If the store is lost, the journal is
lost with it. Backup, replication and failover are properties of the database
deployment, not of Aion.

Two separate Aion deployments with two separate stores have two separate
truths. They do not coordinate leases, run IDs or schedules across stores.

## Replay cannot observe the external world

Replay reconstructs state from events. It does not query payment providers,
inventory systems or email services to learn what happened during a crash. The
journal records what the worker observed before it died. If a process applied an
external effect and died before recording the outcome, the journal contains a
`step.started` with no result. Replay knows the step is ambiguous. It does not
know whether the effect exists.

The recovery rule follows from that:

```text
step.started exists
AND no outcome event exists
AND no live task owns the step
=> journal step.interrupted and retry
```

The retry uses the same idempotency key. A downstream system that honours the
key collapses the duplicate. A downstream system that ignores it will apply the
effect again. Aion cannot enforce the downstream contract.

For the same reason, replay cannot recover a side effect whose idempotency key
changed between attempts. Keys are derived from the run and step plan and are
recorded at `run.created`; changing the key function in a later deployment does
not change the key of an existing run.

## Exactly-once is not a property of this layer

Aion provides at-least-once execution of step code. An interrupted step can run
more than once. The guarantee is:

- completed steps are not executed again during replay;
- interrupted steps are executed again with the same key;
- the journal never reports a step complete without its outcome event.

That is not exactly-once execution. Exactly-once effects require one of:

- a downstream system that deduplicates on the key and returns the original
  result;
- a transactional outbox that writes the effect and the journal in one local
  transaction when both live in the same database;
- an external coordinator that participates in a two-phase protocol.

Aion does not provide the outbox or the coordinator. A step can call
`emit` to record a custom event, but that event and the external call are not
one atomic transaction.

## Non-deterministic steps

The journal preserves the output of a step that completed. It does not
re-execute that step to reproduce the output. A step that failed is retried by
calling its function again.

A retried step can therefore observe different values if it reads:

- wall-clock time;
- `Math.random()` or a UUID generator;
- mutable application state;
- an external service whose data changed;
- environment variables that changed between deployments.

The first attempt may have applied an effect based on one value, and the second
attempt may apply a different effect based on another value. The idempotency key
prevents a duplicate for the same logical operation, but it cannot make two
different operations equivalent.

The safe pattern is to make the value part of durable input, or to compute it in
a completed step and read it from `outputs` in later steps. A step that must be
replayable should be a pure function of its input, its dependency outputs and
its durable context.

Timers and signals are durable: their deadlines and payloads are journaled.
They do not remove non-determinism from user code that reads other sources.

## Leases are not consensus

Leases and fencing tokens prevent two workers from owning the same run at the
same time, assuming the database enforces the transaction correctly. They do
not provide leader election for arbitrary work, and they do not protect against
a database that accepts two conflicting writes.

Lease acquisition and fenced appends depend on the store's isolation and clock:

- SQLite uses its own clock and immediate write transactions;
- PostgreSQL uses `statement_timestamp()` and row locks.

If the store's clock jumps, lease expiry can move earlier or later. If the store
loses durability guarantees, fencing cannot recover them.

## Worker adoption is not instant

A crashed worker's lease remains until it expires or is released. The runtime
polls for orphaned runs, and recovery can add up to a lease TTL plus one polling
interval before another worker adopts the run. The defaults are a ten-second
lease and roughly one-second polling. A graceful shutdown releases the lease
immediately, so planned deploys are faster than crashes.

Adoption latency is a liveness cost, not a correctness cost. The run remains
durable while it waits.

## History grows without compaction

Events are append-only and are never truncated by the runtime. Snapshots store
a materialized state and a tail position, which keeps read cost proportional to
the tail, but the snapshot is additive. Every event remains in the journal for
audit and replay.

A long-lived run with many retries, signals or child steps accumulates storage.
Retention, archival and deletion are deployment decisions. Aion does not ship a
compaction tool that rewrites history or re-anchors the integrity chain.

## Schedules are UTC only

Cron expressions are five-field and evaluated in UTC. There are no per-schedule
time zones, daylight-saving adjustments or pause and resume controls. A schedule
that must follow a local calendar has to encode that logic in the workflow
input or in the cron expression.

Deterministic window IDs make concurrent schedule attempts safe, but they do not
make a schedule fire exactly once at a wall-clock instant. Workers still need to
be running to start a window, and `catchupWindows` bounds how far back a late
worker can backfill.

## JavaScript cancellation is cooperative

A timeout or cancellation aborts an `AbortSignal`. It cannot stop synchronous
JavaScript or a native call that ignores the signal. A worker that is shutting
down waits for a bounded grace period, then abandons non-cooperative tasks.
Fencing turns their late journal writes into rejected no-ops, but the external
effect may still happen after the run has moved on.

Steps that perform IO should pass the signal to the HTTP client, database
driver, subprocess or SDK. The framework cannot enforce that.

## Integrity is tamper evidence, not prevention

`IntegrityJournal` chains events with SHA-256 and stores a durable head. It can
detect a modified event, a removed event or a truncated tail when verification
runs. It does not prevent a writer with database access from rewriting the
whole chain and the head together. It is an audit aid, not an access-control
system.

## Operational surface

The order-system console is a demo. It has a single operator token and no
multi-tenant isolation. The CLI exposes run inspection, signals, cancellation,
recovery, verification and export, but there is no hosted control plane, no
authentication layer and no per-tenant quota model.

Metrics are Prometheus text endpoints on the worker. Tracing spans and
OpenTelemetry exemplars are not emitted.

## Benchmarks are regression baselines

The numbers in `docs/benchmarks.md` come from one host, one run per backend and
a synthetic DAG with near-instant steps. They measure orchestration cost. They
are not a capacity plan for a specific application, and they do not include
network distance to a managed PostgreSQL instance, disk contention from other
processes or the cost of real step code.
