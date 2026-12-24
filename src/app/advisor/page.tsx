"use client";

import { useEffect, useState } from "react";
import { RequestBox } from "@/components/advisor/RequestBox";
import { UnderstoodCard } from "@/components/advisor/UnderstoodCard";
import { TimetableGrid } from "@/components/advisor/TimetableGrid";
import { GuideQA } from "@/components/advisor/GuideQA";
import type { ParsedRequest } from "@/lib/advisor/intent";
import type { GeneratedSchedule, ScheduleResponse } from "@/lib/advisor/solver";
import styles from "./advisor.module.css";

export default function AdvisorPage() {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [understood, setUnderstood] = useState<ParsedRequest | null>(null);
  const [schedules, setSchedules] = useState<GeneratedSchedule[]>([]);
  const [scheduleSetId, setScheduleSetId] = useState("");
  const [error, setError] = useState("");
  const [studentId, setStudentId] = useState("s1001");

  useEffect(() => {
    fetch("/api/auth", { cache: "no-store" })
      .then((res) => res.json())
      .then((data: { user?: { id: string; role: string } | null }) => {
        if (data.user?.role === "student") setStudentId(data.user.id);
      });
  }, []);

  async function submit() {
    setLoading(true);
    setError("");
    setSchedules([]);
    setScheduleSetId("");
    setUnderstood(null);
    try {
      const res = await fetch("/api/advisor/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ student_id: studentId, prompt_text: prompt }),
      });
      const data = await res.json() as ScheduleResponse & { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Unable to build schedule");
        return;
      }
      setUnderstood(data.understood);
      setSchedules(data.schedules ?? []);
      setScheduleSetId(data.schedule_set_id ?? "");
      if (data.refusal) {
        setError(`${data.refusal.message_en}\n${data.refusal.message_ar}`);
      } else if ((data.schedules ?? []).length === 0) {
        setError("No valid schedule could be generated for these conditions.");
      }
    } catch {
      setError("Unable to reach the advisor service.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="container">
      <div className={styles.page}>
        <header className={styles.header}>
          <div>
            <div className={styles.eyebrow}>Student Portal · Smart Schedule Builder</div>
            <h1 className={styles.title}>Student Portal — Generate My Schedule</h1>
            <p className={styles.subtitle}>
              Describe your desired schedule naturally in Arabic or English. The system shows what it
              understood — mandatory conditions vs optional preferences — then generates up to 3 valid
              schedules from the real timetable and registration rules.
            </p>
          </div>
        </header>
        <RequestBox value={prompt} onChange={setPrompt} onSubmit={submit} loading={loading} />
        {error ? (
          <div className={styles.errorBanner} id="schedule-error-banner">
            <div>{error}</div>
            {error.includes("/plan") ? (
              <a href="/plan" style={{ display: "inline-block", marginTop: 8, fontWeight: 700 }}>
                Open /plan · فتح صفحة الخطة الدراسية
              </a>
            ) : null}
          </div>
        ) : null}
        <UnderstoodCard understood={understood} />
        <TimetableGrid schedules={schedules} scheduleSetId={scheduleSetId} />
        <GuideQA />
      </div>
    </div>
  );
}
