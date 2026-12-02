# Benchmarks

Aion ships a reproducible benchmark harness in `packages/bench`. The numbers
below measure orchestration cost: journal writes, lease coordination,
scheduling and projection. Steps are near-instant so application work does not
hide framework overhead.

## Reproduce

```bash
npm ci
npm run build
npm run bench
```

PostgreSQL rows require a database:

```bash
docker run -d -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=aion -p 5432:5432 postgres:18-alpine
AION_POSTGRES_TEST_URL=postgres://postgres:postgres@localhost:5432/aion npm run bench
```

Scale with `AION_BENCH_RUNS` and `AION_BENCH_ADOPT_RUNS`. Raw JSON lands in
`packages/bench/bench-results.json`.

## Reference numbers

Measured on one Linux x86-64 host (Ryzen 7 7435HS, 16 threads, 15 GiB RAM),
Node 26.13.1, 100 concurrent runs per backend and 50 runs for adoption. The
workload is a 6-step DAG with parallel branches. PostgreSQL 18.7 ran on the
same host. Treat the values as a regression baseline, not as a universal
ceiling; absolute numbers move with hardware and database distance.

### Throughput

| backend | runs/sec | steps/sec | run latency p50 | run latency p95 |
| --- | --- | --- | --- | --- |
| memory | 592.5 | 3,554.8 | 112.44ms | 114.82ms |
| sqlite | 229.8 | 1,378.9 | 401.61ms | 404.41ms |
| postgres | 142.3 | 853.7 | 657.56ms | 676.29ms |

### Orphaned-run adoption

A fresh worker draining orphaned runs. This is the recovery cost when a node
dies.

| backend | runs | wall time | runs/sec |
| --- | --- | --- | --- |
| memory | 50 | 61.9ms | 807.3 |
| sqlite | 50 | 182.4ms | 274.1 |
| postgres | 50 | 290.3ms | 172.2 |

### Journal append latency

| backend | p50 | p95 | p99 |
| --- | --- | --- | --- |
| memory | 0ms | 0.01ms | 0.02ms |
| sqlite | 0.08ms | 0.11ms | 0.13ms |
| postgres | 0.92ms | 1.07ms | 1.25ms |

## Reading the numbers

- **Journal cost dominates orchestration.** Each step transition is one or more
  durable appends, so per-step overhead tracks the append latency of the
  backend. This is the price of crash safety: nothing is committed to memory
  without reaching the journal first.
- **Run latency has a scheduling floor.** The pump loop wakes on completion,
  timer and signal events rather than polling, but cross-run coordination still
  quantizes to millisecond-scale waits. Sub-10ms per-run latency is not the
  design target of a durable system.
- **PostgreSQL trades latency for horizontal scale.** A single-node SQLite file
  is faster because there is no network round trip. PostgreSQL is the backend
  that lets many workers share one truth with fenced writes.
- **Adoption is the recovery time.** When a worker dies, the replacement cost is
  the lease expiry wait plus drain time measured above, not a restore from
  backup.

## Process-level crash proof

`packages/sqlite/test/process-crash.test.ts` kills a real worker with `SIGKILL`
after its step applied an external effect but before the outcome reached the
journal, then has an independent process adopt the run.
`packages/postgres/test/process-crash.test.ts` does the same against a
PostgreSQL journal.

The tests assert:

- the run completes `succeeded`;
- the external effect exists exactly once in the downstream system;
- every execution attempt, before the kill and after adoption, used the same
  stable idempotency key;
- the completed step that preceded the crash was not executed again.

`npm run crash:demo` prints the SQLite transcript. `docs/verification.md`
explains the assertions and the replay tests.
