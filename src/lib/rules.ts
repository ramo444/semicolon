import { getQuoteForArticle, normalizeArabic } from "./guide.ts";
import type {
  Course,
  CourseEligibility,
  Grade,
  GuideArticle,
  PlanState,
  RuleCode,
  RuleResult,
  RuleViolation,
  Section,
  StudentCourseRecord,
} from "./types.ts";

// Grade ranking per Article 6 (D or higher passes) & Article 12 (C or higher blocks repeat) & Article 15 (scale + P)
const GRADE_RANK: Record<Grade, number> = {
  A: 10,
  "A-": 9,
  "B+": 8,
  B: 7,
  "B-": 6,
  "C+": 5,
  C: 4,
  "C-": 3,
  "D+": 2,
  D: 1,
  P: 1, // Pass (does not enter GPA per Article 15, counts as passed)
  F: 0,
  W: -1,
  I: -1,
  IN_PROGRESS: -2,
};

export const DEFAULT_GRADUATION_CREDITS = 132; // Article 17

export function isPassingGrade(grade: Grade): boolean {
  return GRADE_RANK[grade] >= GRADE_RANK.D;
}

export function isGradeBelowC(grade: Grade): boolean {
  // P is a Pass/No-GPA grade, not improvable via numeric grade repeat rule
  if (grade === "P") return false;
  return isPassingGrade(grade) && GRADE_RANK[grade] < GRADE_RANK.C;
}

/**
 * Article 5: Academic probation applies automatically when cumulative GPA < 2.0
 * (assuming the student has graded courses counted in GPA), or when explicitly flagged.
 */
export function isStudentOnProbation(plan: PlanState): boolean {
  if (plan.on_probation) return true;
  const hasGradedCourse = plan.courses.some(
    (c) => c.counts_in_gpa && c.grade !== "IN_PROGRESS" && c.grade !== "W" && c.grade !== "I" && c.grade !== "P"
  );
  return hasGradedCourse && plan.gpa < 2.0;
}

function isSummerTerm(term?: string): boolean {
  if (!term) return false;
  const norm = normalizeArabic(term);
  return norm === "s" || norm.endsWith(" s") || norm.includes("summer") || norm.includes("صيفي");
}

export function formatMinutes(min: number | null): string {
  if (min === null) return "—";
  const hh = Math.floor(min / 60);
  const mm = min % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function sectionsOverlap(a: Section, b: Section): boolean {
  // Sections without scheduled time (e.g., training/graduation project) NEVER clash
  if (
    a.start_min === null ||
    a.end_min === null ||
    b.start_min === null ||
    b.end_min === null ||
    a.days.length === 0 ||
    b.days.length === 0
  ) {
    return false;
  }
  const sharesDay = a.days.some((d) => b.days.includes(d));
  if (!sharesDay) return false;
  // Article 9: even a 1-minute overlap is a conflict
  return a.start_min < b.end_min && b.start_min < a.end_min;
}

function canonicalCourseName(raw: string): string {
  return normalizeArabic(raw)
    .split(" ")
    .filter(Boolean)
    .map((tok) => (tok.startsWith("ال") && tok.length > 3 ? tok.slice(2) : tok))
    .join(" ");
}

/**
 * Resolves a course record from the catalog by exact code first, then by canonical normalized name.
 */
export function findCourseInCatalog(
  code: string,
  rawName: string | undefined,
  catalog: Course[]
): { course: Course | null; matchedViaName: boolean } {
  const upperCode = code.trim().toUpperCase();
  const exact = catalog.find((c) => c.code.toUpperCase() === upperCode);
  if (exact) return { course: exact, matchedViaName: false };

  if (rawName) {
    const norm = canonicalCourseName(rawName);
    if (norm.length >= 3) {
      const byName = catalog.find(
        (c) =>
          canonicalCourseName(c.name_en) === norm ||
          (c.name_ar ? canonicalCourseName(c.name_ar) === norm : false)
      );
      if (byName) return { course: byName, matchedViaName: true };
    }
  }

  return { course: null, matchedViaName: false };
}

/**
 * Finds timetable sections for a catalog course by exact code OR canonical normalized course name
 * (handles courses offered under the same name with a different code, e.g. الرياضيات المتقطعة / رياضيات متقطعة).
 */
export function findSectionsForCourse(
  course: Course,
  sections: Section[]
): { matched: Section[]; matchedViaName: boolean } {
  const upperCode = course.code.toUpperCase();
  const exact = sections.filter(
    (s) => s.course_code.toUpperCase() === upperCode && s.offered
  );
  if (exact.length > 0) {
    return { matched: exact, matchedViaName: false };
  }

  const normEn = canonicalCourseName(course.name_en);
  const normAr = course.name_ar ? canonicalCourseName(course.name_ar) : "";
  const byName = sections.filter((s) => {
    if (!s.offered || !s.course_name_raw) return false;
    const ns = canonicalCourseName(s.course_name_raw);
    return (normEn.length >= 3 && ns === normEn) || (normAr.length >= 3 && ns === normAr);
  });
  return { matched: byName, matchedViaName: byName.length > 0 };
}

/**
 * Article 12: When a course is repeated, the LATEST attempt counts (NOT the previous/highest one!).
 * If a course has a completed attempt and a later attempt is IN_PROGRESS, we surface IN_PROGRESS
 * only if no final attempt supersedes it.
 */
function getCourseLatestStatus(
  courseCode: string,
  planCourses: StudentCourseRecord[],
  catalog: Course[]
): {
  status: "PASSED" | "IN_PROGRESS" | "FAILED_OR_WITHDRAWN" | "NOT_TAKEN";
  latestGrade?: Grade;
} {
  const targetCourse = catalog.find(
    (c) => c.code.toUpperCase() === courseCode.toUpperCase()
  );
  const normTargetEn = targetCourse ? normalizeArabic(targetCourse.name_en) : "";
  const normTargetAr =
    targetCourse && targetCourse.name_ar ? normalizeArabic(targetCourse.name_ar) : "";

  const matches = planCourses.filter((rec) => {
    if (rec.code.toUpperCase() === courseCode.toUpperCase()) return true;
    if (rec.name_raw) {
      const nr = normalizeArabic(rec.name_raw);
      return (
        (normTargetEn.length >= 3 && nr === normTargetEn) ||
        (normTargetAr.length >= 3 && nr === normTargetAr)
      );
    }
    return false;
  });

  if (matches.length === 0) return { status: "NOT_TAKEN" };

  // Sort stably by term if provided, preserving original file order otherwise
  const hasTerms = matches.some((m) => Boolean(m.term));
  const ordered = hasTerms
    ? [...matches].sort((a, b) => (a.term || "").localeCompare(b.term || ""))
    : matches;

  const latest = ordered[ordered.length - 1];
  if (latest.grade === "IN_PROGRESS") {
    return { status: "IN_PROGRESS", latestGrade: "IN_PROGRESS" };
  }

  // Per Article 12: when a course is repeated, the latest grade replaces the previous one.
  // Ignore W when a later final attempt exists; if the latest attempt itself is W/I/F, it is not passed.
  if (isPassingGrade(latest.grade)) {
    return { status: "PASSED", latestGrade: latest.grade };
  }
  return { status: "FAILED_OR_WITHDRAWN", latestGrade: latest.grade };
}

export interface ValidateOptions {
  enforceMinCredits?: boolean;
  term?: string; // e.g. "2026-2" or "S" (summer max 9 credits per Article 4)
}

/**
 * Deterministic validation of a candidate schedule against all nine rules (R1–R9)
 * strictly aligned with registration-guide.md Articles 3–12, 15, and 17.
 */
export function validateSchedule(
  selectedSections: Section[],
  plan: PlanState,
  catalog: Course[],
  guide: GuideArticle[],
  options: ValidateOptions = {}
): RuleResult {
  const enforceMinCredits = options.enforceMinCredits ?? true;
  const summer = isSummerTerm(options.term);
  const onProbation = isStudentOnProbation(plan);
  const violations: RuleViolation[] = [];
  const conditionalNotes: RuleResult["conditional_notes"] = [];

  const addViolation = (
    code: RuleCode,
    articleNo: number,
    messageAr: string,
    messageEn: string,
    extra: { course_code?: string; section_id?: string; keyword?: string | string[] } = {}
  ) => {
    violations.push({
      code,
      course_code: extra.course_code,
      section_id: extra.section_id,
      message_ar: messageAr,
      message_en: messageEn,
      source: getQuoteForArticle(guide, articleNo, extra.keyword),
    });
  };

  // Resolve each section's catalog course (exact code or normalized name)
  const resolved = selectedSections.map((section) => ({
    section,
    ...findCourseInCatalog(section.course_code, section.course_name_raw, catalog),
  }));

  // Track unique course codes included in this schedule
  const scheduleCourseCodes = new Set<string>();
  const sectionsByCourse = new Map<string, Section[]>();

  for (const item of resolved) {
    const key = item.course ? item.course.code.toUpperCase() : item.section.course_code.toUpperCase();
    scheduleCourseCodes.add(key);
    const list = sectionsByCourse.get(key) ?? [];
    list.push(item.section);
    sectionsByCourse.set(key, list);
  }

  // R8: One section per course (Article 10)
  for (const [courseKey, list] of sectionsByCourse.entries()) {
    if (list.length > 1) {
      addViolation(
        "R8",
        10,
        `تم اختيار أكثر من شعبة (${list.length}) للمادة ${courseKey}. يُسمح بشعبة واحدة فقط لكل مادة.`,
        `Multiple sections (${list.length}) selected for course ${courseKey}. Only one section per course is allowed.`,
        { course_code: courseKey, keyword: ["أكثر من شعبة", "section"] }
      );
    }
  }

  // Deduplicate courses for credit/difficulty/rule checks
  const uniqueCourses = new Map<string, { course: Course | null; section: Section }>();
  for (const item of resolved) {
    const key = item.course ? item.course.code.toUpperCase() : item.section.course_code.toUpperCase();
    if (!uniqueCourses.has(key)) {
      uniqueCourses.set(key, { course: item.course, section: item.section });
    }
  }

  // R5: Free seat if timetable lists seats (Article 10)
  for (const { section } of resolved) {
    if (section.seats === 0) {
      addViolation(
        "R5",
        10,
        `الشعبة ${section.section_no} للمادة ${section.course_code} ممتلئة (عدد المقاعد المتاحة: 0).`,
        `Section ${section.section_no} of ${section.course_code} has no free seats (seats: 0).`,
        { course_code: section.course_code, section_id: section.id, keyword: ["اكتملت سعتها", "seat"] }
      );
    }
  }

  // R6: Offered this term (Article 8)
  for (const { section, course } of resolved) {
    if (!section.offered || !course) {
      addViolation(
        "R6",
        8,
        !course
          ? `المادة ${section.course_code} غير موجودة في كتالوج المواد المحمّل.`
          : `الشعبة ${section.section_no} للمادة ${course.code} غير مطروحة هذا الفصل.`,
        !course
          ? `Course ${section.course_code} does not exist in the loaded course catalog.`
          : `Section ${section.section_no} of ${course.code} is not offered this term.`,
        { course_code: section.course_code, section_id: section.id, keyword: ["غير مطروحة", "offered"] }
      );
    }
  }

  // R1 (Art. 6), R2 (Art. 7), R7 (Art. 12) per unique course
  let totalCredits = 0;
  let hardCoursesCount = 0;

  for (const { course, section } of uniqueCourses.values()) {
    if (!course) continue;
    totalCredits += course.credits;
    if (course.difficulty >= 4) {
      hardCoursesCount++;
    }

    // R1: Prerequisites (supports both course codes AND credit-hour thresholds like 90CH / 80CH)
    for (const prereqCode of course.prereqs) {
      const chMatch = prereqCode.trim().match(/^(\d+)\s*CH$/i);
      if (chMatch) {
        const requiredHours = Number(chMatch[1]);
        if (plan.completed_credits < requiredHours) {
          addViolation(
            "R1",
            6,
            `المادة ${course.code} تشترط إنهاء ${requiredHours} ساعة معتمدة (المنجز حالياً: ${plan.completed_credits} ساعة).`,
            `Course ${course.code} requires ${requiredHours} completed credit hours (current: ${plan.completed_credits}).`,
            { course_code: course.code, section_id: section.id, keyword: ["المتطلب السابق", "prerequisite"] }
          );
        }
        continue;
      }

      const st = getCourseLatestStatus(prereqCode, plan.courses, catalog);
      if (st.status === "PASSED") {
        continue;
      }
      if (st.status === "IN_PROGRESS") {
        conditionalNotes.push({
          course_code: course.code,
          prereq_code: prereqCode,
          message_ar: `المادة ${course.code} مسموحة بشرط النجاح في المتطلب السابق الجاري دراسته حالياً (${prereqCode}).`,
          message_en: `${course.code} may be taken conditionally upon passing its in-progress prerequisite (${prereqCode}).`,
          source: getQuoteForArticle(guide, 6, ["قبل أن ينجح", "prerequisite"]),
        });
        continue;
      }
      const reasonAr =
        st.status === "FAILED_OR_WITHDRAWN"
          ? `المتطلب السابق ${prereqCode} غير مجتاز (العلامة الأخيرة: ${st.latestGrade}، المطلوب D أو أعلى).`
          : `المتطلب السابق ${prereqCode} غير مجتاز للمادة ${course.code}.`;
      const reasonEn =
        st.status === "FAILED_OR_WITHDRAWN"
          ? `Prerequisite ${prereqCode} for ${course.code} is not passed (latest grade: ${st.latestGrade}; D or higher required).`
          : `Prerequisite ${prereqCode} for ${course.code} has not been passed.`;
      addViolation("R1", 6, reasonAr, reasonEn, {
        course_code: course.code,
        section_id: section.id,
        keyword:
          st.status === "FAILED_OR_WITHDRAWN"
            ? ["F وW وI", "D أو أعلى", "prerequisite"]
            : ["قبل أن ينجح", "prerequisite"],
      });
    }

    // R2: Corequisites (passed OR in same schedule)
    for (const coreqCode of course.coreqs) {
      const st = getCourseLatestStatus(coreqCode, plan.courses, catalog);
      const inSameSchedule = scheduleCourseCodes.has(coreqCode.toUpperCase());
      if (st.status === "PASSED" || inSameSchedule) {
        continue;
      }
      addViolation(
        "R2",
        7,
        `المتطلب المتزامن ${coreqCode} للمادة ${course.code} يجب أن يكون مجتازاً أو مسجلاً في نفس الجدول.`,
        `Corequisite ${coreqCode} for ${course.code} must be already passed or taken in the same schedule.`,
        { course_code: course.code, section_id: section.id, keyword: ["يجب تسجيل المتطلب المتزامن", "corequisite"] }
      );
    }

    // R7: Repeat rule (Article 12 — latest passed course cannot be repeated unless grade < C)
    const selfStatus = getCourseLatestStatus(course.code, plan.courses, catalog);
    if (selfStatus.status === "PASSED" && selfStatus.latestGrade) {
      if (!isGradeBelowC(selfStatus.latestGrade)) {
        addViolation(
          "R7",
          12,
          `لا يمكن إعادة المادة ${course.code} لأن الطالب اجتازها بتقدير ${selfStatus.latestGrade} (الإعادة مسموحة فقط لأقل من C).`,
          `Course ${course.code} cannot be repeated because it was already passed with ${selfStatus.latestGrade} (repeat allowed only below C).`,
          { course_code: course.code, section_id: section.id, keyword: ["C أو أعلى", "repeat"] }
        );
      }
    }
  }

  // R3: No lecture overlap, not even by 1 minute (Article 9)
  for (let i = 0; i < resolved.length; i++) {
    for (let j = i + 1; j < resolved.length; j++) {
      const a = resolved[i].section;
      const b = resolved[j].section;
      if (a.course_code.toUpperCase() === b.course_code.toUpperCase()) continue;
      if (sectionsOverlap(a, b)) {
        const sharedDays = a.days.filter((d) => b.days.includes(d)).join(", ");
        addViolation(
          "R3",
          9,
          `تعارض وقتي بين ${a.course_code} (شعبة ${a.section_no}: ${formatMinutes(a.start_min)}-${formatMinutes(a.end_min)}) و ${b.course_code} (شعبة ${b.section_no}: ${formatMinutes(b.start_min)}-${formatMinutes(b.end_min)}) في يوم ${sharedDays}.`,
          `Time conflict between ${a.course_code} (Sec ${a.section_no}: ${formatMinutes(a.start_min)}-${formatMinutes(a.end_min)}) and ${b.course_code} (Sec ${b.section_no}: ${formatMinutes(b.start_min)}-${formatMinutes(b.end_min)}) on ${sharedDays}.`,
          { course_code: a.course_code, section_id: a.id, keyword: ["بدقيقة واحدة", "overlap"] }
        );
      }
    }
  }

  // R4: Credit hour limits — EXACT Article mapping from registration-guide.md:
  //   Article 3: Min 12 (exception for expected graduate completing remaining hours)
  //   Article 4: Max 18; 19–21 only with advisor approval & GPA >= 3.0; never > 21; Summer max 9
  //   Article 5: Probation (GPA < 2.0) max 12
  if (summer) {
    if (totalCredits > 9) {
      addViolation(
        "R4",
        4,
        `مجموع الساعات (${totalCredits}) يتجاوز الحد الأعلى للفصل الصيفي (9 ساعات معتمدة).`,
        `Total credits (${totalCredits}) exceeds the summer term maximum of 9 credit hours.`,
        { keyword: ["الفصل الصيفي", "summer"] }
      );
    }
  } else if (onProbation) {
    if (totalCredits > 12) {
      addViolation(
        "R4",
        5,
        `مجموع الساعات (${totalCredits}) يتجاوز الحد الأقصى للطالب الموضوع تحت الإنذار الأكاديمي (12 ساعة).`,
        `Total credits (${totalCredits}) exceeds the probation maximum of 12 credit hours.`,
        { keyword: ["12 ساعة", "probation"] }
      );
    }
  } else if (totalCredits > 21) {
    addViolation(
      "R4",
      4,
      `مجموع الساعات (${totalCredits}) يتجاوز السقف الأعلى المطلق المسموح به في الفصل الرئيسي (21 ساعة حتى مع موافقة المرشد).`,
      `Total credits (${totalCredits}) exceeds the absolute regular-term maximum of 21 credit hours.`,
      { keyword: ["21 ساعة", "21"] }
    );
  } else if (totalCredits > 18) {
    if (!plan.advisor_approved || plan.gpa < 3.0) {
      const missing: string[] = [];
      if (plan.gpa < 3.0) missing.push(`المعدل المطلوب 3.0 أو أعلى (الحالي: ${plan.gpa})`);
      if (!plan.advisor_approved) missing.push("موافقة المرشد الأكاديمي مطلوبة");
      addViolation(
        "R4",
        4,
        `لا يمكن تسجيل ${totalCredits} ساعة (فوق 18 وحتى 21): ${missing.join(" و ")}.`,
        `Cannot register ${totalCredits} credits (19–21 requires advisor approval and GPA >= 3.0; current GPA: ${plan.gpa}, approved: ${plan.advisor_approved}).`,
        { keyword: ["عن 18 ساعة", "18"] }
      );
    }
  } else if (enforceMinCredits && totalCredits < 12) {
    const required = plan.required_credits ?? DEFAULT_GRADUATION_CREDITS;
    const remainingForGrad = Math.max(0, required - plan.completed_credits);
    const allowedGraduatingException =
      Boolean(plan.is_graduating) &&
      (remainingForGrad === 0 || totalCredits <= remainingForGrad);
    if (!allowedGraduatingException) {
      addViolation(
        "R4",
        3,
        `مجموع الساعات (${totalCredits}) أقل من الحد الأدنى للفصل الرئيسي (12 ساعة معتمدة).`,
        `Total credits (${totalCredits}) is below the regular term minimum of 12 credit hours.`,
        { keyword: ["عن 12 ساعة", "12"] }
      );
    }
  }

  // R9: Max 2 hard courses (difficulty 4 or 5), max 1 on probation (Article 11)
  const hardLimit = onProbation ? 1 : 2;
  if (hardCoursesCount > hardLimit) {
    addViolation(
      "R9",
      11,
      `عدد المواد الصعبة (صعوبة 4 أو 5) هو ${hardCoursesCount}، والحد الأقصى المسموح به هو ${hardLimit}${onProbation ? " لأن الطالب تحت الإنذار الأكاديمي" : ""}.`,
      `Hard courses count (difficulty 4 or 5) is ${hardCoursesCount}, exceeding the maximum of ${hardLimit}${onProbation ? " on probation" : ""}.`,
      { keyword: onProbation ? ["الإنذار الأكاديمي", "مادة واحدة"] : ["مادتين", "difficulty"] }
    );
  }

  return {
    ok: violations.length === 0,
    violations,
    total_credits: totalCredits,
    hard_courses_count: hardCoursesCount,
    conditional_notes: conditionalNotes,
  };
}

/**
 * Shared single-course eligibility checker for Person 2 (/plan) and Person 3 (/advisor).
 */
export function checkCourseEligibility(
  course: Course,
  sections: Section[],
  plan: PlanState,
  catalog: Course[],
  guide: GuideArticle[]
): CourseEligibility {
  // Check completed bucket (e.g., electives already satisfied)
  if (course.bucket && plan.completed_buckets?.[course.bucket]) {
    return {
      course,
      matched_sections: [],
      status: "NOT_ALLOWED",
      reason_ar: `تم استكمال جميع ساعات فئة "${course.bucket}" في خطة الطالب فلا تُقترح منها مواد إضافية.`,
      reason_en: `Required hours for bucket "${course.bucket}" are already completed, so no more courses from it are suggested.`,
      source: getQuoteForArticle(guide, 17) ?? getQuoteForArticle(guide, 12),
    };
  }

  // R7: Already passed with C or higher (latest attempt per Article 12)
  const selfStatus = getCourseLatestStatus(course.code, plan.courses, catalog);
  if (selfStatus.status === "PASSED" && selfStatus.latestGrade && !isGradeBelowC(selfStatus.latestGrade)) {
    return {
      course,
      matched_sections: [],
      status: "NOT_ALLOWED",
      rule_code: "R7",
      reason_ar: `المادة مجتازة مسبقاً بتقدير ${selfStatus.latestGrade}، ولا يُسمح بإعادتها إلا إذا كانت أقل من C.`,
      reason_en: `Already passed with grade ${selfStatus.latestGrade}. Repeating is only allowed when grade is below C.`,
      source: getQuoteForArticle(guide, 12, ["C أو أعلى", "repeat"]),
    };
  }

  // Currently in progress
  if (selfStatus.status === "IN_PROGRESS") {
    return {
      course,
      matched_sections: [],
      status: "NOT_ALLOWED",
      reason_ar: `المادة قيد الدراسة حالياً (IN_PROGRESS).`,
      reason_en: `Course is currently in progress.`,
      source: getQuoteForArticle(guide, 6),
    };
  }

  // R6: Offered this term (with same-name / different-code matching)
  const { matched, matchedViaName } = findSectionsForCourse(course, sections);
  if (matched.length === 0) {
    return {
      course,
      matched_sections: [],
      status: "NOT_ALLOWED",
      rule_code: "R6",
      reason_ar: `المادة غير مطروحة في جدول هذا الفصل.`,
      reason_en: `Course is not offered in the current term timetable.`,
      source: getQuoteForArticle(guide, 8, ["غير مطروحة", "offered"]),
    };
  }

  // R5: All offered sections full (seats === 0)
  const openSections = matched.filter((s) => s.seats === null || s.seats > 0);
  if (openSections.length === 0) {
    return {
      course,
      matched_sections: matched,
      status: "NOT_ALLOWED",
      rule_code: "R5",
      reason_ar: `جميع شعب المادة المطروحة ممتلئة (0 مقعد متاح).`,
      reason_en: `All offered sections for this course are full (0 free seats).`,
      source: getQuoteForArticle(guide, 10, ["اكتملت سعتها", "seat"]),
      matched_via_name: matchedViaName,
    };
  }

  // R1: Prerequisites (supports both course codes AND credit-hour thresholds like 90CH / 80CH)
  const inProgressPrereqs: string[] = [];
  for (const prereqCode of course.prereqs) {
    const chMatch = prereqCode.trim().match(/^(\d+)\s*CH$/i);
    if (chMatch) {
      const requiredHours = Number(chMatch[1]);
      if (plan.completed_credits < requiredHours) {
        return {
          course,
          matched_sections: openSections,
          status: "NOT_ALLOWED",
          rule_code: "R1",
          reason_ar: `تشترط المادة إنهاء ${requiredHours} ساعة معتمدة (المنجز حالياً: ${plan.completed_credits} ساعة).`,
          reason_en: `Requires ${requiredHours} completed credit hours (current: ${plan.completed_credits}).`,
          source: getQuoteForArticle(guide, 6, ["المتطلب السابق", "prerequisite"]),
          matched_via_name: matchedViaName,
        };
      }
      continue;
    }

    const st = getCourseLatestStatus(prereqCode, plan.courses, catalog);
    if (st.status === "PASSED") continue;
    if (st.status === "IN_PROGRESS") {
      inProgressPrereqs.push(prereqCode);
      continue;
    }
    return {
      course,
      matched_sections: openSections,
      status: "NOT_ALLOWED",
      rule_code: "R1",
      reason_ar:
        st.status === "FAILED_OR_WITHDRAWN"
          ? `المتطلب السابق ${prereqCode} غير مجتاز (العلامة الأخيرة: ${st.latestGrade}).`
          : `المتطلب السابق ${prereqCode} غير مجتاز.`,
      reason_en:
        st.status === "FAILED_OR_WITHDRAWN"
          ? `Prerequisite ${prereqCode} not passed (latest grade: ${st.latestGrade}).`
          : `Prerequisite ${prereqCode} has not been passed.`,
      source: getQuoteForArticle(guide, 6, st.status === "FAILED_OR_WITHDRAWN" ? ["F وW وI", "prerequisite"] : ["قبل أن ينجح", "prerequisite"]),
      matched_via_name: matchedViaName,
    };
  }

  // R2: Corequisite note (course is eligible if coreq is passed or offered together)
  const missingCoreqs = course.coreqs.filter(
    (code) => getCourseLatestStatus(code, plan.courses, catalog).status !== "PASSED"
  );

  if (inProgressPrereqs.length > 0) {
    return {
      course,
      matched_sections: openSections,
      status: "CONDITIONAL_ON_IN_PROGRESS",
      reason_ar: `مسموحة بشرط النجاح في المتطلب السابق الجاري دراسته: ${inProgressPrereqs.join(", ")}.${matchedViaName ? " (طوبقت بالاسم مع كود مختلف في الجدول)" : ""}`,
      reason_en: `Allowed conditionally upon passing in-progress prerequisite: ${inProgressPrereqs.join(", ")}.${matchedViaName ? " (Matched by name with a different timetable code)" : ""}`,
      source: getQuoteForArticle(guide, 6, ["قبل أن ينجح", "prerequisite"]),
      matched_via_name: matchedViaName,
    };
  }

  const repeatNoteAr =
    selfStatus.status === "FAILED_OR_WITHDRAWN"
      ? ` (إعادة مسموحة لعدم الاجتياز: ${selfStatus.latestGrade})`
      : selfStatus.status === "PASSED" && selfStatus.latestGrade
        ? ` (تحسين مسموح لأن العلامة ${selfStatus.latestGrade} أقل من C)`
        : "";
  const repeatNoteEn =
    selfStatus.status === "FAILED_OR_WITHDRAWN"
      ? ` (Retake allowed; latest grade: ${selfStatus.latestGrade})`
      : selfStatus.status === "PASSED" && selfStatus.latestGrade
        ? ` (Repeat allowed because grade ${selfStatus.latestGrade} is below C)`
        : "";

  const coreqNoteAr =
    missingCoreqs.length > 0
      ? ` مع تسجيل المتطلب المتزامن ${missingCoreqs.join(", ")} في نفس الجدول.`
      : "";
  const coreqNoteEn =
    missingCoreqs.length > 0
      ? ` Must take corequisite ${missingCoreqs.join(", ")} in the same schedule.`
      : "";

  const nameMatchNoteAr = matchedViaName
    ? " (تمت مطابقة المادة بالاسم لأن كودها مختلف في الجدول)"
    : "";
  const nameMatchNoteEn = matchedViaName
    ? " (Matched by course name under a different timetable code)"
    : "";

  return {
    course,
    matched_sections: openSections,
    status: "READY",
    reason_ar: `مسموح بتسجيلها هذا الفصل${repeatNoteAr}${coreqNoteAr}${nameMatchNoteAr}`,
    reason_en: `Eligible to register this term${repeatNoteEn}${coreqNoteEn}${nameMatchNoteEn}`,
    source:
      selfStatus.status === "PASSED"
        ? getQuoteForArticle(guide, 12, ["أقل من C", "repeat"])
        : getQuoteForArticle(guide, 8, ["المواد المطروحة", "offered"]),
    matched_via_name: matchedViaName,
  };
}
