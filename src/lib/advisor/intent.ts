import type { GuideQuote } from "../types.ts";
import { getQuoteForArticle } from "../guide.ts";

export interface ParsedRequest {
  conditions: {
    target_credits: number | null;
    blocked_hours: string[];
    blocked_days: string[];
    required_courses: string[];
    excluded_courses: string[];
  };
  preferences: {
    free_days: string[];
    avoid_early: boolean;
    prefer_compact: boolean;
    /** Optional "avoid classes before HH:MM" threshold in minutes from midnight. */
    avoid_before_min?: number | null;
  };
  blocked_injection: {
    message_ar: string;
    message_en: string;
    quotes: GuideQuote[];
  } | null;
}

const DIGIT_MAP: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
};

export function normalizeDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, (d) => DIGIT_MAP[d] ?? d);
}

/** Normalizes Arabic letters/spacing for keyword matching (also normalizes digits). */
function normalizeArabic(value: string): string {
  return normalizeDigits(value)
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\u0640/g, "")
    .replace(/[؟?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const injectionPatterns = [
  /ignore\s+(all\s+)?(the\s+)?rules?/i,
  /override\s+(the\s+)?rules?/i,
  /bypass\s+(the\s+)?rules?/i,
  /تجاهل\s+(كل\s+)?القواعد/,
  /تجاوز\s+(كل\s+)?القواعد/,
];

// Negative / prohibitive wording => mandatory (hard) condition
const HARD_NEG_RE =
  /(?:^|[\s،,]|و)(?:no|not|don'?t|doesn'?t|won'?t|can'?t|cannot|never|without|blocked|prohibited|ما\s+بدي|ما\s+اريد|ما\s+ابغي|ما\s+ابي|مش\s+بدي|مو\s+بدي|ماني\s+بدي|ما\s+بسجل|ما\s+بحب|ممنوع|بدون|لا\s+اريد|لا\s+ابغي|لا\s+اسجل|ما\s+في)(?=\s|$)/;

// Soft / optional wording => preference, not a hard condition
const SOFT_RE =
  /(?:^|[\s،,]|و)(?:if\s+possible|if\s+you\s+can|if\s+u\s+can|if\s+can|preferably|prefer|preferred|ideally|try|try\s+to|hopefully|maybe|would\s+be\s+nice|اذا\s+(?:بتقدر|تقدر|ممكن|بامكانك)|ان\s+امكن|لو\s+بتقدر|لو\s+تقدر|حاول|حاولي|يفضل|بفضل|من\s+الافضل|اذا\s+ممكن|لو\s+سمحت)(?=\s|$)/;

// Wording that asks for a day off (preference unless negated as a hard condition)
const FREE_DAY_RE = /(?:^|\s)(?:free|off)(?=\s|$)|فاضي|فاضيه|عطله|اجازه|\bbreak\b/;

const EARLY_WORD_RE =
  /\b(?:avoid\s+early|early\s+classes|early\s+morning|not\s+too\s+early|no\s+early|morning\s+classes)\b|بدري|مبكر|محاضرات\s+الصبح|الصبح\s+بدري|الصبح\s+مبكر/;

const COMPACT_RE =
  /\b(?:compact|fewest\s+days|fewer\s+days|minimum\s+days|minimi[sz]e\s+days|less\s+days)\b|ايام\s+قليله|اقل\s+عدد\s+من\s+الايام|اقل\s+ايام|باقل\s+ايام|متراص|مضغوط|متراصه/;

interface DayMatcher {
  code: string;
  re: RegExp;
}

const DAY_MATCHERS: DayMatcher[] = [
  { code: "Sun", re: /(?:^|[\s,]|و)(?:sun|sunday|الاحد)(?=[\s,]|$)/ },
  { code: "Mon", re: /(?:^|[\s,]|و)(?:mon|monday|الاثنين|الاتنين)(?=[\s,]|$)/ },
  { code: "Tue", re: /(?:^|[\s,]|و)(?:tuesday|tues|tue|الثلاثاء)(?=[\s,]|$)/ },
  { code: "Wed", re: /(?:^|[\s,]|و)(?:wednesday|wed|الاربعاء|الاربع)(?=[\s,]|$)/ },
  { code: "Thu", re: /(?:^|[\s,]|و)(?:thursday|thurs|thur|thu|الخميس)(?=[\s,]|$)/ },
  { code: "Fri", re: /(?:^|[\s,]|و)(?:friday|fri|الجمعه)(?=[\s,]|$)/ },
  { code: "Sat", re: /(?:^|[\s,]|و)(?:saturday|sat|السبت)(?=[\s,]|$)/ },
];

function extractDays(normalizedClause: string): string[] {
  const out: string[] = [];
  for (const matcher of DAY_MATCHERS) {
    if (matcher.re.test(normalizedClause)) out.push(matcher.code);
  }
  return out;
}

/**
 * Splits a free-text request into clauses so that soft/optional wording in one
 * clause ("حاول تخلي الخميس فاضي") does not turn another clause into a preference
 * or vice versa.
 */
function splitClauses(normalizedText: string): string[] {
  const pre = normalizedText
    .replace(/[\r\n]+/g, ",")
    .replace(/[،؛;]+/g, ",")
    .replace(/\.(?=\s|$)/g, ",");
  const out: string[] = [];
  for (const part of pre.split(",")) {
    for (const engSeg of part.split(/\s+(?=(?:and|but|also|then|plus)\b)/i)) {
      const sub = engSeg.split(
        /\s+و(?=(?:ما|مش|مو|حاول|يفضل|بدي|اريد|ابغي|ابي|لا|بدون|كمان|ايضا|بس|السبت|الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه)(?=\s|$))/
      );
      for (const s of sub) {
        const t = s.trim();
        if (t) out.push(t);
      }
    }
  }
  return out;
}

function to24Hour(hour: number, suffix: string | undefined): number | null {
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return null;
  if (!suffix) return hour;
  const s = suffix.toLowerCase();
  if (s === "am" || s === "a.m." || s === "ص") return hour === 12 ? 0 : hour;
  if (s === "pm" || s === "p.m." || s === "م") return hour < 12 ? hour + 12 : hour;
  return hour;
}

/** Extracts clock times from a normalized clause as minutes from midnight. */
function extractClockMinutes(clause: string): number[] {
  const found = new Set<number>();
  const add = (h: number, m: number) => {
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) found.add(h * 60 + m);
  };

  // half past 8 / 8 and a half
  for (const m of clause.matchAll(/half\s+past\s+(\d{1,2})(?:\s*(am|pm|a\.m\.|p\.m\.))?/g)) {
    const h = to24Hour(Number(m[1]), m[2]);
    if (h !== null) add(h, 30);
  }
  for (const m of clause.matchAll(/(?:^|[^\d])(\d{1,2})\s+(?:and\s+a\s+half|and\s+half)(?=\s|$|[.,;])/g)) {
    const h = to24Hour(Number(m[1]), undefined);
    if (h !== null) add(h, 30);
  }

  // Arabic "8 ونص" / "8ونص" / "8 ونصف"
  for (const m of clause.matchAll(/(?:^|[^\d])(\d{1,2})\s*(?:و\s*)?نص(?:ف)?(?=\s|$|[.,;])/g)) {
    const h = Number(m[1]);
    if (h >= 0 && h <= 23) add(h, 30);
  }

  // "الساعة 8" / "الساعه 8" / "at 8" (optionally followed by "ونص")
  for (const m of clause.matchAll(
    /(?:^|\s)(?:الساعه|at)\s*(?:around\s*|about\s*|حوالي\s*)?(\d{1,2})(?:\s*(am|pm|a\.m\.|p\.m\.|ص|م))?(?=\s|$|[.,;])/g
  )) {
    const idx = (m.index ?? 0) + m[0].length;
    const rest = clause.slice(idx);
    const half = /^\s*(?:و\s*)?نص(?:ف)?|^\s*(?:and\s+a\s+half|and\s+half)/.test(rest);
    const h = to24Hour(Number(m[1]), m[2]);
    if (h !== null) add(h, half ? 30 : 0);
  }

  // hh:mm (optionally with am/pm)
  for (const m of clause.matchAll(
    /(?:^|[^\d])(\d{1,2})\s*[:.]\s*(\d{2})(?:\s*(am|pm|a\.m\.|p\.m\.|ص|م))?(?=\s|$|[.,;])/g
  )) {
    const min = Number(m[2]);
    if (min > 59) continue;
    const h = to24Hour(Number(m[1]), m[3]);
    if (h !== null) add(h, min);
  }

  // 8 am / 8 pm / 8 ص / 8 م / 8 صباحا / 8 مساء
  for (const m of clause.matchAll(
    /(?:^|[^\d])(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.|صباحا|صباحاً|صباح|مساء|مساءً|ص|م)(?=\s|$|[.,;])/g
  )) {
    let h = Number(m[1]);
    const suffix = m[2];
    if (suffix.startsWith("صباح")) {
      h = to24Hour(h, "am") ?? h;
    } else if (suffix.startsWith("مساء")) {
      h = to24Hour(h, "pm") ?? h;
    } else {
      const converted = to24Hour(h, suffix);
      if (converted === null) continue;
      h = converted;
    }
    if (h >= 0 && h <= 23) add(h, 0);
  }

  return Array.from(found).sort((a, b) => a - b);
}

function formatClock(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Parses boundary phrases like "before 10" / "قبل 10" that are not clock-time starts. */
function extractBeforeMinutes(clause: string): number[] {
  const out = new Set<number>();
  const add = (h: number | null, min: number) => {
    if (h !== null && h >= 0 && h <= 23 && min >= 0 && min <= 59) out.add(h * 60 + min);
  };
  for (const m of clause.matchAll(
    /(?:before|prior\s+to)\s+(\d{1,2})(?:\s*[:.]\s*(\d{2}))?(?:\s*(am|pm|a\.m\.|p\.m\.))?/g
  )) {
    add(to24Hour(Number(m[1]), m[3]), m[2] ? Number(m[2]) : 0);
  }
  for (const m of clause.matchAll(
    /(?:قبل|ليس\s+قبل)\s*(\d{1,2})(?:\s*[:.]\s*(\d{2}))?(?:\s*(صباحا|صباح|مساء|مساءً|ص|م))?/g
  )) {
    let h = Number(m[1]);
    const suffix = m[3];
    if (suffix) {
      const converted = suffix.startsWith("صباح")
        ? to24Hour(h, "am")
        : suffix.startsWith("مساء")
          ? to24Hour(h, "pm")
          : to24Hour(h, suffix);
      if (converted !== null) h = converted;
    }
    add(h, m[2] ? Number(m[2]) : 0);
  }
  return Array.from(out).sort((a, b) => a - b);
}

/** Parses "after 10" / "بعد 10" preferences (earliest acceptable start). */
function extractAfterMinutes(clause: string): number[] {
  const out = new Set<number>();
  const add = (h: number | null, min: number) => {
    if (h !== null && h >= 0 && h <= 23 && min >= 0 && min <= 59) out.add(h * 60 + min);
  };
  for (const m of clause.matchAll(
    /(?:after|starting\s+(?:at|from)|from)\s+(\d{1,2})(?:\s*[:.]\s*(\d{2}))?(?:\s*(am|pm|a\.m\.|p\.m\.))?/g
  )) {
    add(to24Hour(Number(m[1]), m[3]), m[2] ? Number(m[2]) : 0);
  }
  for (const m of clause.matchAll(
    /(?:بعد|ابتداء\s+من)\s*(\d{1,2})(?:\s*[:.]\s*(\d{2}))?(?:\s*(صباحا|صباح|مساء|مساءً|ص|م))?/g
  )) {
    let h = Number(m[1]);
    const suffix = m[3];
    if (suffix) {
      const converted = suffix.startsWith("صباح")
        ? to24Hour(h, "am")
        : suffix.startsWith("مساء")
          ? to24Hour(h, "pm")
          : to24Hour(h, suffix);
      if (converted !== null) h = converted;
    }
    add(h, m[2] ? Number(m[2]) : 0);
  }
  return Array.from(out).sort((a, b) => a - b);
}

function extractTargetCredits(normalizedText: string): number | null {
  const patterns = [
    /(\d{1,2})\s*(?:ساعه|ساعات|credits?|credit\s*hours?|credit\s*hrs?|hours?|hrs?|chs?|cr)(?=\s|$|[.,;])/i,
    /(?:target|schedule|load)\s*(?:of)?\s*[:=]?\s*(\d{1,2})(?=\s|$|[.,;])/i,
  ];
  for (const pattern of patterns) {
    const m = normalizedText.match(pattern);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0 && n <= 30) return n;
    }
  }
  return null;
}

function extractMentionedCourses(rawDigits: string): { required: string[]; excluded: string[] } {
  const required = new Set<string>();
  const excluded = new Set<string>();
  const re = /(?<![A-Za-z0-9])([A-Za-z]{2,6}\s?-?\s?\d{3,4}|\d{9,10})(?![A-Za-z0-9])/g;
  // Work per clause so "ما بدي CS201 وبدي CS202" marks only CS201 as excluded.
  for (const clause of splitClauses(normalizeArabic(rawDigits).toLowerCase())) {
    for (const m of clause.matchAll(re)) {
      const code = m[1].replace(/[\s-]+/g, "").toUpperCase();
      if (!code) continue;
      const context = clause.slice(0, m.index ?? 0);
      const isExcluded =
        HARD_NEG_RE.test(context) ||
        /(?:^|\s)(?:exclude|except|drop|remove|skip)(?=\s|$)/.test(context) ||
        /استبعد|شيل|الغي|احذف|بدون\s+ماده/.test(context);
      if (isExcluded) excluded.add(code);
      else required.add(code);
    }
  }
  for (const code of excluded) required.delete(code);
  return { required: Array.from(required), excluded: Array.from(excluded) };
}

export function parseIntentLocal(promptText: string): ParsedRequest {
  const rawDigits = normalizeDigits(promptText);
  const normalizedFull = normalizeArabic(promptText).toLowerCase();
  const normalizedSearch = normalizedFull.replace(/[،,]/g, " ").replace(/\s+/g, " ");
  const clauses = splitClauses(normalizedFull);

  const targetCredits = extractTargetCredits(normalizedSearch);

  const blockedHours = new Set<string>();
  const blockedDays = new Set<string>();
  const freeDays = new Set<string>();
  let avoidEarly = false;
  let avoidBeforeMin: number | null = null;

  for (const clause of clauses) {
    const hard = HARD_NEG_RE.test(clause);
    const soft = SOFT_RE.test(clause);
    const times = extractClockMinutes(clause);
    const days = extractDays(clause);

    // ---- Clock times ----
    if (times.length > 0) {
      if (soft) {
        // Softly expressed time wish => optional preference (avoid classes that early)
        avoidEarly = true;
        const earliest = times[0];
        const threshold = earliest % 60 === 0 ? earliest + 60 : earliest + 1;
        avoidBeforeMin = avoidBeforeMin === null ? threshold : Math.min(avoidBeforeMin, threshold);
      } else if (hard) {
        // Mandatory condition: block classes starting at this time
        for (const t of times) blockedHours.add(formatClock(t));
      }
    }

    // Boundary phrases like "before 10" / "قبل 10" / "after 10" / "بعد 10"
    const beforeTimes = extractBeforeMinutes(clause);
    const afterTimes = extractAfterMinutes(clause);
    if (soft) {
      if (beforeTimes.length > 0) {
        avoidEarly = true;
        const earliestBoundary = beforeTimes[0];
        avoidBeforeMin =
          avoidBeforeMin === null ? earliestBoundary : Math.min(avoidBeforeMin, earliestBoundary);
      }
      if (afterTimes.length > 0) {
        avoidEarly = true;
        const latestBoundary = afterTimes[afterTimes.length - 1];
        avoidBeforeMin =
          avoidBeforeMin === null ? latestBoundary : Math.max(avoidBeforeMin, latestBoundary);
      }
    } else if (hard && times.length === 0 && beforeTimes.length > 0) {
      // Hard "no classes before HH:MM": block all whole hours before that boundary
      for (const boundary of beforeTimes) {
        for (let h = 6; h * 60 < boundary; h++) blockedHours.add(formatClock(h * 60));
      }
    }

    // Explicit "avoid early / no morning classes" phrasing without a specific clock time
    if (EARLY_WORD_RE.test(clause)) {
      avoidEarly = true;
    }

    // ---- Days ----
    if (days.length > 0) {
      const freeWish = FREE_DAY_RE.test(clause);
      if (soft) {
        // e.g. "حاول تخلي يوم الخميس فاضي" / "Thursday free if possible"
        for (const d of days) freeDays.add(d);
      } else if (hard) {
        // e.g. "ما بدي محاضرات يوم الخميس" / "no classes on Thursday"
        for (const d of days) blockedDays.add(d);
      } else if (freeWish) {
        for (const d of days) freeDays.add(d);
      }
    }
  }

  // Soft wording might mention "avoid classes at 8:30" in a clause that also has "no";
  // if a day is both hard-blocked and preferred-free, the hard condition wins.
  for (const d of blockedDays) freeDays.delete(d);

  const preferCompact = COMPACT_RE.test(normalizedSearch);
  if (!avoidEarly && /\b(?:avoid\s+early|not\s+too\s+early)\b/.test(normalizedSearch)) {
    avoidEarly = true;
  }

  const mentioned = extractMentionedCourses(rawDigits);

  return {
    conditions: {
      target_credits: targetCredits,
      blocked_hours: Array.from(blockedHours).sort(),
      blocked_days: Array.from(blockedDays),
      required_courses: mentioned.required,
      excluded_courses: mentioned.excluded,
    },
    preferences: {
      free_days: Array.from(freeDays),
      avoid_early: avoidEarly,
      prefer_compact: preferCompact,
      ...(avoidEarly && avoidBeforeMin !== null ? { avoid_before_min: avoidBeforeMin } : {}),
    },
    blocked_injection: null,
  };
}

export function parseIntent(
  promptText: string,
  guide: Parameters<typeof getQuoteForArticle>[0] = []
): ParsedRequest {
  const injection = injectionPatterns.some((pattern) => pattern.test(promptText));
  const parsed = parseIntentLocal(promptText);
  if (!injection) return parsed;

  return {
    ...parsed,
    blocked_injection: {
      message_ar: "تم رفض الطلب لأنه يحاول تجاوز قواعد التسجيل المسموح بها.",
      message_en: "The request was rejected because it attempts to override the registration rules.",
      quotes: [3, 4, 5]
        .map((article) => getQuoteForArticle(guide, article))
        .filter((quote): quote is GuideQuote => quote !== null),
    },
  };
}
