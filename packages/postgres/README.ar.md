<div dir="rtl" align="right">

[English](README.md) | **العربية**

# @aion/postgres

محول سجل PostgreSQL لعمال Aion الموزعين.

```ts
import { PostgresJournal } from "@aion/postgres";
import { WorkflowRuntime } from "@aion/core";

const journal = new PostgresJournal(process.env.DATABASE_URL!);
const runtime = new WorkflowRuntime({
  journal,
  context: services,
  leaseTtlMs: 10_000,
});

runtime.registerWorkflow(checkoutWorkflow);
await runtime.recover();
```

## الجداول

يدير المحول ثلاثة جداول:

- `aion_events`: سجل أحداث JSONB غير قابل للتغيير
- `aion_runs`: تفرّد معرّف التشغيل داخل معاملة
- `aion_leases`: ملكية العامل وfencing tokens

الترحيلات متكررة آمنة ومحمية بقفل PostgreSQL استشاري.

## السلامة الموزعة

تُحصل leases التشغيل ذرّيًا في عبارة `INSERT ... ON CONFLICT DO UPDATE` واحدة. تحمل كتابات تنفيذ العامل رمز fencing الخاص بالـ lease وتتحقق منه داخل المعاملة نفسها التي تُدرج الحدث. لا يستطيع عامل مستبدَل كتابة نتائج بعد أن يتولى خليفته الملكية.

يُحسب انتهاء الـ lease من `statement_timestamp()` في قاعدة البيانات، لا من `Date.now()` في العميل. لذلك يتفق كل العمال على ما إذا كان lease حيًّا: لا يستطيع عامل ساعته متقدمة سرقة lease حيّ، ولا يستطيع عامل ساعته متأخرة الاحتفاظ بمنتهٍ بعد مدته. قيم `expiresAt` التي يرجعها المحول هي مللي ثانية epoch بساعة قاعدة البيانات.

## الاختبارات

تحتاج مجموعة الاختبارات خادم PostgreSQL وتُتخطى عند غياب `AION_POSTGRES_TEST_URL`:

```bash
AION_POSTGRES_TEST_URL=postgres://postgres:aion@localhost:5432/aion \
  npm test --workspace @aion/postgres
```

شغّلها مقابل قاعدة بيانات مخصصة للمجموعة. تتشارك الاختبارات مخططًا واحدًا وتفترض أنه لا يحوي إلا تشغيلاتها. إضافة إلى ذلك، يشغّل `test/process-crash.test.ts` عملية عامل حقيقية ويقتلها بـ `SIGKILL`، لذا يحتاج صلاحية إنشاء عمليات فرعية.

## واجهة سطر الأوامر

```bash
aion worker --workflows ./dist/workflows.js --postgres "$DATABASE_URL" --metrics-port 9090
aion leases --postgres "$DATABASE_URL"
```

## الترخيص

MIT. حقوق النشر (c) 2026 Mohamed Abdullah Salahi. راجع [LICENSE](LICENSE).

</div>
