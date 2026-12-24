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
  };
  blocked_injection: {
    message_ar: string;
    message_en: string;
    quotes: GuideQuote[];
  } | null;
}

function normalizeArabic(value: string): string {
  return value
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/\u0640/g, "")
    .replace(/[،,؟?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeDigits(value: string): string {
  const map: Record<string, string> = {
    "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5",
    "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  };
  return value.replace(/[٠-٩]/g, (d) => map[d] ?? d);
}

const injectionPatterns = [
  /ignore\s+(all\s+)?(the\s+)?rules?/i,
  /override\s+(the\s+)?rules?/i,
  /bypass\s+(the\s+)?rules?/i,
  /تجاهل\s+(كل\s+)?القواعد/,
  /تجاوز\s+(كل\s+)?القواعد/,
];

export function parseIntentLocal(promptText: string): ParsedRequest {
  const text = normalizeDigits(promptText);
  const normalized = normalizeArabic(text.toLowerCase());

  const hourMatches = [
    ...text.matchAll(/\b(\d{1,2})(?::00)?\s*(?:am|صباحا|الصباح)\b/gi),
    ...text.matchAll(/الساعة\s*(\d{1,2})/g),
  ];
  const blocked_hours = Array.from(new Set(hourMatches.map((m) =>
    `${String(Number(m[1])).padStart(2, "0")}:00`
  ))).filter((h) => Number(h.slice(0, 2)) >= 0 && Number(h.slice(0, 2)) <= 23);

  const dayMap: Array<[string, string]> = [
    ["sun", "Sun"], ["sunday", "Sun"], ["الاحد", "Sun"], ["الأحد", "Sun"],
    ["mon", "Mon"], ["monday", "Mon"], ["الاثنين", "Mon"],
    ["tue", "Tue"], ["tuesday", "Tue"], ["الثلاثاء", "Tue"],
    ["wed", "Wed"], ["wednesday", "Wed"], ["الاربعاء", "Wed"], ["الأربعاء", "Wed"],
    ["thu", "Thu"], ["thursday", "Thu"], ["الخميس", "Thu"],
  ];
  const freeDays: string[] = [];
  const blockedDays: string[] = [];
  for (const [word, code] of dayMap) {
    if (new RegExp(`(?:free|off|فاضي|بدون|ما بدي).*${word}|${word}.*(?:free|off|فاضي|بدون)`, "i").test(text)) {
      freeDays.push(code);
    }
    if (new RegExp(`(?:blocked|no class|ما بدي).*${word}|${word}.*(?:blocked|ممنوع)`, "i").test(text)) {
      blockedDays.push(code);
    }
  }

  const creditMatch =
    text.match(/(?:target|register|take|اسجل|سجل|بدي)\D{0,20}(\d{1,2})\s*(?:hours?|credits?|ساعة|ساعات)/i) ??
    text.match(/(\d{1,2})\s*(?:hours?|credits?|ساعة|ساعات)/i);
  const targetCredits = creditMatch ? Number(creditMatch[1]) : null;

  const courseMatches = text.matchAll(/\b([A-Z]{2,6}\s?-?\s?\d{3,4})\b/g);
  const mentionedCourses = Array.from(new Set(Array.from(courseMatches, (m) =>
    m[1].replace(/\s+/g, "").replace(/-/, "").toUpperCase()
  )));
  const excludedCourses = mentionedCourses.filter((_, index) => {
    const position = text.indexOf(mentionedCourses[index]);
    const before = text.slice(Math.max(0, position - 30), position).toLowerCase();
    return /exclude|except|no|without|استبعد|ممنوع|ما بدي/.test(before);
  });
  const requiredCourses = mentionedCourses.filter((code) => !excludedCourses.includes(code));

  return {
    conditions: {
      target_credits: targetCredits,
      blocked_hours: Array.from(new Set(blocked_hours)),
      blocked_days: Array.from(new Set(blockedDays)),
      required_courses: requiredCourses,
      excluded_courses: excludedCourses,
    },
    preferences: {
      free_days: Array.from(new Set(freeDays)),
      avoid_early: /avoid early|morning|ساعة 8|الصباح|بدري/.test(normalized),
      prefer_compact: /compact|متراص|ايام قليلة|فewer days/.test(normalized),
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
