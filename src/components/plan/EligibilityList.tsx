"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Ban,
  BookOpen,
  CheckCircle2,
  Clock,
  FlaskConical,
  RefreshCw,
} from "lucide-react";
import type { EligibilityReport, WhatIfResult } from "@/lib/plan/eligibility";
import type { Grade, StudentCourseRecord } from "@/lib/types";
import styles from "@/app/plan/plan.module.css";

interface EligibilityListProps {
  report: EligibilityReport;
  planCourses: StudentCourseRecord[];
  onRefresh: () => void;
}

type FilterTab = "all" | "ready" | "conditional" | "blocked";

export function EligibilityList({
  report,
  planCourses,
  onRefresh,
}: EligibilityListProps) {
  const [tab, setTab] = useState<FilterTab>("all");
  const [showWhatIf, setShowWhatIf] = useState(false);
  const [simCourse, setSimCourse] = useState<string>("");
  const [simGrade, setSimGrade] = useState<Grade>("F");
  const [simResult, setSimResult] = useState<WhatIfResult | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  const inProgressCourses = planCourses.filter((c) => c.grade === "IN_PROGRESS");
  const simOptions = Array.from(
    new Set([
      ...inProgressCourses.map((c) => c.code),
      ...report.allowed.map((a) => a.course.code),
      ...planCourses.map((c) => c.code),
    ])
  ).sort();

  const readyItems = report.allowed.filter((a) => a.status === "READY");
  const conditionalItems = report.allowed.filter((a) => a.status === "CONDITIONAL_ON_IN_PROGRESS");

  async function runWhatIf() {
    const code = simCourse || simOptions[0];
    if (!code) return;
    setSimError(null);
    setSimLoading(true);
    try {
      const res = await fetch("/api/plan/eligibility", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          student_id: report.student_id,
          overrides: { [code]: simGrade },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSimError(data.error || "What-If simulation failed.");
        return;
      }
      setSimResult(data as WhatIfResult);
    } catch {
      setSimError("Network error while running What-If simulation.");
    } finally {
      setSimLoading(false);
    }
  }

  return (
    <section className={styles.card} id="eligibility-section">
      <div className={styles.cardHeader}>
        <div>
          <h2 className={styles.cardTitle}>
            <BookOpen size={20} color="#0f5c5c" />
            3. What Can I Take? · شو بقدر أنزل؟
          </h2>
          <p className={styles.cardSubtitle}>
            Deterministic eligibility from <span className="mono">R1–R9</span> with verbatim quotes
            from the registration guide.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowWhatIf((v) => !v)}
            id="what-if-toggle-btn"
          >
            <FlaskConical size={15} />
            {showWhatIf ? "Hide What if?" : "What if? Simulator"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onRefresh}
            id="refresh-eligibility-btn"
          >
            <RefreshCw size={15} /> Refresh
          </button>
          <Link href="/advisor" className="btn btn-primary" id="go-to-advisor-btn">
            Build Schedule in /advisor <ArrowRight size={15} />
          </Link>
        </div>
      </div>

      {!report.guide_loaded && (
        <div className={`${styles.banner} ${styles.bannerWarn}`}>
          <span>
            Registration guide is not uploaded yet in <span className="mono">/admin</span>, so verbatim
            article quotes cannot be attached until an admin uploads{" "}
            <span className="mono">registration-guide.md</span>.
          </span>
        </div>
      )}

      {showWhatIf && (
        <div className={styles.whatIfBox} id="what-if-panel">
          <strong style={{ fontSize: 14 }}>
            <FlaskConical size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            What if? · شو بصير لو رسبت أو أجلت مادة؟ (بدون تعديل خطتك المحفوظة)
          </strong>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
            <select
              className={`${styles.select} mono`}
              value={simCourse || simOptions[0] || ""}
              onChange={(e) => setSimCourse(e.target.value)}
              id="what-if-course-select"
            >
              {simOptions.map((code) => (
                <option key={code} value={code}>
                  {code}
                  {inProgressCourses.some((c) => c.code === code) ? " (IN_PROGRESS)" : ""}
                </option>
              ))}
            </select>
            <select
              className={`${styles.select} mono`}
              value={simGrade}
              onChange={(e) => setSimGrade(e.target.value as Grade)}
              id="what-if-grade-select"
            >
              <option value="F">F (Fail / رسوب)</option>
              <option value="W">W (Withdraw / سحب وتأجيل)</option>
              <option value="D">D (Low Pass)</option>
              <option value="C">C (Pass)</option>
              <option value="B">B (Good Pass)</option>
              <option value="A">A (Excellent)</option>
            </select>
            <button
              type="button"
              className="btn btn-primary"
              onClick={runWhatIf}
              disabled={simLoading || simOptions.length === 0}
              id="run-what-if-btn"
            >
              {simLoading ? "Simulating…" : "Simulate Scenario"}
            </button>
          </div>

          {simError && (
            <div style={{ color: "var(--danger)", fontSize: 12.5, marginTop: 8 }}>{simError}</div>
          )}

          {simResult && (
            <div style={{ marginTop: 12 }} id="what-if-results">
              <div className="mono" style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                GPA: {simResult.baseline_gpa.toFixed(2)} → <strong>{simResult.simulated_gpa.toFixed(2)}</strong> ·
                Credits: {simResult.baseline_credits} → <strong>{simResult.simulated_credits}</strong>
                {simResult.simulated_on_probation ? " · ⚠ PROBATION (max 12 CH)" : ""}
              </div>

              <div className={styles.diffGrid}>
                <div className={styles.diffPanel}>
                  <strong style={{ color: "var(--danger)" }}>
                    Newly Blocked ({simResult.newly_blocked.length})
                  </strong>
                  {simResult.newly_blocked.length === 0 ? (
                    <p style={{ margin: "6px 0 0", color: "var(--text-muted)" }}>No courses newly blocked.</p>
                  ) : (
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {simResult.newly_blocked.map((d) => (
                        <li key={d.course_code}>
                          <span className="mono"><strong>{d.course_code}</strong></span> ({d.course_name}) —{" "}
                          {d.reason_en}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className={styles.diffPanel}>
                  <strong style={{ color: "var(--ok)" }}>
                    Newly Unlocked ({simResult.newly_unlocked.length})
                  </strong>
                  {simResult.newly_unlocked.length === 0 ? (
                    <p style={{ margin: "6px 0 0", color: "var(--text-muted)" }}>No courses newly unlocked.</p>
                  ) : (
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {simResult.newly_unlocked.map((d) => (
                        <li key={d.course_code}>
                          <span className="mono"><strong>{d.course_code}</strong></span> ({d.course_name}) —{" "}
                          {d.reason_en}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className={styles.diffPanel}>
                  <strong style={{ color: "var(--warn)" }}>
                    Status Changed ({simResult.status_changed.length})
                  </strong>
                  {simResult.status_changed.length === 0 ? (
                    <p style={{ margin: "6px 0 0", color: "var(--text-muted)" }}>No conditional changes.</p>
                  ) : (
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {simResult.status_changed.map((d) => (
                        <li key={d.course_code}>
                          <span className="mono"><strong>{d.course_code}</strong></span>: {d.before_status} →{" "}
                          {d.after_status}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <div className={styles.tabs} style={{ marginTop: 16 }}>
        <button
          type="button"
          className={`${styles.tabBtn} ${tab === "all" ? styles.tabBtnActive : ""}`}
          onClick={() => setTab("all")}
        >
          All ({report.summary.total_catalog})
        </button>
        <button
          type="button"
          className={`${styles.tabBtn} ${tab === "ready" ? styles.tabBtnActive : ""}`}
          onClick={() => setTab("ready")}
        >
          Ready ({report.summary.ready_count})
        </button>
        <button
          type="button"
          className={`${styles.tabBtn} ${tab === "conditional" ? styles.tabBtnActive : ""}`}
          onClick={() => setTab("conditional")}
        >
          Conditional ({report.summary.conditional_count})
        </button>
        <button
          type="button"
          className={`${styles.tabBtn} ${tab === "blocked" ? styles.tabBtnActive : ""}`}
          onClick={() => setTab("blocked")}
        >
          Not Allowed ({report.summary.not_allowed_count})
        </button>
      </div>

      <div className={styles.courseGrid} id="eligibility-grid">
        {(tab === "all" || tab === "ready") &&
          readyItems.map((item) => (
            <article key={`ready-${item.course.code}`} className={`${styles.courseCard} ${styles.courseCardReady}`}>
              <div className={styles.courseCardTop}>
                <div>
                  <div className={styles.courseCode}>
                    {item.course.code} · {item.course.credits} CH
                  </div>
                  <div className={styles.courseName}>
                    {item.course.name_en}
                    {item.course.name_ar ? ` — ${item.course.name_ar}` : ""}
                  </div>
                </div>
                <span className="badge badge-ok">
                  <CheckCircle2 size={12} /> READY
                </span>
              </div>
              <p className={styles.reasonAr}>{item.reason_ar}</p>
              <p className={styles.reasonEn}>{item.reason_en}</p>
              <div className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                Open sections: {item.sections.length} · Difficulty: {item.course.difficulty}/5
                {item.matched_via_name ? " · matched by name" : ""}
              </div>
              {item.source && (
                <div className={styles.quoteBox}>
                  <div className={styles.quoteMeta}>
                    Article {item.source.article_no}
                    {item.source.page ? ` · Page ${item.source.page}` : ""}
                  </div>
                  &ldquo;{item.source.quote}&rdquo;
                </div>
              )}
            </article>
          ))}

        {(tab === "all" || tab === "conditional") &&
          conditionalItems.map((item) => (
            <article key={`cond-${item.course.code}`} className={`${styles.courseCard} ${styles.courseCardCond}`}>
              <div className={styles.courseCardTop}>
                <div>
                  <div className={styles.courseCode}>
                    {item.course.code} · {item.course.credits} CH
                  </div>
                  <div className={styles.courseName}>
                    {item.course.name_en}
                    {item.course.name_ar ? ` — ${item.course.name_ar}` : ""}
                  </div>
                </div>
                <span className="badge badge-warn">
                  <Clock size={12} /> CONDITIONAL
                </span>
              </div>
              <p className={styles.reasonAr}>{item.reason_ar}</p>
              <p className={styles.reasonEn}>{item.reason_en}</p>
              <div className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                Open sections: {item.sections.length} · Difficulty: {item.course.difficulty}/5
              </div>
              {item.source && (
                <div className={styles.quoteBox}>
                  <div className={styles.quoteMeta}>
                    Article {item.source.article_no}
                    {item.source.page ? ` · Page ${item.source.page}` : ""}
                  </div>
                  &ldquo;{item.source.quote}&rdquo;
                </div>
              )}
            </article>
          ))}

        {(tab === "all" || tab === "blocked") &&
          report.not_allowed.map((item) => (
            <article key={`blk-${item.course.code}`} className={`${styles.courseCard} ${styles.courseCardBlocked}`}>
              <div className={styles.courseCardTop}>
                <div>
                  <div className={styles.courseCode}>
                    {item.course.code} · {item.course.credits} CH
                  </div>
                  <div className={styles.courseName}>
                    {item.course.name_en}
                    {item.course.name_ar ? ` — ${item.course.name_ar}` : ""}
                  </div>
                </div>
                <span className="badge badge-danger">
                  <Ban size={12} /> {item.rule_code ?? "BLOCKED"}
                </span>
              </div>
              <p className={styles.reasonAr}>{item.reason_ar}</p>
              <p className={styles.reasonEn}>{item.reason_en}</p>
              {item.source && (
                <div className={styles.quoteBox}>
                  <div className={styles.quoteMeta}>
                    Article {item.source.article_no}
                    {item.source.page ? ` · Page ${item.source.page}` : ""}
                  </div>
                  &ldquo;{item.source.quote}&rdquo;
                </div>
              )}
            </article>
          ))}
      </div>
    </section>
  );
}
