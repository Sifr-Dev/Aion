<div dir="rtl" align="right">

[English](README.md) | **العربية**

# @aion/cli

واجهة سطر أوامر عمليات لسير عمل Aion.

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

يضيف `list` و`inspect` **طورًا** تشغيليًا فوق الحالة المخزنة
(`executing`، `awaiting_retry`، `awaiting_timer`، `awaiting_signal`،
`runnable`، `cancel_requested`، `compensating`، `blocked`، `terminal`)، بحيث يمكن
التمييز بين تشغيل `running` ينتظر موافقة بشرية وآخر ينفّذ فعلًا أو عالق دون عامل.

ينتظر `recover` التشغيلات المتبناة فقط حتى تنتهي أو تتوقف على مدخل خارجي، ثم يخرج بالرمز `0`
للتوقف الصحي وبالرمز `1` لحالات `failed` أو `compensation_failed` أو التشغيلات
التي ما زالت تتحرك عند انتهاء `--recover-timeout`.

استخدم PostgreSQL للعمال الموزعين:

```bash
aion worker \
  --workflows ./dist/workflows.js \
  --postgres "$DATABASE_URL" \
  --lease-ttl 10000 \
  --metrics-port 9090
```

يعرض العامل `/health` و`/metrics` (صيغة Prometheus النصية) و`/runs` على localhost عند ضبط `--metrics-port`.

يجب أن تصدّر وحدات سير العمل `workflows` أو مصفوفة سير عمل أو تعريف سير عمل افتراضيًا.

## الترخيص

MIT. حقوق النشر (c) 2026 Mohamed Abdullah Salahi. راجع [LICENSE](LICENSE).

</div>
