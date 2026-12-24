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

/**
 * RFC-4180 compliant CSV parser handling quoted fields, escaped quotes, UTF-8 BOM, and CRLF.
 */
export function parseCsvRows(rawText: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const text = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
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

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    matrix.push(row);
  }

  if (matrix.length < 2) {
    throw new ValidationError(
      "CSV file must include a header row and at least one data row. / يجب أن يحتوي ملف CSV على صف عناوين وصف بيانات واحد على الأقل."
    );
  }

  const headers = matrix[0].map((h) => h.trim());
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
  return normalizeArabic(h).replace(/\s+/g, "_");
}

function findColumn(headers: string[], aliases: string[]): string | null {
  const normalizedAliases = aliases.map(normHeader);
  for (const h of headers) {
    const nh = normHeader(h);
    if (normalizedAliases.includes(nh)) return h;
  }
  return null;
}

export const CATALOG_ALIASES = {
  code: ["code", "course_code", "coursecode", "id", "symbol", "رمز_الماده", "رمز", "كود_الماده", "كود"],
  name_en: ["name_en", "name", "course_name", "title", "english_name", "اسم_الماده"],
  name_ar: ["name_ar", "arabic_name", "title_ar", "الاسم_بالعربي", "اسم_المساق"],
  credits: ["credits", "credit_hours", "hours", "ch", "hrs", "الساعات", "عدد_الساعات", "ساعات"],
  difficulty: ["difficulty", "diff", "level", "الصعوبه", "مستوى_الصعوبه"],
  prereqs: ["prereqs", "prereq", "prerequisite", "prerequisites", "pre_req", "المتطلب_السابق", "متطلب_سابق", "متطلبات_سابقه"],
  coreqs: ["coreqs", "coreq", "corequisite", "corequisites", "co_req", "المتطلب_المتزامن", "متطلب_متزامن"],
  bucket: ["bucket", "category", "type", "requirement", "requirement_group", "الفئه", "التصنيف", "المجال"],
};

export const TIMETABLE_ALIASES = {
  id: ["id", "section_id", "crn", "رقم_مرجعي"],
  course_code: ["course_code", "code", "coursecode", "course", "symbol", "رمز_الماده", "كود_الماده", "كود"],
  course_name_raw: ["course_name", "name", "name_en", "name_ar", "title", "اسم_الماده"],
  section_no: ["section", "section_no", "sec", "section_number", "الشعبه", "رقم_الشعبه"],
  days: ["days", "day", "meeting_days", "الايام", "اليوم"],
  time: ["time", "times", "meeting_time", "period", "الوقت", "الموعد"],
  start_time: ["start", "start_time", "from", "start_min", "من", "وقت_البدايه"],
  end_time: ["end", "end_time", "to", "end_min", "الى", "وقت_النهايه"],
  room: ["room", "location", "classroom", "hall", "القاعه", "المكان"],
  seats: ["seats", "available_seats", "free_seats", "open_seats", "remaining", "المقاعد", "المقاعد_المتاحه"],
  offered: ["offered", "status", "active", "الحاله"],
};

function looksLikeCatalog(headers: string[]): boolean {
  const hasCode = !!findColumn(headers, CATALOG_ALIASES.code);
  const hasCredits = !!findColumn(headers, CATALOG_ALIASES.credits);
  const hasDifficulty = !!findColumn(headers, CATALOG_ALIASES.difficulty);
  const hasPrereq = !!findColumn(headers, CATALOG_ALIASES.prereqs);
  return hasCode && (hasCredits || hasDifficulty || hasPrereq);
}

function looksLikeTimetable(headers: string[]): boolean {
  const hasCode = !!findColumn(headers, TIMETABLE_ALIASES.course_code);
  const hasSection = !!findColumn(headers, TIMETABLE_ALIASES.section_no);
  const hasDays = !!findColumn(headers, TIMETABLE_ALIASES.days);
  const hasTime =
    !!findColumn(headers, TIMETABLE_ALIASES.time) ||
    !!findColumn(headers, TIMETABLE_ALIASES.start_time);
  const hasRoom = !!findColumn(headers, TIMETABLE_ALIASES.room);
  return hasCode && (hasSection || hasDays || hasTime || hasRoom);
}

export function detectCsvKind(headers: string[]): "catalog" | "timetable" | "unknown" {
  const isCat = looksLikeCatalog(headers);
  const isTt = looksLikeTimetable(headers);
  if (isTt && !isCat) return "timetable";
  if (isCat && !isTt) return "catalog";
  // Disambiguate when both share course_code
  if (findColumn(headers, TIMETABLE_ALIASES.room) || findColumn(headers, TIMETABLE_ALIASES.days)) {
    return "timetable";
  }
  if (findColumn(headers, CATALOG_ALIASES.difficulty) || findColumn(headers, CATALOG_ALIASES.prereqs)) {
    return "catalog";
  }
  return "unknown";
}

function splitCodeList(value: string): string[] {
  if (!value) return [];
  const cleaned = value.trim();
  if (/^(none|n\/a|-|null|لا يوجد|لايوجد|بدون)$/i.test(cleaned)) return [];
  return cleaned
    .split(/[;|,/]+/)
    .map((s) => normalizeDigits(s).trim().toUpperCase())
    .filter((s) => s.length > 0 && s !== "NONE" && s !== "NA" && s !== "N/A");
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
        expected_columns: ["code", "name (or name_en/name_ar)", "credits", "difficulty", "prereq", "coreq"],
      }
    );
  }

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
    const creditsRaw = normalizeDigits(row[colCredits] || "");
    const credits = Number(creditsRaw);
    if (!Number.isFinite(credits) || credits < 0 || credits > 12) {
      rowErrors.push(`Row ${lineNo} (${code}): invalid credits "${row[colCredits]}".`);
      return;
    }

    let difficulty = 3;
    if (colDifficulty && row[colDifficulty]) {
      const diff = Number(normalizeDigits(row[colDifficulty]));
      if (!Number.isFinite(diff) || diff < 1 || diff > 5) {
        rowErrors.push(`Row ${lineNo} (${code}): difficulty must be between 1 and 5.`);
        return;
      }
      difficulty = diff;
    }

    const nameEn = (colNameEn ? row[colNameEn] : "") || (colNameAr ? row[colNameAr] : code);
    const nameAr = colNameAr ? row[colNameAr] || undefined : undefined;

    seenCodes.add(code);
    courses.push({
      code,
      name_en: nameEn,
      name_ar: nameAr,
      credits,
      difficulty,
      prereqs: colPrereqs ? splitCodeList(row[colPrereqs]) : [],
      coreqs: colCoreqs ? splitCodeList(row[colCoreqs]) : [],
      bucket: colBucket && row[colBucket] ? row[colBucket].toLowerCase() : undefined,
    });
  });

  if (courses.length === 0) {
    throw new ValidationError(
      "No valid courses could be parsed from the catalog CSV. / لم يتم العثور على مواد صالحة في الملف.",
      { target: "catalog", headers_found: headers, row_errors: rowErrors }
    );
  }

  const layout = colNameAr ? "report-sample" : "default";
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
  const cleaned = normalizeArabic(raw);
  if (!cleaned || /^(none|tba|tbd|async|online|بدون وقت|غير محدد|لا يوجد)$/.test(cleaned)) {
    return [];
  }

  // Handle compact university codes like "MW", "STTH", "UTR"
  const compact = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (compact && /^[UMTWRFS]+$/.test(compact) && raw.trim().length <= 5 && !DAY_MAP[cleaned]) {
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
  const s = normalizeDigits(raw).trim().toLowerCase();
  if (!s || /^(none|tba|tbd|-|null|بدون وقت|غير محدد)$/.test(s)) return null;

  // Already minutes integer (e.g. 480)
  if (/^\d{3,4}$/.test(s) && !s.includes(":")) {
    const num = Number(s);
    if (num >= 360 && num <= 1440) return num;
  }

  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm|ص|م)?$/i);
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  const meridiem = m[3]?.toLowerCase();

  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  if (meridiem === "pm" || meridiem === "م") {
    if (hh < 12) hh += 12;
  } else if (meridiem === "am" || meridiem === "ص") {
    if (hh === 12) hh = 0;
  }
  return hh * 60 + mm;
}

export function parseTimeRange(raw: string): {
  start_min: number | null;
  end_min: number | null;
} {
  const cleaned = normalizeDigits(raw).trim();
  if (!cleaned || /^(none|tba|tbd|-|null|بدون وقت|غير محدد)$/i.test(cleaned)) {
    return { start_min: null, end_min: null };
  }
  const parts = cleaned.split(/\s*[-–—toإلىالى]+\s*/i).filter(Boolean);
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
        expected_columns: ["course_code", "section", "days", "start_time", "end_time", "room", "seats (optional)"],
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
        expected_columns: ["course_code", "section", "days", "start_time/end_time (or time)", "room", "seats (optional)"],
      }
    );
  }

  const sections: Section[] = [];
  const rowErrors: string[] = [];

  rows.forEach((row, idx) => {
    const lineNo = idx + 2;
    const courseCode = normalizeDigits(row[colCourseCode] || "").trim().toUpperCase();
    if (!courseCode) {
      rowErrors.push(`Row ${lineNo}: missing course_code.`);
      return;
    }

    const sectionNo = colSectionNo && row[colSectionNo] ? normalizeDigits(row[colSectionNo]) : String(idx + 1);
    const id = colId && row[colId] ? row[colId] : `${courseCode}-${sectionNo}`;

    const days = colDays ? parseDays(row[colDays]) : [];
    let startMin: number | null = null;
    let endMin: number | null = null;

    if (colStart || colEnd) {
      startMin = colStart ? parseTimeToMinutes(row[colStart]) : null;
      endMin = colEnd ? parseTimeToMinutes(row[colEnd]) : null;
    } else if (colTime) {
      const range = parseTimeRange(row[colTime]);
      startMin = range.start_min;
      endMin = range.end_min;
    }

    // If either day or time is missing (e.g., training/graduation project), preserve section with null time!
    if (days.length === 0 || startMin === null || endMin === null || endMin <= startMin) {
      if (startMin !== null && endMin !== null && endMin <= startMin) {
        rowErrors.push(`Row ${lineNo} (${id}): end time must be after start time.`);
        return;
      }
      startMin = null;
      endMin = null;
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
      if (/^(false|0|no|closed|not offered|غير مطروحه|مغلق)$/.test(ov)) {
        offered = false;
      }
    }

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

  if (sections.length === 0) {
    throw new ValidationError(
      "No valid sections could be parsed from the timetable CSV. / لم يتم العثور على شعب صالحة في ملف الجدول.",
      { target: "timetable", headers_found: headers, row_errors: rowErrors }
    );
  }

  return {
    sections,
    layout: colSeats ? "report-sample" : "default",
  };
}
