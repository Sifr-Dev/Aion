**English** | [العربية](README.ar.md)

# @aion/cli

Operations CLI for Aion workflows.

```bash
aion list --db ./aion.db
aion inspect <run-id> --db ./aion.db --events
aion start checkout@1 --workflows ./dist/workflows.js --input '{"orderId":"ord_1"}' --wait
aion signal <run-id> order.review --payload '{"approved":true}'
aion cancel <run-id> --workflows ./dist/workflows.js
aion recover --workflows ./dist/workflows.js
aion worker --workflows ./dist/workflows.js
aion leases --db ./aion.db
aion export --db ./aion.db --out events.json
```

`list` and `inspect` add an operator **phase** on top of the stored status
(`executing`, `awaiting_retry`, `awaiting_timer`, `awaiting_signal`,
`runnable`, `cancel_requested`, `compensating`, `blocked`, `terminal`), so a
`running` run waiting for a human approval is distinguishable from one that is
actually executing or stuck without a worker.

`recover` waits for adopted runs only until they finish or park on external
input, then exits `0` for healthy parking and `1` for `failed`,
`compensation_failed`, or runs still moving when `--recover-timeout` expires.

Use PostgreSQL for distributed workers:

```bash
aion worker \
  --workflows ./dist/workflows.js \
  --postgres "$DATABASE_URL" \
  --lease-ttl 10000 \
  --metrics-port 9090
```

The worker exposes `/health`, `/metrics` (Prometheus text format), and `/runs` on localhost when `--metrics-port` is set.

Workflow modules must export `workflows`, a workflow array, or a default workflow definition.

## License

MIT. Copyright (c) 2026 Mohamed Abdullah Salahi. See [LICENSE](LICENSE).
