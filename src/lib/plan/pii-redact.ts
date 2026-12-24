import fs from "node:fs";
import path from "node:path";
import { normalizeDigits } from "../guide.ts";

export interface RedactionItem {
  type: "name" | "id" | "email" | "phone" | "header";
  count: number;
  label: string;
}

export interface RedactionResult {
  redactedText: string;
  redactions: RedactionItem[];
  hadPII: boolean;
  pii_check_passed: boolean;
}

export interface OutboundLLMPayloadRecord {
  timestamp: string;
  purpose: string;
  provider: string;
  model: string;
  system_prompt: string;
  redacted_text_sent: string;
  redactions: RedactionItem[];
  pii_check_passed: boolean;
  findings: string[];
  header_image_sent: false;
}

const AUDIT_STORE_PATH = path.join(process.cwd(), "data-store", "pii-audit.json");
const MAX_AUDIT_RECORDS = 15;

let inMemoryAuditLog: OutboundLLMPayloadRecord[] = [];

const LABELED_NAME_REGEX =
  /^\s*(?:student(?:\s+full)?\s+name|full\s+name|name|student|اسم\s+الطالب(?:\s*\/\s*ة)?|الاسم\s+الكامل|الاسم\s+الرباعي|الاسم|الطالب(?:\s*\/\s*ة)?)\s*[:=\-–—]\s*(.+)$/gim;

const LABELED_ID_REGEX =
  /^\s*(?:student\s+(?:id|no|number)|university\s+(?:id|no|number)|academic\s+(?:id|no|number)|registration\s+(?:id|no|number)|reg\.?\s*no\.?|national\s+id|id\s*(?:no|number)?|رقم\s+الطالب|الرقم\s+الجامعي|الرقم\s+الاكاديمي|الرقم\s+الأكاديمي|الرقم\s+الوطني|رقم\s+التسجيل|الرقم)\s*[:=\-–—]\s*(.+)$/gim;

const LABELED_CONTACT_REGEX =
  /^\s*(?:email|e-mail|phone|mobile|tel|telephone|البريد(?:\s+الإلكتروني|\s+الالكتروني)?|الإيميل|الهاتف|رقم\s+الهاتف|الجوال)\s*[:=\-–—]\s*(.+)$/gim;

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

// Matches standalone 7-to-12-digit university/national IDs (both ASCII and Arabic-Indic)
const STANDALONE_ID_REGEX = /(?<![A-Za-z0-9٠-٩۰-۹])([0-9٠-٩۰-۹]{7,12})(?![A-Za-z0-9٠-٩۰-۹])/g;

// Report-style header: "رقم الطالب : 8800215 ريم خالد المثال التخصص : ..." (ID + student name on same line)
const REPORT_ID_NAME_HEADER_REGEX =
  /((?:رقم\s+الطالب|الرقم\s+الجامعي|الرقم\s+الاكاديمي|الرقم\s+الأكاديمي|student\s+id|university\s+id|academic\s+id|id\s*(?:no|number)?)\s*[:=\-–—]\s*)([0-9٠-٩۰-۹][0-9٠-٩۰-۹\-]{4,14})(\s+)([\u0600-\u06FFA-Za-z][\u0600-\u06FFA-Za-z\s]{2,60}?)(?=\s+(?:التخصص|الكلية|الجامعة|حالة|الحالة|الدرجة|سنة|الفصل|القسم|البرنامج|الخطة|major|college|university|status|degree|year|term|department|program)\s*[:：]|\s*(?:[:：|,;]|$))/i;

const ACADEMIC_GRADE_TOKEN_RE =
  /(?:^|\s)(?:[A-F][+-]?|W|I|P|تدرس(?:\s*\/\s*[ههـ])?|يدرس|ناجح[ةه]?|معفى[*$]*|\/معفى(?:\s*[*$]+)?|هـ\s*\/\s*معفى|راسب|منسحب|غير\s+مكتمل|ممتاز|جيد(?:\s+جد[ااً]?)?|مقبول|[أاإآبجدهرمغس][+\-]?)(?=\s|$)/;

// No \b after Arabic alternatives: Arabic letters are non-word chars in JS regex.
const ACADEMIC_TERM_TOKEN_RE =
  /20\d{2}\s*[-/]\s*\d|(?:الأول|الثاني|الصيفي|الاول|الثانى|الصيفى|الفصل|first|second|fall|spring|summer|winter)/i;

/**
 * Strict check for a course-table row (single or multi-course) carrying a numeric course code.
 * Requires academic context (grade/term token plus credit/name, or a name + credit token) so a
 * standalone student ID on a header/plain line is never whitelisted as a course code.
 */
function isClearAcademicRow(normLine: string): boolean {
  const longNums =
    normLine.match(/(?<![A-Za-z0-9])\d{6,10}(?![A-Za-z0-9])/g) ?? [];
  if (longNums.length >= 2) return true;
  if (longNums.length !== 1) return false;

  const tokens = normLine.split(/\s+/).filter(Boolean);
  const wordTokens = tokens.filter(
    (t) => !longNums.includes(t) && /[A-Za-z\u0600-\u06FF]{2,}/.test(t)
  );
  const hasCreditDigit = tokens.some((t) =>
    /^[0-6]$/.test(t.replace(/^[()\[\]]+|[()\[\]]+$/g, "").replace(/[.,;]+$/g, ""))
  );
  const hasGradeOrTerm =
    ACADEMIC_GRADE_TOKEN_RE.test(normLine) || ACADEMIC_TERM_TOKEN_RE.test(normLine);

  if (hasGradeOrTerm && wordTokens.length >= 1 && (hasCreditDigit || wordTokens.length >= 2)) {
    return true;
  }
  return hasCreditDigit && wordTokens.length >= 2;
}

/**
 * Detects course-table rows so that numeric course codes (6-10 digits, e.g. 7701011101)
 * are never confused with student/university IDs by the PII firewall.
 */
function isAcademicCourseRowLine(
  line: string,
  lineIndex: number,
  allLines?: string[]
): boolean {
  const norm = normalizeDigits(line);
  if (isClearAcademicRow(norm)) return true;

  // Wrapped continuation lines: a pure numeric course code alone on its own line,
  // protected only when an adjacent line is clearly an academic course row.
  if (allLines && /^\s*\d{6,10}\s*$/.test(norm)) {
    const prev = lineIndex > 0 ? normalizeDigits(allLines[lineIndex - 1]) : "";
    const next =
      lineIndex + 1 < allLines.length ? normalizeDigits(allLines[lineIndex + 1]) : "";
    if ((prev && isClearAcademicRow(prev)) || (next && isClearAcademicRow(next))) {
      return true;
    }
  }
  return false;
}

// Inline labeled patterns (e.g. "Name: Ahmad Ali   ID: 202210456" on the same line)
const INLINE_NAME_REGEX =
  /(?:student(?:\s+full)?\s+name|full\s+name|name|اسم\s+الطالب|الاسم\s+الكامل|الاسم)\s*[:=\-–—]\s*([^|\t\n,;]+?(?=\s{2,}|\s+(?:id|student\s+id|university\s+id|الرقم|رقم|major|gpa|التخصص|المعدل)|$))/gi;

const INLINE_ID_REGEX =
  /(?:student\s+(?:id|no|number)|university\s+(?:id|no|number)|academic\s+id|reg\.?\s*no\.?|id\s*(?:no|number)?|رقم\s+الطالب|الرقم\s+الجامعي|الرقم\s+الاكاديمي|الرقم\s+الأكاديمي|الرقم\s+الوطني)\s*[:=\-–—]\s*([0-9٠-٩۰-۹\-]{5,15})/gi;

// Supports ASCII and Arabic-Indic digits; horizontal whitespace only so it never spans lines,
// and boundaries so it cannot carve a phone out of a longer number.
const PHONE_REGEX =
  /(?<![0-9٠-٩۰-۹])(?:\+?[0-9٠-٩۰-۹]{1,3}[ \t\-]?)?(?:[0٠۰]?[7٧۷][0-9٠-٩۰-۹]{8}|[0-9٠-٩۰-۹]{3}[ \t\-][0-9٠-٩۰-۹]{3}[ \t\-][0-9٠-٩۰-۹]{4})(?![0-9٠-٩۰-۹])/g;

const REDACTION_TOKEN_REGEX = /\[REDACTED(?:_[A-Z_]+)?\]/g;
const HEADER_STRUCTURAL_KEYWORDS =
  /(?:gpa|credit|hour|course|code|grade|term|semester|study\s+plan|transcript|academic\s+report|university|college|faculty|department|major|program|معدل|ساعات|مادة|رمز|علامة|فصل|خطة|كشف|تقرير|جامعة|كلية|قسم|تخصص)/i;

function stripRedactionTokens(line: string): string {
  return line.replace(REDACTION_TOKEN_REGEX, " ").replace(/\s+/g, " ").trim();
}

function isLikelyStandaloneHeaderName(candidate: string): boolean {
  return (
    /^[A-Za-z\u0600-\u06FF]+(?:\s+[A-Za-z\u0600-\u06FF]+){1,4}$/.test(candidate) &&
    candidate.length >= 5 &&
    candidate.length <= 60
  );
}

/**
 * Verifies that redacted text contains no obvious student name labels, university IDs, emails, or phones.
 */
export function verifyNoPII(text: string): { clean: boolean; findings: string[] } {
  const findings: string[] = [];

  if (EMAIL_REGEX.test(text)) {
    findings.push("email_detected");
  }
  EMAIL_REGEX.lastIndex = 0;

  const lines = text.split(/\r?\n/);
  let longNumericLeak = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Numeric course codes on course-table rows are NOT PII
    const normLine = normalizeDigits(line);
    const isAcademicRow = isAcademicCourseRowLine(line, i, lines);
    if (/\b\d{7,12}\b/.test(normLine) && !isAcademicRow) {
      longNumericLeak = true;
    }
    if (!isAcademicRow && new RegExp(PHONE_REGEX.source).test(line)) {
      findings.push("phone_detected");
    }

    if (
      /^(?:student\s+name|name|اسم\s+الطالب|الاسم)\s*[:=]/i.test(trimmed) &&
      !trimmed.includes("[REDACTED_NAME]")
    ) {
      findings.push("unredacted_name_label");
    }
    if (
      /^(?:student\s+id|university\s+id|id\s*(?:no|number)?|الرقم\s+الجامعي|رقم\s+الطالب)\s*[:=]/i.test(
        trimmed
      ) &&
      !trimmed.includes("[REDACTED_ID]")
    ) {
      findings.push("unredacted_id_label");
    }

    // Top header lines must not contain an unlabeled standalone person name
    // (e.g. "Sara Ahmad [REDACTED_ID]" leaking a name next to an already-redacted ID).
    if (i < 5) {
      const candidate = stripRedactionTokens(trimmed);
      if (
        candidate &&
        !HEADER_STRUCTURAL_KEYWORDS.test(candidate) &&
        isLikelyStandaloneHeaderName(candidate)
      ) {
        findings.push("unlabeled_header_name");
      }
    }
  }
  if (longNumericLeak) {
    findings.unshift("long_numeric_id_detected");
  }

  return { clean: findings.length === 0, findings };
}

/**
 * Strict PII Firewall: strips student names, university IDs, emails, and phone numbers
 * BEFORE any text is passed to an LLM or persisted in an outbound payload audit record.
 */
export function redactPII(rawText: string): RedactionResult {
  let text = rawText ?? "";
  let nameCount = 0;
  let idCount = 0;
  let emailCount = 0;
  let phoneCount = 0;
  let headerCount = 0;

  // 0. Report-style header lines: "رقم الطالب : <id> <student name> التخصص : ..."
  // Must run before generic inline ID redaction, otherwise the student name after the ID leaks.
  text = text
    .split("\n")
    .map((line) => {
      const m = line.match(REPORT_ID_NAME_HEADER_REGEX);
      if (!m) return line;
      idCount++;
      nameCount++;
      return line.replace(
        REPORT_ID_NAME_HEADER_REGEX,
        "Student ID: [REDACTED_ID] | Student Name: [REDACTED_NAME] "
      );
    })
    .join("\n");

  // 1. Redact inline name/ID pairs first (handles single-line headers like "Name: X   ID: 12345678")
  text = text.replace(INLINE_NAME_REGEX, () => {
    nameCount++;
    return "Name: [REDACTED_NAME]";
  });

  text = text.replace(INLINE_ID_REGEX, () => {
    idCount++;
    return "ID: [REDACTED_ID]";
  });

  // 2. Redact full labeled lines for name, ID, and contact info
  text = text.replace(LABELED_NAME_REGEX, () => {
    nameCount++;
    return "Student Name: [REDACTED_NAME]";
  });

  text = text.replace(LABELED_ID_REGEX, () => {
    idCount++;
    return "Student ID: [REDACTED_ID]";
  });

  text = text.replace(LABELED_CONTACT_REGEX, () => {
    emailCount++;
    return "Contact: [REDACTED_CONTACT]";
  });

  // 3. Redact emails and phone numbers anywhere in the document.
  // Apply phones line-by-line on the original text (so Arabic-Indic digits are redacted too)
  // and never touch academic course rows (numeric course codes can start with "07").
  text = text.replace(EMAIL_REGEX, () => {
    emailCount++;
    return "[REDACTED_EMAIL]";
  });

  text = text
    .split("\n")
    .map((line, lineIndex, arr) => {
      if (isAcademicCourseRowLine(line, lineIndex, arr)) return line;
      return line.replace(PHONE_REGEX, () => {
        phoneCount++;
        return "[REDACTED_PHONE]";
      });
    })
    .join("\n");
  PHONE_REGEX.lastIndex = 0;

  // 4. Redact standalone 7-to-12-digit university/national IDs (both ASCII & Arabic-Indic),
  // but NEVER numeric course codes on academic course-table rows.
  text = text
    .split("\n")
    .map((line, lineIndex, arr) => {
      if (isAcademicCourseRowLine(line, lineIndex, arr)) return line;
      return line.replace(STANDALONE_ID_REGEX, (match) => {
        // Do not redact decimal numbers or already-bracketed tokens
        const ascii = normalizeDigits(match);
        if (ascii.length >= 7 && ascii.length <= 12) {
          idCount++;
          return "[REDACTED_ID]";
        }
        return match;
      });
    })
    .join("\n");

  // 5. Inspect the top 5 header lines for unlabeled standalone student names (e.g. a name line right under the university title)
  const lines = text.split(/\r?\n/);
  const maxHeaderLines = Math.min(5, lines.length);
  for (let i = 0; i < maxHeaderLines; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    // Inspect the line with redaction markers stripped, so a mixed line such as
    // "Sara Ahmad [REDACTED_ID]" still has its unlabeled name removed.
    const candidate = stripRedactionTokens(line);
    if (!candidate) continue;
    // Skip lines that clearly contain structural keywords (GPA, Credits, Course table headers, etc.)
    if (HEADER_STRUCTURAL_KEYWORDS.test(candidate)) {
      continue;
    }
    // If the remaining content is purely 2–5 alphabetic words (English or Arabic) with no digits,
    // treat it as a potential unlabeled student name in the header.
    if (isLikelyStandaloneHeaderName(candidate)) {
      lines[i] = line.includes("[REDACTED")
        ? line.replace(candidate, "[REDACTED_HEADER_NAME]")
        : "[REDACTED_HEADER_NAME]";
      headerCount++;
    }
  }
  text = lines.join("\n");

  const redactions: RedactionItem[] = [];
  if (nameCount > 0) redactions.push({ type: "name", count: nameCount, label: "Student Name" });
  if (idCount > 0) redactions.push({ type: "id", count: idCount, label: "University / Numeric ID" });
  if (emailCount > 0) redactions.push({ type: "email", count: emailCount, label: "Email / Contact" });
  if (phoneCount > 0) redactions.push({ type: "phone", count: phoneCount, label: "Phone Number" });
  if (headerCount > 0) redactions.push({ type: "header", count: headerCount, label: "Header Name Line" });

  const verification = verifyNoPII(text);

  return {
    redactedText: text,
    redactions,
    hadPII: redactions.length > 0,
    pii_check_passed: verification.clean,
  };
}

function readAuditLogFromDisk(): OutboundLLMPayloadRecord[] {
  try {
    if (!fs.existsSync(AUDIT_STORE_PATH)) return [];
    const raw = fs.readFileSync(AUDIT_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAuditLogToDisk(records: OutboundLLMPayloadRecord[]): void {
  try {
    const dir = path.dirname(AUDIT_STORE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${AUDIT_STORE_PATH}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(records, null, 2), "utf8");
    fs.renameSync(tmp, AUDIT_STORE_PATH);
  } catch {
    // Non-fatal in read-only environments
  }
}

/**
 * Logs ONLY the sanitized, redacted outbound payload (never raw unredacted PII).
 * Useful during demo to prove zero names or university IDs ever leave the server.
 */
export function recordOutboundLLMPayload(entry: {
  purpose: string;
  provider: string;
  model: string;
  system_prompt: string;
  redacted_text_sent: string;
  redactions: RedactionItem[];
}): OutboundLLMPayloadRecord {
  const check = verifyNoPII(entry.redacted_text_sent);
  const record: OutboundLLMPayloadRecord = {
    timestamp: new Date().toISOString(),
    purpose: entry.purpose,
    provider: entry.provider,
    model: entry.model,
    system_prompt: entry.system_prompt,
    redacted_text_sent: entry.redacted_text_sent.slice(0, 4000),
    redactions: entry.redactions,
    pii_check_passed: check.clean,
    findings: check.findings,
    header_image_sent: false,
  };

  // Clear console audit log for live hackathon demo
  console.log("[PII-FIREWALL] Outbound payload verified:", {
    purpose: record.purpose,
    provider: record.provider,
    pii_check_passed: record.pii_check_passed,
    redactions: record.redactions,
    header_image_sent: record.header_image_sent,
  });

  const existing = readAuditLogFromDisk();
  const next = [record, ...existing].slice(0, MAX_AUDIT_RECORDS);
  inMemoryAuditLog = next;
  writeAuditLogToDisk(next);
  return record;
}

export function getLastLLMPayload(): OutboundLLMPayloadRecord | null {
  const disk = readAuditLogFromDisk();
  if (disk.length > 0) return disk[0];
  return inMemoryAuditLog[0] ?? null;
}

export function getLLMPayloadAuditLog(): OutboundLLMPayloadRecord[] {
  const disk = readAuditLogFromDisk();
  return disk.length > 0 ? disk : inMemoryAuditLog;
}

/**
 * Policy guard: never allow raw uncropped study-plan image pixels to be sent to a Vision LLM.
 * Returns true only if the image pipeline explicitly indicates the PII header was cropped locally.
 */
export function assertVisionHeaderRedacted(headerCroppedLocally: boolean): void {
  if (!headerCroppedLocally) {
    throw new Error(
      "PII Firewall blocked raw image upload to Vision AI because student name/ID header has not been cropped locally."
    );
  }
}
