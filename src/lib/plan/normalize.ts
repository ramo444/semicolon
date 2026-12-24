import { normalizeArabic, normalizeDigits } from "../guide.ts";
import type { Course, Grade } from "../types.ts";

export { normalizeArabic, normalizeDigits };

export const VALID_GRADES: Grade[] = [
  "A",
  "A-",
  "B+",
  "B",
  "B-",
  "C+",
  "C",
  "C-",
  "D+",
  "D",
  "F",
  "W",
  "I",
  "P",
  "IN_PROGRESS",
];

export const GRADE_LABELS_AR: Record<Grade, string> = {
  A: "A (أ / ممتاز)",
  "A-": "A- (أ-)",
  "B+": "B+ (ب+)",
  B: "B (ب / جيد)",
  "B-": "B- (ب-)",
  "C+": "C+ (ج+)",
  C: "C (ج / مقبول)",
  "C-": "C- (ج-)",
  "D+": "D+ (د+)",
  D: "D (د)",
  F: "F (راسب)",
  W: "W (منسحب)",
  I: "I (غير مكتمل)",
  P: "P (ناجح / لا يدخل المعدل)",
  IN_PROGRESS: "IN_PROGRESS (تدرس حالياً)",
};

const ARABIC_GRADE_MAP: Record<string, Grade> = {
  "ا+": "A",
  "ا": "A",
  "ممتاز": "A",
  "ا-": "A-",
  "ب+": "B+",
  "جيد جدا": "B+",
  "ب": "B",
  "جيد": "B",
  "ب-": "B-",
  "ج+": "C+",
  "ج": "C",
  "مقبول": "C",
  "ج-": "C-",
  "د+": "D+",
  "د": "D",
  "راسب": "F",
  "ر": "F",
  "ف": "F",
  "ه": "F",
  "منسحب": "W",
  "م": "W",
  "س": "W",
  "غير مكتمل": "I",
  "غير مكتمله": "I",
  "غ": "I",
  "ناجح": "P",
  "ناجحة": "P",
  "ناجحه": "P",
  "معفى": "P",
  "معفاه": "P",
  "تدرس": "IN_PROGRESS",
  "يدرس": "IN_PROGRESS",
  "قيد الدراسه": "IN_PROGRESS",
  "جاري": "IN_PROGRESS",
  "جاريه": "IN_PROGRESS",
  "مسجل": "IN_PROGRESS",
  "مسجله": "IN_PROGRESS",
  "حالي": "IN_PROGRESS",
  "حاليا": "IN_PROGRESS",
  "دراسه حاليه": "IN_PROGRESS",
};

const ENGLISH_GRADE_MAP: Record<string, Grade> = {
  A: "A",
  "A+": "A",
  "A-": "A-",
  "B+": "B+",
  B: "B",
  "B-": "B-",
  "C+": "C+",
  C: "C",
  "C-": "C-",
  "D+": "D+",
  D: "D",
  "D-": "D",
  F: "F",
  FAIL: "F",
  W: "W",
  WP: "W",
  WF: "W",
  WITHDRAWN: "W",
  I: "I",
  INC: "I",
  INCOMPLETE: "I",
  P: "P",
  PASS: "P",
  PASSED: "P",
  IP: "IN_PROGRESS",
  IN_PROGRESS: "IN_PROGRESS",
  "IN PROGRESS": "IN_PROGRESS",
  INPROGRESS: "IN_PROGRESS",
  CURRENT: "IN_PROGRESS",
  REGISTERED: "IN_PROGRESS",
  REG: "IN_PROGRESS",
  TAKING: "IN_PROGRESS",
};

export interface NormalizedGradeResult {
  grade: Grade | null;
  unclear: boolean;
  raw: string;
}

/**
 * Normalizes English or Arabic grades (including "أ/ب/ج/د/ر/تدرس").
 * Never guesses when a grade is illegible, garbled, or ambiguous.
 */
export function normalizeGrade(raw: string): NormalizedGradeResult {
  const original = raw ?? "";
  const cleaned = normalizeDigits(original)
    .replace(/\u0640/g, "") // tatweel
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, "") // tashkeel
    .trim();

  if (!cleaned) {
    return { grade: null, unclear: true, raw: original };
  }

  // Exemption / pass records: "معفى", "معفى***", "/معفى $$", "هـ/معفى", "ناجح"
  // Article 15: P (Pass/Exemption) earns completed credits but is excluded from GPA.
  // Must be checked before the generic illegible-symbol rule because fixtures may add ***/$.
  const isExemptionOrPass =
    !/(?:غير|not)\s+(?:معفى|ناجح[ةه]?)/i.test(cleaned) &&
    (/معفى/.test(cleaned) || /(?:^|\s)ناجح[ةه]?(?=\s|$)/.test(cleaned));
  if (isExemptionOrPass) {
    return { grade: "P", unclear: false, raw: original };
  }

  // Hybrid past-term status "تدرس/هـ": carries a recorded هـ (failing/withheld) grade,
  // NOT a plain in-progress registration. Counts as attempted with 0 quality points.
  if (/^تدرس\s*\/\s*[ههـ]$/.test(cleaned)) {
    return { grade: "F", unclear: false, raw: original };
  }

  // Explicit illegible / placeholder tokens must NEVER be guessed
  if (
    /^[?*#\-_—–./\\~]+$/.test(cleaned) ||
    cleaned.includes("?") ||
    cleaned.includes("*") ||
    /^(n\/?a|unknown|unclear|blur|illegible|tbd|xxx|غير واضح|غير مقروء|مبهم)$/i.test(cleaned)
  ) {
    return { grade: null, unclear: true, raw: original };
  }

  // Handle Unicode directional marks and weird punctuation
  const stripped = cleaned
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // Handle trailing/leading brackets e.g. "(B+)" or "[أ]"
  const unwrapped = stripped.replace(/^[()\[\]]+|[()\[\]]+$/g, "").trim();

  const upper = unwrapped.toUpperCase();
  if (Object.prototype.hasOwnProperty.call(ENGLISH_GRADE_MAP, upper)) {
    return { grade: ENGLISH_GRADE_MAP[upper], unclear: false, raw: original };
  }

  // Normalize Arabic letters while keeping '+' and '-' signs
  const arKey = unwrapped
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim();

  if (Object.prototype.hasOwnProperty.call(ARABIC_GRADE_MAP, arKey)) {
    return { grade: ARABIC_GRADE_MAP[arKey], unclear: false, raw: original };
  }

  // Check reversed RTL minus/plus like "+ب" or "-ج"
  const reversedMatch = arKey.match(/^([+-])\s*([ابجدهرمغس])$/);
  if (reversedMatch) {
    const flipped = `${reversedMatch[2]}${reversedMatch[1]}`;
    if (Object.prototype.hasOwnProperty.call(ARABIC_GRADE_MAP, flipped)) {
      return { grade: ARABIC_GRADE_MAP[flipped], unclear: false, raw: original };
    }
  }

  return { grade: null, unclear: true, raw: original };
}

/**
 * Normalizes a course code: converts Arabic-Indic digits to ASCII, removes separators, uppercases.
 * Preserves letter 'O' vs digit '0' intentionally so ambiguity detection can flag it.
 */
export function normalizeCourseCode(raw: string): string {
  return normalizeDigits(raw ?? "")
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/[\s\-_]+/g, "")
    .trim()
    .toUpperCase();
}

/**
 * Parses a localized number (supports Arabic-Indic digits and Arabic decimal separator ٫).
 */
export function parseLocalizedNumber(raw: string): number | null {
  const cleaned = normalizeDigits(raw ?? "")
    .replace(/٫/g, ".")
    .replace(/,/g, ".")
    .trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

/**
 * Produces a confusable-folded skeleton (O/0 -> 0, I/L/1 -> 1, S/5 -> 5, B/8 -> 8).
 */
function confusableKey(code: string): string {
  return code
    .toUpperCase()
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/S/g, "5")
    .replace(/B/g, "8");
}

export interface CodeAmbiguityResult {
  status: "exact" | "ambiguous" | "unknown";
  exactMatch?: Course;
  candidates: Course[];
  reason_ar?: string;
  reason_en?: string;
}

/**
 * Checks whether a parsed course code matches the catalog unambiguously.
 * NEVER auto-corrects O vs 0 (e.g., CSO101 vs CS101 or CS0101) — flags it as ambiguous!
 */
export function detectCodeAmbiguity(rawCode: string, catalog: Course[]): CodeAmbiguityResult {
  const code = normalizeCourseCode(rawCode);
  if (!code || catalog.length === 0) {
    return { status: "unknown", candidates: [] };
  }

  const exact = catalog.find((c) => normalizeCourseCode(c.code) === code);
  if (exact) {
    return { status: "exact", exactMatch: exact, candidates: [exact] };
  }

  const codeConf = confusableKey(code);
  const candidates: Course[] = [];
  const seen = new Set<string>();
  let hasOZeroTrap = false;

  for (const course of catalog) {
    const catCode = normalizeCourseCode(course.code);
    const catConf = confusableKey(catCode);

    // 1. Direct OCR confusable match (O<->0, I<->1, etc.)
    if (catConf === codeConf && catCode !== code) {
      if (!seen.has(catCode)) {
        candidates.push(course);
        seen.add(catCode);
        if (code.includes("O") || code.includes("0") || catCode.includes("O") || catCode.includes("0")) {
          hasOZeroTrap = true;
        }
      }
      continue;
    }

    // 2. Single extra/missing 'O' or '0' (e.g. CSO101 -> CS101 or CS0101 -> CS101)
    const strippedCodeO0 = code.replace(/[O0]/g, "");
    const strippedCatO0 = catCode.replace(/[O0]/g, "");
    if (
      strippedCodeO0.length >= 4 &&
      strippedCodeO0 === strippedCatO0 &&
      Math.abs(code.length - catCode.length) <= 1
    ) {
      if (!seen.has(catCode)) {
        candidates.push(course);
        seen.add(catCode);
        hasOZeroTrap = true;
      }
      continue;
    }

    // 3. Edit distance 1 for codes of length >= 4
    if (code.length >= 4 && catCode.length >= 4 && levenshtein(code, catCode) === 1) {
      if (!seen.has(catCode)) {
        candidates.push(course);
        seen.add(catCode);
        if (/[O0]/.test(code) || /[O0]/.test(catCode)) {
          hasOZeroTrap = true;
        }
      }
    }
  }

  if (candidates.length > 0) {
    return {
      status: "ambiguous",
      candidates,
      reason_ar: hasOZeroTrap
        ? `رمز المادة "${code}" قد يحتوي على التباس بين حرف O ورقم 0 أو رمز مشابه. يرجى اختيار الرمز الصحيح من الكتالوج.`
        : `رمز المادة "${code}" غير مطابق تماماً للكتالوج لكنه قريب من رموز موجودة. يرجى التأكيد.`,
      reason_en: hasOZeroTrap
        ? `Course code "${code}" looks ambiguous (possible O/0 confusion or near match). Please confirm the exact catalog code.`
        : `Course code "${code}" closely matches catalog course(s). Please confirm instead of guessing.`,
    };
  }

  return { status: "unknown", candidates: [] };
}

/**
 * Finds a catalog course by normalized English or Arabic name (handles same name, different code).
 */
export function findCatalogCourseByName(rawName: string | undefined, catalog: Course[]): Course | null {
  if (!rawName) return null;
  const norm = normalizeArabic(rawName);
  if (norm.length < 3) return null;

  const exact = catalog.find(
    (c) =>
      normalizeArabic(c.name_en) === norm ||
      (c.name_ar ? normalizeArabic(c.name_ar) === norm : false)
  );
  if (exact) return exact;

  // Slightly looser match when PDF extraction drops punctuation/prefixes
  return (
    catalog.find((c) => {
      const en = normalizeArabic(c.name_en);
      const ar = c.name_ar ? normalizeArabic(c.name_ar) : "";
      if (norm.length >= 6 && en.length >= 6 && (en.includes(norm) || norm.includes(en))) return true;
      if (norm.length >= 5 && ar.length >= 5 && (ar.includes(norm) || norm.includes(ar))) return true;
      return false;
    }) ?? null
  );
}

/**
 * Checks whether a token looks like a course code (e.g. CS101, CSO101, MATH201, 0901101, CIS-210).
 */
export function looksLikeCourseCode(token: string): boolean {
  const norm = normalizeCourseCode(token);
  // Alphanumeric university code like CS101, CSO101, SE302, CIS210, COMP1010, ARAB101
  if (/^[A-Z]{2,6}\d{3,4}[A-Z]?$/.test(norm)) return true;
  // O/0 trap like CSO101, CS0101, MATHO101
  if (/^[A-Z]{2,6}[O0]\d{2,4}[A-Z]?$/.test(norm)) return true;
  // Pure numeric university course code (e.g., 0901101, 7701011101, 1910011100)
  if (/^\d{6,10}$/.test(norm)) return true;
  return false;
}
