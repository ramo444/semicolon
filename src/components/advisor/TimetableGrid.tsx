"use client";

import { useState } from "react";
import { CalendarDays, Copy, ExternalLink } from "lucide-react";
import type { GeneratedSchedule } from "@/lib/advisor/solver";
import styles from "@/app/advisor/advisor.module.css";

const days = ["Sun", "Mon", "Tue", "Wed", "Thu"];

function fmt(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

export function TimetableGrid({ schedules, scheduleSetId }: { schedules: GeneratedSchedule[]; scheduleSetId: string }) {
  const [active, setActive] = useState(0);
  if (!schedules.length) return null;
  const currentIndex = Math.min(active, schedules.length - 1);
  const schedule = schedules[currentIndex];
  return (
    <section className={styles.card}>
      <div className={styles.scheduleHeader}>
        <div className={styles.scheduleTabs}>
          {schedules.map((item, index) => (
            <button
              key={item.id}
              className={index === currentIndex ? styles.activeTab : ""}
              onClick={() => setActive(index)}
            >
              Option {index + 1} · {item.total_credits} credits
            </button>
          ))}
        </div>
        {scheduleSetId ? (
          <button
            className={styles.copyButton}
            type="button"
            onClick={() => navigator.clipboard.writeText(`${location.origin}/api/advisor/schedules/${scheduleSetId}`)}
          >
            <Copy size={14} /> Copy saved URL
          </button>
        ) : null}
      </div>
      {schedule.note_ar ? <div className={styles.warningBanner}>{schedule.note_ar}<br />{schedule.note_en}</div> : null}
      {schedule.union_review_required ? (
        <div className={styles.warningBanner}>Union Advisor Review is required for this overload request.</div>
      ) : null}
      {schedule.satisfied_prefs.length ? (
        <div className={styles.satisfiedList}>
          <strong>Satisfied preferences · تفضيلات محققة</strong>
          <ul>
            {schedule.satisfied_prefs.map((pref) => (
              <li key={pref}>{pref}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {schedule.relaxed_prefs.length ? (
        <div className={styles.relaxedList}>
          <strong>Unmet preferences — why · تفضيلات لم تتحقق ولماذا</strong>
          {schedule.relaxed_prefs.map((item) => (
            <div key={item.pref} className={styles.prefItem}>
              <div><strong>{item.pref}:</strong> {item.reason_en}</div>
              <div dir="rtl">{item.reason_ar}</div>
            </div>
          ))}
        </div>
      ) : null}
      <div className={styles.gridWrap}>
        <table className={styles.timetable}>
          <thead><tr><th>Time</th>{days.map((day) => <th key={day}>{day}</th>)}</tr></thead>
          <tbody>
            {[480, 540, 600, 660, 720, 780].map((time) => (
              <tr key={time}>
                <td className={styles.timeCell}>{fmt(time)}</td>
                {days.map((day) => {
                  const section = schedule.sections.find((s) =>
                    s.days.includes(day) && s.start_min !== null && s.start_min >= time && s.start_min < time + 60
                  );
                  return (
                    <td key={day}>
                      {section ? (
                        <div className={styles.courseCell}>
                          <strong>{section.course_code}</strong>
                          <span>Sec {section.section_no}</span>
                          <span>{fmt(section.start_min!)}–{fmt(section.end_min!)}</span>
                          <span>{section.room}</span>
                        </div>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={styles.noTimeCard}>
        <h3><CalendarDays size={16} /> Sections without scheduled time</h3>
        {schedule.no_time_sections.length ? schedule.no_time_sections.map((section) => (
          <div key={section.id}>{section.course_code} · Section {section.section_no} · {section.room}</div>
        )) : <div>None</div>}
      </div>
      <details className={styles.explanations}>
        <summary>Why these courses?</summary>
        {schedule.explanations.map((item) => (
          <div key={item.course_code}>
            <strong>{item.course_code}</strong>: {item.reason_en}
            {item.source ? <div className={styles.quote}>Article {item.source.article_no}: “{item.source.quote}”</div> : null}
          </div>
        ))}
      </details>
      {scheduleSetId ? (
        <a className={styles.savedLink} href={`/api/advisor/schedules/${scheduleSetId}`} target="_blank" rel="noreferrer">
          <ExternalLink size={14} /> Open saved schedule
        </a>
      ) : null}
    </section>
  );
}
