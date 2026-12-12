<div dir="rtl" align="right">

<p align="center"><img src="assets/brand/product.svg" alt="Aion" width="64" height="64"></p>

# Aion

[English](README.md) | **العربية**

[![TypeScript](https://img.shields.io/badge/TYPESCRIPT-3178c6?style=for-the-badge&logo=typescript&logoColor=white&labelColor=1b1f27)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/NODE-22%20%7C%2026-5fa04e?style=for-the-badge&logo=nodedotjs&logoColor=white&labelColor=1b1f27)](https://nodejs.org/)
[![CI](https://github.com/Sifr-Dev/Aion/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Aion/actions/workflows/ci.yml)

Aion تنفيذ متين (durable execution) لسير عمل TypeScript يجب أن يصمد أمام انهيار
العملية وإعادة المحاولة والفشل الجزئي. كل انتقال حالة في الخطوة يُكتب في سجل
بالإلحاق فقط قبل أن يُعتد به. بعد الانهيار يعيد عامل آخر تشغيل السجل، فيتخطى
الخطوات المنتهية، ويعيد الخطوات المتقطعة بالمفتاح نفسه لعدم التكرار، وينفّذ
التعويضات بترتيب عكسي للتبعيات.

المشروع موجّه إلى مهندسي الخدمات الخلفية الذين يديرون بالفعل عمليات متعددة
الخطوات على Node ويحتاجون إلى أن تكتمل العملية أو تتراجع بأمان عندما تموت
العملية بين نداءين خارجيين. يشمل ذلك مسارات الدفع والشراء، وتنفيذ الطلبات،
وتجهيز الموارد، وتسجيل العملاء، وأي مهمة لا يجوز أن تخصم فيها إعادة المحاولة
من البطاقة مرتين. يعمل Aion مدمجًا على عقدة واحدة عبر SQLite، أو موزعًا بين
عدة عمال عبر PostgreSQL.

Aion مكتبة وواجهة سطر أوامر، وليس خدمة مستضافة. وهو ليس بديلًا مباشرًا عن
Temporal. الحزم ذات النطاق في هذا المستودع هي أسماء مساحات عمل، ولا يوجد
أي نشر على مستودع حزم بعد. التثبيت من المستودع نفسه.

يتطلب Node 22.5 أو أحدث. تغطي CI الإصدارين 22 و26. التخزين: سجل في الذاكرة،
وسجل SQLite، وسجل PostgreSQL.

## ما هو Aion

سير العمل رسم بياني موجّه غير دوري (DAG) من الخطوات المكتوبة الأنواع، وله
إصدار. التشغيل هو تنفيذ واحد لهذا الرسم على مدخل JSON. تعلن كل خطوة تبعياتها،
وسياسة إعادة المحاولة، والمهلة، ومفتاح عدم التكرار، والتعويض الاختياري، وهل
تنتج تأثيرًا خارجيًا مرئيًا.

لا يعتبر وقت التشغيل الحالة في الذاكرة مصدرًا للحقيقة. قبل تنفيذ الخطوة يصبح
حدث `step.started` دائمًا. وبعد عودتها يصبح ناتجها دائمًا. عندها فقط تصبح
الخطوة التابعة مؤهلة. يمكن لعملية أخرى قراءة السجل، وبناء الحالة نفسها،
ومتابعة التنفيذ من آخر حدث دائم.

تُكتب خطة الخطوات مرة واحدة في `run.created`. تعتمد الإعادة على هذه الخطة، لا
على شكل الكود المنشور حينها. الخطوة المكتملة يُقرأ ناتجها من السجل ولا تُستدعى
مرة أخرى. والخطوة التي لها حدث بداية بلا نتيجة تُعامل على أنها متقطعة وتُعاد
بمفتاح عدم التكرار المسجّل في الخطة.

## التثبيت من المستودع

```sh
git clone https://github.com/Sifr-Dev/Aion.git
cd Aion
npm ci
npm run build
```

يثبّت `npm ci` مساحات العمل واعتماد SQLite الأصلي. يذهب ناتج البناء إلى مجلد
`dist/` داخل كل حزمة. الحزمة الجذرية خاصة وغير منشورة.

## البدء السريع

ينشئ المثال سجل SQLite مؤقتًا، ويشغّل عملية شراء من ثلاث خطوات، ثم يطبع الحالة
النهائية والسجل الذي كتبه:

```sh
npm run quickstart
```

المخرجات من التشغيل الفعلي:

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

المصدر الكامل في [examples/quick-start.ts](examples/quick-start.ts). جوهره:

```ts
import { WorkflowRuntime, defineStep, defineWorkflow } from "@aion/core";
import { SqliteJournal } from "@aion/sqlite";

const charge = defineStep<{ orderId: string; amount: number }, { paymentId: string }>({
  name: "charge-card",
  needs: ["validate-order"],
  idempotencyKey: (input) => `charge:${input.orderId}`,
  retry: { attempts: 3, delayMs: 100 },
  execute: ({ input, idempotencyKey }) => {
    // مزوّد الدفع يزيل التكرار اعتمادًا على idempotencyKey.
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

## استرداد الانهيار

يشغّل `npm run crash:demo` سير عمل من أربع خطوات في عملية واحدة، وينتظر حتى
يُنشأ تأثير الدفع، ثم يقتل العملية بـ `SIGKILL`، ويبدأ عملية جديدة تتبنى التشغيل.
النص الكامل في [docs/verification.md](docs/verification.md). السجل حول لحظة
القتل:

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

أكملت `reserve-inventory` عملها قبل الانهيار، ولم يعِد العامل الجديد تنفيذها.
أما `charge-card` فقطعت بعد إنشاء تأثيرها الخارجي، فأُعيد تنفيذها بالمفتاح نفسه،
فبقي التأثير واحدًا. تظهر إعادة المحاولة في السجل كحدث `step.interrupted` يتبعه
حدث `step.started` ثانٍ.

## سجل الأحداث

يخزّن كل محول للسجل الغلاف نفسه:

| الحقل | المعنى |
| --- | --- |
| `seq` | تسلسل متزايد داخل السجل |
| `eventId` | معرّف فريد للحدث |
| `runId` | معرّف تشغيل سير العمل |
| `workflowName` | اسم تعريف سير العمل |
| `type` | نوع الحدث |
| `at` | طابع زمني بالمللي ثانية |
| `data` | حمولة قابلة للتسلسل بصيغة JSON |

يحمل `run.created` اسم سير العمل وإصداره والمدخل وخطة الخطوات. تسجّل الخطة
تبعيات كل خطوة ومفتاح عدم التكرار ووجود التعويض وعلامة التأثير الخارجي وتأخير
المؤقت واسم الإشارة. أما الأحداث اللاحقة فتشير إلى الخطوات بأسمائها.

أحداث دورة التشغيل: `run.created` و`run.started` و`run.cancel_requested`
و`run.signaled` و`run.migrated` و`run.succeeded` و`run.failed` و`run.cancelled`
و`run.compensated` و`run.compensation_failed`.

أحداث الخطوات: `step.started` و`step.succeeded` و`step.failed`
و`step.interrupted` و`step.skipped`.

أحداث التعويض: `compensation.started` و`compensation.step_started`
و`compensation.step_completed` و`compensation.step_failed`
و`compensation.step_interrupted` و`compensation.step_skipped`
و`compensation.completed` و`compensation.failed`.

أحداث التطبيق: `custom`، وتُصدرها الخطوة عبر `emit(name, payload)`.

لا يعدّل وقت التشغيل الأحداث ولا يحذفها. تُشتق حالة التشغيل بطيّ الأحداث بترتيب
`seq`. يخزّنها SQLite في جدول `aion_events` مع قيد يتحقق من صحة JSON، ويخزّنها
PostgreSQL في `aion_events` بحمولة JSONB وفهارس للتشغيل والنوع. ويمكن تغليف أي
محول بـ `IntegrityJournal` لإضافة سلسلة SHA-256 ورأس دائم، فيبلّغ التحقق عن
الفهرس المكسور بدقة ويكشف حذف ذيل السجل.

## الضمانات

- **السجل قبل التنفيذ.** لا تُستدعى الخطوة قبل أن يصبح حدث `step.started` دائمًا.
- **النتيجة قبل التبعيات.** لا تصبح التبعية مؤهلة قبل أن تصبح نتيجتها أو
  تخطيها دائمًا.
- **الخطوات المكتملة لا تُعاد.** ناتجها يأتي من السجل، فلا تُنفّذ الدالة مرة أخرى.
- **الانقطاع صريح.** بداية بلا نتيجة تتحول إلى `step.interrupted` مع قرار إعادة
  المحاولة والمفتاح نفسه. ولا يستهلك الانهيار ميزانية إعادة المحاولة الخاصة
  بالتطبيق.
- **التعويض يعرف الرسم البياني.** يجري التراجع بترتيب عكسي للتبعيات، ويعيد
  المحاولة باستقلال. التعويض المتقطع يُعاد ولا يُبلَّغ عنه كمكتمل.
- **هوية التشغيل فريدة.** تفرض محولات السجل تفرد `runId` في المعاملة نفسها التي
  تكتب فيها `run.created`.
- **الملكية محمية بالتسييج.** يتحقق SQLite وPostgreSQL من رمز التسييج (fencing
  token) عند إلحاق العامل، فلا يستطيع عامل مُستبدل كتابة نتيجة بعد تبنّي عامل آخر.
- **الانتقالات بصيغة JSON.** تُتحقق المدخلات والمخرجات والإشارات وحمولات الأحداث
  قبل دخولها السجل.

هذه ضمانات تنفيذ مرة واحدة على الأقل (at-least-once) لكود الخطوة. التأثيرات
الخارجية تصبح مرة واحدة بالضبط فقط عندما يزيل النظام اللاحق التكرار بالمفتاح
الممرر. هذا هو العقد، ولهذا يجب أن تحدّد كل خطوة ذات تأثير خارجي مفتاحًا.

## ما لا يفعله

- لا يجعل تأثيرات الأطراف الثالثة مرة واحدة بالضبط. قد يقع الانهيار بعد أن يطبّق
  المزوّد التأثير وقبل أن يسجّل Aion النتيجة. تستخدم المحاولة التالية المفتاح
  نفسه، وعلى المزوّد أن يرفض التكرار أو يدمجه.
- لا يوفّر إجماعًا موزعًا (distributed consensus). يسلسل SQLite الكتابة على ملف
  واحد، ويسلسل PostgreSQL عبر عنقود قاعدة بيانات واحد. إذا تعطل ذلك المخزن أو
  انقسم، فلا توجد طبقة إجماع ثانية ولا تحويل بين مناطق.
- لا يهاجر التشغيلات الجارية تلقائيًا. يمكن للتعريف أن يعلن `migratesFrom`،
  ويُرفض التبني إذا غابت خطوة حية أو قابلة للتعويض. وبدون هذا الإعلان يجب نشر
  `name@version` نفسه.
- لا يجعل الخطوة المعادة حتمية. يحفظ السجل ناتج المحاولة التي اكتملت. وإذا قرأت
  الخطوة الساعة أو قيمة عشوائية أو حالة خارجية متغيرة ثم فشلت، فقد ترى المحاولة
  التالية قيمًا مختلفة. ضع هذه القراءات في مدخلات دائمة أو في خطوات مكتملة.
- لا يضغط التاريخ. تُسرّع اللقطات القراءة، لكن الأحداث لا تُقتطع أبدًا، فينمو
  التخزين مع طول التشغيل.
- لا يجدول خارج UTC. تعبيرات cron من خمسة حقول وتُقيَّم بتوقيت UTC.
- لا يوفّر واجهة عمليات مستضافة. لوحة نظام الطلبات عرض توضيحي برمز مشغّل واحد،
  وليست منتجًا متعدد المستأجرين.
- لا ينشر صورًا أو ملفات تنفيذية أو مخططات Helm أو وحدات Terraform.

## خلفيات التخزين

| الخلفية | الاستخدام | التنسيق |
| --- | --- | --- |
| `MemoryJournal` | الاختبارات والأمثلة | لا يوجد، داخل العملية فقط |
| `SqliteJournal` | التطبيقات المدمجة، عقدة واحدة، العروض | ملف قاعدة، WAL، معاملات كتابة فورية، leases وتسييج |
| `PostgresJournal` | عدة عمال، عمليات مشتركة | عنقود قاعدة واحد، ترحيلات بقفل استشاري، leases وتسييج |

يستخدم SQLite ساعة قاعدة البيانات لانتهاء الـ lease، لا ساعة `Date.now()` في
العامل. ويفعل PostgreSQL الشيء نفسه عبر `statement_timestamp()`، فلا يستطيع
انحراف ساعة المضيف سرقة lease حي.

## واجهة سطر الأوامر

توفّر مساحة `@aion/cli` الأمر `aion` بعد `npm run build`:

```sh
aion list --db ./data/aion.db
aion inspect checkout:ord_123 --db ./data/aion.db --events
aion start checkout --workflows ./dist/workflows.js --input '{"orderId":"ord_123"}'
aion signal checkout:ord_123 order.review --postgres "$DATABASE_URL" --payload '{"approved":true}'
aion worker --workflows ./dist/workflows.js --postgres "$DATABASE_URL" --metrics-port 9090
aion verify --db ./data/aion.db
aion export --db ./data/aion.db --out aion-events.json
```

يكشف العامل المسارات `/health` و`/metrics` و`/runs` عند تمرير `--metrics-port`.
ويغطي [docs/operations.md](docs/operations.md) أشكال النشر والاسترداد وإجراءات
المشغّل.

## البنية

```text
packages/core       نموذج سير العمل، المجدوِل، إسقاط الإعادة، إعادة المحاولة،
                    التنسيق، اللقطات، سلسلة السلامة، سجل الذاكرة
packages/sqlite     محول سجل SQLite مدمج
packages/postgres   سجل PostgreSQL مع leases وfencing وترحيلات
packages/cli        واجهة سطر أوامر المشغّل ومساعدات العرض
packages/bench      قياسات الإنتاجية والتبني والإلحاق
examples/order-system  عرض الشراء، لوحة العمليات، سجل التأثيرات الخارجية
docs/               المعمارية، التحقق، الحدود، العمليات، القياسات
```

مسار التنفيذ: تعريف سير العمل، مجدوِل المجموعة الجاهزة، طبقة lease والتسييج،
سجل الإلحاق فقط، الإسقاط، فحص الاسترداد. الاسترداد ليس آلة حالة منفصلة؛ بل يشغّل
حلقة الجدولة نفسها على الحالة المعاد بناؤها. راجع
[docs/architecture.md](docs/architecture.md).

## التحقق

من نسخة نظيفة:

```sh
npm ci
npm run lint
npm run typecheck
AION_POSTGRES_TEST_URL=postgres://user@127.0.0.1:5432/aion npm test
npm run build
npm run crash:demo
```

على Node 26.13.1 مع PostgreSQL 18.7، تنتهي `npm run lint` و`npm run typecheck`
و`npm run build` بالرمز 0، ويشغّل `npm test` **182 اختبارًا، 182 ناجحًا،
0 فاشل، 0 متخطى** عبر ست مساحات عمل:
bench 1، وCLI 31، وcore 103، وPostgreSQL 18، وSQLite 26، وعرض نظام الطلبات 3.
وبدون `AION_POSTGRES_TEST_URL` تُسجَّل الاختبارات الـ182 نفسها وتُبلَّغ اختبارات
PostgreSQL الـ18 على أنها متخطاة.

إثبات الانهيار هو `packages/sqlite/test/process-crash.test.ts`؛ يقتل عاملًا
حقيقيًا ويتحقق من تأثير واحد ومن تنفيذ واحد للخطوة المكتملة. واختبارات الإعادة
الحتمية في `packages/core/test/replay.test.ts`. ويشرح
[docs/verification.md](docs/verification.md) ما يثبته كل اختبار.

## القياسات

الحمل: 100 تشغيل متزامن لرسم DAG من ست خطوات بفروع متوازية وخطوات شبه فورية،
لذلك تقيس الأرقام كلفة التنسيق لا عمل التطبيق. ويستنزف التبني 50 تشغيلًا مؤجلًا
بعامل جديد. البيئة: AMD Ryzen 7 7435HS، و15 GiB من الذاكرة، وLinux، وNode
26.13.1، وPostgreSQL 18.7 على المضيف نفسه.

| الخلفية | تشغيل/ث | خطوة/ث | زمن التشغيل p50 | p95 |
| --- | --- | --- | --- | --- |
| ذاكرة | 592.5 | 3,554.8 | 112.44 ms | 114.82 ms |
| sqlite | 229.8 | 1,378.9 | 401.61 ms | 404.41 ms |
| postgres | 142.3 | 853.7 | 657.56 ms | 676.29 ms |

هذه ملاحظات تشغيل واحد على مضيف واحد، تُستخدم خطوط أساس للانحدار.
[docs/benchmarks.md](docs/benchmarks.md) يضم زمن التبني والإلحاق والمنهجية
وخطوات إعادة الإنتاج.

## الحدود

مركز التصميم هو مخزن دائم واحد يصل إليه كل العمال. يغطي SQLite عقدة واحدة،
ويغطي PostgreSQL عنقودًا واحدًا. لا يحاول Aion الصمود أمام فقدان ذلك المخزن،
ولا يقدّم إجماعًا بين مخازن متعددة. تستعيد الإعادة الحالة المسجلة، لكنها لا
تستطيع معرفة هل وقع التأثير الخارجي أثناء نافذة الانهيار؛ مفتاح عدم التكرار هو
الدفاع الوحيد. والخطوة المعادة التي تعتمد على ساعة الحائط أو العشوائية ليست
حتمية. وينمو التخزين مع التاريخ لأن الأحداث لا تُقتطع.
[docs/limits.md](docs/limits.md) يشرح كل حد بدقة.

## المراجع

- [المعمارية](docs/architecture.md)
- [التحقق](docs/verification.md)
- [الحدود](docs/limits.md)
- [العمليات](docs/operations.md)
- [القياسات](docs/benchmarks.md)
- [حزمة core](packages/core/README.md)
- [محول SQLite](packages/sqlite/README.md)
- [محول PostgreSQL](packages/postgres/README.md)
- [واجهة سطر الأوامر](packages/cli/README.md)
- [عرض نظام الطلبات](examples/order-system/README.md)

<p align="center"><picture><source media="(prefers-color-scheme: light)" srcset="assets/brand/lockup-horizontal-light.svg"><img src="assets/brand/lockup-horizontal-dark.svg" alt="Sifr" width="240"></picture><br><sub><a href="https://sifr.is-a.dev/p/aion/">Aion</a> · part of <a href="https://sifr.is-a.dev">Sifr</a> · <a href="assets/brand/README.md">Brand assets</a></sub></p>

## الترخيص

MIT. حقوق النشر (c) 2026 Mohamed Salahy. راجع [LICENSE](LICENSE).

المؤلف: Mohamed Salahy

</div>
