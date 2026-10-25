[English](../verification.md) | **العربية**

# التحقق

وعد Aion محدد: يمكن للعملية أن تموت في أي لحظة، ويمكن لعملية أخرى أن تعيد بناء
التشغيل من السجل دون تنفيذ خطوة مكتملة مرة أخرى. تتحقق الاختبارات من هذا الوعد
على مستويين:

- اختبارات إعادة حتمية تبذر السجل بأحداث معروفة وتتحقق مما يفعله المجدوِل بها؛
- اختبارات انهيار عملية تشغّل عاملًا حقيقيًا، وتقتله بـ `SIGKILL` داخل نافذة
  الانهيار، وتكمل التشغيل من عملية أخرى.

## اختبارات الإعادة الحتمية

الملف: `packages/core/test/replay.test.ts`.

```sh
npm test --workspace @aion/core
```

الحالتان:

1. **الخطوة المكتملة لا تُستدعى مرة أخرى.** يُبذر السجل بـ `run.created`
   و`run.started` و`step.started` و`step.succeeded` للخطوة الأولى، وتبقى
   الخطوة الثانية معلقة. بعد `recover()` يستدعي وقت التشغيل الخطوة الثانية
   فقط، ويقرأ ناتج الأولى من السجل، وينهي التشغيل. يبقى عداد تنفيذ الخطوة
   الأولى صفرًا.
2. **البداية بلا نتيجة انقطاع.** يُبذر السجل بـ `step.started` لخطوة لها مفتاح
   عدم تكرار وبلا نتيجة. بعد `recover()` يضيف وقت التشغيل `step.interrupted`
   مع `retryable: true`، ثم `step.started` ثانيًا برقم المحاولة 2، ويمرر مفتاح
   عدم التكرار الأصلي إلى المحاولة. تُنفذ الخطوة مرة واحدة بعد الاسترداد.

هذه الاختبارات حتمية، ولا تعتمد على إشارة قتل أو جدولة عملية أو سباق ساعة.
وتثبت قواعد الإسقاط التي يعتمد عليها اختبار الانهيار.

## اختبار انهيار العملية

الملف: `packages/sqlite/test/process-crash.test.ts`.

```sh
npm test --workspace @aion/sqlite
```

يستخدم الاختبار ملف SQLite حقيقيًا وعمليتين في نظام التشغيل. يبدأ العامل الأول
سير عمل من أربع خطوات:

| الخطوة | تعتمد على | السلوك |
| --- | --- | --- |
| `reserve-inventory` | لا شيء | تكتب صف تنفيذ وتنجح |
| `charge-card` | `reserve-inventory` | تطبق تأثيرًا بمفتاح، ثم تعلق قبل تسجيل النتيجة |
| `ship-order` | `charge-card` | تكتب صف تنفيذ وتنجح |
| `notify-customer` | `ship-order` | تكتب صف تنفيذ وتنجح |

ينتظر الاختبار حتى يوجد صف تأثير الدفع. ثم يرسل `SIGKILL` إلى مجموعة عملية
العامل، فتتوقف أيضًا نبضة الـ lease. ويتحقق من حالة السجل قبل التبني:

- `step.started` واحدة و`step.succeeded` واحدة لـ `reserve-inventory`؛
- `step.started` واحدة بلا `step.succeeded` لـ `charge-card`.

تفتح عملية ثانية قاعدة البيانات نفسها، وتسجل سير العمل نفسه، وتستدعي
`recover()`. عندما ينتهي الـ lease تتبنى التشغيل. ويتحقق الاختبار من:

- الحالة المُسقطة قبل الاسترداد تجعل `reserve-inventory` في حالة `succeeded`
  و`charge-card` في حالة `running`؛
- الحالة النهائية `succeeded`؛
- `reserve-inventory` نُفذت مرة واحدة عبر العمليتين؛
- `charge-card` نُفذت مرتين، مرة قبل القتل ومرة بعد التبني؛
- جدول التأثير الخارجي يحتوي صفًا واحدًا؛
- جدول المحاولات يحتوي صفين بالمفتاح نفسه؛
- السجل يحتوي `step.interrupted` قبل `step.started` الثاني؛
- بدايتا `charge-card` تحملان مفتاح عدم التكرار نفسه.

يوجد اختبار مكافئ لمحول PostgreSQL في
`packages/postgres/test/process-crash.test.ts`، ويُتخطى ما لم يُضبط
`AION_POSTGRES_TEST_URL`.

## نص الانهيار

يعرض `npm run crash:demo` الصورة المقروءة من السيناريو نفسه: السجل بعد القتل،
وكل حدث يضيفه العامل المتبني، والعدادات النهائية. النص الكامل الإنجليزي في
`docs/verification.md`. جوهره:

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

لاحظ أن العامل المتبني لا يضيف أي حدث لـ `reserve-inventory`: الخطوة
`succeeded` بالفعل، فلا يُستدعى كودها. وتظهر نافذة الانهيار كـ
`step.started charge-card attempt=1` بلا نتيجة، يتبعها `step.interrupted` ثم
بداية جديدة برقم المحاولة 2. ويبقى عدد صفوف التأثير واحدًا لأن المحاولتين
استخدمتا المفتاح نفسه.

## المجموعة الكاملة

من نسخة نظيفة:

```sh
npm ci
npm run lint
npm run typecheck
AION_POSTGRES_TEST_URL=postgres://user@127.0.0.1:5432/aion npm test
npm run build
npm run crash:demo
```

على Node 26.13.1 مع PostgreSQL 18.7:

| مساحة العمل | الاختبارات |
| --- | --- |
| bench | 1 |
| CLI | 31 |
| core | 103 |
| PostgreSQL | 18 |
| SQLite | 26 |
| عرض نظام الطلبات | 3 |
| **المجموع** | **182** |

تنجح الاختبارات الـ182 كلها بلا تخطٍ عند ضبط `AION_POSTGRES_TEST_URL`.
وبدونها تُسجل الاختبارات نفسها وتُبلغ حالات PostgreSQL الـ18 على أنها متخطاة.
وتنتهي `npm run lint` و`npm run typecheck` و`npm run build` بالرمز 0.

يحتاج اختبار انهيار العملية صلاحية إنشاء عمليات فرعية. يستخدم مجلدًا مؤقتًا،
ويقتل مجموعة عمله، ويحذف قاعدة البيانات عند الخروج. لا يلمس قاعدة بيانات
قائمة.

## ما لا تثبته الاختبارات

يثبت اختبار الانهيار مسار السجل والإعادة لعملية واحدة ومخزن واحد. لا يثبت
السلوك في الحالات التالية:

- فقدان المخزن نفسه أو تلفه؛
- نظام لاحق يتجاهل مفتاح عدم التكرار؛
- خطوة تطبق تأثيرًا بلا مفتاح؛
- خطوة غير حتمية ترى حالة خارجية مختلفة في المحاولة الثانية؛
- انقسام الشبكة بين العمال وPostgreSQL؛
- اختبارات تحمّل طويلة أو مصفوفات حقن أخطاء.

هذه حدود التصميم والمجموعة الحالية، وليست افتراضات مخفية. ويشرح
`docs/limits.md` عواقبها.
