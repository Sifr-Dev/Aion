<div dir="rtl" align="right">

[English](README.md) | **العربية**

# @aion/sqlite

محول سجل SQLite لـ Aion.

```ts
import { SqliteJournal } from "@aion/sqlite";
import { WorkflowRuntime } from "@aion/core";

const journal = new SqliteJournal("./aion.db");
const runtime = new WorkflowRuntime({ journal, context: services });
```

تُخزَّن الأحداث في جدول `aion_events` بالإضافة فقط. تستخدم الإضافات المجمّعة معاملات فورية، وتتحقق SQLite من الحمولات كـ JSON. يفرض `aion_runs` تفرّد معرّفات التشغيل، وينفّذ `aion_leases` عقد lease/fencing نفسه الموجود في محول PostgreSQL.

## ملكية lease وسلطة الساعة

يُقيَّم انتهاء الـ lease مقابل ساعة SQLite نفسها (`unixepoch('subsec')`)، لا مقابل `Date.now()` في عملية العامل. لذلك لا يستطيع مضيف ساعته متقدمة سرقة lease حيّ، ولا يستطيع مضيف ساعته متأخرة الاحتفاظ بـ lease منتهٍ بعد مدته. يجري الحصول على الـ lease في معاملة `BEGIN IMMEDIATE` واحدة، فلا يمكن أن يتداخل قراءة-فحص-كتابة مع حصول اتصال آخر.

## الخيارات

```ts
const journal = new SqliteJournal({
  filename: "./aion.db",
  // Milliseconds to wait for the write lock before failing with SQLITE_BUSY.
  // Defaults to better-sqlite3's 5000ms; use 0 to fail fast.
  busyTimeoutMs: 5000,
  // Reuse an existing connection. A supplied connection is not closed by
  // journal.close(), mirroring PostgresJournal's `pool` option.
  database: existingDatabase,
});
```

تُرجع كتابات الفشل التراجع فقط عندما تكون المعاملة ما زالت مفتوحة، فيصل الخطأ الأصلي (مثل `SQLITE_FULL` عند امتلاء القرص، الذي تُرجع SQLite تراجعه تلقائيًا) إلى المستدعي بدلًا من استبداله بخطأ تراجع ثانوي.

## الاختبارات

يشغّل `npm test` كل شيء مقابل قواعد SQLite داخل العملية ولا يحتاج خدمات خارجية. بعض اختبارات التنازع تشغّل عملية ابن قصيرة العمر لحجز قفل الكتابة (`test/lock-holder.cjs`).

يستخدم المحول `better-sqlite3`، وهو عميل SQLite مدمج ناضج. يناسب النشر المدمج والعروض وعقد الحوسبة الطرفية والاختبارات والخدمات وحيدة العقدة. أما نشر عدة عمال بتوسع أفقي فينبغي أن يستخدم `@aion/postgres`.

## الترخيص

MIT. حقوق النشر (c) 2026 Mohamed Abdullah Salahi. راجع [LICENSE](LICENSE).

</div>
