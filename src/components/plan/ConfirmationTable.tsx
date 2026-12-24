"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Plus,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { GRADE_LABELS_AR, VALID_GRADES } from "@/lib/plan/normalize";
import type { PrintedComparison } from "@/lib/plan/gpa";
import type {
  Grade,
  PlanState,
  StudentCourseRecord,
  UnresolvedQuestion,
} from "@/lib/types";
import styles from "@/app/plan/plan.module.css";

// Article 12/15: W, I, P and IN_PROGRESS never enter the GPA.
function countsInGpa(grade: Grade): boolean {
  return grade !== "W" && grade !== "I" && grade !== "P" && grade !== "IN_PROGRESS";
}

interface EditableCourseRow extends StudentCourseRecord {
  // Stable React key so editing a course code never remounts the input.
  _uid: number;
  // Original parser row index, used to map question IDs (course:<idx>:...) even after deletions.
  _origIdx?: number;
}

interface ConfirmationTableProps {
  plan: PlanState;
  printedComparison?: PrintedComparison | null;
  notesAr?: string[];
  notesEn?: string[];
  onConfirmed: (response: unknown) => void;
}

export function ConfirmationTable({
  plan,
  printedComparison,
  notesAr = [],
  notesEn = [],
  onConfirmed,
}: ConfirmationTableProps) {
  const nextUidRef = useRef(0);
  const makeRow = (row: StudentCourseRecord, origIdx?: number): EditableCourseRow => ({
    ...row,
    _uid: nextUidRef.current++,
    _origIdx: origIdx,
  });

  const [courses, setCourses] = useState<EditableCourseRow[]>(() =>
    plan.courses.map((c, idx) => makeRow(c, idx))
  );
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [advisorApproved, setAdvisorApproved] = useState<boolean>(plan.advisor_approved);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync state when a newly uploaded plan arrives
  useEffect(() => {
    setCourses(plan.courses.map((c, idx) => makeRow(c, idx)));
    setAnswers({});
    setAdvisorApproved(plan.advisor_approved);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.student_id, plan.confirmed, plan.courses, plan.advisor_approved]);

  const questions: UnresolvedQuestion[] = plan.unresolved_questions ?? [];

  const unansweredCount = useMemo(
    () =>
      questions.filter((q) => {
        const val = answers[q.id];
        return typeof val !== "string" || val.trim().length === 0;
      }).length,
    [questions, answers]
  );

  const unclearRowsCount = useMemo(
    () => courses.filter((c) => c.unclear).length,
    [courses]
  );

  function selectAnswer(question: UnresolvedQuestion, option: string) {
    setAnswers((prev) => ({ ...prev, [question.id]: option }));

    // Automatically apply course-code / grade answers to the matching table row for convenience
    const fieldMatch = question.field.match(/^course:(\d+):(code|grade)$/);
    if (!fieldMatch) return;
    const origIdx = Number(fieldMatch[1]);
    const fieldType = fieldMatch[2];

    if (fieldType === "code") {
      if (option === "Remove row") {
        // Actually remove the row targeted by this question (matched by original parser index).
        setCourses((prev) => prev.filter((row) => row._origIdx !== origIdx));
        return;
      }
      const cleanedCode = option
        .replace(/^Keep\s+/i, "")
        .replace(/\s*\(Keep as written\)\s*$/i, "")
        .trim();
      setCourses((prev) =>
        prev.map((row) => (row._origIdx === origIdx ? { ...row, code: cleanedCode } : row))
      );
    } else if (fieldType === "grade") {
      if ((VALID_GRADES as string[]).includes(option)) {
        setCourses((prev) =>
          prev.map((row) =>
            row._origIdx === origIdx
              ? {
                  ...row,
                  grade: option as Grade,
                  unclear: false,
                  counts_in_gpa: countsInGpa(option as Grade),
                }
              : row
          )
        );
      }
    }
  }

  function updateRow(uid: number, patch: Partial<StudentCourseRecord>) {
    setCourses((prev) =>
      prev.map((row) => {
        if (row._uid !== uid) return row;
        const next = { ...row, ...patch };
        if (patch.grade) {
          next.unclear = false;
          next.counts_in_gpa = countsInGpa(patch.grade);
        }
        return next;
      })
    );
  }

  function addEmptyRow() {
    setCourses((prev) => [
      ...prev,
      makeRow({
        code: "",
        name_raw: "",
        grade: "B",
        term: "",
        counts_in_gpa: true,
        unclear: false,
      }),
    ]);
  }

  function removeRow(uid: number) {
    setCourses((prev) => prev.filter((row) => row._uid !== uid));
  }

  async function handleConfirm() {
    setError(null);
    if (unansweredCount > 0) {
      setError(
        `Please answer all ${unansweredCount} remaining question(s) before confirming. / يرجى الإجابة على كل الأسئلة قبل التأكيد.`
      );
      return;
    }
    if (unclearRowsCount > 0) {
      setError(
        "Resolve all unclear grade rows before confirming. / يرجى تحديد علامة صالحة لكل مادة غير واضحة."
      );
      return;
    }
    if (courses.length === 0) {
      setError("Add at least one course before confirming. / يرجى إضافة مادة واحدة على الأقل.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/plan/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          student_id: plan.student_id,
          courses: courses.map((row) => ({
            code: row.code,
            name_raw: row.name_raw,
            grade: row.grade,
            term: row.term,
            counts_in_gpa: row.counts_in_gpa,
            unclear: row.unclear,
          })),
          answers,
          advisor_approved: advisorApproved,
          required_credits: plan.required_credits,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Confirmation failed.");
        return;
      }
      onConfirmed(data);
    } catch {
      setError("Network error while confirming study plan.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className={styles.card} id="confirmation-section">
      <div className={styles.cardHeader}>
        <div>
          <h2 className={styles.cardTitle}>
            {plan.confirmed ? (
              <CheckCircle2 size={20} color="#157347" />
            ) : (
              <ShieldAlert size={20} color="#a15207" />
            )}
            2. Verification &amp; Confirmation · التحقق وتأكيد المواد
          </h2>
          <p className={styles.cardSubtitle}>
            No plan data is used by eligibility or <span className="mono">/advisor</span> until you
            resolve every question and press <strong>Confirm Plan</strong>.
          </p>
        </div>
        <span className={`badge ${plan.confirmed ? "badge-ok" : "badge-warn"}`}>
          {plan.confirmed ? "Confirmed ✓" : `Pending Confirmation (${unansweredCount} Qs)`}
        </span>
      </div>

      {error && (
        <div className={`${styles.banner} ${styles.bannerError}`} role="alert">
          <span>{error}</span>
        </div>
      )}

      {printedComparison && (
        <div
          className={`${styles.banner} ${
            printedComparison.gpa_matches && printedComparison.credits_match
              ? styles.bannerInfo
              : styles.bannerWarn
          }`}
          id="printed-comparison-banner"
        >
          <div>
            <strong>Printed vs Calculated Check · مقارنة المطبوع بالمحسوب</strong>
            <div className="mono" style={{ fontSize: 12.5, marginTop: 4 }}>
              GPA: printed={printedComparison.printed_gpa ?? "—"} | calculated=
              {printedComparison.calculated_gpa.toFixed(2)} (
              {printedComparison.gpa_matches ? "Match" : "MISMATCH"}) · Completed Credits: printed=
              {printedComparison.printed_completed_credits ?? "—"} | calculated=
              {printedComparison.calculated_completed_credits} (
              {printedComparison.credits_match ? "Match" : "MISMATCH"})
            </div>
          </div>
        </div>
      )}

      {(notesAr.length > 0 || notesEn.length > 0) && (
        <div className={`${styles.banner} ${styles.bannerInfo}`} style={{ flexDirection: "column", gap: 4 }}>
          {notesAr.map((n, i) => (
            <div key={`ar-${i}`} style={{ direction: "rtl", textAlign: "right", width: "100%", fontSize: 13 }}>
              • {n}
            </div>
          ))}
          {notesEn.map((n, i) => (
            <div key={`en-${i}`} style={{ fontSize: 12.5, opacity: 0.9 }}>
              • {n}
            </div>
          ))}
        </div>
      )}

      {questions.length > 0 && (
        <div className={styles.questionList} id="unresolved-questions-list">
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--warn)" }}>
            <AlertCircle size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            Confirmation Questions Required · أسئلة يجب الإجابة عليها ({unansweredCount} remaining)
          </div>
          {questions.map((q) => {
            const currentAns = answers[q.id] || "";
            const isAnswered = currentAns.trim().length > 0;
            return (
              <div
                key={q.id}
                className={`${styles.questionCard} ${isAnswered ? styles.questionCardAnswered : ""}`}
                id={`question-${q.id}`}
              >
                <p className={styles.questionTextAr}>{q.question_ar}</p>
                <p className={styles.questionTextEn}>{q.question_en}</p>
                <div className={styles.optionRow}>
                  {q.options?.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className={`${styles.optionBtn} ${
                        currentAns === opt ? styles.optionBtnSelected : ""
                      }`}
                      onClick={() => selectAnswer(q, opt)}
                    >
                      {opt}
                    </button>
                  ))}
                  {!q.options?.length && (
                    <input
                      type="text"
                      className={styles.input}
                      placeholder="Type your answer…"
                      value={currentAns}
                      onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                      style={{ minWidth: 220 }}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className={styles.tableWrap}>
        <table className={styles.table} id="courses-confirmation-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Course Code</th>
              <th>Course Name</th>
              <th>Grade</th>
              <th>Term</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {courses.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: "center", padding: 24, color: "var(--text-muted)" }}>
                  No courses extracted yet. Upload a study plan or click &ldquo;Add Course Row&rdquo; below.
                </td>
              </tr>
            ) : (
              courses.map((row, idx) => (
                <tr
                  key={row._uid}
                  className={
                    row.unclear
                      ? styles.rowUnclear
                      : row.is_repeat
                        ? styles.rowRepeat
                        : undefined
                  }
                >
                  <td className="mono" style={{ color: "var(--text-muted)" }}>
                    {idx + 1}
                  </td>
                  <td>
                    <input
                      type="text"
                      className={`${styles.input} mono`}
                      value={row.code}
                      onChange={(e) => updateRow(row._uid, { code: e.target.value.toUpperCase() })}
                      placeholder="CS101"
                      style={{ width: 112 }}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      className={styles.input}
                      value={row.name_raw ?? ""}
                      onChange={(e) => updateRow(row._uid, { name_raw: e.target.value })}
                      placeholder="Course name"
                      style={{ width: "100%", minWidth: 160 }}
                    />
                  </td>
                  <td>
                    <select
                      className={`${styles.select} mono`}
                      value={row.unclear ? "" : row.grade}
                      onChange={(e) => {
                        const val = e.target.value as Grade;
                        if (val) updateRow(row._uid, { grade: val });
                      }}
                    >
                      <option value="">-- Select Grade --</option>
                      {VALID_GRADES.map((g) => (
                        <option key={g} value={g}>
                          {GRADE_LABELS_AR[g]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      type="text"
                      className={`${styles.input} mono`}
                      value={row.term ?? ""}
                      onChange={(e) => updateRow(row._uid, { term: e.target.value })}
                      placeholder="20251"
                      style={{ width: 100 }}
                    />
                  </td>
                  <td>
                    {row.unclear ? (
                      <span className="badge badge-warn">Unclear · يحتاج تأكيد</span>
                    ) : row.grade === "IN_PROGRESS" ? (
                      <span className="badge badge-accent">تدرس · IN_PROGRESS</span>
                    ) : row.grade === "P" ? (
                      <span className="badge badge-neutral">P · Passed (no GPA)</span>
                    ) : row.is_repeat ? (
                      <span className="badge badge-neutral">Repeat (Art. 12)</span>
                    ) : row.counts_in_gpa ? (
                      <span className="badge badge-ok">Counts in GPA</span>
                    ) : (
                      <span className="badge badge-neutral">Excluded</span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-danger-ghost"
                      onClick={() => removeRow(row._uid)}
                      title="Remove row"
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className={styles.controlsRow}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={addEmptyRow}
            id="add-course-row-btn"
          >
            <Plus size={15} /> Add Course Row
          </button>

          <label className={styles.checkboxLabel}>
            <input
              type="checkbox"
              checked={advisorApproved}
              onChange={(e) => setAdvisorApproved(e.target.checked)}
              id="advisor-approved-checkbox"
            />
            Advisor Overload Approval (19–21 CH if GPA ≥ 3.0)
          </label>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          disabled={submitting || unansweredCount > 0 || unclearRowsCount > 0 || courses.length === 0}
          onClick={handleConfirm}
          id="confirm-plan-btn"
        >
          <CheckCircle2 size={16} />
          {submitting
            ? "Recalculating & Saving…"
            : plan.confirmed
              ? "Re-verify & Update Plan"
              : "Confirm Plan & Unlock Eligibility"}
        </button>
      </div>
    </section>
  );
}
