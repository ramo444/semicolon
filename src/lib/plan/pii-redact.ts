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
  /^\s*(?:student(?:\s+full)?\s+name|full\s+name|name|student|اسم\s+الطالب(?:\s*\/\s*ة)?|الاسم\s+الكامل|الاسم\s+الرباعي|الاسم|الطالب(?:\s*\/\s*ة)?)\s*[:=\-–—]\s*(?!\s*\[REDACTED)(.+)$/gim;

const LABELED_ID_REGEX =
  /^\s*(?:student\s+(?:id|no|number)|university\s+(?:id|no|number)|academic\s+(?:id|no|number)|registration\s+(?:id|no|number)|reg\.?\s*no\.?|national\s+id|id\s*(?:no|number)?|رقم\s+الطالب|الرقم\s+الجامعي|الرقم\s+الاكاديمي|الرقم\s+الأكاديمي|الرقم\s+الوطني|رقم\s+التسجيل|الرقم)\s*[:=\-–—]\s*(?!\s*\[REDACTED)(.+)$/gim;

const LABELED_CONTACT_REGEX =
  /^\s*(?:email|e-mail|phone|mobile|tel|telephone|البريد(?:\s+الإلكتروني|\s+الالكتروني)?|الإيميل|الهاتف|رقم\s+الهاتف|الجوال)\s*[:=\-–—]\s*(.+)$/gim;

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

// Matches standalone 7-to-12-digit university/national IDs (both ASCII and Arabic-Indic)
const STANDALONE_ID_REGEX = /(?<![A-Za-z0-9٠-٩۰-۹])([0-9٠-٩۰-۹]{7,12})(?![A-Za-z0-9٠-٩۰-۹])/g;

// Inline labeled patterns (e.g. "Name: Ahmad Ali   ID: 202210456" on the same line)
const INLINE_NAME_REGEX =
  /(?:student(?:\s+full)?\s+name|full\s+name|name|اسم\s+الطالب|الاسم\s+الكامل|الاسم)\s*[:=\-–—]\s*([^|\t\n,;]+?(?=\s{2,}|[ \t]*(?:\r?\n|$)|\s+(?:id|student\s+id|university\s+id|الرقم|رقم|major|gpa|التخصص|المعدل)))/gi;

const INLINE_ID_REGEX =
  /(?:student\s+(?:id|no|number)|university\s+(?:id|no|number)|academic\s+id|reg\.?\s*no\.?|id\s*(?:no|number)?|رقم\s+الطالب|الرقم\s+الجامعي|الرقم\s+الاكاديمي|الرقم\s+الأكاديمي|الرقم\s+الوطني)\s*[:=\-–—]\s*([0-9٠-٩۰-۹\-]{5,15})/gi;

const PHONE_REGEX = /(?:\+?\d{1,3}[\s\-]?)?(?:07\d[\s\-]?\d{3}[\s\-]?\d{4}|\d{3}[\s\-]\d{3}[\s\-]\d{4})/g;

// Grade tokens that identify the remainder of a course-plan row (English + Arabic grades)
const COURSE_ROW_GRADE_RE =
  /(?:^|\s)(?:A[+-]?|B[+-]?|C[+-]?|D[+-]?|F|P|W|I|IP|IN_PROGRESS|تدرس|[أاإبجدهرمغس][+-]?)(?=\s|$)/i;

/**
 * Distinguishes 9-10 digit catalog course codes at the start of a course-table row
 * (e.g. "1910011100  مقدمة في البرمجة  3  B  2024-1") from standalone university /
 * national IDs that must be redacted. The token must be the first non-space token on
 * its line, and the rest of the line must contain a grade token.
 */
function isCourseRowCodeAt(text: string, offset: number, tokenLength: number): boolean {
  if (tokenLength < 9 || tokenLength > 10) return false;
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  if (text.slice(lineStart, offset).trim().length > 0) return false;
  let lineEnd = text.indexOf("\n", offset);
  if (lineEnd === -1) lineEnd = text.length;
  const rest = text.slice(offset + tokenLength, lineEnd).trim();
  if (rest.length < 2) return false;
  return COURSE_ROW_GRADE_RE.test(rest);
}

/**
 * Verifies that redacted text contains no obvious student name labels, university IDs, emails, or phones.
 */
export function verifyNoPII(text: string): { clean: boolean; findings: string[] } {
  const findings: string[] = [];
  const normalized = normalizeDigits(text);

  if (EMAIL_REGEX.test(normalized)) {
    findings.push("email_detected");
  }
  EMAIL_REGEX.lastIndex = 0;

  let hasUnprotectedLongId = false;
  for (const line of normalized.split(/\r?\n/)) {
    let scanLine = line;
    // Leading numeric catalog course code in a course row is academic data, not PII.
    const rowCode = /^(\s*)(\d{9,10})(?=\s+\S)/.exec(scanLine);
    if (
      rowCode &&
      isCourseRowCodeAt(scanLine, rowCode[1].length, rowCode[2].length)
    ) {
      scanLine =
        scanLine.slice(0, rowCode[1].length) +
        scanLine.slice(rowCode[1].length + rowCode[2].length);
    }
    if (/\b\d{7,12}\b/.test(scanLine)) {
      hasUnprotectedLongId = true;
      break;
    }
  }
  if (hasUnprotectedLongId) {
    // Allow placeholder like [REDACTED_ID] which has no digits
    findings.push("long_numeric_id_detected");
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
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

  // 3. Redact emails and phone numbers anywhere in the document
  text = text.replace(EMAIL_REGEX, () => {
    emailCount++;
    return "[REDACTED_EMAIL]";
  });

  const normalizedPhones = normalizeDigits(text);
  if (PHONE_REGEX.test(normalizedPhones)) {
    PHONE_REGEX.lastIndex = 0;
    text = text.replace(PHONE_REGEX, () => {
      phoneCount++;
      return "[REDACTED_PHONE]";
    });
  }
  PHONE_REGEX.lastIndex = 0;

  // 4. Redact standalone 7-to-12-digit university/national IDs (both ASCII & Arabic-Indic).
  //    Keep 9-10 digit catalog course codes that start a course-table row (they are not PII).
  text = text.replace(
    STANDALONE_ID_REGEX,
    (match: string, _captured: string, offset: number, whole: string) => {
      if (isCourseRowCodeAt(whole, offset, match.length)) return match;
      const ascii = normalizeDigits(match);
      if (ascii.length >= 7 && ascii.length <= 12) {
        idCount++;
        return "[REDACTED_ID]";
      }
      return match;
    }
  );

  // 5. Inspect the top 5 header lines for unlabeled standalone student names (e.g. a name line right under the university title)
  const lines = text.split(/\r?\n/);
  const maxHeaderLines = Math.min(5, lines.length);
  for (let i = 0; i < maxHeaderLines; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    // Skip lines already redacted or clearly containing structural keywords (GPA, Credits, Course table headers, etc.)
    if (
      line.includes("[REDACTED") ||
      /(?:gpa|credit|hour|course|code|grade|term|semester|study\s+plan|transcript|academic\s+report|university|college|faculty|department|معدل|ساعات|مادة|رمز|علامة|فصل|خطة|كشف|تقرير|جامعة|كلية|قسم|تخصص|major|program)/i.test(
        line
      )
    ) {
      continue;
    }
    // If line is purely 2–4 alphabetic words (English or Arabic) with no digits, treat as a potential unlabeled student name in header
    const isLikelyName =
      /^[A-Za-z\u0600-\u06FF]+(?:\s+[A-Za-z\u0600-\u06FF]+){1,4}$/.test(line) &&
      line.length >= 5 &&
      line.length <= 60;
    if (isLikelyName) {
      lines[i] = "[REDACTED_HEADER_NAME]";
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
