<div dir="rtl" align="right">

[English](README.md) | **العربية**

# @aion/core

بدائيات التنفيذ المتين الأساسية لـ Aion.

## الصادرات

- `defineStep`: تعريف خطوة واحدة مكتوبة الأنواع
- `defineWorkflow`: تعريف DAG مُصدَّر من الخطوات
- `defineTimerStep`: تعريف خطوة تأخير دائمة
- `defineSignalStep`: تعريف خطوة انتظار إشارة دائمة
- `WorkflowRuntime`: جدولة التشغيلات وتنفيذها وإرسال الإشارات وإلغاؤها واستردادها وفحصها
- `MemoryJournal`: سجل مؤقت للاختبارات
- مساعدات الإسقاط والتحقق وإعادة المحاولة وlease والأخطاء

## مثال أدنى

```ts
import { defineStep, defineWorkflow, MemoryJournal, WorkflowRuntime } from "@aion/core";

const charge = defineStep<{ amount: number }, string>({
  name: "charge",
  retry: { attempts: 3, delayMs: 100 },
  execute: ({ input, idempotencyKey }) => payments.charge(idempotencyKey!, input.amount),
  compensate: ({ output, idempotencyKey }) => payments.refund(idempotencyKey!, output),
});

const workflow = defineWorkflow({
  name: "billing",
  version: 1,
  steps: [charge],
});

const runtime = new WorkflowRuntime({ journal: new MemoryJournal(), context: {} });
const handle = await runtime.runWorkflow(workflow, { amount: 4200 });
console.log(await handle.result);
```

## بدائيات التنسيق

- `delayMs` ينتظر بشكل دائم دون استهلاك سعة العامل
- `waitForSignal` ينتظر `runtime.signalRun`
- `when` يتجاوز الفروع شرطيًا
- `startChildWorkflow` يبدأ تشغيلًا فرعيًا حتميًا أو يعيد الارتباط به
- `schedule` ينشئ تشغيلات فاصلة ثابتة آمنة من التكرار عبر العمال الموزعين

استخدم `@aion/sqlite` للتخزين الدائم المدمج أو `@aion/postgres` للعمال الموزعين.

## الترخيص

MIT. حقوق النشر (c) 2026 Mohamed Abdullah Salahi. راجع [LICENSE](LICENSE).

</div>
