# Aion

**English** | [العربية](README.ar.md)

[![TypeScript](https://img.shields.io/badge/TYPESCRIPT-3178c6?style=for-the-badge&logo=typescript&logoColor=white&labelColor=1b1f27)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/NODE-22%20%7C%2026-5fa04e?style=for-the-badge&logo=nodedotjs&logoColor=white&labelColor=1b1f27)](https://nodejs.org/)
[![CI](https://github.com/Sifr-Dev/Aion/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Aion/actions/workflows/ci.yml)

Durable execution for TypeScript workflows that must survive crashes, retries
and partial failure. Every step is written to an append-only journal before it
counts. After a crash another worker replays the journal, skips finished steps,
retries interrupted ones with the same idempotency key, and runs compensations in
reverse order.

It is a prototype with a production-shaped design. It is not a replacement for
mature systems such as Temporal.

Requires Node 22.5 or newer; CI covers Node 22 and 26. Storage: in-memory,
SQLite and PostgreSQL journals.

## What it is

Aion is a TypeScript runtime for workflows that perform several external
effects and must not corrupt business state when a process dies halfway
through. Every step transition is appended to a durable journal before it is
treated as true; another worker can replay the journal, skip completed steps,
retry interrupted ones with the same idempotency key, and run compensations in
reverse dependency order.

## Current capabilities

- **Typed workflow DAGs with parallel branches and deterministic planning.**
- **Append-only journal and replay-derived state**, including recovery for steps
  interrupted between `step.started` and their outcome.
- **Retries with fixed/exponential backoff and jitter, per-step timeouts,
  cancellation with abort propagation, idempotency keys and saga
  compensation.**
- **Durable signals, timers, conditional steps, child workflows and cron
  schedules with deterministic window IDs.**
- **PostgreSQL journal for multiple workers, with database-backed leases and
  fencing tokens that reject writes from superseded workers.**
- **SQLite journal for embedded and single-node deployments**, including
  cross-process integrity and duplicate-run rejection.
- **Real process-crash proof**: a worker is killed with `SIGKILL` after an
  external effect but before recording the outcome; an independent process
  adopts the run and the effect exists exactly once.
- **SHA-256 tamper-evident history** over any journal, with verification that
  reports the exact broken index.
- **Snapshots for long-lived runs**: materialized state plus a tail fold, with
  the append-only history preserved.
- **Operator CLI** for start, list, inspect, signal, cancel, export, recover,
  schedule, worker and serve, plus Prometheus metrics and health endpoints.
- **Executable order-system demo** with flaky payment, rollback, timeout,
  manual review and external-effect evidence.

## Install

From source:

```sh
git clone https://github.com/Sifr-Dev/Aion.git
cd Aion
npm install
npm run build
```

## Quick start

```sh
npm test
npm run demo        # http://localhost:4173
```

PostgreSQL-backed tests are enabled by pointing the suite at a database:

```sh
AION_POSTGRES_TEST_URL=postgres://user@127.0.0.1:5432/aion npm test
```

Without that variable, the PostgreSQL suites report as skipped rather than
silently passing.

## Verification

```sh
npm ci
npm run typecheck
AION_POSTGRES_TEST_URL=postgres://sifr@127.0.0.1:55432/aion npm test
npm run build
AION_POSTGRES_TEST_URL=postgres://sifr@127.0.0.1:55432/aion npm run bench
```

`npm run typecheck` exits 0; `npm test` runs **179 tests, 179 pass,
0 fail, 0 skipped** across six workspaces (bench 1, CLI 31, core 101,
PostgreSQL 18, SQLite 25, order-system demo 3); `npm run build` exits 0.
The PostgreSQL suites that skip without a database all ran here.

These are Node test-runner cases, one per `test()` call. The PostgreSQL suites
register through `postgresTest`/`pgTest` aliases, so a plain grep for `test(`
finds 161 of the 179. Without `AION_POSTGRES_TEST_URL` the same 179 tests are
registered and the 18 PostgreSQL ones report as skipped.

## Architecture

```text
packages/core       workflow model, scheduler, replay projection, retries,
                    coordination, snapshots, integrity chain, memory journal
packages/sqlite     embedded SQLite journal adapter
packages/postgres   PostgreSQL journal with leases, fencing and migrations
packages/cli        operator CLI (`aion`) and rendering helpers
packages/bench      reproducible throughput, adoption and append benchmarks
examples/order-system  checkout demo, operations console, external-effect log
docs/               architecture, operations and benchmark methodology
```

Execution path: workflow definition → ready-set scheduler → lease/fencing layer
→ append-only journal → projection → recovery scan. See
[docs/architecture.md](docs/architecture.md).

## Benchmarks

Harness: `packages/bench/src/run.ts`, executed with `npm run bench`.
Workload: 100 concurrent runs of a 6-step DAG with parallel branches and
near-instant steps, so the numbers measure orchestration cost rather than
application work. Adoption: 50 deferred runs drained by a fresh worker.
Append latency: per journal append across the same run set. Absolute values are
single-run observations, not repeated trials.

Environment: AMD Ryzen 7 7435HS (16 threads), 15 GiB RAM, Linux 7.3.4, Node
26.13.1, SQLite via `better-sqlite3`, PostgreSQL 18.7 on the same host.

| backend | runs/sec | steps/sec | run latency p50 | p95 |
| --- | --- | --- | --- | --- |
| memory | 592.5 | 3,554.8 | 112.44 ms | 114.82 ms |
| sqlite | 229.8 | 1,378.9 | 401.61 ms | 404.41 ms |
| postgres | 142.3 | 853.7 | 657.56 ms | 676.29 ms |

Orphaned-run adoption (50 runs):

| backend | wall time | runs/sec |
| --- | --- | --- |
| memory | 61.9 ms | 807.3 |
| sqlite | 182.4 ms | 274.1 |
| postgres | 290.3 ms | 172.2 |

Journal append latency:

| backend | p50 | p95 | p99 |
| --- | --- | --- | --- |
| memory | 0 ms | 0.01 ms | 0.02 ms |
| sqlite | 0.08 ms | 0.11 ms | 0.13 ms |
| postgres | 0.92 ms | 1.07 ms | 1.25 ms |

Limitations: one host, one run per backend, local PostgreSQL over loopback, and
a synthetic DAG. These are regression baselines, not universal ceilings.

## Limitations

- At-least-once execution; third-party effects are not made exactly-once.
  Downstream systems must honour the supplied idempotency key.
- Workflow definition versioning exists, but automatic migration of in-flight
  runs across versions is not implemented.
- Worker discovery uses periodic recovery polling, adding up to roughly one
  second of adoption latency.
- Snapshots are additive; event history is never truncated, so storage grows
  with run length even though reads stay cheap.
- Cron schedules are evaluated in UTC only; per-schedule time zones are not
  supported.
- The operations console is a demo application, not a multi-tenant product UI.
- No large-scale soak, fault-injection matrix or backpressure benchmark yet.

## What it does not do

- `LISTEN/NOTIFY` or logical-decoding wakeups for low-latency distributed
  scheduling.
- Snapshot pruning/compaction with chain re-anchoring.
- Schedule pause/resume and per-schedule time zones.
- OpenTelemetry spans and exemplars in addition to Prometheus metrics.
- Deterministic simulation time and a chaos-test harness.
- Packaged operations dashboard with authentication.
- Kubernetes, Terraform and managed-PostgreSQL deployment templates.
- Batch journal writes and backpressure controls.
- Migration tooling for workflow definition evolution.

## License

**No licence is granted.** This repository has no `LICENSE` file and no other
statement — metadata, badge, release note or package manifest — grants reuse
rights. All rights are reserved by the copyright holder: copying, modifying,
redistributing or sublicensing this code needs written permission. In
particular, this project is not MIT-licensed even if a directory listing,
scanner or aggregator shows it as such.
