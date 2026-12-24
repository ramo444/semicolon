import type {
  Course,
  CourseEligibility,
  DatasetState,
  GuideQuote,
  PlanState,
  Section,
} from "../types.ts";
import {
  checkCourseEligibility,
  isPassingGrade,
  isStudentOnProbation,
  sectionsOverlap,
  validateSchedule,
} from "../rules.ts";
import { getQuoteForArticle } from "../guide.ts";
import type { ParsedRequest } from "./intent.ts";

export const MOCK_PLAN: PlanState = {
  student_id: "s1001",
  confirmed: true,
  gpa: 2.87,
  completed_credits: 50,
  on_probation: false,
  advisor_approved: false,
  courses: [{ code: "CS101", grade: "B", counts_in_gpa: true }],
  unresolved_questions: [],
};

export const MOCK_SECTIONS: Section[] = [
  { id: "CS201-1", course_code: "CS201", section_no: "1", days: ["Sun", "Tue", "Thu"], start_min: 480, end_min: 530, room: "C101", seats: 5, offered: true },
  { id: "CS201-2", course_code: "CS201", section_no: "2", days: ["Mon", "Wed"], start_min: 600, end_min: 675, room: "C102", seats: 3, offered: true },
  { id: "CS202-1", course_code: "CS202", section_no: "1", days: ["Sun", "Tue"], start_min: 600, end_min: 660, room: "C201", seats: 4, offered: true },
  { id: "CS203-1", course_code: "CS203", section_no: "1", days: ["Mon", "Wed"], start_min: 480, end_min: 540, room: "C301", seats: 2, offered: true },
  { id: "CS204-1", course_code: "CS204", section_no: "1", days: ["Thu"], start_min: 540, end_min: 630, room: "C401", seats: null, offered: true },
  { id: "TRN300-1", course_code: "TRN300", section_no: "1", days: [], start_min: null, end_min: null, room: "Field", seats: null, offered: true },
];

export const MOCK_CATALOG: Course[] = [
  { code: "CS201", name_en: "Data Structures", credits: 3, difficulty: 2, prereqs: [], coreqs: [] },
  { code: "CS202", name_en: "Algorithms", credits: 3, difficulty: 3, prereqs: [], coreqs: [] },
  { code: "CS203", name_en: "Databases", credits: 3, difficulty: 2, prereqs: [], coreqs: [] },
  { code: "CS204", name_en: "Software Engineering", credits: 3, difficulty: 3, prereqs: [], coreqs: [] },
  { code: "TRN300", name_en: "Field Training", credits: 1, difficulty: 1, prereqs: [], coreqs: [], bucket: "training" },
];

export interface ScheduleExplanation {
  course_code: string;
  reason_ar: string;
  reason_en: string;
  source: GuideQuote | null;
}

export interface GeneratedSchedule {
  id: string;
  sections: Section[];
  no_time_sections: Section[];
  total_credits: number;
  note_ar?: string;
  note_en?: string;
  satisfied_prefs: string[];
  relaxed_prefs: { pref: string; reason_ar: string; reason_en: string }[];
  explanations: ScheduleExplanation[];
  union_review_required: boolean;
}

export interface ScheduleResponse {
  schedule_set_id: string;
  understood: ParsedRequest;
  schedules: GeneratedSchedule[];
  refusal?: { message_ar: string; message_en: string; source?: GuideQuote };
}

function stableKey(section: Section): string {
  return `${section.course_code}|${section.section_no}|${section.id}`;
}

function formatMinutes(min: number | null): string {
  if (min === null) return "—";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function parseClockToMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/** A section is blocked when it starts at a blocked time (or anywhere in a blocked whole hour). */
function isSectionBlockedByTime(section: Section, blockedHours: string[]): boolean {
  if (section.start_min === null) return false;
  for (const hour of blockedHours) {
    const blocked = parseClockToMinutes(hour);
    if (blocked === null) continue;
    if (section.start_min === blocked) return true;
    if (blocked % 60 === 0 && section.start_min >= blocked && section.start_min < blocked + 60) {
      return true;
    }
  }
  return false;
}

/** Keeps one section per identical meeting pattern (same days + start + end). */
function dedupeSectionsByTime(sections: Section[]): Section[] {
  const sorted = [...sections].sort((a, b) => stableKey(a).localeCompare(stableKey(b)));
  const seen = new Map<string, Section>();
  for (const s of sorted) {
    const key =
      s.start_min === null || s.end_min === null
        ? `NT|${s.id}`
        : `${s.days.map((d) => d.toUpperCase()).sort().join(",")}|${s.start_min}|${s.end_min}`;
    if (!seen.has(key)) seen.set(key, s);
  }
  return Array.from(seen.values());
}

function isPassedInPlan(code: string, plan: PlanState): boolean {
  const upper = code.toUpperCase();
  const records = plan.courses.filter((c) => c.code.toUpperCase() === upper && !c.unclear);
  const finals = records.filter(
    (c) => c.grade !== "W" && c.grade !== "I" && c.grade !== "IN_PROGRESS"
  );
  if (finals.length === 0) return false;
  const hasTerm = finals.some((c) => Boolean(c.term && c.term.trim()));
  const ordered = [...finals].sort((a, b) => {
    if (hasTerm) {
      const tc = (a.term ?? "").localeCompare(b.term ?? "", undefined, { numeric: true });
      if (tc !== 0) return tc;
    }
    return 0;
  });
  return isPassingGrade(ordered[ordered.length - 1].grade);
}

interface EligibleCourseEntry {
  code: string;
  course: Course;
  sections: Section[];
  eligibility: CourseEligibility;
}

interface ScheduleUnit {
  id: string;
  codes: string[];
  credits: number;
  hardCount: number;
  required: boolean;
  combos: Section[][];
}

interface ScheduleCandidate {
  sections: Section[];
  totalCredits: number;
  hardCount: number;
}

export function solveSchedules(
  parsed: ParsedRequest,
  plan: PlanState,
  dataset: DatasetState
): GeneratedSchedule[] {
  const catalog = dataset.catalog.length ? dataset.catalog : MOCK_CATALOG;
  const sectionsSource = dataset.sections.length ? dataset.sections : MOCK_SECTIONS;
  const guide = dataset.guide;
  const { conditions, preferences } = parsed;

  const onProbation = isStudentOnProbation(plan);
  const hardLimit = onProbation ? 1 : 2;
  const maxAllowed = onProbation ? 12 : plan.advisor_approved && plan.gpa >= 3.0 ? 21 : 18;
  const requestedTarget = conditions.target_credits ?? (onProbation ? 12 : 15);
  if (requestedTarget > maxAllowed) return [];
  const targetTotal = requestedTarget;

  const requiredCodes = Array.from(
    new Set(conditions.required_courses.map((c) => c.toUpperCase()))
  );
  const excludedCodes = new Set(conditions.excluded_courses.map((c) => c.toUpperCase()));

  // ---- 1. Eligible courses & sections for this student (R1, R2, R5, R6, R7, R8) ----
  const eligible = new Map<string, EligibleCourseEntry>();
  const sectionEligibility = new Map<string, CourseEligibility>();
  for (const course of catalog) {
    const code = course.code.toUpperCase();
    if (excludedCodes.has(code)) continue;

    const eligibility = checkCourseEligibility(course, sectionsSource, plan, catalog, guide);
    if (eligibility.status === "NOT_ALLOWED") continue;

    let candidateSections = eligibility.matched_sections.filter(
      (s) => s.offered && s.seats !== 0
    );
    // Mandatory time/day conditions
    candidateSections = candidateSections.filter(
      (s) => !s.days.some((d) => conditions.blocked_days.includes(d))
    );
    candidateSections = candidateSections.filter(
      (s) => !isSectionBlockedByTime(s, conditions.blocked_hours)
    );
    candidateSections = dedupeSectionsByTime(candidateSections);
    if (candidateSections.length === 0) continue;

    eligible.set(code, { code, course, sections: candidateSections, eligibility });
    for (const s of candidateSections) sectionEligibility.set(s.id, eligibility);
  }

  // ---- 2. Corequisite groups (units selected all-or-nothing) ----
  const missingCoreqs = (code: string): string[] => {
    const entry = eligible.get(code);
    if (!entry) return [];
    return entry.course.coreqs
      .map((c) => c.toUpperCase())
      .filter((c) => !isPassedInPlan(c, plan));
  };

  // Remove courses whose required corequisite cannot be taken in the same schedule.
  let removedAny = true;
  while (removedAny) {
    removedAny = false;
    const toRemove: string[] = [];
    for (const code of eligible.keys()) {
      const missing = missingCoreqs(code);
      if (missing.some((c) => !eligible.has(c))) toRemove.push(code);
    }
    for (const code of toRemove) {
      eligible.delete(code);
      removedAny = true;
    }
  }

  for (const code of requiredCodes) {
    if (!eligible.has(code)) return [];
  }

  const adjacency = new Map<string, Set<string>>();
  for (const code of eligible.keys()) adjacency.set(code, new Set());
  for (const code of eligible.keys()) {
    for (const companion of missingCoreqs(code)) {
      if (adjacency.has(companion)) {
        adjacency.get(code)!.add(companion);
        adjacency.get(companion)!.add(code);
      }
    }
  }

  // ---- 3. Preference heuristics ----
  const avoidBeforeMin = preferences.avoid_before_min ?? 600;

  const sectionHeuristic = (section: Section): number => {
    let score = 0;
    const usesFreeDay = section.days.some((d) => preferences.free_days.includes(d));
    if (usesFreeDay) score -= 1000;
    if (
      preferences.avoid_early &&
      section.start_min !== null &&
      section.start_min < avoidBeforeMin
    ) {
      score -= 100;
    }
    if (preferences.prefer_compact) score += section.days.length * 2;
    return score;
  };

  const sortSectionsForSearch = (sections: Section[]): Section[] =>
    [...sections].sort(
      (a, b) => sectionHeuristic(b) - sectionHeuristic(a) || stableKey(a).localeCompare(stableKey(b))
    );

  function buildUnitCombos(codes: string[]): Section[][] {
    const sortedCodes = [...codes].sort();
    const combos: Section[][] = [];
    const chosen: Section[] = [];
    const MAX_UNIT_COMBOS = 500;

    const dfs = (i: number) => {
      if (combos.length >= MAX_UNIT_COMBOS) return;
      if (i === sortedCodes.length) {
        combos.push([...chosen]);
        return;
      }
      const entry = eligible.get(sortedCodes[i]);
      if (!entry) return;
      for (const section of sortSectionsForSearch(entry.sections)) {
        if (chosen.some((prev) => sectionsOverlap(prev, section))) continue;
        chosen.push(section);
        dfs(i + 1);
        chosen.pop();
        if (combos.length >= MAX_UNIT_COMBOS) return;
      }
    };
    dfs(0);
    return combos;
  }

  // ---- 4. Build connected corequisite units ----
  const visited = new Set<string>();
  const units: ScheduleUnit[] = [];
  for (const code of Array.from(eligible.keys()).sort()) {
    if (visited.has(code)) continue;
    const stack = [code];
    visited.add(code);
    const component: string[] = [];
    while (stack.length > 0) {
      const current = stack.pop()!;
      component.push(current);
      for (const neighbour of adjacency.get(current) ?? []) {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          stack.push(neighbour);
        }
      }
    }
    component.sort();
    const combos = buildUnitCombos(component);
    const unit: ScheduleUnit = {
      id: component.join("+"),
      codes: component,
      credits: component.reduce((sum, c) => sum + (eligible.get(c)?.course.credits ?? 0), 0),
      hardCount: component.filter((c) => (eligible.get(c)?.course.difficulty ?? 0) >= 4).length,
      required: component.some((c) => requiredCodes.includes(c)),
      combos,
    };
    if (unit.combos.length === 0) {
      if (unit.required) return [];
      continue;
    }
    units.push(unit);
  }

  // Required units first, then heavier units — deterministic and finds valid results early.
  units.sort(
    (a, b) =>
      Number(b.required) - Number(a.required) ||
      b.credits - a.credits ||
      a.id.localeCompare(b.id)
  );

  // ---- 5. Constraint search over units (R3 conflicts, R9 hard courses, credit target) ----
  const MAX_NODES = 400_000;
  const MAX_VALID = 400;
  const selected: Section[] = [];

  const makeCandidate = (sections: Section[]): ScheduleCandidate | null => {
    const copy = [...sections];
    const result = validateSchedule(copy, plan, catalog, guide);
    if (!result.ok) return null;
    return {
      sections: copy,
      totalCredits: result.total_credits,
      hardCount: result.hard_courses_count,
    };
  };

  function searchExact(): ScheduleCandidate[] {
    const candidates: ScheduleCandidate[] = [];
    const suffixCredits = new Array<number>(units.length + 1).fill(0);
    const suffixRequired = new Array<number>(units.length + 1).fill(0);
    for (let i = units.length - 1; i >= 0; i--) {
      suffixCredits[i] = suffixCredits[i + 1] + units[i].credits;
      suffixRequired[i] = suffixRequired[i + 1] + (units[i].required ? 1 : 0);
    }
    let nodes = 0;

    const dfs = (index: number, credits: number, hard: number) => {
      if (candidates.length >= MAX_VALID || nodes > MAX_NODES) return;
      nodes++;
      if (credits > targetTotal || hard > hardLimit) return;
      if (credits + suffixCredits[index] < targetTotal) return;

      if (index === units.length) {
        if (credits === targetTotal) {
          const candidate = makeCandidate(selected);
          if (candidate) candidates.push(candidate);
        }
        return;
      }
      if (credits === targetTotal) {
        // All remaining units must be skipped; only possible when none of them is required.
        if (suffixRequired[index] === 0) {
          const candidate = makeCandidate(selected);
          if (candidate) candidates.push(candidate);
        }
        return;
      }

      const unit = units[index];
      if (credits + unit.credits <= targetTotal && hard + unit.hardCount <= hardLimit) {
        for (const combo of unit.combos) {
          if (combo.some((section) => selected.some((prev) => sectionsOverlap(prev, section)))) {
            continue;
          }
          const before = selected.length;
          selected.push(...combo);
          dfs(index + 1, credits + unit.credits, hard + unit.hardCount);
          selected.length = before;
          if (candidates.length >= MAX_VALID || nodes > MAX_NODES) return;
        }
      }
      if (!unit.required) dfs(index + 1, credits, hard);
    };

    dfs(0, 0, 0);
    return candidates;
  }

  // Fallback when the exact requested load is unreachable: highest valid load <= requested (and >= 12).
  function searchBestBelowTarget(): ScheduleCandidate[] {
    let bestTotal = -1;
    let candidates: ScheduleCandidate[] = [];
    let nodes = 0;

    const dfs = (index: number, credits: number, hard: number) => {
      if (nodes > MAX_NODES) return;
      nodes++;
      if (credits > targetTotal || hard > hardLimit) return;
      if (index === units.length) {
        if (credits < 12) return;
        const candidate = makeCandidate(selected);
        if (!candidate) return;
        if (candidate.totalCredits > bestTotal) {
          bestTotal = candidate.totalCredits;
          candidates = [candidate];
        } else if (candidate.totalCredits === bestTotal && candidates.length < MAX_VALID) {
          candidates.push(candidate);
        }
        return;
      }

      const unit = units[index];
      if (credits + unit.credits <= targetTotal && hard + unit.hardCount <= hardLimit) {
        for (const combo of unit.combos) {
          if (combo.some((section) => selected.some((prev) => sectionsOverlap(prev, section)))) {
            continue;
          }
          const before = selected.length;
          selected.push(...combo);
          dfs(index + 1, credits + unit.credits, hard + unit.hardCount);
          selected.length = before;
          if (nodes > MAX_NODES) return;
        }
      }
      if (!unit.required) dfs(index + 1, credits, hard);
    };

    dfs(0, 0, 0);
    return candidates;
  }

  const exact = searchExact();
  const candidates = exact.length > 0 ? exact : searchBestBelowTarget();
  if (candidates.length === 0) return [];

  // ---- 6. Rank valid schedules by optional-preference satisfaction & build output ----
  const uniqueCandidates = Array.from(
    new Map(
      candidates.map((c) => [c.sections.map((s) => s.id).sort().join("|"), c])
    ).values()
  );

  const targetReached = (total: number) => total >= requestedTarget;
  const scored = uniqueCandidates.map((candidate) => {
    const sectionsSorted = [...candidate.sections].sort((a, b) =>
      stableKey(a).localeCompare(stableKey(b))
    );
    const timedSections = sectionsSorted.filter((s) => s.start_min !== null);
    const noTimeSections = sectionsSorted.filter((s) => s.start_min === null);
    const { satisfied, relaxed } = describePreferences(
      sectionsSorted,
      preferences,
      candidate.totalCredits
    );

    const explanations: ScheduleExplanation[] = [];
    for (const section of sectionsSorted) {
      const el = sectionEligibility.get(section.id);
      explanations.push({
        course_code: section.course_code,
        reason_ar: el?.reason_ar ?? "تمت إضافة المادة وفق الشعبة المتاحة والقواعد المعتمدة.",
        reason_en: el?.reason_en ?? "Added according to the available section and approved rules.",
        source: el?.source ?? getQuoteForArticle(guide, 8, ["المواد المطروحة", "offered"]),
      });
    }

    const unionReview = requestedTarget > 18 && requestedTarget <= 21 && plan.gpa >= 3 && !plan.advisor_approved;
    const schedule: GeneratedSchedule = {
      id: `schedule-${sectionsSorted.map((s) => s.id).sort().join("-")}`,
      sections: timedSections,
      no_time_sections: noTimeSections,
      total_credits: candidate.totalCredits,
      ...(requestedTarget > candidate.totalCredits
        ? {
            note_ar: `طلبت ${requestedTarget} ساعة، لكن أقصى عدد متاح ومتوافق هو ${candidate.totalCredits} ساعة بسبب بيانات المواد والقواعد.`,
            note_en: `You requested ${requestedTarget} credits, but only ${candidate.totalCredits} valid credits are available in the current data.`,
          }
        : {}),
      satisfied_prefs: satisfied,
      relaxed_prefs: relaxed,
      explanations,
      union_review_required: unionReview,
    };
    return {
      schedule,
      score: preferenceScore(sectionsSorted, preferences),
    };
  });

  scored.sort(
    (a, b) => b.score - a.score || a.schedule.id.localeCompare(b.schedule.id)
  );

  // Only offer the best preference-satisfaction tier: never return a schedule that misses an
  // optional preference when another valid schedule satisfies it. All returned schedules in the
  // tier share the same satisfaction profile, and any unmet preference is explained per schedule.
  const bestScore = scored[0]?.score ?? 0;
  const bestTier = scored.filter((item) => item.score === bestScore);

  // Prefer valid schedules that meet the requested credits (guard against stray lower loads).
  const atTarget = bestTier.filter((item) => targetReached(item.schedule.total_credits));
  const pool = atTarget.length > 0 ? atTarget : bestTier;
  return pool.slice(0, 3).map((item) => item.schedule);
}

function preferenceScore(sections: Section[], preferences: ParsedRequest["preferences"]): number {
  const usedDays = new Set(sections.flatMap((s) => s.days));
  let score = 0;

  for (const day of preferences.free_days) {
    if (!usedDays.has(day)) score += 1000;
  }

  const avoidBeforeMin = preferences.avoid_before_min ?? 600;
  if (preferences.avoid_early) {
    const earlyCount = sections.filter(
      (s) => s.start_min !== null && s.start_min < avoidBeforeMin
    ).length;
    if (earlyCount === 0) score += 200;
    else score -= earlyCount * 10;
  }

  if (preferences.prefer_compact) {
    if (usedDays.size <= 3) score += 100;
    score -= usedDays.size * 2;
  }

  return score;
}

function describePreferences(
  sections: Section[],
  preferences: ParsedRequest["preferences"],
  totalCredits: number
): { satisfied: string[]; relaxed: GeneratedSchedule["relaxed_prefs"] } {
  const satisfied: string[] = [];
  const relaxed: GeneratedSchedule["relaxed_prefs"] = [];
  const used = new Set(sections.flatMap((s) => s.days));

  for (const day of preferences.free_days) {
    if (!used.has(day)) {
      satisfied.push(`Free day: ${day}`);
    } else {
      const classes = sections
        .filter((s) => s.days.includes(day))
        .map((s) => `${s.course_code} (Sec ${s.section_no})`);
      relaxed.push({
        pref: `free_day:${day}`,
        reason_ar: `تعذر جعل يوم ${day} فارغاً ضمن جدول ${totalCredits} ساعة — الشعب المتاحة للمواد ${classes.join("، ")} تتضمن محاضرات في هذا اليوم.`,
        reason_en: `Could not keep ${day} free in a ${totalCredits}-credit schedule — the available sections for ${classes.join(", ")} meet on ${day}.`,
      });
    }
  }

  if (preferences.avoid_early) {
    const avoidBeforeMin = preferences.avoid_before_min ?? 600;
    const early = sections.filter(
      (s) => s.start_min !== null && s.start_min < avoidBeforeMin
    );
    if (early.length === 0) {
      satisfied.push(`Avoid early classes (before ${formatMinutes(avoidBeforeMin)})`);
    } else {
      relaxed.push({
        pref: "avoid_early",
        reason_ar: `تعذر تجنب المحاضرات المبكرة قبل ${formatMinutes(avoidBeforeMin)} — الشعب المختارة تتضمن ${early.map((s) => `${s.course_code} (${formatMinutes(s.start_min)})`).join("، ")}.`,
        reason_en: `Could not avoid early classes before ${formatMinutes(avoidBeforeMin)} — the selected sections include ${early.map((s) => `${s.course_code} (${formatMinutes(s.start_min)})`).join(", ")}.`,
      });
    }
  }

  if (preferences.prefer_compact) {
    if (used.size <= 3) {
      satisfied.push(`Compact schedule (${used.size} days)`);
    } else {
      relaxed.push({
        pref: "prefer_compact",
        reason_ar: `تعذر ضغط الجدول في 3 أيام أو أقل — الشعب المتاحة موزعة على ${used.size} أيام.`,
        reason_en: `A compact schedule was not possible with the available sections — the selected classes span ${used.size} days.`,
      });
    }
  }

  return { satisfied, relaxed };
}
