# Person 1 — Admin Data, Rule Engine & Core Backend (`/admin`)

> **هدفك:** بناء الصفحة الأولى **Full-Stack** (`/admin`) + الأساس المشترك للفريق (الـ Types، قاعدة البيانات، الحماية `403`، محرك القواعد `R1`–`R9`، ومحرك البحث والاقتباس من الدليل `registration-guide.md`).
>
> **الفرع (Git Branch):** `feat/admin-rules`
> **Stack:** Next.js (App Router + TypeScript) + `better-sqlite3` (أو JSON store في `data-store/` كخيار أسرع) + Tailwind CSS

---

## 1. الملفات اللي إلك فقط (ممنوع تعديل ملفات غيرك لتجنب الـ Merge Conflicts)

```text
src/
├── lib/
│   ├── types.ts                  # العقد المشترك لكل الفريق (أول شي ترفعه!)
│   ├── db.ts                     # التخزين المشترك (SQLite أو JSON file atomic store)
│   ├── auth.ts                   # Session/cookie بسيط + requireStudent() ترجع 403
│   ├── csv-parser.ts             # قراءة وفحص catalog.csv و timetable و report-sample
│   ├── rules.ts                  # محرك القواعد الحتمي R1–R9 (ممنوع الاعتماد على AI فيه!)
│   └── guide.ts                  # تطبيع عربي + بحث واستخراج اقتباس حرفي مع رقم المادة/الصفحة
├── app/
│   ├── admin/
│   │   └── page.tsx              # واجهة رفع البيانات + عرض الجداول + فاحص القواعد
│   └── api/
│       ├── auth/
│       │   └── route.ts          # POST تسجيل دخول طالب/أدمن تجريبي (Set-Cookie) + GET الحالي
│       └── admin/
│           ├── upload/route.ts   # POST رفع catalog أو timetable أو guide مع تحقق صارم
│           ├── dataset/route.ts  # GET إرجاع المواد والشعب والدليل الحالي (يقرؤه Person 2 & 3)
│           └── validate/route.ts # POST تجربة جدول على R1–R9 وإرجاع كل المخالفات
```

---

## 2. العقد المشترك (`src/lib/types.ts`) — ارفعه بأول 15 دقيقة!

```ts
export type Grade =
  | "A" | "A-" | "B+" | "B" | "B-" | "C+" | "C" | "C-" | "D+" | "D"
  | "F" | "W" | "I" | "IN_PROGRESS";

export interface Course {
  code: string;               // مثال: CS201
  name_en: string;
  name_ar?: string;
  credits: number;
  difficulty: number;         // 1 to 5 (صعب إذا 4 أو 5)
  prereqs: string[];          // أكواد المتطلبات السابقة
  coreqs: string[];           // أكواد المتطلبات المتزامنة
  bucket?: string;            // مثال: core | elective | university
}

export interface Section {
  id: string;                 // معرف فريد للشعبة
  course_code: string;
  section_no: string;
  days: string[];             // ["Sun","Tue","Thu"] أو [] إذا بدون وقت (تدريب/مشروع)
  start_min: number | null;   // بالدقائق من منتصف الليل (8:00 = 480) أو null إذا بدون وقت
  end_min: number | null;
  room: string;
  seats: number | null;       // 0 = ممتلئ، null = غير معروف (فاضي بالملف)
  offered: boolean;
}

export interface GuideArticle {
  article_no: number;
  page?: number;
  title: string;
  text: string;               // النص الأصلي حرفياً (ممنوع تعديله عند الاقتباس)
}

export interface GuideQuote {
  article_no: number;
  page?: number;
  quote: string;              // اقتباس حرفي word-for-word من الدليل
}

export interface RuleViolation {
  code: "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "R8" | "R9";
  course_code?: string;
  message_ar: string;
  message_en: string;
  source: GuideQuote;
}

export interface RuleResult {
  ok: boolean;
  violations: RuleViolation[];
  total_credits: number;
  hard_courses_count: number;
}

export interface StudentCourseRecord {
  code: string;
  name_raw?: string;
  grade: Grade;
  term?: string;
  counts_in_gpa: boolean;
  is_repeat?: boolean;
  unclear?: boolean;
}

export interface PlanState {
  student_id: string;
  confirmed: boolean;         // ممنوع استخدام الخطة قبل true
  gpa: number;
  completed_credits: number;
  required_credits?: number;  // مثال: 132 في report-sample
  on_probation: boolean;
  advisor_approved: boolean;
  completed_buckets?: Record<string, boolean>;
  courses: StudentCourseRecord[];
  unresolved_questions: {
    id: string;
    field: string;
    question_ar: string;
    question_en: string;
    options?: string[];
  }[];
}
```

---

## 3. القواعد التسعة الحتمية (`src/lib/rules.ts`) — دقة 100%

> **المرجع النهائي هو `guide/registration-guide.md`.** أي تعارض يحكمه الدليل!

| الكود | القاعدة | المادة بالدليل | ملاحظات تنفيذية مهمة |
| :--- | :--- | :--- | :--- |
| **R1** | المتطلب السابق ناجح بـ `D` أو أعلى | **6** | `F`, `W`, `I` لا تُحتسب. إذا كان `IN_PROGRESS` (تدرس) يُسمح **بشرط النجاح** مع ملاحظة واضحة للطالب (لا تعتبره خطأ حاسم في الاقتراح المشروط). |
| **R2** | المتطلب المتزامن مجتاز أو بنفس الجدول | **7** | افحص الأكواد الناجحة + أكواد الجدول المقترح. |
| **R3** | لا يوجد تعارض بين أي محاضرتين ولا بدقيقة واحدة | **9** | الشرط: نفس اليوم و `startA < endB && startB < endA`. الشعبة التي بدون وقت (`start_min === null`) **لا تتعارض مع شيء وممنوع حذفها!** |
| **R4** | `12` إلى `18` ساعة. على الإنذار (`on_probation`): حد أقصى `12`. من `19` إلى `21`: فقط بموافقة المرشد (`advisor_approved`) ومعدل `GPA >= 3.0` | **3, 4, 5** | أي طلب 24 ساعة أو 19 بدون شرط = رفض صريح. |
| **R5** | يوجد مقعد شاغر إذا كان الجدول يذكر المقاعد | **10** | `seats === 0` ← **مرفوض (ممتلئ)**. `seats === null` ← **مسموح (المقاعد غير محددة)**. |
| **R6** | المادة مطروحة هذا الفصل | **8** | انتبه لمطابقة المواد ذات **نفس الاسم وكود مختلف** (اربط بالاسم المطبع كخيار احتياطي ولا تقل "غير مطروحة" بدون فحص!). |
| **R7** | لا تُعاد مادة مجتازة إلا إذا كانت علامتها أقل من `C` | **12** | العلامات الأقل من `C` هي `C-`, `D+`, `D` (تأكد من نص المادة 12). |
| **R8** | شعبة واحدة فقط لكل مادة | **10** | امنع تكرار نفس `course_code` مرتين في نفس الجدول. |
| **R9** | حد أقصى مادتان صعبتان (`difficulty` 4 أو 5)، ومادة واحدة فقط على الإنذار | **11** | احسب عدد المواد المختلفة التي `difficulty >= 4`. |

**الدوال التي تصدرها للبقية (`export`):**
- `validateSchedule(sections: Section[], plan: PlanState, catalog: Course[], guide: GuideArticle[]): RuleResult`
- `checkCourseEligibility(course: Course, sections: Section[], plan: PlanState, guide: GuideArticle[])` (يستخدمها Person 2 & 3)

---

## 4. محرك الدليل والاقتباسات (`src/lib/guide.ts`)

1. يقرأ `guide/registration-guide.md` ويقسمه حسب **المواد (Articles 1..20)** مع حفظ **النص الأصلي حرفياً** ورقم المادة/الصفحة.
2. **دالة التطبيع العربي (`normalizeArabic(text)`):**
   - تحويل `أ / إ / آ` ← `ا`
   - تحويل `ة` ← `ه`
   - تحويل `ى` ← `ي`
   - إزالة التشكيل والـ Tatweel (`ـ`) والأرقام العربية `٠-٩` ← `0-9`
   - مثال اختبار إجباري: البحث عن `"الانذار"` أو `"الإنذار"` يجد نفس المادة! والبحث عن `"ماده"` أو `"مادة"` يجد نفس المادة!
3. **الدوال التي تصدرها:**
   - `getQuoteForArticle(articleNo: number, keyword?: string): GuideQuote | null` (تُرجع اقتباس **حرفي word-for-word** موجود فعلياً في الدليل!)
   - `searchGuide(query: string, topK = 3): { article: GuideArticle; score: number; snippet: string }[]` (إذا النتيجة ضعيفة ترجع `[]` عشان النظام يقول "الدليل لا يحتوي إجابة").

---

## 5. متطلبات و"فخاخ" صفحة `/admin` (Journey 1)

1. **رفع ملف جديد يعمل بدون أي تعديل بالكود:**
   - دعم رفع `catalog.csv`، `timetable_*.csv`، و `guide.md` (مع إمكانية تحميل الملفات الأساسية تلقائياً عند التشغيل إن وجدت).
   - **دعم تنسيق `report-sample/`** (مثل وجود عمود المقاعد أو اختلاف أسماء الأعمدة).
2. **رفض الملف الخطأ برسالة واضحة:**
   - إذا رفع الأدمن `catalog.csv` مكان `timetable.csv` (أو العكس أو ملف أعمدته ناقصة) → `HTTP 400` مع رسالة عربية/إنجليزية واضحة تذكر الأعمدة المتوقعة والموجودة.
   - **لا تكسر البيانات المحمّلة سابقاً** إذا فشل الرفع الجديد!
3. **الحماية والأمان (`src/lib/auth.ts`):**
   - أنشئ Route بسيط `/api/auth` فيه مستخدمين تجريبيين (أدمن + طلاب `s1001`, `s1002`...) يحط `HttpOnly` signed cookie.
   - صدّر دالة `getSession(req)` و `assertOwnsStudent(session, studentId)` التي ترجع `403` على السيرفر إذا طالب حاول يفتح بيانات طالب ثاني!
4. **ممنوع:**
   - تعديل ملفات البيانات الأصلية المعطاة من الهاكاثون.
   - رفع أي API key على Git (تأكد من `.gitignore` و `.env.example`).

---

## 6. خطة التنفيذ السريعة (الوقت قليل!)

- [ ] **أول 15 دقيقة:** تهيئة Next.js + Tailwind + إنشاء `src/lib/types.ts` وعمل `push` لكي يبدأ Person 2 & 3 فوراً.
- [ ] **الدقيقة 15–45:** بناء `db.ts` + `csv-parser.ts` (مع رفض الملف الغلط) + `guide.ts` (مع التطبيع العربي) + `auth.ts`.
- [ ] **الدقيقة 45–80:** بناء `rules.ts` (`R1`–`R9`) + API routes (`/api/admin/upload`, `/dataset`, `/validate`) + اختبار رفض جدول فيه أخطاء متعددة وإرجاع كل قاعدة مكسورة مع اقتباسها.
- [ ] **الدقيقة 80–110:** بناء واجهة `/admin` (رفع الملفات، جدول عرض المواد/الشعب مع توضيح `0 = Full` و `null = Unknown` والمواد بدون وقت، وزر/صندوق اختبار سريع لـ `R1`–`R9`).
- [ ] **قبل التسليم:** تجربة ملفات `report-sample/` و `test/` + التأكد من عدم وجود API keys + **تسجيل فيديو ديمو احتياطي** قبل انتهاء الوقت.

---

## 7. Prompt جاهز لتلصقه في AI Coding Tool

```text
أنا Person 1 في فريق Next.js (App Router + TypeScript + Tailwind) لمشروع Smart Registration Advisor.
اقرأ ملف PERSON-1-ADMIN.md وابنِ لي فقط الملفات المخصصة لي:
- src/lib/types.ts, db.ts, auth.ts, csv-parser.ts, rules.ts, guide.ts
- src/app/api/auth/route.ts
- src/app/api/admin/upload/route.ts, dataset/route.ts, validate/route.ts
- src/app/admin/page.tsx

شروط إلزامية:
1. محرك القواعد R1-R9 حتمي بالكامل بدون AI مع إرجاع اقتباس حرفي ورقم المادة من registration-guide.md.
2. رفض أي ملف CSV خاطئ (مثلاً رفع catalog مكان timetable) برسالة واضحة 400 دون مسح البيانات القديمة.
3. دعم الشعبة بدون وقت (start_min: null) دون حذفها ودون تعارض، وتمييز seats=0 (ممتلئ) عن null (غير معروف).
4. تطبيع عربي في البحث بالدليل (أ/إ/آ→ا، ة→ه، ى→ي، إزالة التشكيل، أرقام عربية→إنجليزية).
5. حماية سيرفر ترجع 403 عند طلب بيانات طالب آخر.
6. عدم وضع أي API keys بالكود وعدم تعديل ملفات البيانات الأصلية.
```
