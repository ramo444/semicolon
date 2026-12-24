import test from "node:test";
import assert from "node:assert/strict";
import {
  detectCsvKind,
  parseCatalogCsv,
  parseCsvRows,
  parseTimeRange,
  parseTimeToMinutes,
  parseTimetableCsv,
  ValidationError,
} from "../csv-parser.ts";
import { getQuoteForArticle, parseGuideMarkdown, searchGuide } from "../guide.ts";
import { checkCourseEligibility, validateSchedule } from "../rules.ts";
import {
  assertAdmin,
  assertOwnsStudent,
  AuthorizationError,
  createSessionToken,
  DEMO_USERS,
  getSession,
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from "../auth.ts";
import type { Course, PlanState, Section } from "../types.ts";

const SAMPLE_GUIDE_MD = `
<!-- page 1 -->
## Article 3: Regular Credit Load
A regular student may register between 12 and 18 credit hours per term.

## Article 4: Academic Probation
A student on probation may register at most 12 credit hours.
الطالب تحت الإنذار الأكاديمي يسجل 12 ساعة كحد أقصى.

## Article 5: Overload Approval
Students may register above 18 and up to 21 credit hours only with advisor approval and a GPA of 3.0 or higher.

## Article 6: Prerequisites
A prerequisite must be passed with grade D or higher. Grades F, W and I do not count as passing.

## Article 7: Corequisites
A corequisite must be already passed or registered in the same schedule.

## Article 8: Offered Courses
Only courses offered in the current term timetable may be registered.

## Article 9: Time Conflicts
No two lectures may overlap, not even by one minute.

## Article 10: Sections and Seats
A student may register one section per course. A section must have a free seat if seats are listed.

## Article 11: Hard Courses Limit
A student may take two hard courses at most (difficulty 4 or 5), and one on probation.

## Article 12: Repeating Courses
A passed course may not be repeated unless its grade is below C. كل مادة مجتازة لا تعاد إلا إذا كانت أقل من C.
`;

const SAMPLE_CATALOG: Course[] = [
  { code: "CS101", name_en: "Intro to Programming", name_ar: "مقدمة في البرمجة", credits: 3, difficulty: 2, prereqs: [], coreqs: [] },
  { code: "CS102", name_en: "OOP", name_ar: "برمجة كائنية", credits: 3, difficulty: 3, prereqs: ["CS101"], coreqs: [] },
  { code: "CS201", name_en: "Data Structures", name_ar: "تراكيب البيانات", credits: 3, difficulty: 4, prereqs: ["CS102"], coreqs: [] },
  { code: "CS202", name_en: "Algorithms", name_ar: "الخوارزميات", credits: 3, difficulty: 5, prereqs: ["CS201"], coreqs: [] },
  { code: "CS205", name_en: "Databases", name_ar: "قواعد البيانات", credits: 3, difficulty: 4, prereqs: ["CS102"], coreqs: ["LAB205"] },
  { code: "LAB205", name_en: "Databases Lab", name_ar: "مختبر قواعد البيانات", credits: 1, difficulty: 2, prereqs: [], coreqs: [] },
  { code: "GEN101", name_en: "Arabic Language", name_ar: "اللغة العربية", credits: 3, difficulty: 1, prereqs: [], coreqs: [] },
  { code: "TRN300", name_en: "Field Training", name_ar: "التدريب الميداني", credits: 3, difficulty: 2, prereqs: [], coreqs: [] },
  { code: "ELC1", name_en: "Elective A", credits: 3, difficulty: 1, prereqs: [], coreqs: [], bucket: "elective" },
  { code: "ELC2", name_en: "Elective B", credits: 3, difficulty: 1, prereqs: [], coreqs: [], bucket: "elective" },
];

const BASE_PLAN: PlanState = {
  student_id: "s1001",
  confirmed: true,
  gpa: 2.87,
  completed_credits: 50,
  on_probation: false,
  advisor_approved: false,
  courses: [
    { code: "CS101", grade: "B", counts_in_gpa: true },
    { code: "CS102", grade: "C", counts_in_gpa: true },
  ],
  unresolved_questions: [],
};

test("CSV parser rejects catalog uploaded in place of timetable and vice versa", () => {
  const catalogCsv = `code,name,credits,difficulty,prereq,coreq\nCS101,Intro,3,2,,`;
  const timetableCsv = `course_code,section,days,start_time,end_time,room,seats\nCS101,1,Sun Tue,08:00,09:30,C101,5\nCS101,2,Mon Wed,10:00,11:30,C102,0\nTRN300,1,,,,Field,`;

  assert.throws(() => parseTimetableCsv(catalogCsv), ValidationError);
  assert.throws(() => parseCatalogCsv(timetableCsv), ValidationError);

  const cat = parseCatalogCsv(catalogCsv);
  assert.equal(cat.courses.length, 1);
  assert.equal(cat.courses[0].code, "CS101");

  const tt = parseTimetableCsv(timetableCsv);
  assert.equal(tt.sections.length, 3);
  assert.equal(tt.sections[0].seats, 5);
  assert.equal(tt.sections[1].seats, 0);
  // No-time section preserved and seats empty => null
  assert.equal(tt.sections[2].start_min, null);
  assert.equal(tt.sections[2].seats, null);
});

test("Guide parser supports Arabic normalization and refuses out-of-guide questions", () => {
  const guide = parseGuideMarkdown(SAMPLE_GUIDE_MD);
  assert.ok(guide.length >= 9);

  // "الإنذار" vs "الانذار"
  const hit1 = searchGuide(guide, "الإنذار");
  const hit2 = searchGuide(guide, "الانذار");
  assert.ok(hit1.length > 0 && hit1[0].article.article_no === 4);
  assert.ok(hit2.length > 0 && hit2[0].article.article_no === 4);

  // "مادة" vs "ماده"
  const hit3 = searchGuide(guide, "اعادة ماده");
  assert.ok(hit3.length > 0 && hit3[0].article.article_no === 12);

  // Unanswerable question MUST return []
  const bus = searchGuide(guide, "وين موقف الباصات؟");
  assert.equal(bus.length, 0);

  // Verbatim quote check
  const q = getQuoteForArticle(guide, 9);
  assert.ok(q && q.quote.includes("not even by one minute"));
});

test("Rule engine enforces R1-R9 deterministically", () => {
  const guide = parseGuideMarkdown(SAMPLE_GUIDE_MD);

  // Build intentionally broken schedule violating R1, R2, R3 (1-min overlap!), R5, R7, R8, R9
  const badSections: Section[] = [
    { id: "CS202-1", course_code: "CS202", section_no: "1", days: ["Sun"], start_min: 540, end_min: 601, room: "A1", seats: 5, offered: true }, // R1 (CS201 not passed), R3 overlaps with CS205 by 1 min, hard #1
    { id: "CS205-1", course_code: "CS205", section_no: "1", days: ["Sun"], start_min: 600, end_min: 660, room: "A2", seats: 0, offered: true }, // R2 (LAB205 missing), R5 (seats=0), hard #2
    { id: "CS201-1", course_code: "CS201", section_no: "1", days: ["Mon"], start_min: 600, end_min: 660, room: "A3", seats: null, offered: true }, // hard #3 => R9!
    { id: "CS201-2", course_code: "CS201", section_no: "2", days: ["Tue"], start_min: 600, end_min: 660, room: "A4", seats: null, offered: true }, // R8 duplicate CS201
    { id: "CS101-1", course_code: "CS101", section_no: "1", days: ["Wed"], start_min: 600, end_min: 660, room: "A5", seats: null, offered: true }, // R7 repeat B grade
  ];

  const res = validateSchedule(badSections, BASE_PLAN, SAMPLE_CATALOG, guide);
  assert.equal(res.ok, false);
  const codes = new Set(res.violations.map((v) => v.code));
  for (const expected of ["R1", "R2", "R3", "R5", "R7", "R8", "R9"] as const) {
    assert.ok(codes.has(expected), `Expected violation ${expected}, got: ${Array.from(codes).join(",")}`);
  }
  assert.ok(res.violations.every((v) => v.source !== null));

  // Verify no-time section never clashes and valid 12-credit schedule passes
  const validSections: Section[] = [
    { id: "CS201-1", course_code: "CS201", section_no: "1", days: ["Sun"], start_min: 540, end_min: 600, room: "A1", seats: 4, offered: true },
    { id: "GEN101-1", course_code: "GEN101", section_no: "1", days: ["Sun"], start_min: 600, end_min: 660, room: "A2", seats: null, offered: true }, // back-to-back OK!
    { id: "TRN300-1", course_code: "TRN300", section_no: "1", days: [], start_min: null, end_min: null, room: "Field", seats: null, offered: true },
    { id: "ELC1-1", course_code: "ELC1", section_no: "1", days: ["Mon"], start_min: 540, end_min: 600, room: "B1", seats: 2, offered: true },
  ];
  const validRes = validateSchedule(validSections, BASE_PLAN, SAMPLE_CATALOG, guide);
  assert.equal(validRes.ok, true, `Expected PASS, got violations: ${JSON.stringify(validRes.violations)}`);
  assert.equal(validRes.total_credits, 12);

  // R4 probation & overload rules
  const probRes = validateSchedule(
    [...validSections, { id: "ELC2-1", course_code: "ELC2", section_no: "1", days: ["Thu"], start_min: 540, end_min: 600, room: "B2", seats: 2, offered: true }],
    { ...BASE_PLAN, on_probation: true },
    SAMPLE_CATALOG,
    guide
  );
  assert.ok(probRes.violations.some((v) => v.code === "R4"));

  // In-progress prerequisite => conditional note (not violation)
  const inProgPlan: PlanState = {
    ...BASE_PLAN,
    courses: [
      { code: "CS101", grade: "B", counts_in_gpa: true },
      { code: "CS102", grade: "IN_PROGRESS", counts_in_gpa: false },
    ],
  };
  const elig = checkCourseEligibility(
    SAMPLE_CATALOG.find((c) => c.code === "CS201")!,
    [validSections[0]],
    inProgPlan,
    SAMPLE_CATALOG,
    guide
  );
  assert.equal(elig.status, "CONDITIONAL_ON_IN_PROGRESS");

  // Same name, different code matching
  const renamedSection: Section = {
    id: "NEW999-1",
    course_code: "NEW999",
    course_name_raw: "اللغة العربية",
    section_no: "1",
    days: ["Tue"],
    start_min: 540,
    end_min: 600,
    room: "D1",
    seats: 10,
    offered: true,
  };
  const renamedElig = checkCourseEligibility(
    SAMPLE_CATALOG.find((c) => c.code === "GEN101")!,
    [renamedSection],
    BASE_PLAN,
    SAMPLE_CATALOG,
    guide
  );
  assert.equal(renamedElig.status, "READY");
  assert.equal(renamedElig.matched_via_name, true);

  // Credit-hour prerequisite (90CH / 80CH from real catalog.csv)
  const trainingCourse: Course = {
    code: "1910011480",
    name_en: "تدريب عملي",
    credits: 3,
    difficulty: 1,
    prereqs: ["90CH"],
    coreqs: [],
  };
  const trnSec: Section = {
    id: "1910011480-1",
    course_code: "1910011480",
    section_no: "1",
    days: [],
    start_min: null,
    end_min: null,
    room: "Field",
    seats: null,
    offered: true,
  };
  const deniedCh = checkCourseEligibility(trainingCourse, [trnSec], { ...BASE_PLAN, completed_credits: 50 }, [...SAMPLE_CATALOG, trainingCourse], guide);
  assert.equal(deniedCh.status, "NOT_ALLOWED");
  assert.equal(deniedCh.rule_code, "R1");
  const allowedCh = checkCourseEligibility(trainingCourse, [trnSec], { ...BASE_PLAN, completed_credits: 95 }, [...SAMPLE_CATALOG, trainingCourse], guide);
  assert.equal(allowedCh.status, "READY");
});

test("Compliance with official guide Articles 3, 4, 5, 12, and 15", () => {
  const guide = parseGuideMarkdown(SAMPLE_GUIDE_MD);
  const sixCredits: Section[] = [
    { id: "GEN101-1", course_code: "GEN101", section_no: "1", days: ["Sun"], start_min: 540, end_min: 600, room: "A1", seats: 5, offered: true },
    { id: "ELC1-1", course_code: "ELC1", section_no: "1", days: ["Mon"], start_min: 540, end_min: 600, room: "A2", seats: 5, offered: true },
  ];

  // Article 3: graduating student with 6 credits remaining may register < 12
  const gradRes = validateSchedule(
    sixCredits,
    { ...BASE_PLAN, completed_credits: 126, required_credits: 132, is_graduating: true },
    SAMPLE_CATALOG,
    guide
  );
  assert.equal(gradRes.ok, true);

  // Article 4: summer term max 9 credits (12 rejected with Article 4 citation)
  const twelveCredits: Section[] = [
    ...sixCredits,
    { id: "ELC2-1", course_code: "ELC2", section_no: "1", days: ["Tue"], start_min: 540, end_min: 600, room: "A3", seats: 5, offered: true },
    { id: "TRN300-1", course_code: "TRN300", section_no: "1", days: [], start_min: null, end_min: null, room: "Field", seats: null, offered: true },
  ];
  const summerRes = validateSchedule(twelveCredits, BASE_PLAN, SAMPLE_CATALOG, guide, { term: "S" });
  assert.equal(summerRes.ok, false);
  assert.equal(summerRes.violations[0].code, "R4");
  assert.equal(summerRes.violations[0].source?.article_no, 4);

  // Article 5: auto-probation when GPA < 2.0 even if on_probation flag is false
  const autoProbRes = validateSchedule(
    [
      ...twelveCredits,
      { id: "CS201-1", course_code: "CS201", section_no: "1", days: ["Wed"], start_min: 540, end_min: 600, room: "A4", seats: 5, offered: true },
    ],
    { ...BASE_PLAN, gpa: 1.85, on_probation: false },
    SAMPLE_CATALOG,
    guide
  );
  const probViolation = autoProbRes.violations.find((v) => v.code === "R4");
  assert.ok(probViolation);
  assert.equal(probViolation.source?.article_no, 5);

  // Article 12: latest attempt counts (D earlier, F later => NOT passed!)
  const repeatFailPlan: PlanState = {
    ...BASE_PLAN,
    courses: [
      { code: "CS101", grade: "B", counts_in_gpa: true },
      { code: "CS102", grade: "D", term: "2025-1", counts_in_gpa: true },
      { code: "CS102", grade: "F", term: "2025-2", counts_in_gpa: true },
    ],
  };
  const cs201Blocked = checkCourseEligibility(
    SAMPLE_CATALOG.find((c) => c.code === "CS201")!,
    [{ id: "CS201-1", course_code: "CS201", section_no: "1", days: ["Wed"], start_min: 540, end_min: 600, room: "A4", seats: 5, offered: true }],
    repeatFailPlan,
    SAMPLE_CATALOG,
    guide
  );
  assert.equal(cs201Blocked.status, "NOT_ALLOWED");
  assert.equal(cs201Blocked.rule_code, "R1");

  // Article 15: P grade counts as passed prerequisite and is NOT repeatable
  const passGradePlan: PlanState = {
    ...BASE_PLAN,
    courses: [
      { code: "CS101", grade: "P", counts_in_gpa: false },
      { code: "CS102", grade: "P", counts_in_gpa: false },
    ],
  };
  const cs201WithP = checkCourseEligibility(
    SAMPLE_CATALOG.find((c) => c.code === "CS201")!,
    [{ id: "CS201-1", course_code: "CS201", section_no: "1", days: ["Wed"], start_min: 540, end_min: 600, room: "A4", seats: 5, offered: true }],
    passGradePlan,
    SAMPLE_CATALOG,
    guide
  );
  assert.equal(cs201WithP.status, "READY");
});

test("Auth enforces signed cookies and 401/403 server-side ownership", () => {
  const token = createSessionToken(DEMO_USERS.s1001);
  const verified = verifySessionToken(token);
  assert.equal(verified?.id, "s1001");
  assert.equal(verifySessionToken(`${token}tampered`), null);

  // Guest => 401
  assert.throws(
    () => assertOwnsStudent(null, "s1001"),
    (err: unknown) => err instanceof AuthorizationError && err.status === 401
  );

  // Student s1001 accessing s1002 => 403
  assert.throws(
    () => assertOwnsStudent(DEMO_USERS.s1001, "s1002"),
    (err: unknown) => err instanceof AuthorizationError && err.status === 403
  );

  // Student s1001 accessing admin => 403
  assert.throws(
    () => assertAdmin(DEMO_USERS.s1001),
    (err: unknown) => err instanceof AuthorizationError && err.status === 403
  );

  // Valid ownership passes
  assert.equal(assertOwnsStudent(DEMO_USERS.s1001, "s1001").id, "s1001");
  assert.equal(assertAdmin(DEMO_USERS.admin).role, "admin");

  // Invalid roles are rejected even if signed, and malformed cookies never throw.
  const badRoleToken = createSessionToken({
    id: "x",
    role: "superadmin" as never,
    display_name: "X",
  });
  assert.equal(verifySessionToken(badRoleToken), null);
  const malformedCookieRequest = new Request("http://localhost/api/auth", {
    headers: { cookie: `${SESSION_COOKIE_NAME}=%E0%A4%A` },
  });
  assert.equal(getSession(malformedCookieRequest), null);
});

test("Guide parser handles heading/page variants, keeps quotes verbatim, refuses non-guides", () => {
  const variantGuide = [
    "<!--page 7-->",
    "## **Article 2: B**",
    "Body two is here.",
    "## Article 3 ##",
    "Body three is here.",
    "**Article 4:** four body",
    "Article No. 5",
    "Body five is here.",
    "---",
    "### المادة ٩",
    "نص المادة التاسعة.",
    "## Article 10: Ten",
    "Body ten is here.",
  ].join("\n");
  const parsed = parseGuideMarkdown(variantGuide);
  assert.deepEqual(
    parsed.map((a) => a.article_no),
    [2, 3, 4, 5, 9, 10]
  );
  assert.equal(parsed.find((a) => a.article_no === 9)?.page, 7);
  for (const a of parsed) {
    const q = getQuoteForArticle(parsed, a.article_no);
    assert.ok(q, `Expected quote for article ${a.article_no}`);
    assert.ok(variantGuide.includes(q.quote), `Quote must be verbatim: ${q.quote}`);
    assert.ok(!q.quote.includes("<!--page"), "Page markers must not leak into quotes");
  }
  assert.equal(getQuoteForArticle(parsed, 2)?.quote, "Body two is here.");

  // Arabic-Indic digits and untitled bodyless headings must never be replaced by a synthesized English title.
  const bodyless = parseGuideMarkdown("### المادة ٩\n");
  const qBodyless = getQuoteForArticle(bodyless, 9);
  assert.ok(qBodyless);
  assert.ok("### المادة ٩".includes(qBodyless.quote));
  assert.ok(!qBodyless.quote.includes("Article 9"));

  // One-argument/2-argument contract overloads work against the active parsed guide.
  const active = parseGuideMarkdown(
    "<!-- page 2 -->\n### المادة 5: الإنذار الأكاديمي\nيوضع الطالب تحت الإنذار الأكاديمي إذا قل معدله عن 2.0.\nتنطبق هذه المادة على جميع الطلبة.\n"
  );
  assert.ok(active.length === 1);
  assert.equal(getQuoteForArticle(5)?.article_no, 5);
  assert.equal(searchGuide("الانذار")[0]?.article.article_no, 5);
  assert.equal(searchGuide("الإنذار", 3)[0]?.article.article_no, 5);
  assert.equal(searchGuide("المادة 5")[0]?.article.article_no, 5);
  assert.equal(searchGuide("ماده")[0]?.article.article_no, 5);
  assert.deepEqual(searchGuide("وين موقف الباصات؟"), []);
  assert.deepEqual(searchGuide("ماذا على"), []);

  // Arbitrary text/CSV must NOT be accepted as a guide.
  assert.equal(parseGuideMarkdown("just some plain text without headings").length, 0);
  assert.equal(parseGuideMarkdown("code,name,credits\nCS101,Intro,3").length, 0);

  // Reset to the English sample for any later tests.
  assert.ok(parseGuideMarkdown(SAMPLE_GUIDE_MD).length > 0);
});

test("Rule engine edge cases: probation minimum, repeating, terms, names, overloads and overlaps", () => {
  const guide = parseGuideMarkdown(SAMPLE_GUIDE_MD);
  const sec = (
    code: string,
    over: Partial<Section> = {}
  ): Section => ({
    id: `${code}-1`,
    course_code: code,
    section_no: "1",
    days: ["Sun"],
    start_min: 540,
    end_min: 600,
    room: "R1",
    seats: 5,
    offered: true,
    ...over,
  });

  // R4: on probation with fewer than 12 credits must still trigger the Article 3 minimum.
  const probUnderMin = validateSchedule(
    [sec("GEN101"), sec("ELC1")],
    { ...BASE_PLAN, on_probation: true },
    SAMPLE_CATALOG,
    guide
  );
  const probMinViolation = probUnderMin.violations.find((v) => v.code === "R4");
  assert.ok(probMinViolation, "Probation must not bypass the 12-credit minimum");
  assert.equal(probMinViolation.source?.article_no, 3);

  // Graduating exception requires the exact remaining hours (< 12), not an arbitrary partial load.
  const graduatingPartial = validateSchedule(
    [sec("GEN101")],
    { ...BASE_PLAN, completed_credits: 126, required_credits: 132, is_graduating: true },
    SAMPLE_CATALOG,
    guide
  );
  assert.ok(graduatingPartial.violations.some((v) => v.code === "R4"));
  const graduatingExact = validateSchedule(
    [sec("GEN101"), sec("ELC1")],
    { ...BASE_PLAN, completed_credits: 126, required_credits: 132, is_graduating: true },
    SAMPLE_CATALOG,
    guide
  );
  assert.ok(!graduatingExact.violations.some((v) => v.code === "R4"));

  const cs201 = SAMPLE_CATALOG.find((c) => c.code === "CS201")!;
  const cs201Section = sec("CS201", { days: ["Wed"] });

  // W / I / later IN_PROGRESS never erase an earlier passing final attempt.
  for (const laterGrade of ["W", "I", "IN_PROGRESS"] as const) {
    const plan: PlanState = {
      ...BASE_PLAN,
      courses: [
        { code: "CS101", grade: "B", term: "2025-1", counts_in_gpa: true },
        { code: "CS102", grade: "C", term: "2025-1", counts_in_gpa: true },
        { code: "CS102", grade: laterGrade, term: "2025-2", counts_in_gpa: false },
      ],
    };
    const elig = checkCourseEligibility(cs201, [cs201Section], plan, SAMPLE_CATALOG, guide);
    assert.equal(elig.status, "READY", `Later ${laterGrade} must not erase passed CS102`);
  }

  // Numeric term ordering: 2025-10 is AFTER 2025-2 (D later => passed; lexicographic sort would wrongly pick F).
  const numericTermsPlan: PlanState = {
    ...BASE_PLAN,
    courses: [
      { code: "CS101", grade: "B", counts_in_gpa: true },
      { code: "CS102", grade: "F", term: "2025-2", counts_in_gpa: true },
      { code: "CS102", grade: "D", term: "2025-10", counts_in_gpa: true },
    ],
  };
  assert.equal(
    checkCourseEligibility(cs201, [cs201Section], numericTermsPlan, SAMPLE_CATALOG, guide).status,
    "READY"
  );

  // Without term info, the higher grade wins (aligned with Person 2's repeat policy); unclear rows are ignored.
  const noTermPlan: PlanState = {
    ...BASE_PLAN,
    courses: [
      { code: "CS101", grade: "B", counts_in_gpa: true },
      { code: "CS102", grade: "D", counts_in_gpa: true },
      { code: "CS102", grade: "F", counts_in_gpa: true },
    ],
  };
  assert.equal(
    checkCourseEligibility(cs201, [cs201Section], noTermPlan, SAMPLE_CATALOG, guide).status,
    "READY"
  );
  const unclearPlan: PlanState = {
    ...BASE_PLAN,
    courses: [
      { code: "CS101", grade: "B", counts_in_gpa: true },
      { code: "CS102", grade: "D", counts_in_gpa: true, unclear: true },
    ],
  };
  assert.equal(
    checkCourseEligibility(cs201, [cs201Section], unclearPlan, SAMPLE_CATALOG, guide).status,
    "NOT_ALLOWED"
  );

  // Canonical name matching (leading "ال" stripped) works for same-name/different-code plan records.
  const mathCourse: Course = {
    code: "MATH101",
    name_en: "Discrete Mathematics",
    name_ar: "الرياضيات المتقطعة",
    credits: 3,
    difficulty: 2,
    prereqs: [],
    coreqs: [],
  };
  const advCourse: Course = {
    code: "CS300",
    name_en: "Advanced Topic",
    name_ar: "موضوع متقدم",
    credits: 3,
    difficulty: 2,
    prereqs: ["MATH101"],
    coreqs: [],
  };
  const namePlan: PlanState = {
    ...BASE_PLAN,
    courses: [{ code: "OLD999", name_raw: "رياضيات متقطعة", grade: "D", counts_in_gpa: true }],
  };
  const advElig = checkCourseEligibility(
    advCourse,
    [sec("CS300")],
    namePlan,
    [mathCourse, advCourse],
    guide
  );
  assert.equal(advElig.status, "READY");

  // 4-argument contract: checkCourseEligibility(course, sections, plan, guide)
  const gen101 = SAMPLE_CATALOG.find((c) => c.code === "GEN101")!;
  const elig4 = checkCourseEligibility(gen101, [sec("GEN101")], BASE_PLAN, guide);
  assert.equal(elig4.status, "READY");

  // Two different timetable codes resolving to the SAME catalog course via name => R8 only, no R3.
  const sameNameOverlap = validateSchedule(
    [
      { ...sec("NEW999", { id: "NEW999-1", course_name_raw: "Arabic Language" }) },
      { ...sec("NEW998", { id: "NEW998-1", course_name_raw: "Arabic Language" }) },
    ],
    BASE_PLAN,
    SAMPLE_CATALOG,
    guide
  );
  assert.ok(sameNameOverlap.violations.some((v) => v.code === "R8"));
  assert.ok(!sameNameOverlap.violations.some((v) => v.code === "R3"));

  // A course currently IN_PROGRESS cannot be registered again (validate + eligibility agree).
  const inProgressSelfPlan: PlanState = {
    ...BASE_PLAN,
    courses: [
      { code: "CS101", grade: "B", counts_in_gpa: true },
      { code: "CS102", grade: "IN_PROGRESS", counts_in_gpa: false },
    ],
  };
  const inProgressValidation = validateSchedule(
    [sec("CS102", { days: ["Thu"] }), sec("CS201", { days: ["Wed"] })],
    inProgressSelfPlan,
    SAMPLE_CATALOG,
    guide
  );
  assert.ok(
    inProgressValidation.violations.some((v) => v.code === "R7" && v.course_code === "CS102")
  );
  assert.equal(
    checkCourseEligibility(
      SAMPLE_CATALOG.find((c) => c.code === "CS102")!,
      [sec("CS102", { days: ["Thu"] })],
      inProgressSelfPlan,
      SAMPLE_CATALOG,
      guide
    ).rule_code,
    "R7"
  );
});

test("R4 overload limits: 19-21 needs approval AND GPA >= 3.0; summer accepts 2026-3", () => {
  const guide = parseGuideMarkdown(SAMPLE_GUIDE_MD);
  const easyCatalog: Course[] = Array.from({ length: 8 }, (_, i) => ({
    code: `E${i + 1}`,
    name_en: `Easy ${i + 1}`,
    credits: 3,
    difficulty: 1,
    prereqs: [],
    coreqs: [],
  }));
  const allSections: Section[] = easyCatalog.map((c, i) => ({
    id: `${c.code}-1`,
    course_code: c.code,
    section_no: "1",
    days: ["Mon"],
    start_min: 480 + i * 60,
    end_min: 480 + i * 60 + 50,
    room: `R${i}`,
    seats: 5,
    offered: true,
  }));
  const plan19: PlanState = { ...BASE_PLAN, gpa: 3.0, courses: [] };
  const ok19 = validateSchedule(allSections.slice(0, 7), { ...plan19, advisor_approved: true }, easyCatalog, guide);
  assert.equal(ok19.total_credits, 21);
  assert.ok(!ok19.violations.some((v) => v.code === "R4"));

  const lowGpa = validateSchedule(allSections.slice(0, 7), { ...plan19, gpa: 2.9, advisor_approved: true }, easyCatalog, guide);
  assert.ok(lowGpa.violations.some((v) => v.code === "R4"));

  const noApproval = validateSchedule(allSections.slice(0, 7), { ...plan19, gpa: 3.5, advisor_approved: false }, easyCatalog, guide);
  assert.ok(noApproval.violations.some((v) => v.code === "R4"));

  const tooMany = validateSchedule(allSections, { ...plan19, gpa: 4.0, advisor_approved: true }, easyCatalog, guide);
  assert.ok(tooMany.violations.some((v) => v.code === "R4" && v.message_en.includes("21")));

  // 12 credits in summer represented as 2026-3 must be rejected with Article 4.
  const summer = validateSchedule(
    allSections.slice(0, 4),
    plan19,
    easyCatalog,
    guide,
    { term: "2026-3" }
  );
  assert.ok(summer.violations.some((v) => v.code === "R4" && v.source?.article_no === 4));
});

test("CSV parser supports Arabic/report-sample headers and rejects malformed files strictly", () => {
  // Arabic catalog headers, Arabic comma separator, credit-hour prereq and name_ar population.
  const arabicCatalog = [
    "رمز المقرر,اسم المقرر,عدد الساعات المعتمدة,مستوى الصعوبة,المتطلبات السابقة,المتطلبات المتزامنة",
    "CS101,مقدمة في البرمجة,3,2,,",
    'CS102,البرمجة الكينونية,3,3,"CS101، 90CH",',
  ].join("\n");
  const parsedCatalog = parseCatalogCsv(arabicCatalog);
  assert.equal(parsedCatalog.layout, "report-sample");
  assert.equal(parsedCatalog.courses.length, 2);
  assert.equal(parsedCatalog.courses[1].name_ar, "البرمجة الكينونية");
  assert.deepEqual(parsedCatalog.courses[1].prereqs, ["CS101", "90CH"]);

  // camelCase headers, HHMM/AM-PM times, seats 0 vs blank, and a legitimate no-time row.
  const camelTimetable = [
    "courseCode,sectionNo,days,startTime,endTime,room,availableSeats,offered",
    "CS101,1,Sun|Tue,0800,0930,R1,5,true",
    "CS101,2,Mon,8:00 AM,9:30 AM,R2,0,true",
    "TRN300,1,,,,,,true",
  ].join("\n");
  const parsedTimetable = parseTimetableCsv(camelTimetable);
  assert.equal(parsedTimetable.layout, "report-sample");
  assert.equal(parsedTimetable.sections.length, 3);
  assert.equal(parsedTimetable.sections[0].start_min, 480);
  assert.equal(parsedTimetable.sections[0].end_min, 570);
  assert.deepEqual(parsedTimetable.sections[0].days, ["Sun", "Tue"]);
  assert.equal(parsedTimetable.sections[1].seats, 0);
  assert.equal(parsedTimetable.sections[2].start_min, null);
  assert.equal(parsedTimetable.sections[2].seats, null);
  assert.deepEqual(parsedTimetable.sections[2].days, []);

  // Official-style timetable header that also includes code/name/credits must be detected as timetable.
  assert.equal(
    detectCsvKind(["term", "code", "name", "credits", "section", "days", "start", "end", "room"]),
    "timetable"
  );

  // Syntax and strict row validation errors => ValidationError 400 with row details.
  assert.throws(() => parseCsvRows('code,name,credits\nCS1,"Intro,3'), ValidationError);
  const rejectedCatalogCases = [
    "code,name,credits\nCS1,Intro,\n", // blank credits
    "code,name,credits\nCS1,Intro,3\nCS2,Bad,abc\n", // a single bad row rejects the file
    "code,name,credits,difficulty\nCS1,Intro,3,4.5\n", // difficulty must be integer 1..5
    "code,name,credits\nCS1,Intro,3\nCS1,Other,3\n", // duplicate course code
    "code,name\nCS1,Intro\n", // missing credits column
  ];
  for (const csv of rejectedCatalogCases) {
    assert.throws(() => parseCatalogCsv(csv), ValidationError);
  }

  const rejectedTimetableCases = [
    "course_code,section,days,start,end,room\nCS1,1,FooDay,08:00,09:00,R1\n", // invalid day
    "course_code,section,days,start,end,room\nCS1,1,Sun,08:00,,R1\n", // start without end
    "course_code,section,days,start,end,room\nCS1,1,Sun,08:00,25:99,R1\n", // invalid end
    "course_code,section,days,start,end,room\nCS1,1,Sun,10:00,09:00,R1\n", // end <= start
    "id,course_code,section,days,start,end,room\nS1,CS1,1,Sun,08:00,09:00,R1\nS1,CS2,1,Mon,08:00,09:00,R2\n", // duplicate explicit id
    "course_code,section,days,start,end,room,seats\nCS1,1,Sun,08:00,09:00,R1,Full\n", // invalid seats
  ];
  for (const csv of rejectedTimetableCases) {
    assert.throws(() => parseTimetableCsv(csv), ValidationError);
  }

  // Generated IDs are deterministically disambiguated when course+section repeat.
  const generatedDup = parseTimetableCsv(
    "course_code,section,days,start,end,room\nCS1,1,Sun,08:00,09:00,R1\nCS1,1,Mon,10:00,11:00,R2\n"
  );
  assert.equal(generatedDup.sections.length, 2);
  assert.equal(new Set(generatedDup.sections.map((s) => s.id)).size, 2);

  // Time helpers
  assert.equal(parseTimeToMinutes("0800"), 480);
  assert.equal(parseTimeToMinutes("8am"), 480);
  assert.equal(parseTimeToMinutes("12:00 AM"), 0);
  assert.equal(parseTimeToMinutes("8:00 PM"), 1200);
  assert.deepEqual(parseTimeRange("08:00 - 09:30"), { start_min: 480, end_min: 570 });
  assert.deepEqual(parseTimeRange("8:00 AM إلى 9:30 AM"), { start_min: 480, end_min: 570 });
  assert.deepEqual(parseTimeRange("TBA"), { start_min: null, end_min: null });
});
