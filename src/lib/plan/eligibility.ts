import { checkCourseEligibility } from "../rules.ts";
import { calculateGpaAndCredits, isGpaCountableGrade } from "./gpa.ts";
import { normalizeCourseCode } from "./normalize.ts";
import type {
  Course,
  Grade,
  GuideArticle,
  GuideQuote,
  PlanState,
  RuleCode,
  Section,
} from "../types.ts";

export interface AllowedCourseItem {
  course: Course;
  sections: Section[];
  status: "READY" | "CONDITIONAL_ON_IN_PROGRESS";
  reason_ar: string;
  reason_en: string;
  source: GuideQuote | null;
  matched_via_name?: boolean;
}

export interface NotAllowedCourseItem {
  course: Course;
  sections: Section[];
  rule_code: RuleCode;
  reason_ar: string;
  reason_en: string;
  source: GuideQuote | null;
  matched_via_name?: boolean;
}

export interface EligibilityReport {
  student_id: string;
  gpa: number;
  completed_credits: number;
  required_credits?: number;
  on_probation: boolean;
  advisor_approved: boolean;
  guide_loaded: boolean;
  allowed: AllowedCourseItem[];
  not_allowed: NotAllowedCourseItem[];
  summary: {
    total_catalog: number;
    ready_count: number;
    conditional_count: number;
    not_allowed_count: number;
  };
}

/**
 * Computes "What can I take?" strictly from Person 1's deterministic rule engine
 * (`checkCourseEligibility`) with verbatim quotes from the loaded registration guide.
 */
export function computeEligibilityReport(
  plan: PlanState,
  catalog: Course[],
  sections: Section[],
  guide: GuideArticle[]
): EligibilityReport {
  const allowed: AllowedCourseItem[] = [];
  const notAllowed: NotAllowedCourseItem[] = [];

  for (const course of catalog) {
    const result = checkCourseEligibility(course, sections, plan, catalog, guide);
    if (result.status === "READY" || result.status === "CONDITIONAL_ON_IN_PROGRESS") {
      allowed.push({
        course: result.course,
        sections: result.matched_sections,
        status: result.status,
        reason_ar: result.reason_ar,
        reason_en: result.reason_en,
        source: result.source,
        matched_via_name: result.matched_via_name,
      });
    } else {
      notAllowed.push({
        course: result.course,
        sections: result.matched_sections,
        // Rule engine blocks already in-progress courses under the Article 12 repeat check
        // without a rule_code; always expose a concrete code to satisfy the API contract.
        rule_code: result.rule_code ?? "R7",
        reason_ar: result.reason_ar,
        reason_en: result.reason_en,
        source: result.source,
        matched_via_name: result.matched_via_name,
      });
    }
  }

  // Sort READY first, then CONDITIONAL_ON_IN_PROGRESS, then alphabetically
  allowed.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === "READY" ? -1 : 1;
    }
    return a.course.code.localeCompare(b.course.code);
  });

  notAllowed.sort((a, b) => a.course.code.localeCompare(b.course.code));

  return {
    student_id: plan.student_id,
    gpa: plan.gpa,
    completed_credits: plan.completed_credits,
    required_credits: plan.required_credits,
    on_probation: plan.on_probation,
    advisor_approved: plan.advisor_approved,
    guide_loaded: guide.length > 0,
    allowed,
    not_allowed: notAllowed,
    summary: {
      total_catalog: catalog.length,
      ready_count: allowed.filter((x) => x.status === "READY").length,
      conditional_count: allowed.filter((x) => x.status === "CONDITIONAL_ON_IN_PROGRESS").length,
      not_allowed_count: notAllowed.length,
    },
  };
}

export interface WhatIfDiffItem {
  course_code: string;
  course_name: string;
  before_status: "READY" | "CONDITIONAL_ON_IN_PROGRESS" | "NOT_ALLOWED";
  after_status: "READY" | "CONDITIONAL_ON_IN_PROGRESS" | "NOT_ALLOWED";
  reason_ar: string;
  reason_en: string;
  rule_code?: RuleCode;
}

export interface WhatIfResult {
  overrides: Record<string, Grade>;
  baseline_gpa: number;
  simulated_gpa: number;
  baseline_credits: number;
  simulated_credits: number;
  simulated_on_probation: boolean;
  newly_blocked: WhatIfDiffItem[];
  newly_unlocked: WhatIfDiffItem[];
  status_changed: WhatIfDiffItem[];
  simulated_report: EligibilityReport;
}

/**
 * Bonus "What if?" simulator (zero mutation of saved plan):
 * Lets a student test what happens if they fail (F), withdraw (W), or pass an IN_PROGRESS course.
 */
export function simulateWhatIfEligibility(
  plan: PlanState,
  overrides: Record<string, Grade>,
  catalog: Course[],
  sections: Section[],
  guide: GuideArticle[],
  creditOverrides: Record<string, number> = {}
): WhatIfResult {
  const normalizedOverrides: Record<string, Grade> = {};
  for (const [k, v] of Object.entries(overrides)) {
    normalizedOverrides[normalizeCourseCode(k)] = v;
  }

  const baselineReport = computeEligibilityReport(plan, catalog, sections, guide);

  // Build simulated course list
  const touched = new Set<string>();
  const simCourses = plan.courses.map((rec) => {
    const code = normalizeCourseCode(rec.code);
    if (Object.prototype.hasOwnProperty.call(normalizedOverrides, code)) {
      touched.add(code);
      const simGrade = normalizedOverrides[code];
      return {
        ...rec,
        grade: simGrade,
        unclear: false,
        counts_in_gpa: isGpaCountableGrade(simGrade),
      };
    }
    return { ...rec };
  });

  // If override references a course not yet in plan, append it virtually
  for (const [code, grade] of Object.entries(normalizedOverrides)) {
    if (!touched.has(code)) {
      simCourses.push({
        code,
        grade,
        counts_in_gpa: isGpaCountableGrade(grade),
      });
    }
  }

  const simCalc = calculateGpaAndCredits(simCourses, catalog, creditOverrides);
  const simPlan: PlanState = {
    ...plan,
    gpa: simCalc.gpa,
    completed_credits: simCalc.completed_credits,
    on_probation: simCalc.on_probation,
    courses: simCalc.courses,
  };

  const simReport = computeEligibilityReport(simPlan, catalog, sections, guide);

  const indexReport = (r: EligibilityReport) => {
    const map = new Map<
      string,
      { status: "READY" | "CONDITIONAL_ON_IN_PROGRESS" | "NOT_ALLOWED"; reason_ar: string; reason_en: string; rule_code?: RuleCode; name: string }
    >();
    for (const a of r.allowed) {
      map.set(a.course.code, {
        status: a.status,
        reason_ar: a.reason_ar,
        reason_en: a.reason_en,
        name: a.course.name_en,
      });
    }
    for (const n of r.not_allowed) {
      map.set(n.course.code, {
        status: "NOT_ALLOWED",
        reason_ar: n.reason_ar,
        reason_en: n.reason_en,
        rule_code: n.rule_code,
        name: n.course.name_en,
      });
    }
    return map;
  };

  const beforeMap = indexReport(baselineReport);
  const afterMap = indexReport(simReport);

  const newlyBlocked: WhatIfDiffItem[] = [];
  const newlyUnlocked: WhatIfDiffItem[] = [];
  const statusChanged: WhatIfDiffItem[] = [];

  for (const [code, after] of afterMap.entries()) {
    const before = beforeMap.get(code);
    if (!before || before.status === after.status) continue;
    const item: WhatIfDiffItem = {
      course_code: code,
      course_name: after.name,
      before_status: before.status,
      after_status: after.status,
      reason_ar: after.reason_ar,
      reason_en: after.reason_en,
      rule_code: after.rule_code,
    };
    if (before.status !== "NOT_ALLOWED" && after.status === "NOT_ALLOWED") {
      newlyBlocked.push(item);
    } else if (before.status === "NOT_ALLOWED" && after.status !== "NOT_ALLOWED") {
      newlyUnlocked.push(item);
    } else {
      statusChanged.push(item);
    }
  }

  return {
    overrides: normalizedOverrides,
    baseline_gpa: plan.gpa,
    simulated_gpa: simPlan.gpa,
    baseline_credits: plan.completed_credits,
    simulated_credits: simPlan.completed_credits,
    simulated_on_probation: simPlan.on_probation,
    newly_blocked: newlyBlocked,
    newly_unlocked: newlyUnlocked,
    status_changed: statusChanged,
    simulated_report: simReport,
  };
}
