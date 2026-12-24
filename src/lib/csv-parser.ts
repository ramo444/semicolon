import { normalizeArabic, normalizeDigits } from "./guide.ts";
import type { Course, Section } from "./types.ts";

export class ValidationError extends Error {
  status: number;
  details: {
    target?: string;
    detected_as?: string;
    headers_found?: string[];
    expected_columns?: string[];
    row_errors?: string[];
  };

  constructor(
    message: string,
    details: ValidationError["details"] = {},
    status = 400
  ) {
    super(message);
    this.name = "ValidationError";
    this.details = details;
    this.status = status;
  }
}

const MAX_ROW_ERRORS = 50;
const CATALOG_EXPECTED_COLUMNS = [
  "code",
  "name (or name_en/name_ar)",
  "credits",
  "difficulty",
  "prereq",
  "coreq",
];
const TIMETABLE_EXPECTED_COLUMNS = [
  "course_code",
  "section",
  "days",
  "start_time/end_time (or time)",
  "room",
  "seats (optional)",
];

/**
 * RFC-4180 compliant CSV parser handling quoted fields, escaped quotes, UTF-8 BOM, and CRLF.
 */
export function parseCsvRows(rawText: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const text = String(rawText ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  if (!text.trim()) {
    throw new ValidationError("The uploaded CSV file is empty. / ملف CSV المرفوع فارغ.");
  }

  const matrix: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        matrix.push(row);
      }
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new ValidationError(
      "CSV syntax error: unterminated quoted field. / خطأ في صيغة CSV: حقل نصي مفتوح بعلامة اقتباس غير مغلقة."
    );
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    matrix.push(row);
  }

  if (matrix.length < 2) {
    throw new ValidationError(
      "CSV file must include a header row and at least one data row. / يجب أن يحتوي ملف CSV على صف عناوين وصف بيانات واحد على الأقل."
    );
  }

  const headers = matrix[0].map((h) => h.replace(/^\uFEFF/, "").trim());

  const seenHeaders = new Set<string>();
  for (const header of headers) {
    const normalized = normHeader(header);
    if (!header || !normalized) {
      throw new ValidationError(
        "CSV syntax error: empty header name detected. / خطأ في صيغة CSV: يوجد عنوان عمود فارغ.",
        { headers_found: headers }
      );
    }
    if (seenHeaders.has(normalized)) {
      throw new ValidationError(
        `CSV syntax error: duplicate header "${header}" (normalized as "${normalized}"). / خطأ في صيغة CSV: عنوان عمود مكرر.`,
        { headers_found: headers }
      );
    }
    seenHeaders.add(normalized);
  }

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const record: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      record[headers[c]] = (matrix[r][c] ?? "").trim();
    }
    rows.push(record);
  }

  return { headers, rows };
}

function normHeader(h: string): string {
  const camelSplit = String(h ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2");
  return normalizeArabic(camelSplit)
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
}

function findColumn(headers: string[], aliases: string[]): string | null {
  const normalizedHeaders = headers.map((h) => ({ raw: h, norm: normHeader(h) }));
  // Alias priority order (canonical English aliases first, Arabic fallbacks later).
  for (const alias of aliases) {
    const normalizedAlias = normHeader(alias);
    if (!normalizedAlias) continue;
    for (const h of normalizedHeaders) {
      if (h.norm === normalizedAlias) return h.raw;
    }
  }
  return null;
}

export const CATALOG_ALIASES = {
  code: [
    "code",
    "course_code",
    "coursecode",
    "courseCode",
    "course_id",
    "subject_code",
    "symbol",
    "id",
    "رمز_المقرر",
    "رمز_الماده",
    "رمز",
    "كود_المقرر",
    "كود_الماده",
    "كود",
  ],
  name_en: [
    "name_en",
    "english_name",
    "name_english",
    "course_name_en",
    "course_name",
    "course_title",
    "title",
    "name",
    "اسم_المقرر",
    "اسم_الماده",
    "اسم_المساق",
  ],
  name_ar: [
    "name_ar",
    "arabic_name",
    "name_arabic",
    "title_ar",
    "course_name_ar",
    "الاسم_بالعربي",
    "الاسم_العربي",
    "اسم_المقرر",
    "اسم_الماده",
    "اسم_المساق",
  ],
  credits: [
    "credits",
    "credit_hours",
    "credit_hours_total",
    "credit",
    "hours",
    "ch",
    "hrs",
    "الساعات_المعتمده",
    "عدد_الساعات_المعتمده",
    "عدد_الساعات",
    "الساعات",
    "ساعات",
  ],
  difficulty: [
    "difficulty",
    "diff",
    "level",
    "hardness",
    "الصعوبه",
    "مستوي_الصعوبه",
    "درجه_الصعوبه",
    "صعوبه",
  ],
  prereqs: [
    "prereqs",
    "prereq",
    "prerequisites",
    "prerequisite",
    "pre_req",
    "pre_requisite",
    "prerequisite_codes",
    "المتطلبات_السابقه",
    "المتطلب_السابق",
    "متطلبات_سابقه",
    "متطلب_سابق",
  ],
  coreqs: [
    "coreqs",
    "coreq",
    "corequisites",
    "corequisite",
    "co_req",
    "co_requisite",
    "corequisite_codes",
    "المتطلبات_المتزامنه",
    "المتطلب_المتزامن",
    "متطلبات_متزامنه",
    "متطلب_متزامن",
  ],
  bucket: [
    "bucket",
    "category",
    "type",
    "requirement",
    "requirement_group",
    "الفيه",
    "الفئه",
    "التصنيف",
    "المجال",
  ],
};

export const TIMETABLE_ALIASES = {
  id: ["id", "section_id", "sectionId", "crn", "class_id", "رقم_مرجعي", "الرقم_المرجعي"],
  course_code: [
    "course_code",
    "courseCode",
    "coursecode",
    "code",
    "course",
    "course_id",
    "subject_code",
    "symbol",
    "رمز_المقرر",
    "رمز_الماده",
    "رمز",
    "كود_المقرر",
    "كود_الماده",
    "كود",
  ],
  course_name_raw: [
    "course_name",
    "courseName",
    "course_title",
    "title",
    "name_en",
    "name_ar",
    "arabic_name",
    "name",
    "اسم_المقرر",
    "اسم_الماده",
    "اسم_المساق",
  ],
  section_no: [
    "section_no",
    "sectionNo",
    "section_number",
    "section",
    "sec",
    "class_section",
    "الشعبه",
    "رقم_الشعبه",
  ],
  days: [
    "days",
    "day",
    "meeting_days",
    "meeting_day",
    "schedule_days",
    "الايام",
    "ايام",
    "اليوم",
  ],
  time: [
    "time",
    "times",
    "meeting_time",
    "class_time",
    "period",
    "الوقت",
    "الموعد",
    "وقت_المحاضره",
  ],
  start_time: [
    "start_time",
    "startTime",
    "start",
    "starts_at",
    "start_min",
    "begin",
    "from",
    "وقت_البدايه",
    "البدايه",
    "من",
  ],
  end_time: [
    "end_time",
    "endTime",
    "end",
    "ends_at",
    "end_min",
    "finish",
    "to",
    "وقت_النهايه",
    "النهايه",
    "الى",
  ],
  room: [
    "room",
    "location",
    "classroom",
    "hall",
    "venue",
    "building",
    "القاعه",
    "المكان",
  ],
  seats: [
    "seats",
    "seats_available",
    "available_seats",
    "availableSeats",
    "remaining_seats",
    "remainingSeats",
    "free_seats",
    "open_seats",
    "remaining",
    "capacity",
    "المقاعد",
    "المقاعد_المتاحه",
    "المقاعد_المتوفره",
    "المقاعد_المتبقيه",
    "عدد_المقاعد",
    "المقاعد_الشاغره",
  ],
  offered: [
    "offered",
    "is_offered",
    "status",
    "active",
    "is_active",
    "open",
    "الحاله",
    "مطروح",
    "مطروحه",
    "مفتوحه",
    "متاح",
  ],
  term: ["term", "semester", "الفصل", "الفصل_الدراسي"],
};

const TIMETABLE_ARABIC_NAME_ALIASES = [
  "name_ar",
  "arabic_name",
  "name_arabic",
  "title_ar",
  "course_name_ar",
  "الاسم_بالعربي",
  "الاسم_العربي",
  "اسم_المقرر",
  "اسم_الماده",
  "اسم_المساق",
];

function looksLikeCatalog(headers: string[]): boolean {
  const hasCode = !!findColumn(headers, CATALOG_ALIASES.code);
  const hasCatalogPayload =
    !!findColumn(headers, CATALOG_ALIASES.credits) ||
    !!findColumn(headers, CATALOG_ALIASES.difficulty) ||
    !!findColumn(headers, CATALOG_ALIASES.prereqs) ||
    !!findColumn(headers, CATALOG_ALIASES.coreqs);
  return hasCode && hasCatalogPayload;
}

function looksLikeTimetable(headers: string[], options?: { strongOnly?: boolean }): boolean {
  const hasCode = !!findColumn(headers, TIMETABLE_ALIASES.course_code);
  const hasSection = !!findColumn(headers, TIMETABLE_ALIASES.section_no);
  const hasDays = !!findColumn(headers, TIMETABLE_ALIASES.days);
  const hasTime =
    !!findColumn(headers, TIMETABLE_ALIASES.time) ||
    !!findColumn(headers, TIMETABLE_ALIASES.start_time) ||
    !!findColumn(headers, TIMETABLE_ALIASES.end_time);
  const hasRoom = !!findColumn(headers, TIMETABLE_ALIASES.room);
  const hasStrongSignal = hasSection || hasDays || hasTime || hasRoom;
  if (options?.strongOnly) return hasCode && hasStrongSignal;
  const hasSeats = !!findColumn(headers, TIMETABLE_ALIASES.seats);
  const hasOffered = !!findColumn(headers, TIMETABLE_ALIASES.offered);
  return hasCode && (hasStrongSignal || hasSeats || hasOffered);
}

export function detectCsvKind(headers: string[]): "catalog" | "timetable" | "unknown" {
  const isCat = looksLikeCatalog(headers);
  const hasStrongTimetable = looksLikeTimetable(headers, { strongOnly: true });

  // Strong timetable signals (section/days/time/room) win over catalog columns
  // such as code/name/credits (e.g. the official timetable_2026-2.csv layout).
  if (hasStrongTimetable) return "timetable";
  if (isCat) return "catalog";
  if (looksLikeTimetable(headers)) return "timetable";
  return "unknown";
}

/**
 * Sentinel detection for "no time / no days" cells. Blank values are also sentinels.
 */
function isSentinelAtom(value: string): boolean {
  const v = normalizeDigits(String(value ?? "")).trim().toLowerCase();
  if (!v) return true;
  const compact = v.replace(/[.\s_]+/g, " ").trim();
  const normalized = normalizeArabic(v);
  const pattern =
    /^(none|n\/a|n a|na|null|nil|-|–|—|tba|tbd|to be announced|to be determined|async|asynchronous|online|remote|self study|independent study|by arrangement|arranged|بدون وقت|غير محدد|لا يوجد|لا توجد|بدون|اونلاين|عن بعد|ذاتي|تدريب|مشروع)$/i;
  return pattern.test(compact) || pattern.test(normalized);
}

const TIME_RANGE_SEPARATOR = /\s*(?:-|–|—|\bto\b|إلى|الى)\s*/i;

/**
 * Legacy compatibility: older timetable fixtures occasionally place a plain room label
 * (e.g. "Field") inside the end_time column of an otherwise blank no-time row.
 * Values that look like an attempted clock time are still rejected strictly.
 */
function isLegacyMisplacedRoomLabel(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  return /^(?:field|lab|laboratory|hall|room|classroom|auditorium|gym|court|studio|workshop|clinic|training|project)(?:\s+[A-Za-z0-9 .&()'-]+)?$/i.test(
    v
  );
}

function isNoTimeSentinel(value: string): boolean {
  const raw = String(value ?? "").trim();
  if (!raw) return true;
  if (isSentinelAtom(raw)) return true;
  const parts = raw.split(TIME_RANGE_SEPARATOR).filter((p) => p.trim().length > 0);
  if (parts.length > 1 && parts.every((p) => isSentinelAtom(p))) return true;
  return false;
}

/**
 * Sentinel detection for prerequisite/corequisite list entries.
 */
function isNoneCodeToken(value: string): boolean {
  const v = normalizeDigits(String(value ?? "")).trim().toLowerCase();
  if (!v) return true;
  if (/^(none|n\/?a|n\.?a\.?|null|nil|-|–|—|and|or|أو|او)$/i.test(v)) return true;
  const normalized = normalizeArabic(v);
  return /^(none|null|nil|n a|na|لا يوجد|لايوجد|لا توجد|لاتوجد|بدون|لا شيء|او)$/i.test(normalized);
}

function isNoneCodeSegment(value: string): boolean {
  if (isNoneCodeToken(value)) return true;
  const normalized = normalizeArabic(value);
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const singleSentinels = new Set([
    "none",
    "null",
    "nil",
    "na",
    "بدون",
    "لايوجد",
    "لاتوجد",
    "او",
    "and",
    "or",
  ]);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (
      token === "لا" &&
      i + 1 < tokens.length &&
      ["يوجد", "توجد", "شي", "شيء"].includes(tokens[i + 1])
    ) {
      i += 2;
      continue;
    }
    if (token === "n" && i + 1 < tokens.length && tokens[i + 1] === "a") {
      i += 2;
      continue;
    }
    if (singleSentinels.has(token)) {
      i += 1;
      continue;
    }
    return false;
  }
  return true;
}

function splitCodeList(value: string): string[] {
  if (!value) return [];
  const raw = normalizeDigits(value).trim();
  if (!raw || isNoneCodeToken(raw)) return [];

  const out: string[] = [];
  // Coarse separators first; slash is handled per-segment so "N/A" stays a single token.
  for (const segment of raw.split(/[,\u060C;|&+]+/)) {
    if (!segment.trim() || isNoneCodeSegment(segment)) continue;
    const parts = segment.split(
      /\/|(?:^|\s+)(?:and|or)(?=\s+|$)|\s*(?:أو|او)\s*/i
    );
    for (const part of parts) {
      const token = normalizeDigits(part).trim().toUpperCase();
      if (!token || isNoneCodeToken(token)) continue;
      out.push(token);
    }
  }
  return out;
}

export function parseCatalogCsv(rawText: string): {
  courses: Course[];
  layout: "default" | "report-sample" | "custom";
} {
  const { headers, rows } = parseCsvRows(rawText);
  const detected = detectCsvKind(headers);

  if (detected === "timetable") {
    throw new ValidationError(
      "Wrong file type: you uploaded a Timetable CSV in place of the Course Catalog. / نوع ملف خاطئ: قمت برفع جدول الشعب مكان دليل/كتالوج المواد.",
      {
        target: "catalog",
        detected_as: "timetable",
        headers_found: headers,
        expected_columns: ["code", "name", "credits", "difficulty", "prereq", "coreq"],
      }
    );
  }

  const colCode = findColumn(headers, CATALOG_ALIASES.code);
  const colNameEn = findColumn(headers, CATALOG_ALIASES.name_en);
  const colNameAr = findColumn(headers, CATALOG_ALIASES.name_ar);
  const colCredits = findColumn(headers, CATALOG_ALIASES.credits);
  const colDifficulty = findColumn(headers, CATALOG_ALIASES.difficulty);
  const colPrereqs = findColumn(headers, CATALOG_ALIASES.prereqs);
  const colCoreqs = findColumn(headers, CATALOG_ALIASES.coreqs);
  const colBucket = findColumn(headers, CATALOG_ALIASES.bucket);

  if (!colCode || !colCredits || (!colNameEn && !colNameAr)) {
    throw new ValidationError(
      "Invalid catalog CSV: missing required columns (course code, course name, credits). / ملف الكتالوج غير صالح: أعمدة أساسية مفقودة (رمز المادة، الاسم، الساعات).",
      {
        target: "catalog",
        detected_as: detected,
        headers_found: headers,
        expected_columns: CATALOG_EXPECTED_COLUMNS,
      }
    );
  }

  const hasSeparateNameAr = !!colNameAr && colNameAr !== colNameEn;
  const nameHeaderIsArabic =
    !!colNameEn && /[\u0600-\u06FF]/.test(colNameEn) && !hasSeparateNameAr;
  const hasArabicNameColumn =
    !!colNameAr || (!!colNameEn && /[\u0600-\u06FF]/.test(colNameEn));

  const rowErrors: string[] = [];
  const courses: Course[] = [];
  const seenCodes = new Set<string>();

  rows.forEach((row, idx) => {
    const lineNo = idx + 2;
    const code = normalizeDigits(row[colCode] || "").trim().toUpperCase();
    if (!code) {
      rowErrors.push(`Row ${lineNo}: missing course code.`);
      return;
    }
    if (seenCodes.has(code)) {
      rowErrors.push(`Row ${lineNo}: duplicate course code "${code}".`);
      return;
    }

    const creditsCell = (row[colCredits] || "").trim();
    const creditsRaw = normalizeDigits(creditsCell).trim();
    const credits = Number(creditsRaw);
    if (
      !creditsRaw ||
      !/^(?:\d+|\d*\.\d+)$/.test(creditsRaw) ||
      !Number.isFinite(credits) ||
      credits < 0 ||
      credits > 12
    ) {
      rowErrors.push(`Row ${lineNo} (${code}): invalid credits "${creditsCell}".`);
      return;
    }

    let difficulty = 3;
    if (colDifficulty) {
      const diffCell = (row[colDifficulty] || "").trim();
      const diffNorm = normalizeDigits(diffCell).trim();
      if (diffNorm !== "") {
        const diff = Number(diffNorm);
        if (
          !/^[+-]?\d+(?:\.0+)?$/.test(diffNorm) ||
          !Number.isFinite(diff) ||
          !Number.isInteger(diff) ||
          diff < 1 ||
          diff > 5
        ) {
          rowErrors.push(
            `Row ${lineNo} (${code}): difficulty must be an integer between 1 and 5.`
          );
          return;
        }
        difficulty = diff;
      }
    }

    const rawNameEn = colNameEn ? (row[colNameEn] || "").trim() : "";
    const rawNameAr = colNameAr ? (row[colNameAr] || "").trim() : "";
    const nameEn = rawNameEn || rawNameAr || code;
    let nameAr: string | undefined = rawNameAr || undefined;
    if (!nameAr && nameHeaderIsArabic && rawNameEn) {
      nameAr = rawNameEn;
    }

    seenCodes.add(code);
    courses.push({
      code,
      name_en: nameEn,
      name_ar: nameAr,
      credits,
      difficulty,
      prereqs: colPrereqs ? splitCodeList(row[colPrereqs] || "") : [],
      coreqs: colCoreqs ? splitCodeList(row[colCoreqs] || "") : [],
      bucket: colBucket && row[colBucket] ? row[colBucket].toLowerCase() : undefined,
    });
  });

  if (rowErrors.length > 0) {
    throw new ValidationError(
      `Invalid catalog CSV: ${rowErrors.length} row error(s) found. / ملف الكتالوج يحتوي على أخطاء في الصفوف.`,
      {
        target: "catalog",
        detected_as: detected,
        headers_found: headers,
        expected_columns: CATALOG_EXPECTED_COLUMNS,
        row_errors: rowErrors.slice(0, MAX_ROW_ERRORS),
      }
    );
  }

  if (courses.length === 0) {
    throw new ValidationError(
      "No valid courses could be parsed from the catalog CSV. / لم يتم العثور على مواد صالحة في الملف.",
      {
        target: "catalog",
        detected_as: detected,
        headers_found: headers,
        expected_columns: CATALOG_EXPECTED_COLUMNS,
        row_errors: [],
      }
    );
  }

  const hasReportStyleColumn =
    hasArabicNameColumn || !!findColumn(headers, TIMETABLE_ALIASES.seats);
  const layout = hasReportStyleColumn ? "report-sample" : "default";
  return { courses, layout };
}

const DAY_MAP: Record<string, string> = {
  sun: "Sun",
  sunday: "Sun",
  u: "Sun",
  su: "Sun",
  احد: "Sun",
  الاحد: "Sun",
  mon: "Mon",
  monday: "Mon",
  m: "Mon",
  mo: "Mon",
  اثنين: "Mon",
  الاثنين: "Mon",
  tue: "Tue",
  tues: "Tue",
  tuesday: "Tue",
  t: "Tue",
  tu: "Tue",
  ثلاثاء: "Tue",
  الثلاثاء: "Tue",
  wed: "Wed",
  wednesday: "Wed",
  w: "Wed",
  we: "Wed",
  اربعاء: "Wed",
  الاربعاء: "Wed",
  thu: "Thu",
  thur: "Thu",
  thurs: "Thu",
  thursday: "Thu",
  r: "Thu",
  th: "Thu",
  خميس: "Thu",
  الخميس: "Thu",
  fri: "Fri",
  friday: "Fri",
  f: "Fri",
  جمعه: "Fri",
  الجمعه: "Fri",
  sat: "Sat",
  saturday: "Sat",
  s: "Sat",
  sa: "Sat",
  سبت: "Sat",
  السبت: "Sat",
};

export function parseDays(raw: string): string[] {
  const cleaned = normalizeArabic(raw || "");
  if (!cleaned || isNoTimeSentinel(raw || "")) {
    return [];
  }

  // Handle compact university codes like "MW", "STTH", "UTR"
  const compact = (raw || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (compact && /^[UMTWRFS]+$/.test(compact) && (raw || "").trim().length <= 5 && !DAY_MAP[cleaned]) {
    const out: string[] = [];
    for (let i = 0; i < compact.length; i++) {
      if (compact[i] === "T" && compact[i + 1] === "H") {
        out.push("Thu");
        i++;
      } else if (compact[i] === "S" && compact[i + 1] === "U") {
        out.push("Sun");
        i++;
      } else if (compact[i] === "S" && compact[i + 1] === "A") {
        out.push("Sat");
        i++;
      } else if (compact[i] === "M") out.push("Mon");
      else if (compact[i] === "T") out.push("Tue");
      else if (compact[i] === "W") out.push("Wed");
      else if (compact[i] === "R") out.push("Thu");
      else if (compact[i] === "U") out.push("Sun");
      else if (compact[i] === "S") out.push("Sun");
    }
    return Array.from(new Set(out));
  }

  const tokens = cleaned
    .split(/[\s,;/\-+|]+/)
    .map((t) => DAY_MAP[t])
    .filter((d): d is string => Boolean(d));
  return Array.from(new Set(tokens));
}

export function parseTimeToMinutes(raw: string): number | null {
  if (isNoTimeSentinel(raw || "")) return null;
  const s = normalizeDigits(raw || "").trim().toLowerCase();
  if (!s) return null;

  // 4-digit HHMM (e.g. 0800 => 480, 0830 => 510)
  if (/^\d{4}$/.test(s)) {
    const hh = Number(s.slice(0, 2));
    const mm = Number(s.slice(2));
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return hh * 60 + mm;
    return null;
  }

  // 3-digit minutes from midnight (e.g. 480 => 480), current 360..1439 behavior
  if (/^\d{3}$/.test(s)) {
    const num = Number(s);
    if (num >= 360 && num <= 1439) return num;
    return null;
  }

  // H:MM, H:MM:SS, and H/H:MM with optional am/pm/ص/م (e.g. 8am, 8 am, 8:00 PM)
  const m = s.match(/^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*(a\.?m\.?|p\.?m\.?|ص|م)?$/i);
  if (!m) return null;
  const hasColon = s.includes(":");
  const meridiem = m[4]?.toLowerCase().replace(/\./g, "");
  if (!hasColon && !meridiem) return null;

  let hh = Number(m[1]);
  const mm = m[2] !== undefined ? Number(m[2]) : 0;
  const ss = m[3] !== undefined ? Number(m[3]) : 0;
  if (mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;

  if (meridiem === "pm" || meridiem === "م") {
    if (hh < 1 || hh > 12) return null;
    if (hh < 12) hh += 12;
  } else if (meridiem === "am" || meridiem === "ص") {
    if (hh < 1 || hh > 12) return null;
    if (hh === 12) hh = 0;
  } else if (hh < 0 || hh > 23) {
    return null;
  }

  return hh * 60 + mm;
}

export function parseTimeRange(raw: string): {
  start_min: number | null;
  end_min: number | null;
} {
  if (isNoTimeSentinel(raw || "")) {
    return { start_min: null, end_min: null };
  }
  const cleaned = normalizeDigits(raw || "").trim();
  const parts = cleaned.split(TIME_RANGE_SEPARATOR).filter((p) => p.trim().length > 0);
  if (parts.length !== 2) {
    return { start_min: null, end_min: null };
  }
  return {
    start_min: parseTimeToMinutes(parts[0]),
    end_min: parseTimeToMinutes(parts[1]),
  };
}

export function parseTimetableCsv(rawText: string): {
  sections: Section[];
  layout: "default" | "report-sample" | "custom";
} {
  const { headers, rows } = parseCsvRows(rawText);
  const detected = detectCsvKind(headers);

  if (detected === "catalog") {
    throw new ValidationError(
      "Wrong file type: you uploaded the Course Catalog CSV in place of the Timetable. / نوع ملف خاطئ: قمت برفع كتالوج المواد مكان جدول الشعب.",
      {
        target: "timetable",
        detected_as: "catalog",
        headers_found: headers,
        expected_columns: [
          "course_code",
          "section",
          "days",
          "start_time",
          "end_time",
          "room",
          "seats (optional)",
        ],
      }
    );
  }

  const colId = findColumn(headers, TIMETABLE_ALIASES.id);
  const colCourseCode = findColumn(headers, TIMETABLE_ALIASES.course_code);
  const colCourseName = findColumn(headers, TIMETABLE_ALIASES.course_name_raw);
  const colSectionNo = findColumn(headers, TIMETABLE_ALIASES.section_no);
  const colDays = findColumn(headers, TIMETABLE_ALIASES.days);
  const colTime = findColumn(headers, TIMETABLE_ALIASES.time);
  const colStart = findColumn(headers, TIMETABLE_ALIASES.start_time);
  const colEnd = findColumn(headers, TIMETABLE_ALIASES.end_time);
  const colRoom = findColumn(headers, TIMETABLE_ALIASES.room);
  const colSeats = findColumn(headers, TIMETABLE_ALIASES.seats);
  const colOffered = findColumn(headers, TIMETABLE_ALIASES.offered);

  if (!colCourseCode || (!colDays && !colTime && !colStart && !colRoom && !colSectionNo)) {
    throw new ValidationError(
      "Invalid timetable CSV: missing required columns (course_code, section, days/time/room). / ملف جدول الشعب غير صالح: أعمدة أساسية مفقودة.",
      {
        target: "timetable",
        detected_as: detected,
        headers_found: headers,
        expected_columns: TIMETABLE_EXPECTED_COLUMNS,
      }
    );
  }

  const sections: Section[] = [];
  const rowErrors: string[] = [];
  const seenIds = new Set<string>();

  rows.forEach((row, idx) => {
    const lineNo = idx + 2;
    const courseCode = normalizeDigits(row[colCourseCode] || "").trim().toUpperCase();
    if (!courseCode) {
      rowErrors.push(`Row ${lineNo}: missing course_code.`);
      return;
    }

    const sectionRaw = colSectionNo
      ? normalizeDigits(row[colSectionNo] || "").trim()
      : "";
    const sectionNo = sectionRaw || String(idx + 1);

    const explicitIdRaw = colId ? (row[colId] || "").trim() : "";
    let id: string;
    if (explicitIdRaw) {
      id = explicitIdRaw;
      if (seenIds.has(id)) {
        rowErrors.push(`Row ${lineNo} (${id}): duplicate section id "${id}".`);
        return;
      }
    } else {
      const baseId = `${courseCode}-${sectionNo}`;
      let suffix = 1;
      let candidate = baseId;
      while (seenIds.has(candidate)) {
        suffix++;
        candidate = `${baseId}-${suffix}`;
      }
      id = candidate;
    }

    const daysRaw = colDays ? (row[colDays] || "").trim() : "";
    const startRaw = colStart ? (row[colStart] || "").trim() : "";
    const endRaw = colEnd ? (row[colEnd] || "").trim() : "";
    const timeRaw = colTime ? (row[colTime] || "").trim() : "";
    const usingRange = !colStart && !colEnd && !!colTime;

    const startIsSentinel = !colStart || isNoTimeSentinel(startRaw);
    const endIsSentinel = !colEnd || isNoTimeSentinel(endRaw);
    const daysIsSentinel = !colDays || isNoTimeSentinel(daysRaw);
    let timeIsSentinel = usingRange
      ? isNoTimeSentinel(timeRaw)
      : startIsSentinel && endIsSentinel;

    if (
      daysIsSentinel &&
      !timeIsSentinel &&
      !usingRange &&
      startIsSentinel &&
      !endIsSentinel &&
      isLegacyMisplacedRoomLabel(endRaw) &&
      (!colRoom || !(row[colRoom] || "").trim())
    ) {
      timeIsSentinel = true;
    }

    let days: string[] = [];
    let startMin: number | null = null;
    let endMin: number | null = null;

    if (daysIsSentinel && timeIsSentinel) {
      // Legitimately no-time section (training/project/thesis): preserve with null time.
      days = [];
      startMin = null;
      endMin = null;
    } else if (daysIsSentinel) {
      rowErrors.push(
        `Row ${lineNo} (${id}): scheduled time provided without valid days.`
      );
      return;
    } else if (timeIsSentinel) {
      rowErrors.push(
        `Row ${lineNo} (${id}): days provided without scheduled time.`
      );
      return;
    } else {
      days = parseDays(daysRaw);
      if (days.length === 0) {
        rowErrors.push(`Row ${lineNo} (${id}): invalid days value "${daysRaw}".`);
        return;
      }

      if (usingRange) {
        const range = parseTimeRange(timeRaw);
        startMin = range.start_min;
        endMin = range.end_min;
        if (startMin === null || endMin === null) {
          rowErrors.push(`Row ${lineNo} (${id}): invalid time range "${timeRaw}".`);
          return;
        }
      } else {
        if (
          !startRaw ||
          isNoTimeSentinel(startRaw) ||
          !endRaw ||
          isNoTimeSentinel(endRaw)
        ) {
          rowErrors.push(
            `Row ${lineNo} (${id}): start and end times must both be provided.`
          );
          return;
        }
        startMin = parseTimeToMinutes(startRaw);
        endMin = parseTimeToMinutes(endRaw);
        if (startMin === null) {
          rowErrors.push(`Row ${lineNo} (${id}): invalid start time "${startRaw}".`);
          return;
        }
        if (endMin === null) {
          rowErrors.push(`Row ${lineNo} (${id}): invalid end time "${endRaw}".`);
          return;
        }
      }

      if (endMin <= startMin) {
        rowErrors.push(`Row ${lineNo} (${id}): end time must be after start time.`);
        return;
      }
    }

    // Seats: 0 => full, empty => null (unknown), positive => available count
    let seats: number | null = null;
    if (colSeats) {
      const seatRaw = normalizeDigits(row[colSeats] || "").trim();
      if (seatRaw !== "") {
        const parsedSeats = Number(seatRaw);
        if (!Number.isFinite(parsedSeats) || parsedSeats < 0) {
          rowErrors.push(`Row ${lineNo} (${id}): invalid seats value "${row[colSeats]}".`);
          return;
        }
        seats = Math.floor(parsedSeats);
      }
    }

    let offered = true;
    if (colOffered && row[colOffered]) {
      const ov = normalizeArabic(row[colOffered]);
      if (
        /^(false|0|no|closed|inactive|cancelled|canceled|not offered|غير مطروحه|غير مطروح|مغلق|ملغيه|ملغي)$/.test(
          ov
        )
      ) {
        offered = false;
      }
    }

    seenIds.add(id);
    sections.push({
      id,
      course_code: courseCode,
      course_name_raw: colCourseName ? row[colCourseName] || undefined : undefined,
      section_no: sectionNo,
      days: startMin === null ? [] : days,
      start_min: startMin,
      end_min: endMin,
      room: colRoom && row[colRoom] ? row[colRoom] : "TBA",
      seats,
      offered,
    });
  });

  if (rowErrors.length > 0) {
    throw new ValidationError(
      `Invalid timetable CSV: ${rowErrors.length} row error(s) found. / ملف جدول الشعب يحتوي على أخطاء في الصفوف.`,
      {
        target: "timetable",
        detected_as: detected,
        headers_found: headers,
        expected_columns: TIMETABLE_EXPECTED_COLUMNS,
        row_errors: rowErrors.slice(0, MAX_ROW_ERRORS),
      }
    );
  }

  if (sections.length === 0) {
    throw new ValidationError(
      "No valid sections could be parsed from the timetable CSV. / لم يتم العثور على شعب صالحة في ملف الجدول.",
      {
        target: "timetable",
        detected_as: detected,
        headers_found: headers,
        expected_columns: TIMETABLE_EXPECTED_COLUMNS,
        row_errors: [],
      }
    );
  }

  const hasArabicNameColumn =
    (!!colCourseName && /[\u0600-\u06FF]/.test(colCourseName)) ||
    !!findColumn(headers, TIMETABLE_ARABIC_NAME_ALIASES);

  return {
    sections,
    layout: colSeats || hasArabicNameColumn ? "report-sample" : "default",
  };
}
