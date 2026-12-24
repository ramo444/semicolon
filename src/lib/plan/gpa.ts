import { isPassingGrade } from "../rules.ts";
import {
  findCatalogCourseByName,
  normalizeCourseCode,
  normalizeDigits,
} from "./normalize.ts";
import type { Course, Grade, StudentCourseRecord, UnresolvedQuestion } from "../types.ts";

export const GRADE_POINTS: Record<Exclude<Grade, "W" | "I" | "P" | "IN_PROGRESS">, number> = {
  A: 4.0,
  "A-": 3.7,
  "B+": 3.3,
  B: 3.0,
  "B-": 2.7,
  "C+": 2.3,
  C: 2.0,
  "C-": 1.7,
  "D+": 1.3,
  D: 1.0,
  F: 0.0,
};

export function isGpaCountableGrade(grade: Grade): boolean {
  // Article 15: P (Pass) counts as passed/completed but is excluded from GPA.
  return grade !== "W" && grade !== "I" && grade !== "P" && grade !== "IN_PROGRESS";
}

function getCanonicalCourseKey(rec: StudentCourseRecord, catalog: Course[]): string {
  const code = normalizeCourseCode(rec.code);
  const exact = catalog.find((c) => normalizeCourseCode(c.code) === code);
  if (exact) return normalizeCourseCode(exact.code);

  const byName = findCatalogCourseByName(rec.name_raw, catalog);
  if (byName) return normalizeCourseCode(byName.code);

  return code;
}

function parseTermSortKey(term: string): number | null {
  const norm = normalizeDigits(term).toLowerCase();
  const yearMatch = norm.match(/(20\d{2})/);
  if (!yearMatch) return null;
  const year = Number(yearMatch[1]);
  let rank = 0;
  if (/الأول|الاول|first/.test(norm)) rank = 1;
  else if (/الثاني|الثانى|second/.test(norm)) rank = 2;
  else if (/الصيفي|الصيفى|summer/.test(norm)) rank = 3;
  else if (/spring/.test(norm)) rank = 1;
  else if (/fall/.test(norm)) rank = 2;
  else if (/winter/.test(norm)) rank = 3;
  else {
    const suffix = norm.match(new RegExp(`${year}\\s*[-/]\\s*([123])`));
    if (suffix) rank = Number(suffix[1]);
  }
  return year * 10 + rank;
}

function compareTerms(a?: string, b?: string): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const keyA = parseTermSortKey(a);
  const keyB = parseTermSortKey(b);
  if (keyA !== null && keyB !== null) {
    if (keyA !== keyB) return keyA - keyB;
    return a.localeCompare(b, undefined, { numeric: true });
  }
  // A term-tagged attempt is considered later than an attempt with no term info.
  if (keyA !== null) return 1;
  if (keyB !== null) return -1;
  return a.localeCompare(b, undefined, { numeric: true });
}

const GRADE_POINT_ORDER: Record<Grade, number> = {
  A: 4.0,
  "A-": 3.7,
  "B+": 3.3,
  B: 3.0,
  "B-": 2.7,
  "C+": 2.3,
  C: 2.0,
  "C-": 1.7,
  "D+": 1.3,
  D: 1.0,
  F: 0.0,
  W: -1,
  I: -1,
  P: 1,
  IN_PROGRESS: -2,
};

/**
 * Applies Article 12 repeat policy:
 * - W, I, and IN_PROGRESS never enter GPA or completed credits.
 * - When a course has multiple graded attempts, the latest term's graded attempt
 *   (or highest grade when terms are unspecified/identical) replaces earlier attempts
 *   in GPA & completed credits.
 */
export function applyRepeatPolicy(
  courses: StudentCourseRecord[],
  catalog: Course[]
): StudentCourseRecord[] {
  const indexed = courses.map((rec, idx) => ({
    rec: { ...rec, code: normalizeCourseCode(rec.code) },
    idx,
    key: getCanonicalCourseKey(rec, catalog),
  }));

  const groups = new Map<string, typeof indexed>();
  for (const item of indexed) {
    const list = groups.get(item.key) ?? [];
    list.push(item);
    groups.set(item.key, list);
  }

  const out: StudentCourseRecord[] = new Array(courses.length);

  for (const group of groups.values()) {
    // Recorded attempts include P (pass/exemption), since a later P replaces an earlier
    // graded attempt. W, I and IN_PROGRESS never enter GPA/completed credits and do not
    // erase an earlier recorded outcome.
    const gradedAttempts = group.filter(
      (g) =>
        !g.rec.unclear &&
        g.rec.grade !== "W" &&
        g.rec.grade !== "I" &&
        g.rec.grade !== "IN_PROGRESS"
    );

    // Pick which attempt counts (Article 12: latest repeat replaces earlier grade)
    let winningIdx = -1;
    if (gradedAttempts.length > 0) {
      const hasTermInfo = gradedAttempts.some((g) => Boolean(g.rec.term && g.rec.term.trim()));
      const sorted = [...gradedAttempts].sort((a, b) => {
        if (hasTermInfo) {
          const tc = compareTerms(a.rec.term, b.rec.term);
          if (tc !== 0) return tc;
        }
        // Fallback when terms are missing/equal: prefer highest grade, then later row index
        const gpDiff = GRADE_POINT_ORDER[a.rec.grade] - GRADE_POINT_ORDER[b.rec.grade];
        if (gpDiff !== 0) return gpDiff;
        return a.idx - b.idx;
      });
      winningIdx = sorted[sorted.length - 1].idx;
    }

    const isMultiAttempt = group.length > 1;
    const hasWinner = winningIdx !== -1;

    for (const item of group) {
      const isWinner = item.idx === winningIdx;
      const counts = isWinner && !item.rec.unclear && isGpaCountableGrade(item.rec.grade);
      out[item.idx] = {
        ...item.rec,
        counts_in_gpa: counts,
        is_repeat: isMultiAttempt && hasWinner && !isWinner,
      };
    }
  }

  return out;
}

export interface GpaCalculationResult {
  gpa: number;
  completed_credits: number;
  attempted_gpa_credits: number;
  quality_points: number;
  in_progress_credits: number;
  on_probation: boolean;
  courses: StudentCourseRecord[];
  unknown_credit_courses: string[];
  bucket_credits: Record<string, number>;
}

/**
 * Resolves credit hours for a student course record from the catalog.
 * Returns null if the course is not found in the catalog.
 */
function resolveCourseCredits(rec: StudentCourseRecord, catalog: Course[]): { credits: number | null; bucket?: string } {
  const code = normalizeCourseCode(rec.code);
  const exact = catalog.find((c) => normalizeCourseCode(c.code) === code);
  if (exact) return { credits: exact.credits, bucket: exact.bucket };

  const byName = findCatalogCourseByName(rec.name_raw, catalog);
  if (byName) return { credits: byName.credits, bucket: byName.bucket };

  return { credits: null };
}

/**
 * Deterministic GPA & completed-credits calculator supporting:
 * - Standard 4.0 scale (A=4.0, A-=3.7, ..., D=1.0, F=0.0)
 * - Article 12 repeat replacement
 * - Exclusion of W, I, and IN_PROGRESS from GPA and completed credits
 * - Optional override credits map for courses missing from catalog
 */
export function calculateGpaAndCredits(
  rawCourses: StudentCourseRecord[],
  catalog: Course[],
  creditOverrides: Record<string, number> = {}
): GpaCalculationResult {
  const courses = applyRepeatPolicy(rawCourses, catalog);
  let qualityPoints = 0;
  let attemptedGpaCredits = 0;
  let completedCredits = 0;
  let inProgressCredits = 0;
  const unknownCreditCourses: string[] = [];
  const bucketCredits: Record<string, number> = {};

  for (const rec of courses) {
    if (rec.unclear) continue;

    const { credits: catalogCredits, bucket } = resolveCourseCredits(rec, catalog);
    const override = creditOverrides[normalizeCourseCode(rec.code)];
    const overrideCredits =
      typeof override === "number" && Number.isFinite(override) && override >= 0
        ? override
        : null;
    const credits = catalogCredits ?? overrideCredits;

    if (credits === null) {
      if (!unknownCreditCourses.includes(rec.code)) {
        unknownCreditCourses.push(rec.code);
      }
      continue;
    }

    if (rec.grade === "IN_PROGRESS") {
      inProgressCredits += credits;
      continue;
    }

    // W, I and P never enter the GPA calculation
    if (isGpaCountableGrade(rec.grade) && rec.counts_in_gpa) {
      const pts = GRADE_POINTS[rec.grade as Exclude<Grade, "W" | "I" | "P" | "IN_PROGRESS">];
      qualityPoints += pts * credits;
      attemptedGpaCredits += credits;
    }

    // Passing grades (including P) earn completed credits; W, I, F and IN_PROGRESS do not.
    // Article 12: only the winning (latest) attempt counts — superseded passing attempts
    // never add duplicate completed or bucket credits.
    if (isPassingGrade(rec.grade) && !rec.is_repeat) {
      completedCredits += credits;
      if (bucket) {
        bucketCredits[bucket] = (bucketCredits[bucket] ?? 0) + credits;
      }
    }
  }

  const gpa =
    attemptedGpaCredits > 0
      ? Math.round((qualityPoints / attemptedGpaCredits) * 100) / 100
      : 0;

  return {
    gpa,
    completed_credits: completedCredits,
    attempted_gpa_credits: attemptedGpaCredits,
    quality_points: Math.round(qualityPoints * 100) / 100,
    in_progress_credits: inProgressCredits,
    on_probation: attemptedGpaCredits > 0 && gpa < 2.0,
    courses,
    unknown_credit_courses: unknownCreditCourses,
    bucket_credits: bucketCredits,
  };
}

export interface PrintedComparison {
  printed_gpa: number | null;
  calculated_gpa: number;
  gpa_matches: boolean;
  printed_completed_credits: number | null;
  calculated_completed_credits: number;
  credits_match: boolean;
  questions: UnresolvedQuestion[];
}

/**
 * Compares printed GPA & completed credits extracted from the uploaded file against
 * server-calculated values. Any mismatch generates an explicit confirmation question.
 */
export function comparePrintedVsCalculated(
  printedGpa: number | null,
  printedCredits: number | null,
  calculatedGpa: number,
  calculatedCredits: number
): PrintedComparison {
  const questions: UnresolvedQuestion[] = [];
  const gpaMatches =
    printedGpa === null || Math.abs(printedGpa - calculatedGpa) <= 0.02;
  const creditsMatch =
    printedCredits === null || printedCredits === calculatedCredits;

  if (!gpaMatches && printedGpa !== null) {
    questions.push({
      id: "mismatch_gpa",
      field: "gpa",
      question_ar: `المعدل التراكمي المطبوع في الملف (${printedGpa.toFixed(2)}) يختلف عن المعدل المحسوب من المواد (${calculatedGpa.toFixed(2)}). أيهما يجب اعتماده؟ (تحقق من أي علامات ناقصة أو مكررة)`,
      question_en: `Printed GPA (${printedGpa.toFixed(2)}) differs from calculated GPA (${calculatedGpa.toFixed(2)}). Please verify which value is accurate before confirming.`,
      options: [
        `Use calculated: ${calculatedGpa.toFixed(2)}`,
        `Acknowledge mismatch (printed: ${printedGpa.toFixed(2)}, calculated: ${calculatedGpa.toFixed(2)})`,
      ],
    });
  }

  if (!creditsMatch && printedCredits !== null) {
    questions.push({
      id: "mismatch_credits",
      field: "completed_credits",
      question_ar: `الساعات المنجزة المطبوعة في الملف (${printedCredits}) تختلف عن الساعات المحسوبة (${calculatedCredits}). يرجى مراجعة المواد قبل التأكيد.`,
      question_en: `Printed completed credits (${printedCredits}) differs from calculated credits (${calculatedCredits}). Please review your courses before confirming.`,
      options: [
        `Use calculated: ${calculatedCredits}`,
        `Acknowledge mismatch (${printedCredits} printed vs ${calculatedCredits} calculated)`,
      ],
    });
  }

  return {
    printed_gpa: printedGpa,
    calculated_gpa: calculatedGpa,
    gpa_matches: gpaMatches,
    printed_completed_credits: printedCredits,
    calculated_completed_credits: calculatedCredits,
    credits_match: creditsMatch,
    questions,
  };
}
