<div dir="rtl" align="right">

<p align="center">
  <img src="assets/negative-mark.svg" alt="Negative" width="64" height="64">
</p>

[English](README.md) | **العربية**

# Aion

**تنفيذ متين (durable execution) لسير عمل TypeScript متعدد الخطوات، يجب أن ينجو من الانهيار وإعادة المحاولة والفشل الجزئي.**

[![TypeScript](https://img.shields.io/badge/TYPESCRIPT-3178c6?style=for-the-badge&logo=typescript&logoColor=white&labelColor=1b1f27)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/NODE-22%20%7C%2026-5fa04e?style=for-the-badge&logo=nodedotjs&logoColor=white&labelColor=1b1f27)](https://nodejs.org/)
[![CI](https://github.com/Sifr-Dev/Aion/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Aion/actions/workflows/ci.yml)

## نظرة عامة

Aion وقت تشغيل بلغة TypeScript لسير العمل الذي ينفّذ عدة تأثيرات خارجية ويجب ألا يفسد حالة العمل إذا مات أحد العمليات في منتصف الطريق. كل انتقال حالة لخطوة يُضاف إلى سجل دائم (journal) قبل اعتباره صحيحًا؛ ويمكن لعامل (worker) آخر إعادة تشغيل السجل، وتجاوز الخطوات المكتملة، وإعادة محاولة الخطوات المتقطعة بالمفتاح نفسه لعدم التكرار (idempotency key)، وتشغيل التعويضات (compensations) بترتيب عكسي للتبعيات. هو إطار عمل بنيوي شبيه بالإنتاج، وليس ادعاءً بمضاهاة أنظمة ناضجة مثل Temporal.

## الإمكانات الحالية

- **مخططات DAG مكتوبة الأنواع مع فروع متوازية وتخطيط حتمي.** الدليل: `packages/core/src/runtime.ts`، `packages/core/test/runtime.test.ts`، `packages/core/test/advanced-runtime.test.ts`.
- **سجل بالإضافة فقط وحالة مشتقة من الإعادة**، بما في ذلك استرداد الخطوات المتقطعة بين `step.started` ونتيجتها. الدليل: `packages/core/src/projection.ts`، `packages/sqlite/test/sqlite-journal.test.ts` (`recovers an interrupted run from a reopened SQLite journal`).
- **إعادة محاولة بتراجع ثابت/أسي مع تشتيت، ومهلات لكل خطوة، وإلغاء مع نشر إشارة الإجهاض، ومفاتيح عدم تكرار، وتعويض saga.** الدليل: `packages/core/src/backoff.ts`، `packages/core/test/runtime.test.ts`، `packages/core/test/coordination.test.ts`.
- **إشارات ومؤقتات دائمة وخطوات شرطية وسير عمل فرعية وجداول cron بمعرّفات نوافذ حتمية.** الدليل: `packages/core/src/cron.ts`، `packages/core/test/coordination.test.ts`، `packages/core/test/cron.test.ts`.
- **سجل PostgreSQL لعدة عمال، مع leases مدعومة بقاعدة البيانات وfencing tokens ترفض كتابات العمال المستبدَلين.** الدليل: `packages/postgres/src/postgres-journal.ts`، `packages/postgres/test/postgres-journal.test.ts`، `packages/postgres/test/lease-clock.test.ts`.
- **سجل SQLite للنشر المدمج وحيد العقدة**، بما في ذلك سلامة العمليات المتقاطعة ورفض التشغيلات المكررة. الدليل: `packages/sqlite/src/sqlite-journal.ts`، `packages/sqlite/test/sqlite-journal.test.ts`، `packages/sqlite/test/integrity-chain.test.ts`.
- **إثبات حقيقي لانهيار عملية:** يُقتل عامل بـ `SIGKILL` بعد تأثير خارجي وقبل تسجيل النتيجة؛ فتبنّى عملية مستقلة التشغيل ويوجد التأثير مرة واحدة بالضبط. الدليل: `packages/postgres/test/process-crash.test.ts`، `packages/postgres/test/crash-worker.ts`.
- **تاريخ مقاوم للتلاعب عبر SHA-256** فوق أي سجل، مع تحقق يبلّغ عن الفهرس المكسور بدقة. الدليل: `packages/core/src/integrity.ts`، `packages/core/test/integrity.test.ts`، `packages/postgres/test/integrity-chain.test.ts`.
- **لقطات (snapshots) للتشغيلات الطويلة:** حالة مُجسَّدة مع طيّ الذيل، مع الحفاظ على السجل بالإضافة فقط. الدليل: `packages/core/test/snapshot.test.ts`، `packages/sqlite/test/snapshot.test.ts`، `packages/postgres/test/snapshot.test.ts`.
- **واجهة سطر أوامر للمشغّل** لأوامر `start` و`list` و`inspect` و`signal` و`cancel` و`query` و`export` و`recover` و`verify` و`leases` و`next` و`worker`، إضافة إلى جدولة النوافذ عبر العامل، ومقاييس Prometheus ونقاط فحص الصحة. الدليل: `packages/cli/src/cli.ts`، `packages/cli/test/cli.e2e.test.ts`، `packages/core/test/metrics.test.ts`.
- **نموذج نظام طلبات قابل للتنفيذ** بدفع متقلب وتراجع ومهلة ومراجعة يدوية وأدلة تأثير خارجي. الدليل: `examples/order-system/`، `examples/order-system/test/services.test.ts`.

## التثبيت

يتطلب Node.js 22.5 أو أحدث (تغطي CI الإصدارين 22 و26) وnpm.

```sh
git clone https://github.com/Sifr-Dev/Aion.git
cd Aion
npm install
```

للبناء المطابق للقفل (كما في CI):

```sh
npm ci
```

## البدء السريع

```sh
git clone https://github.com/Sifr-Dev/Aion.git
cd Aion
npm install
npm test
npm run build
npm run demo        # http://localhost:4173
```

تُفعَّل اختبارات PostgreSQL عند توجيه المجموعة إلى قاعدة بيانات:

```sh
AION_POSTGRES_TEST_URL=postgres://user@127.0.0.1:5432/aion npm test
```

بدون هذا المتغير تُبلَّغ مجموعات PostgreSQL على أنها متخطاة (skipped) بدلًا من النجاح الصامت.

## الاستخدام

### سير عمل بسيط مع ذاكرة مؤقتة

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

### تخزين دائم بـ SQLite

```ts
import { SqliteJournal } from "@aion/sqlite";
import { WorkflowRuntime } from "@aion/core";

const journal = new SqliteJournal("./data/aion.db");
const runtime = new WorkflowRuntime({ journal, context: services, concurrency: 8 });
runtime.registerWorkflow(checkoutWorkflow);
await runtime.recover();
```

### عمال موزعون بـ PostgreSQL

```ts
import { PostgresJournal } from "@aion/postgres";

const journal = new PostgresJournal(process.env.DATABASE_URL!);
const runtime = new WorkflowRuntime({
  journal,
  context: services,
  leaseTtlMs: 10_000,
});
runtime.registerWorkflow(checkoutWorkflow);
await runtime.recover();
```

### جدولة التشغيل بدلًا من تنفيذه فورًا

```ts
await runtime.startWorkflow(checkoutWorkflow, input, {
  runId: `checkout:${input.orderId}`,
  defer: true,
});
```

ثم يتولى عامل الأمر:

```sh
aion worker --workflows ./dist/workflows.js --db ./data/aion.db
```

### إشارة موافقة بشرية

```sh
aion signal checkout:ord_123 order.review \
  --postgres "$DATABASE_URL" \
  --payload '{"approved":true,"reviewer":"ops@example.com"}'
```

### فحص وتشخيص

```sh
aion list --db ./data/aion.db
aion inspect checkout:ord_123 --db ./data/aion.db --events
aion query checkout:ord_123 orderStatus --workflows ./dist/workflows.js --db ./data/aion.db
aion leases --postgres "$DATABASE_URL"
aion verify --db ./data/aion.db
```

## البنية والتنفيذ

```text
packages/core       نموذج سير العمل، المجدوِل، إسقاط الإعادة، إعادة المحاولة،
                    التنسيق، اللقطات، سلسلة السلامة، سجل الذاكرة
packages/sqlite     محول سجل SQLite مدمج
packages/postgres   سجل PostgreSQL مع leases وfencing وترحيلات
packages/cli        واجهة سطر أوامر المشغّل (`aion`) ومساعدات العرض
packages/bench      قياسات إنتاجية وإدماج وإضافة قابلة للتكرار
examples/order-system  عرض سحب، لوحة عمليات، سجل تأثيرات خارجية
docs/               المعمارية والعمليات ومنهجية القياس
```

مسار التنفيذ: تعريف سير العمل ← مجدوِل المجموعة الجاهزة ← طبقة lease/fencing ← سجل بالإضافة فقط ← الإسقاط ← فحص الاسترداد. راجع [المعمارية](docs/ar/architecture.md).

الحلقات الأساسية:

- **السجل هو مصدر الحقيقة:** لا تُعدَّل حالة التشغيل في مكانها؛ تُشتق بإعادة تشغيل أحداث ثابتة.
- **الخطة تُسجَّل عند الإنشاء:** `run.created` يحمل خطة الخطوات، لذا لا تعتمد الإعادة على شكل الكود المنشور حاليًا.
- **كل محاولة صريحة:** يُسجَّل `step.started` قبل تنفيذ كود المستخدم، وتُسجَّل النتيجة بعد ملاحظتها.
- **الاسترداد إعادة تشغيل للحالة نفسها:** لا توجد مسار استرداد منفصل وغير مختبَر.

## مرجع الإعدادات وواجهات API

### `RuntimeOptions`

| الخيار | النوع | الافتراضي | المعنى |
| --- | --- | --- | --- |
| `journal` | `WorkflowJournal` | مطلوب | سجل الأحداث (ذاكرة أو SQLite أو PostgreSQL) |
| `context` | `Context` | مطلوب | كائن الخدمات الذي تمرره الخطوات |
| `concurrency` | `number` | `4` | أقصى خطوات أمامية متزامنة داخل التشغيل الواحد |
| `maxConcurrentSteps` | `number` | `100` | أقصى خطوات متزامنة عبر كل التشغيلات على العامل |
| `now` | `() => number` | `Date.now` | مصدر الوقت |
| `observers` | `RuntimeObserver[]` | `[]` | مراقبو الأحداث والحالات النهائية |
| `random` | `() => number` | `Math.random` | مصدر العشوائية للتشتيت |
| `workerId` | `string` | معرّف عشوائي | هوية العامل في leases |
| `leaseTtlMs` | `number` | `10000` | مدة lease بالمللي ثانية (حد أدنى 250) |
| `snapshotOnTerminal` | `boolean` | `false` | كتابة لقطة عند الحالة النهائية إن كان السجل يدعمها |

### `StepDefinition`

| الحقل | المعنى |
| --- | --- |
| `name` | اسم فريد داخل سير العمل |
| `needs` | أسماء الخطوات التي تعتمد عليها |
| `execute` | دالة التنفيذ؛ تستقبل `input` و`outputs` و`context` و`runId` و`attempt` و`idempotencyKey` و`signal` وغيرها |
| `compensate` | دالة التراجع الاختيارية |
| `retry` | `RetryPolicy` |
| `timeoutMs` | مهلة المحاولة |
| `idempotencyKey` | مفتاح ثابت أو دالة تولّده من المدخل |
| `delayMs` | تأخير دائم بعد اكتمال التبعيات |
| `waitForSignal` | اسم إشارة خارجية يجب وصولها قبل الأهلية |
| `when` | بوابة شرطية نقية |
| `sideEffect` | `false` للخطوات الحسابية/التحققية الصرفة |

وعلى مستوى `WorkflowDefinition`: `name` و`version` و`steps` و`validateInput` و`schedule` و`output` و`queries` و`migratesFrom`.

### `RetryPolicy`

| الحقل | الافتراضي | المعنى |
| --- | --- | --- |
| `attempts` | `1` | إجمالي المحاولات بما فيها الأولى |
| `delayMs` | `100` | التأخير الأولي |
| `strategy` | `"exponential"` | `"fixed"` أو `"exponential"` |
| `maxDelayMs` | `30000` | الحد الأعلى للتأخير |
| `jitter` | `true` | تشتيت عشوائي بين العمال |

### محولات السجل

`SqliteJournal(options | filename)`:

| الخيار | النوع | الافتراضي | المعنى |
| --- | --- | --- | --- |
| `filename` | `string` | مطلوب | مسار ملف SQLite |
| `database` | `better-sqlite3 Database` | — | اتصال قائم يُعاد استخدامه ولا يُغلق |
| `busyTimeoutMs` | `number` | `5000` | انتظار قفل الكتابة قبل `SQLITE_BUSY` |

يتوفر `SqliteJournal.memory()` لقاعدة داخل الذاكرة.

`PostgresJournal(options | connectionString)` يقبل `PoolConfig` من `pg`، أو `{ pool }` لإعادة استخدام مجمّع قائم. ينشئ الجداول `aion_events` و`aion_runs` و`aion_leases` ويطبّق ترحيلات متكررة آمنة تحت قفل استشاري.

### واجهة `WorkflowRuntime`

| الطريقة | المعنى |
| --- | --- |
| `registerWorkflow(definition)` | التحقق من التعريف وتسجيله |
| `startWorkflow(def, input, options)` | إنشاء تشغيل وإرجاع `runId` |
| `runWorkflow(def, input, options)` | إنشاء تشغيل وإرجاع `{ runId, result }` |
| `recover()` | تبنّي التشغيلات المؤجلة أو المتقطعة |
| `startDueScheduledWorkflows(now?)` | بدء نوافذ الجداول المستحقة |
| `signalRun(runId, name, payload)` | إشارة دائمة |
| `cancel(runId, reason?)` | إلغاء تعاوني |
| `getRun` / `getRunWithSnapshot` | قراءة الحالة |
| `snapshotRun(runId)` | كتابة لقطة |
| `queryWorkflow(runId, name)` | تنفيذ استعلام نقي |
| `getEvents(runId)` | أحداث التشغيل |
| `listRuns()` | ملخصات التشغيلات |
| `waitForRun(runId, timeoutMs?)` | انتظار الحالة النهائية |
| `close({ graceMs })` | تصريف محدود ثم إغلاق |

### واجهة سطر الأوامر `aion`

| الأمر | الاستخدام |
| --- | --- |
| `list` | `aion list [--db file]` |
| `inspect` | `aion inspect <run-id> [--db file] [--events]` |
| `start` | `aion start <workflow[@version]> --workflows module.js --input '{"json":true}' [--db file] [--wait]` |
| `cancel` | `aion cancel <run-id> [--workflows module.js] [--reason text]` |
| `signal` | `aion signal <run-id> <signal-name> [--payload '{"json":true}']` |
| `query` | `aion query <run-id> <query-name> --workflows module.js` |
| `recover` | `aion recover --workflows module.js [--recover-timeout ms] [--events]` |
| `worker` | `aion worker --workflows module.js [--postgres url] [--lease-ttl ms] [--metrics-port port] [--shutdown-grace ms] [--max-concurrent-steps n]` |
| `leases` | `aion leases [--db file] [--postgres url]` |
| `export` | `aion export [--db file] [--out file]` |
| `verify` | `aion verify [--db file] [--postgres url]` |
| `next` | `aion next "<cron>" [count]` |

`--db` افتراضيًا `./aion.db`. وحدة سير العمل يجب أن تصدّر `workflows` (مصفوفة) أو تعريفًا افتراضيًا.

### نقاط HTTP للعامل

عند تمرير `--metrics-port`:

| المسار | المحتوى |
| --- | --- |
| `GET /health` | هوية العامل وحيويته |
| `GET /metrics` | مقاييس Prometheus النصية |
| `GET /runs` | ملخصات JSON للتشغيلات |

### متغيرات البيئة

| المتغير | الاستخدام |
| --- | --- |
| `AION_POSTGRES_TEST_URL` | تفعيل مجموعات PostgreSQL في الاختبارات |
| `AION_OPERATOR_TOKEN` | رمز حامل للوحة عرض نظام الطلبات |
| `AION_TLS_KEY_FILE` / `AION_TLS_CERT_FILE` | تمكين TLS للعرض خارج loopback |
| `AION_DATA_DIR` | مسار بيانات عرض نظام الطلبات (افتراضي `.aion/`) |
| `PORT` / `HOST` | منفذ العرض ومضيفه (افتراضي `4173` و`127.0.0.1`) |
| `AION_BENCH_RUNS` / `AION_BENCH_ADOPT_RUNS` / `AION_BENCH_OUTPUT` | ضبط القياسات ومخرجاتها |

## الاختبارات والتحقق

نُفِّذت الأوامر التالية في 2026-11-29 على Linux x86-64 (Ryzen 7 7435HS، 16 خيطًا، 15 GiB RAM)، Node 26.13.1، npm 12.2.3، PostgreSQL 18.7:

```sh
npm ci
npm run typecheck
AION_POSTGRES_TEST_URL=postgres://sifr@127.0.0.1:55432/aion npm test
npm run build
```

النتائج المرصودة: `npm run typecheck` ينتهي بالرمز 0؛ `npm test` يشغّل **179 اختبارًا، 179 ناجحًا، 0 فاشل، 0 متخطى** عبر ست مساحات عمل (bench 1، CLI 31، core 101، PostgreSQL 18، SQLite 25، عرض نظام الطلبات 3)؛ `npm run build` ينتهي بالرمز 0. مجموعات PostgreSQL التي تتخطى بدون قاعدة بيانات عملت جميعها هنا. أما القياسات فراجع [منهجية القياس](docs/ar/benchmarks.md).

## استكشاف الأخطاء وإصلاحها

### اختبارات PostgreSQL تُبلَّغ كمتخطاة

هذا هو السلوك المقصود عند غياب `AION_POSTGRES_TEST_URL`. لا تعتبرها نجاحًا. شغّل قاعدة بيانات مخصصة للمجموعة ثم:

```sh
AION_POSTGRES_TEST_URL=postgres://postgres:aion@localhost:5432/aion npm test
```

### فشل تحميل `better-sqlite3`

الحزمة أصلية (native) وتحتاج سكربت تثبيت مسموحًا. تحقق من `npm install-scripts ls`، واسمح بها عند الحاجة، ثم أعد `npm ci`. في CI يعمل التثبيت ضمن Node 22 و26.

### فشل اختبار انهيار العملية

`packages/postgres/test/process-crash.test.ts` يشغّل عملية ابن ويقتلها بـ `SIGKILL`؛ يحتاج صلاحية إنشاء عمليات فرعية وقاعدة بيانات مخصصة. لا تعيد استخدام مخطط مشترك مع اختبارات أخرى.

### عامل لا يتبنّى تشغيلًا فور توقف عامل آخر

التبني يعتمد على دورة فحص استرداد كل ثانية تقريبًا، لذا قد يصل التأخير إلى مدة lease (افتراضي 10 ثوانٍ) زائد فاصل الفحص. استخدم `--lease-ttl` بحكمة، أو أغلق العامل بلطف (`SIGTERM`/`SIGINT`) لأن `runtime.close` يحرر lease فورًا.

### أوامر `start` أو `recover` لا تجد سير العمل

تأكد من تصدير الوحدة لـ `workflows` أو تعريف افتراضي، ومن تمرير `--workflows`، ومن تطابق `name@version` مع النسخة المسجلة. التشغيلات قيد التنفيذ تحتاج النسخة الدقيقة أو تعريفًا يعلن `migratesFrom`.

### فشل `aion verify`

`integrity FAILED at index N` يعني أن سلسلة SHA-256 مكسورة أو أن جزءًا من التاريخ حُذف. لا تحاول إصلاحه بكتابة أحداث جديدة؛ احتفظ بالسجل وحلّل النسخة الاحتياطية.

### تعارض المنافذ

العرض يستخدم `4173`، ومراقب المقاييس يستخدم المنفذ الممرر إلى `--metrics-port`. أوقف المستخدمَين أو غيّر المنفذ.

## القيود

- تنفيذ مرة واحدة على الأقل (at-least-once)؛ التأثيرات الخارجية لا تصبح مرة واحدة بالضبط. يجب أن تحترم الأنظمة اللاحقة مفتاح عدم التكرار الممرر.
- توجد إصدارات لتعريف سير العمل، لكن الترحيل التلقائي للتشغيلات الجارية بين الإصدارات غير منفّذ.
- اكتشاف العمال يعتمد على فحص استرداد دوري، ما يضيف نحو ثانية إلى زمن التبني.
- اللقطات إضافية؛ لا يُقتطع تاريخ الأحداث أبدًا، لذا ينمو التخزين مع طول التشغيل رغم بقاء القراءات رخيصة.
- جداول cron تُقيَّم بتوقيت UTC فقط؛ المناطق الزمنية لكل جدول غير مدعومة.
- لوحة العمليات تطبيق عرض، وليست واجهة منتج متعدد المستأجرين.
- لا توجد بعد اختبارات تحمّل طويلة أو مصفوفة حقن أخطاء أو قياس ضغط خلفي.

## خارطة الطريق (غير منفّذة)

- `LISTEN/NOTIFY` أو إيقاظ فك الترميز المنطقي لجدولة موزعة منخفضة التأخير.
- تقليم/ضغط اللقطات مع إعادة تثبيت السلسلة.
- إيقاف/استئناف الجداول ومناطق زمنية لكل جدول.
- امتدادات OpenTelemetry إلى جانب مقاييس Prometheus.
- وقت محاكاة حتمي وأداة اختبار فوضى.
- لوحة عمليات معبأة مع مصادقة.
- قوالب نشر Kubernetes وTerraform وPostgreSQL المُدار.
- كتابات سجل دفعية وضوابط ضغط خلفي.
- أدوات ترحيل لتطوّر تعريف سير العمل.

## الترخيص

**لا يُمنح أي ترخيص.** لا يحتوي هذا المستودع على ملف `LICENSE` ولا على أي بيان آخر — في البيانات الوصفية أو الشارة أو ملاحظة الإصدار أو بيان الحزمة — يمنح حقوق إعادة الاستخدام. جميع الحقوق محفوظة لصاحب حقوق النشر: النسخ أو التعديل أو إعادة التوزيع أو الترخيص من الباطن يحتاج إذنًا كتابيًا. على وجه الخصوص، هذا المشروع ليس مرخصًا بـ MIT حتى لو أظهره سرد دليل أو ماسح أو مجمّع على هذا النحو.

## روابط إنجليزية

- [README (English)](README.md)
- [Architecture](docs/architecture.md)
- [Operations](docs/operations.md)
- [Benchmark methodology](docs/benchmarks.md)
- [Core package](packages/core/README.md)
- [SQLite adapter](packages/sqlite/README.md)
- [PostgreSQL adapter](packages/postgres/README.md)
- [CLI](packages/cli/README.md)
- [Order-system demo](examples/order-system/README.md)

---

المؤلف: Mohamed Salahi

</div>
