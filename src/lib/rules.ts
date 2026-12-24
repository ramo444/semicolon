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
  F: 0,
  W: -1,
  I: -1,
  IN_PROGRESS: -2,
};

export function isPassingGrade(grade: Grade): boolean {
  return GRADE_RANK[grade] >= GRADE_RANK.D;
}

export function isGradeBelowC(grade: Grade): boolean {
  return isPassingGrade(grade) && GRADE_RANK[grade] < GRADE_RANK.C;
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
  // Not even 1 minute overlap allowed
  return a.start_min < b.end_min && b.start_min < a.end_min;
}

/**
 * Resolves a course record from the catalog by exact code first, then by normalized name.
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
    const norm = normalizeArabic(rawName);
    if (norm.length >= 3) {
      const byName = catalog.find(
        (c) =>
          normalizeArabic(c.name_en) === norm ||
          (c.name_ar ? normalizeArabic(c.name_ar) === norm : false)
      );
      if (byName) return { course: byName, matchedViaName: true };
    }
  }

  return { course: null, matchedViaName: false };
}

/**
 * Finds timetable sections for a catalog course by exact code OR normalized course name
 * (handles courses offered under the same name with a different code).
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

  const normEn = normalizeArabic(course.name_en);
  const normAr = course.name_ar ? normalizeArabic(course.name_ar) : "";
  const byName = sections.filter((s) => {
    if (!s.offered || !s.course_name_raw) return false;
    const ns = normalizeArabic(s.course_name_raw);
    return (normEn.length >= 3 && ns === normEn) || (normAr.length >= 3 && ns === normAr);
  });
  return { matched: byName, matchedViaName: byName.length > 0 };
}

function getCourseBestStatus(
  courseCode: string,
  planCourses: StudentCourseRecord[],
  catalog: Course[]
): {
  status: "PASSED" | "IN_PROGRESS" | "FAILED_OR_WITHDRAWN" | "NOT_TAKEN";
  bestGrade?: Grade;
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

  let bestPassed: Grade | undefined;
  let hasInProgress = false;
  let hasFailLike = false;

  for (const m of matches) {
    if (isPassingGrade(m.grade)) {
      if (!bestPassed || GRADE_RANK[m.grade] > GRADE_RANK[bestPassed]) {
        bestPassed = m.grade;
      }
    } else if (m.grade === "IN_PROGRESS") {
      hasInProgress = true;
    } else {
      hasFailLike = true;
    }
  }

  if (bestPassed) return { status: "PASSED", bestGrade: bestPassed };
  if (hasInProgress) return { status: "IN_PROGRESS", bestGrade: "IN_PROGRESS" };
  if (hasFailLike) return { status: "FAILED_OR_WITHDRAWN", bestGrade: matches[0].grade };
  return { status: "NOT_TAKEN" };
}

export interface ValidateOptions {
  enforceMinCredits?: boolean;
}

/**
 * Deterministic validation of a candidate schedule against all nine rules (R1–R9).
 * Quotes verbatim text from the loaded registration guide whenever available.
 */
export function validateSchedule(
  selectedSections: Section[],
  plan: PlanState,
  catalog: Course[],
  guide: GuideArticle[],
  options: ValidateOptions = {}
): RuleResult {
  const enforceMinCredits = options.enforceMinCredits ?? true;
  const violations: RuleViolation[] = [];
  const conditionalNotes: RuleResult["conditional_notes"] = [];

  const addViolation = (
    code: RuleCode,
    articleNo: number,
    messageAr: string,
    messageEn: string,
    extra: { course_code?: string; section_id?: string; keyword?: string } = {}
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
        { course_code: courseKey, keyword: "section" }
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
        { course_code: section.course_code, section_id: section.id, keyword: "seat" }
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
        { course_code: section.course_code, section_id: section.id, keyword: "offered" }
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

    // R1: Prerequisites
    for (const prereqCode of course.prereqs) {
      const st = getCourseBestStatus(prereqCode, plan.courses, catalog);
      if (st.status === "PASSED") {
        continue;
      }
      if (st.status === "IN_PROGRESS") {
        conditionalNotes.push({
          course_code: course.code,
          prereq_code: prereqCode,
          message_ar: `المادة ${course.code} مسموحة بشرط النجاح في المتطلب السابق الجاري دراسته حالياً (${prereqCode}).`,
          message_en: `${course.code} may be taken conditionally upon passing its in-progress prerequisite (${prereqCode}).`,
          source: getQuoteForArticle(guide, 6, "prerequisite"),
        });
        continue;
      }
      const reasonAr =
        st.status === "FAILED_OR_WITHDRAWN"
          ? `المتطلب السابق ${prereqCode} غير مجتاز (العلامة المسجلة: ${st.bestGrade}، المطلوب D أو أعلى).`
          : `المتطلب السابق ${prereqCode} غير مجتاز للمادة ${course.code}.`;
      const reasonEn =
        st.status === "FAILED_OR_WITHDRAWN"
          ? `Prerequisite ${prereqCode} for ${course.code} is not passed (grade: ${st.bestGrade}; D or higher required).`
          : `Prerequisite ${prereqCode} for ${course.code} has not been passed.`;
      addViolation("R1", 6, reasonAr, reasonEn, {
        course_code: course.code,
        section_id: section.id,
        keyword: "prerequisite",
      });
    }

    // R2: Corequisites (passed OR in same schedule)
    for (const coreqCode of course.coreqs) {
      const st = getCourseBestStatus(coreqCode, plan.courses, catalog);
      const inSameSchedule = scheduleCourseCodes.has(coreqCode.toUpperCase());
      if (st.status === "PASSED" || inSameSchedule) {
        continue;
      }
      addViolation(
        "R2",
        7,
        `المتطلب المتزامن ${coreqCode} للمادة ${course.code} يجب أن يكون مجتازاً أو مسجلاً في نفس الجدول.`,
        `Corequisite ${coreqCode} for ${course.code} must be already passed or taken in the same schedule.`,
        { course_code: course.code, section_id: section.id, keyword: "corequisite" }
      );
    }

    // R7: Repeat rule (passed course cannot be repeated unless grade < C)
    const selfStatus = getCourseBestStatus(course.code, plan.courses, catalog);
    if (selfStatus.status === "PASSED" && selfStatus.bestGrade) {
      if (!isGradeBelowC(selfStatus.bestGrade)) {
        addViolation(
          "R7",
          12,
          `لا يمكن إعادة المادة ${course.code} لأن الطالب اجتازها بعلامة ${selfStatus.bestGrade} (الإعادة مسموحة فقط لأقل من C).`,
          `Course ${course.code} cannot be repeated because it was already passed with ${selfStatus.bestGrade} (repeat allowed only below C).`,
          { course_code: course.code, section_id: section.id, keyword: "repeat" }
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
          { course_code: a.course_code, section_id: a.id, keyword: "overlap" }
        );
      }
    }
  }

  // R4: Credit hour limits (Articles 3, 4, 5)
  if (plan.on_probation) {
    if (totalCredits > 12) {
      addViolation(
        "R4",
        4,
        `مجموع الساعات (${totalCredits}) يتجاوز الحد الأقصى للطالب على الإنذار الأكاديمي (12 ساعة).`,
        `Total credits (${totalCredits}) exceeds the probation maximum of 12 credit hours.`,
        { keyword: "probation" }
      );
    }
  } else if (totalCredits > 21) {
    addViolation(
      "R4",
      5,
      `مجموع الساعات (${totalCredits}) يتجاوز السقف الأعلى المطلق المسموح به (21 ساعة حتى مع موافقة المرشد).`,
      `Total credits (${totalCredits}) exceeds the absolute maximum of 21 credit hours.`,
      { keyword: "21" }
    );
  } else if (totalCredits > 18) {
    if (!plan.advisor_approved || plan.gpa < 3.0) {
      const missing: string[] = [];
      if (plan.gpa < 3.0) missing.push(`المعدل المطلوب 3.0 أو أعلى (الحالي: ${plan.gpa})`);
      if (!plan.advisor_approved) missing.push("موافقة المرشد الأكاديمي مطلوبة");
      addViolation(
        "R4",
        5,
        `لا يمكن تسجيل ${totalCredits} ساعة (فوق 18 وحتى 21): ${missing.join(" و ")}.`,
        `Cannot register ${totalCredits} credits (19–21 requires advisor approval and GPA >= 3.0; current GPA: ${plan.gpa}, approved: ${plan.advisor_approved}).`,
        { keyword: "18" }
      );
    }
  } else if (enforceMinCredits && totalCredits < 12) {
    addViolation(
      "R4",
      3,
      `مجموع الساعات (${totalCredits}) أقل من الحد الأدنى للفصل العادي (12 ساعة).`,
      `Total credits (${totalCredits}) is below the regular term minimum of 12 credit hours.`,
      { keyword: "12" }
    );
  }

  // R9: Max 2 hard courses (difficulty 4 or 5), max 1 on probation (Article 11)
  const hardLimit = plan.on_probation ? 1 : 2;
  if (hardCoursesCount > hardLimit) {
    addViolation(
      "R9",
      11,
      `عدد المواد الصعبة (صعوبة 4 أو 5) هو ${hardCoursesCount}، والحد الأقصى المسموح به هو ${hardLimit}${plan.on_probation ? " لأن الطالب على الإنذار" : ""}.`,
      `Hard courses count (difficulty 4 or 5) is ${hardCoursesCount}, exceeding the maximum of ${hardLimit}${plan.on_probation ? " on probation" : ""}.`,
      { keyword: "difficulty" }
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
      source: getQuoteForArticle(guide, 12) ?? getQuoteForArticle(guide, 3),
    };
  }

  // R7: Already passed with C or higher
  const selfStatus = getCourseBestStatus(course.code, plan.courses, catalog);
  if (selfStatus.status === "PASSED" && selfStatus.bestGrade && !isGradeBelowC(selfStatus.bestGrade)) {
    return {
      course,
      matched_sections: [],
      status: "NOT_ALLOWED",
      rule_code: "R7",
      reason_ar: `المادة مجتازة مسبقاً بعلامة ${selfStatus.bestGrade}، ولا يُسمح بإعادتها إلا إذا كانت أقل من C.`,
      reason_en: `Already passed with grade ${selfStatus.bestGrade}. Repeating is only allowed when grade is below C.`,
      source: getQuoteForArticle(guide, 12, "repeat"),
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
      source: getQuoteForArticle(guide, 8, "offered"),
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
      source: getQuoteForArticle(guide, 10, "seat"),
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
          source: getQuoteForArticle(guide, 6, "prerequisite"),
          matched_via_name: matchedViaName,
        };
      }
      continue;
    }

    const st = getCourseBestStatus(prereqCode, plan.courses, catalog);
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
          ? `المتطلب السابق ${prereqCode} غير مجتاز (العلامة: ${st.bestGrade}).`
          : `المتطلب السابق ${prereqCode} غير مجتاز.`,
      reason_en:
        st.status === "FAILED_OR_WITHDRAWN"
          ? `Prerequisite ${prereqCode} not passed (grade: ${st.bestGrade}).`
          : `Prerequisite ${prereqCode} has not been passed.`,
      source: getQuoteForArticle(guide, 6, "prerequisite"),
      matched_via_name: matchedViaName,
    };
  }

  // R2: Corequisite note (course is eligible if coreq is passed or offered together)
  const missingCoreqs = course.coreqs.filter(
    (code) => getCourseBestStatus(code, plan.courses, catalog).status !== "PASSED"
  );

  if (inProgressPrereqs.length > 0) {
    return {
      course,
      matched_sections: openSections,
      status: "CONDITIONAL_ON_IN_PROGRESS",
      reason_ar: `مسموحة بشرط النجاح في المتطلب السابق الجاري دراسته: ${inProgressPrereqs.join(", ")}.${matchedViaName ? " (طوبقت بالاسم مع كود مختلف في الجدول)" : ""}`,
      reason_en: `Allowed conditionally upon passing in-progress prerequisite: ${inProgressPrereqs.join(", ")}.${matchedViaName ? " (Matched by name with a different timetable code)" : ""}`,
      source: getQuoteForArticle(guide, 6, "prerequisite"),
      matched_via_name: matchedViaName,
    };
  }

  const repeatNoteAr =
    selfStatus.status === "FAILED_OR_WITHDRAWN"
      ? ` (إعادة مسموحة لعدم الاجتياز: ${selfStatus.bestGrade})`
      : selfStatus.status === "PASSED" && selfStatus.bestGrade
        ? ` (تحسين مسموح لأن العلامة ${selfStatus.bestGrade} أقل من C)`
        : "";
  const repeatNoteEn =
    selfStatus.status === "FAILED_OR_WITHDRAWN"
      ? ` (Retake allowed; previous grade: ${selfStatus.bestGrade})`
      : selfStatus.status === "PASSED" && selfStatus.bestGrade
        ? ` (Repeat allowed because grade ${selfStatus.bestGrade} is below C)`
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
        ? getQuoteForArticle(guide, 12, "repeat")
        : getQuoteForArticle(guide, 8, "offered"),
    matched_via_name: matchedViaName,
  };
}
