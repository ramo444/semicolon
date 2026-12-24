"use client";

import { useCallback, useEffect, useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { PlanUploader } from "@/components/plan/PlanUploader";
import { ConfirmationTable } from "@/components/plan/ConfirmationTable";
import { EligibilityList } from "@/components/plan/EligibilityList";
import type { EligibilityReport } from "@/lib/plan/eligibility";
import type { PrintedComparison } from "@/lib/plan/gpa";
import type { OutboundLLMPayloadRecord, RedactionItem } from "@/lib/plan/pii-redact";
import type { PlanState, SessionUser } from "@/lib/types";
import styles from "./plan.module.css";

interface CurrentPlanPayload {
  student_id: string;
  plan: PlanState | null;
  meta: {
    filename: string;
    uploaded_at: string;
    printed_comparison?: PrintedComparison;
    redactions?: RedactionItem[];
    pii_check_passed?: boolean;
    last_llm_payload?: OutboundLLMPayloadRecord;
    injection_warnings?: string[];
    notes_ar?: string[];
    notes_en?: string[];
    in_progress_credits?: number;
    attempted_gpa_credits?: number;
  } | null;
  last_llm_payload?: OutboundLLMPayloadRecord | null;
}

export default function PlanPage() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [plan, setPlan] = useState<PlanState | null>(null);
  const [printedComparison, setPrintedComparison] = useState<PrintedComparison | null>(null);
  const [redactions, setRedactions] = useState<RedactionItem[]>([]);
  const [piiCheckPassed, setPiiCheckPassed] = useState<boolean>(true);
  const [lastPayload, setLastPayload] = useState<OutboundLLMPayloadRecord | null>(null);
  const [injectionWarnings, setInjectionWarnings] = useState<string[]>([]);
  const [notesAr, setNotesAr] = useState<string[]>([]);
  const [notesEn, setNotesEn] = useState<string[]>([]);
  const [inProgressCredits, setInProgressCredits] = useState<number>(0);

  const [eligibility, setEligibility] = useState<EligibilityReport | null>(null);
  const [eligibilityError, setEligibilityError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const targetStudentId = user?.role === "student" ? user.id : "s1001";

  const fetchEligibility = useCallback(async (studentId: string) => {
    setEligibilityError(null);
    try {
      const res = await fetch(`/api/plan/eligibility?student_id=${encodeURIComponent(studentId)}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        setEligibility(null);
        if (res.status !== 404 && res.status !== 409) {
          setEligibilityError(data.error || "Failed to load eligibility.");
        }
        return;
      }
      setEligibility(data as EligibilityReport);
    } catch {
      setEligibilityError("Network error while loading eligibility.");
    }
  }, []);

  const loadSessionAndPlan = useCallback(async () => {
    try {
      const authRes = await fetch("/api/auth", { cache: "no-store" });
      const authData = (await authRes.json()) as { user: SessionUser | null };
      setUser(authData.user);
      setAuthLoaded(true);

      if (!authData.user) {
        setPlan(null);
        setEligibility(null);
        return;
      }

      const studentId = authData.user.role === "student" ? authData.user.id : "s1001";
      const planRes = await fetch(`/api/plan/current?student_id=${encodeURIComponent(studentId)}`, {
        cache: "no-store",
      });
      if (!planRes.ok) {
        setPlan(null);
        setEligibility(null);
        return;
      }
      const data = (await planRes.json()) as CurrentPlanPayload;
      setPlan(data.plan);
      setPrintedComparison(data.meta?.printed_comparison ?? null);
      setRedactions(data.meta?.redactions ?? []);
      setPiiCheckPassed(data.meta?.pii_check_passed ?? true);
      setLastPayload(data.meta?.last_llm_payload ?? data.last_llm_payload ?? null);
      setInjectionWarnings(data.meta?.injection_warnings ?? []);
      setNotesAr(data.meta?.notes_ar ?? []);
      setNotesEn(data.meta?.notes_en ?? []);
      setInProgressCredits(data.meta?.in_progress_credits ?? 0);

      if (data.plan?.confirmed && data.plan.unresolved_questions.length === 0) {
        await fetchEligibility(studentId);
      } else {
        setEligibility(null);
      }
    } catch {
      setAuthLoaded(true);
    }
  }, [fetchEligibility]);

  useEffect(() => {
    loadSessionAndPlan();
    const handler = () => {
      setStatusMessage(null);
      loadSessionAndPlan();
    };
    window.addEventListener("sra-session-changed", handler);
    return () => window.removeEventListener("sra-session-changed", handler);
  }, [loadSessionAndPlan]);

  function handleUploaded(raw: unknown) {
    const data = raw as {
      plan: PlanState;
      printed_comparison: PrintedComparison;
      redactions: RedactionItem[];
      pii_check_passed: boolean;
      last_llm_payload: OutboundLLMPayloadRecord;
      injection_warnings: string[];
      notes_ar: string[];
      notes_en: string[];
      calculation?: { in_progress_credits: number };
    };
    setPlan(data.plan);
    setPrintedComparison(data.printed_comparison);
    setRedactions(data.redactions ?? []);
    setPiiCheckPassed(data.pii_check_passed);
    setLastPayload(data.last_llm_payload);
    setInjectionWarnings(data.injection_warnings ?? []);
    setNotesAr(data.notes_ar ?? []);
    setNotesEn(data.notes_en ?? []);
    setInProgressCredits(data.calculation?.in_progress_credits ?? 0);
    setEligibility(null);
    setEligibilityError(null);
    setStatusMessage(
      `Parsed ${data.plan.courses.length} course(s). Plan is NOT confirmed yet — review questions below before checking eligibility.`
    );
  }

  async function handleConfirmed(raw: unknown) {
    const data = raw as {
      plan: PlanState;
      message_ar: string;
      message_en: string;
      calculated?: { in_progress_credits: number };
    };
    setPlan(data.plan);
    setInProgressCredits(data.calculated?.in_progress_credits ?? 0);
    setStatusMessage(`${data.message_en} · ${data.message_ar}`);
    await fetchEligibility(data.plan.student_id);
  }

  const step1Done = Boolean(plan);
  const step2Done = Boolean(plan?.confirmed && plan.unresolved_questions.length === 0);
  const step3Done = Boolean(eligibility);

  return (
    <div className={`container ${styles.page}`}>
      <header className={styles.headerRow}>
        <div>
          <h1 className={styles.title}>Study Plan &amp; Eligibility</h1>
          <p className={styles.subtitle}>
            رفع الخطة الدراسية، حذف البيانات الشخصية، التحقق وتأكيد المواد، ثم معرفة{" "}
            <strong>&ldquo;شو بقدر أنزل؟&rdquo;</strong> باقتباس حرفي من الدليل.
          </p>
        </div>

        <div className={styles.statsStrip}>
          <div className={styles.statBox}>
            <div className={styles.statValue}>{plan ? plan.gpa.toFixed(2) : "—"}</div>
            <div className={styles.statLabel}>GPA (Calc.)</div>
          </div>
          <div className={styles.statBox}>
            <div className={styles.statValue}>
              {plan ? plan.completed_credits : "—"}
              {plan?.required_credits ? `/${plan.required_credits}` : ""}
            </div>
            <div className={styles.statLabel}>Completed CH</div>
          </div>
          <div className={styles.statBox}>
            <div className={styles.statValue}>{plan ? inProgressCredits : "—"}</div>
            <div className={styles.statLabel}>In Progress</div>
          </div>
          <div className={styles.statBox}>
            <div className={styles.statValue}>{eligibility ? eligibility.allowed.length : "—"}</div>
            <div className={styles.statLabel}>Allowed</div>
          </div>
        </div>
      </header>

      <div className={styles.stepper}>
        <div className={`${styles.stepItem} ${step1Done ? styles.stepDone : styles.stepActive}`}>
          <span className={styles.stepNum}>1</span>
          <div>
            <div>Upload &amp; Redact PII</div>
            <div style={{ fontSize: 11.5, opacity: 0.85 }}>رفع الخطة وحذف الاسم/الرقم</div>
          </div>
        </div>
        <div
          className={`${styles.stepItem} ${
            step2Done ? styles.stepDone : step1Done ? styles.stepActive : ""
          }`}
        >
          <span className={styles.stepNum}>2</span>
          <div>
            <div>Verify &amp; Confirm</div>
            <div style={{ fontSize: 11.5, opacity: 0.85 }}>إجابة الأسئلة وتأكيد المواد</div>
          </div>
        </div>
        <div
          className={`${styles.stepItem} ${
            step3Done ? styles.stepDone : step2Done ? styles.stepActive : ""
          }`}
        >
          <span className={styles.stepNum}>3</span>
          <div>
            <div>What Can I Take?</div>
            <div style={{ fontSize: 11.5, opacity: 0.85 }}>شو بقدر أنزل؟ + What if?</div>
          </div>
        </div>
      </div>

      {authLoaded && !user && (
        <div className={`${styles.banner} ${styles.bannerWarn}`} id="plan-auth-required">
          <div>
            <strong>
              <Lock size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
              Sign in Required · يرجى تسجيل الدخول أولاً
            </strong>
            <div style={{ fontSize: 13, marginTop: 4 }}>
              Use the <strong>Session</strong> selector in the top bar to sign in as{" "}
              <span className="mono">Student S1001</span> or <span className="mono">Student S1002</span>.
              Each student can only view and confirm their own study plan (<span className="mono">403 Forbidden</span> enforced server-side).
            </div>
          </div>
        </div>
      )}

      {statusMessage && (
        <div className={`${styles.banner} ${styles.bannerOk}`}>
          <span>
            <ShieldCheck size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            {statusMessage}
          </span>
        </div>
      )}

      {eligibilityError && (
        <div className={`${styles.banner} ${styles.bannerError}`}>
          <span>{eligibilityError}</span>
        </div>
      )}

      {user && (
        <>
          <PlanUploader
            studentId={targetStudentId}
            onUploaded={handleUploaded}
            redactions={redactions}
            piiCheckPassed={piiCheckPassed}
            lastPayload={lastPayload}
            injectionWarnings={injectionWarnings}
          />

          {plan && (
            <ConfirmationTable
              plan={plan}
              printedComparison={printedComparison}
              notesAr={notesAr}
              notesEn={notesEn}
              onConfirmed={handleConfirmed}
            />
          )}

          {plan && !plan.confirmed && (
            <div className={`${styles.banner} ${styles.bannerInfo}`} id="eligibility-locked-banner">
              <span>
                <Lock size={14} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                <strong>Eligibility locked (<span className="mono">409 Conflict</span>):</strong>{" "}
                Answer all questions and press <strong>Confirm Plan</strong> above to unlock “What can I take?”.
              </span>
            </div>
          )}

          {eligibility && plan?.confirmed && (
            <EligibilityList
              report={eligibility}
              planCourses={plan.courses}
              onRefresh={() => fetchEligibility(plan.student_id)}
            />
          )}
        </>
      )}
    </div>
  );
}
