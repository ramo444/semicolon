import { NextResponse } from "next/server";
import { getDataset } from "@/lib/db.ts";
import { validateSchedule } from "@/lib/rules.ts";
import type {
  Grade,
  PlanState,
  Section,
  StudentCourseRecord,
} from "@/lib/types.ts";

const VALID_GRADES = new Set<string>([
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
]);

class BadRequestError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSectionIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new BadRequestError("section_ids must be an array of strings.");
  }
  return value.map((item, index) => {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new BadRequestError(`section_ids[${index}] must be a non-empty string.`);
    }
    return item.trim();
  });
}

function parseTimeValue(
  value: unknown,
  field: string,
  index: number
): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new BadRequestError(
      `sections[${index}].${field} must be a finite integer or null.`
    );
  }
  return value;
}

function parseSections(value: unknown): Section[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new BadRequestError("sections must be an array of section objects.");
  }

  return value.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new BadRequestError(`sections[${index}] must be a plain object.`);
    }

    if (typeof entry.course_code !== "string" || entry.course_code.trim().length === 0) {
      throw new BadRequestError(
        `sections[${index}].course_code must be a non-empty string.`
      );
    }
    const courseCode = entry.course_code.trim();

    let id = `${courseCode}-${index + 1}`;
    if (entry.id !== undefined && entry.id !== null) {
      if (typeof entry.id !== "string") {
        throw new BadRequestError(`sections[${index}].id must be a string.`);
      }
      const trimmedId = entry.id.trim();
      if (trimmedId.length > 0) id = trimmedId;
    }

    let sectionNo = "1";
    if (entry.section_no !== undefined && entry.section_no !== null) {
      if (typeof entry.section_no !== "string") {
        throw new BadRequestError(`sections[${index}].section_no must be a string.`);
      }
      const trimmedNo = entry.section_no.trim();
      if (trimmedNo.length > 0) sectionNo = trimmedNo;
    }

    let days: string[] = [];
    if (entry.days !== undefined && entry.days !== null) {
      if (!Array.isArray(entry.days)) {
        throw new BadRequestError(`sections[${index}].days must be an array of strings.`);
      }
      days = entry.days.map((day, dayIndex) => {
        if (typeof day !== "string") {
          throw new BadRequestError(
            `sections[${index}].days[${dayIndex}] must be a string.`
          );
        }
        return day.trim();
      }).filter((day) => day.length > 0);
    }

    const startMin = parseTimeValue(entry.start_min, "start_min", index);
    const endMin = parseTimeValue(entry.end_min, "end_min", index);
    if ((startMin === null) !== (endMin === null)) {
      throw new BadRequestError(
        `sections[${index}] must provide both start_min and end_min together, or set both to null.`
      );
    }

    let room = "TBA";
    if (entry.room !== undefined && entry.room !== null) {
      if (typeof entry.room !== "string") {
        throw new BadRequestError(`sections[${index}].room must be a string.`);
      }
      const trimmedRoom = entry.room.trim();
      if (trimmedRoom.length > 0) room = trimmedRoom;
    }

    let seats: number | null = null;
    if (entry.seats !== undefined && entry.seats !== null) {
      if (
        typeof entry.seats !== "number" ||
        !Number.isFinite(entry.seats) ||
        !Number.isInteger(entry.seats) ||
        entry.seats < 0
      ) {
        throw new BadRequestError(
          `sections[${index}].seats must be a non-negative integer or null.`
        );
      }
      seats = entry.seats;
    }

    let offered = true;
    if (entry.offered !== undefined && entry.offered !== null) {
      if (typeof entry.offered !== "boolean") {
        throw new BadRequestError(`sections[${index}].offered must be a boolean.`);
      }
      offered = entry.offered;
    }

    const section: Section = {
      id,
      course_code: courseCode,
      section_no: sectionNo,
      days,
      start_min: startMin,
      end_min: endMin,
      room,
      seats,
      offered,
    };

    if (entry.course_name_raw !== undefined && entry.course_name_raw !== null) {
      if (typeof entry.course_name_raw !== "string") {
        throw new BadRequestError(
          `sections[${index}].course_name_raw must be a string.`
        );
      }
      const trimmedName = entry.course_name_raw.trim();
      if (trimmedName.length > 0) section.course_name_raw = trimmedName;
    }

    return section;
  });
}

function parseCourseRecord(value: unknown, index: number): StudentCourseRecord {
  if (!isPlainObject(value)) {
    throw new BadRequestError(`plan.courses[${index}] must be a plain object.`);
  }

  if (typeof value.code !== "string" || value.code.trim().length === 0) {
    throw new BadRequestError(`plan.courses[${index}].code must be a non-empty string.`);
  }
  const code = value.code.trim();

  if (typeof value.grade !== "string") {
    throw new BadRequestError(
      `plan.courses[${index}].grade must be a valid grade (${Array.from(VALID_GRADES).join(", ")}).`
    );
  }
  const normalizedGrade = value.grade.trim().toUpperCase();
  if (!VALID_GRADES.has(normalizedGrade)) {
    throw new BadRequestError(
      `plan.courses[${index}].grade "${value.grade}" is invalid. Valid grades: ${Array.from(VALID_GRADES).join(", ")}.`
    );
  }
  const grade = normalizedGrade as Grade;

  const countsInGpa =
    typeof value.counts_in_gpa === "boolean"
      ? value.counts_in_gpa
      : grade !== "IN_PROGRESS" && grade !== "W" && grade !== "I" && grade !== "P";

  const record: StudentCourseRecord = {
    code,
    grade,
    counts_in_gpa: countsInGpa,
  };

  if (typeof value.name_raw === "string") record.name_raw = value.name_raw;
  if (typeof value.term === "string") record.term = value.term;
  if (typeof value.is_repeat === "boolean") record.is_repeat = value.is_repeat;
  if (typeof value.unclear === "boolean") record.unclear = value.unclear;

  return record;
}

function parsePlan(value: unknown): PlanState {
  let raw: Record<string, unknown> = {};
  if (value !== undefined) {
    if (!isPlainObject(value)) {
      throw new BadRequestError("plan must be a plain object.");
    }
    raw = value;
  }

  let gpa = 2.87;
  if (raw.gpa !== undefined) {
    if (
      typeof raw.gpa !== "number" ||
      !Number.isFinite(raw.gpa) ||
      raw.gpa < 0 ||
      raw.gpa > 4
    ) {
      throw new BadRequestError(
        "plan.gpa must be a finite number between 0 and 4."
      );
    }
    gpa = raw.gpa;
  }

  let completedCredits = 50;
  if (raw.completed_credits !== undefined) {
    if (
      typeof raw.completed_credits !== "number" ||
      !Number.isFinite(raw.completed_credits) ||
      raw.completed_credits < 0
    ) {
      throw new BadRequestError(
        "plan.completed_credits must be a finite number greater than or equal to 0."
      );
    }
    completedCredits = raw.completed_credits;
  }

  let requiredCredits: number | undefined;
  if (raw.required_credits !== undefined && raw.required_credits !== null) {
    if (
      typeof raw.required_credits !== "number" ||
      !Number.isFinite(raw.required_credits) ||
      raw.required_credits <= 0
    ) {
      throw new BadRequestError(
        "plan.required_credits must be a finite number greater than 0."
      );
    }
    requiredCredits = raw.required_credits;
  }

  const onProbation = typeof raw.on_probation === "boolean" ? raw.on_probation : false;
  const advisorApproved =
    typeof raw.advisor_approved === "boolean" ? raw.advisor_approved : false;
  const isGraduating =
    typeof raw.is_graduating === "boolean" ? raw.is_graduating : undefined;

  let completedBuckets: Record<string, boolean> | undefined;
  if (raw.completed_buckets !== undefined && raw.completed_buckets !== null) {
    if (!isPlainObject(raw.completed_buckets)) {
      throw new BadRequestError(
        "plan.completed_buckets must be a plain object mapping bucket names to booleans."
      );
    }
    const entries = Object.entries(raw.completed_buckets);
    for (const [bucket, val] of entries) {
      if (typeof val !== "boolean") {
        throw new BadRequestError(
          `plan.completed_buckets["${bucket}"] must be a boolean.`
        );
      }
    }
    completedBuckets = Object.fromEntries(entries) as Record<string, boolean>;
  }

  let studentId = "tester";
  if (raw.student_id !== undefined && raw.student_id !== null) {
    if (typeof raw.student_id !== "string") {
      throw new BadRequestError("plan.student_id must be a string.");
    }
    const trimmedId = raw.student_id.trim();
    if (trimmedId.length > 0) studentId = trimmedId;
  }

  let courses: StudentCourseRecord[] = [];
  if (raw.courses !== undefined) {
    if (!Array.isArray(raw.courses)) {
      throw new BadRequestError("plan.courses must be an array of course records.");
    }
    courses = raw.courses.map((entry, index) => parseCourseRecord(entry, index));
  }

  const plan: PlanState = {
    student_id: studentId,
    confirmed: true,
    gpa,
    completed_credits: completedCredits,
    on_probation: onProbation,
    advisor_approved: advisorApproved,
    courses,
    unresolved_questions: [],
  };

  if (requiredCredits !== undefined) plan.required_credits = requiredCredits;
  if (isGraduating !== undefined) plan.is_graduating = isGraduating;
  if (completedBuckets !== undefined) plan.completed_buckets = completedBuckets;

  return plan;
}

export async function POST(request: Request) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    if (!isPlainObject(body)) {
      throw new BadRequestError("Request body must be a plain JSON object.");
    }

    const sectionIds = parseSectionIds(body.section_ids);
    const explicitSections = parseSections(body.sections);
    const plan = parsePlan(body.plan);

    const enforceMinCredits =
      typeof body.enforce_min_credits === "boolean" ? body.enforce_min_credits : true;

    let term: string | undefined;
    if (body.term !== undefined && body.term !== null) {
      if (typeof body.term !== "string") {
        throw new BadRequestError("term must be a string.");
      }
      const trimmedTerm = body.term.trim();
      if (trimmedTerm.length > 0) term = trimmedTerm;
    }

    const dataset = getDataset();
    let selectedSections: Section[] = [];

    if (sectionIds !== undefined) {
      const map = new Map(dataset.sections.map((s) => [s.id, s]));
      const missing = sectionIds.filter((id) => !map.has(id));
      if (missing.length > 0) {
        return NextResponse.json(
          {
            error: `Unknown section_ids included: ${missing.join(", ")}. / معرفات شعب غير موجودة في جدول الشعب الحالي.`,
            missing_section_ids: missing,
          },
          { status: 400 }
        );
      }
      if (!explicitSections || explicitSections.length === 0) {
        selectedSections = sectionIds.map((id) => map.get(id) as Section);
      }
    }

    if (explicitSections && explicitSections.length > 0) {
      selectedSections = explicitSections;
    }

    const result = validateSchedule(
      selectedSections,
      plan,
      dataset.catalog,
      dataset.guide,
      { enforceMinCredits, term }
    );

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof BadRequestError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: "Failed to validate schedule due to an internal server error." },
      { status: 500 }
    );
  }
}
