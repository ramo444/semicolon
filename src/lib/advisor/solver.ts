import type {
  Course,
  DatasetState,
  GuideQuote,
  PlanState,
  Section,
} from "../types.ts";
import { validateSchedule } from "../rules.ts";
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

function overlaps(a: Section, b: Section): boolean {
  if (a.start_min === null || b.start_min === null) return false;
  if (!a.days.some((day) => b.days.includes(day))) return false;
  return a.start_min < b.end_min! && b.start_min! < a.end_min!;
}

function stableKey(section: Section): string {
  return `${section.course_code}|${section.section_no}|${section.id}`;
}

export function solveSchedules(
  parsed: ParsedRequest,
  plan: PlanState,
  dataset: DatasetState
): GeneratedSchedule[] {
  const catalog = dataset.catalog.length ? dataset.catalog : MOCK_CATALOG;
  const sections = dataset.sections.length ? dataset.sections : MOCK_SECTIONS;
  const { conditions, preferences } = parsed;

  if (conditions.required_courses.length) {
    const available = new Set(sections.map((s) => s.course_code.toUpperCase()));
    if (conditions.required_courses.some((code) => !available.has(code))) return [];
  }

  const selectable = sections
    .filter((s) => s.offered && s.seats !== 0)
    .filter((s) => !conditions.excluded_courses.includes(s.course_code.toUpperCase()))
    .filter((s) => !conditions.blocked_hours.includes(
      s.start_min === null ? "" : `${String(Math.floor(s.start_min / 60)).padStart(2, "0")}:00`
    ))
    .filter((s) => !s.days.some((day) => conditions.blocked_days.includes(day)))
    .sort((a, b) => stableKey(a).localeCompare(stableKey(b)));

  const noTime = selectable.filter((s) => s.start_min === null || s.end_min === null);
  const timed = selectable.filter((s) => s.start_min !== null && s.end_min !== null);
  const byCourse = new Map<string, Section[]>();
  for (const section of timed) {
    const code = section.course_code.toUpperCase();
    if (!byCourse.has(code)) byCourse.set(code, []);
    byCourse.get(code)!.push(section);
  }

  const codes = Array.from(byCourse.keys()).sort();
  const target = conditions.target_credits ?? (plan.on_probation ? 12 : 15);
  const maxTarget = Math.min(target, plan.on_probation ? 12 : 18);
  const best: Section[][] = [];

  const noTimeByCourse = new Set(noTime.map((s) => s.course_code.toUpperCase()));
  let noTimeCredits = noTime.reduce((sum, section) => {
    const course = catalog.find((c) => c.code.toUpperCase() === section.course_code.toUpperCase());
    return sum + (course?.credits ?? 0);
  }, 0);

  function dfs(index: number, chosen: Section[], credits: number) {
    if (best.length >= 30) return;
    if (credits >= maxTarget) {
      const fixed = [...chosen, ...noTime];
      const unique = fixed.filter((section, i, arr) => arr.findIndex((x) => x.id === section.id) === i);
      best.push(unique);
      return;
    }
    if (index >= codes.length) {
      if (credits + noTimeCredits >= 12) {
        const fixed = [...chosen, ...noTime];
        best.push(fixed.filter((section, i, arr) => arr.findIndex((x) => x.id === section.id) === i));
      }
      return;
    }

    for (const section of byCourse.get(codes[index]) ?? []) {
      if (chosen.some((existing) => overlaps(existing, section))) continue;
      if (conditions.required_courses.length && !conditions.required_courses.includes(codes[index])) continue;
      const course = catalog.find((c) => c.code.toUpperCase() === codes[index]);
      if (!course) continue;
      if (credits + course.credits + noTimeCredits > maxTarget + 3) continue;
      dfs(index + 1, [...chosen, section], credits + course.credits);
    }
    dfs(index + 1, chosen, credits);
  }

  dfs(0, [], noTimeCredits);

  const exact: Section[][] = [];
  for (const candidate of best) {
    const total = candidate.reduce((sum, section) => {
      const course = catalog.find((c) => c.code.toUpperCase() === section.course_code.toUpperCase());
      return sum + (course?.credits ?? 0);
    }, 0);
    if (total <= maxTarget + 0.001) exact.push(candidate);
  }

  const unique = Array.from(new Map(exact.map((candidate) => [
    candidate.map((s) => s.id).sort().join("|"),
    candidate,
  ])).values());

  unique.sort((a, b) => {
    const scoreA = preferenceScore(a, preferences);
    const scoreB = preferenceScore(b, preferences);
    if (scoreB !== scoreA) return scoreB - scoreA;
    return a.map((s) => s.id).sort().join("|").localeCompare(b.map((s) => s.id).sort().join("|"));
  });

  const output: GeneratedSchedule[] = [];
  for (const candidate of unique) {
    const result = validateSchedule(candidate, plan, catalog, dataset.guide);
    if (!result.ok) continue;
    const timedSections = candidate.filter((s) => s.start_min !== null);
    const noTimeSections = candidate.filter((s) => s.start_min === null);
    const { satisfied, relaxed } = describePreferences(candidate, preferences);
    const explanations = timedSections.map((section) => ({
      course_code: section.course_code,
      reason_ar: `تمت إضافة المادة وفق الشعبة المتاحة والقواعد المعتمدة.`,
      reason_en: `Added according to the available section and approved rules.`,
      source: getQuoteForArticle(dataset.guide, 8, ["المواد المطروحة", "offered"]),
    }));
    const unionReview = target > 18 && target <= 21 && plan.gpa >= 3 && !plan.advisor_approved;
    output.push({
      id: `schedule-${candidate.map((s) => s.id).sort().join("-")}`,
      sections: timedSections,
      no_time_sections: noTimeSections,
      total_credits: result.total_credits,
      ...(target > result.total_credits ? {
        note_ar: `طلبت ${target} ساعة، لكن أقصى عدد متاح ومتوافق هو ${result.total_credits} ساعة بسبب بيانات المواد والقواعد.`,
        note_en: `You requested ${target} credits, but only ${result.total_credits} valid credits are available in the current data.`,
      } : {}),
      satisfied_prefs: satisfied,
      relaxed_prefs: relaxed,
      explanations,
      union_review_required: unionReview,
    });
    if (output.length === 3) break;
  }
  return output;
}

function preferenceScore(sections: Section[], preferences: ParsedRequest["preferences"]): number {
  let score = 0;
  if (preferences.free_days.length) {
    const used = new Set(sections.flatMap((s) => s.days));
    score += preferences.free_days.filter((day) => !used.has(day)).length * 10;
  }
  if (preferences.avoid_early) {
    score += sections.filter((s) => s.start_min !== null && s.start_min >= 600).length * 2;
  }
  if (preferences.prefer_compact) {
    const usedDays = new Set(sections.flatMap((s) => s.days));
    score += (8 - usedDays.size) * 2;
  }
  return score;
}

function describePreferences(sections: Section[], preferences: ParsedRequest["preferences"]) {
  const satisfied: string[] = [];
  const relaxed: GeneratedSchedule["relaxed_prefs"] = [];
  const used = new Set(sections.flatMap((s) => s.days));
  for (const day of preferences.free_days) {
    if (!used.has(day)) satisfied.push(`Free day: ${day}`);
    else relaxed.push({
      pref: `free_day:${day}`,
      reason_ar: `تعذر جعل يوم ${day} فارغاً دون كسر شرط الساعات أو تعارض الشعب.`,
      reason_en: `Could not keep ${day} free without breaking the credit target or section constraints.`,
    });
  }
  if (preferences.avoid_early) {
    if (sections.every((s) => s.start_min === null || s.start_min >= 600)) satisfied.push("Avoid early classes");
    else relaxed.push({
      pref: "avoid_early",
      reason_ar: "تعذر تجنب المحاضرات المبكرة مع الحفاظ على الجدول الصحيح.",
      reason_en: "Could not avoid early classes while preserving a valid schedule.",
    });
  }
  if (preferences.prefer_compact) {
    const usedDays = new Set(sections.flatMap((s) => s.days));
    if (usedDays.size <= 3) satisfied.push("Compact schedule");
    else relaxed.push({
      pref: "prefer_compact",
      reason_ar: "تعذر ضغط جميع المحاضرات في أيام أقل ضمن الشعب المتاحة.",
      reason_en: "A compact schedule was not possible with the available sections.",
    });
  }
  return { satisfied, relaxed };
}
