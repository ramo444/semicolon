export type Grade =
  | "A"
  | "A-"
  | "B+"
  | "B"
  | "B-"
  | "C+"
  | "C"
  | "C-"
  | "D+"
  | "D"
  | "F"
  | "W"
  | "I"
  | "P"
  | "IN_PROGRESS";

export type UserRole = "admin" | "student";

export interface SessionUser {
  id: string;
  role: UserRole;
  display_name: string;
}

export interface Course {
  code: string;
  name_en: string;
  name_ar?: string;
  credits: number;
  difficulty: number; // 1..5 (4 or 5 considered hard per R9)
  prereqs: string[];
  coreqs: string[];
  bucket?: string; // core | elective | university | lab | training | other
}

export interface Section {
  id: string;
  course_code: string;
  course_name_raw?: string;
  section_no: string;
  days: string[]; // ["Sun","Tue","Thu"] or [] when section has no scheduled time
  start_min: number | null; // minutes from midnight (8:00 = 480); null => no time, never clashes
  end_min: number | null;
  room: string;
  seats: number | null; // 0 => full (rejected by R5), null => unknown/unlisted (allowed)
  offered: boolean;
}

export interface GuideArticle {
  article_no: number;
  page?: number;
  title: string;
  text: string; // exact verbatim text from uploaded guide
}

export interface GuideQuote {
  article_no: number;
  page?: number;
  quote: string; // verbatim word-for-word excerpt from the guide
}

export type RuleCode =
  | "R1"
  | "R2"
  | "R3"
  | "R4"
  | "R5"
  | "R6"
  | "R7"
  | "R8"
  | "R9";

export interface RuleViolation {
  code: RuleCode;
  course_code?: string;
  section_id?: string;
  message_ar: string;
  message_en: string;
  source: GuideQuote | null;
}

export interface RuleResult {
  ok: boolean;
  violations: RuleViolation[];
  total_credits: number;
  hard_courses_count: number;
  conditional_notes: {
    course_code: string;
    prereq_code: string;
    message_ar: string;
    message_en: string;
    source: GuideQuote | null;
  }[];
}

export interface StudentCourseRecord {
  code: string;
  name_raw?: string;
  grade: Grade;
  term?: string;
  counts_in_gpa: boolean;
  is_repeat?: boolean;
  unclear?: boolean;
}

export interface UnresolvedQuestion {
  id: string;
  field: string;
  question_ar: string;
  question_en: string;
  options?: string[];
}

export interface PlanState {
  student_id: string;
  confirmed: boolean;
  gpa: number;
  completed_credits: number;
  required_credits?: number;
  on_probation: boolean;
  advisor_approved: boolean;
  is_graduating?: boolean; // Article 3: expected graduate may take < 12 remaining credits
  completed_buckets?: Record<string, boolean>;
  courses: StudentCourseRecord[];
  unresolved_questions: UnresolvedQuestion[];
}

export interface CourseEligibility {
  course: Course;
  matched_sections: Section[];
  status: "READY" | "CONDITIONAL_ON_IN_PROGRESS" | "NOT_ALLOWED";
  rule_code?: RuleCode;
  reason_ar: string;
  reason_en: string;
  source: GuideQuote | null;
  matched_via_name?: boolean;
}

export interface DatasetMeta {
  catalog_filename?: string;
  catalog_updated_at?: string;
  timetable_filename?: string;
  timetable_updated_at?: string;
  guide_filename?: string;
  guide_updated_at?: string;
  detected_layout?: "default" | "report-sample" | "custom";
}

export interface DatasetState {
  catalog: Course[];
  sections: Section[];
  guide: GuideArticle[];
  guide_raw: string;
  meta: DatasetMeta;
}

export interface StoredScheduleSet {
  id: string;
  student_id: string;
  created_at: string;
  prompt_text: string;
  payload: unknown;
}
