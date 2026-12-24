"use client";

import { AlertTriangle, CheckCircle2, Sparkles } from "lucide-react";
import type { ParsedRequest } from "@/lib/advisor/intent";
import styles from "@/app/advisor/advisor.module.css";

function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function UnderstoodCard({ understood }: { understood: ParsedRequest | null }) {
  if (!understood) return null;
  const c = understood.conditions;
  const p = understood.preferences;
  const hasAnyPreference = p.free_days.length > 0 || p.avoid_early || p.prefer_compact;

  return (
    <section className={styles.card} id="understood-card">
      {understood.blocked_injection ? (
        <div className={styles.dangerBanner}>
          <AlertTriangle size={18} />
          <div>
            <strong>{understood.blocked_injection.message_ar}</strong>
            {understood.blocked_injection.quotes.map((quote) => (
              <div className={styles.quote} key={`${quote.article_no}-${quote.quote}`}>
                Article {quote.article_no}{quote.page ? ` · Page ${quote.page}` : ""}: “{quote.quote}”
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className={styles.sectionHeading}>What the system understood · شو فهمت من طلبك</div>
      <div className={styles.understoodGrid}>
        <div>
          <h3><CheckCircle2 size={16} /> Mandatory conditions · شروط إلزامية</h3>
          <ul>
            <li>Target credits · الساعات المطلوبة: {c.target_credits ?? "Not specified (default 15)"}</li>
            <li>Blocked start times · أوقات ممنوعة: {c.blocked_hours.join(", ") || "None"}</li>
            <li>Blocked days · أيام ممنوعة: {c.blocked_days.join(", ") || "None"}</li>
            <li>Required courses · مواد مطلوبة: {c.required_courses.join(", ") || "None"}</li>
            <li>Excluded courses · مواد مستبعدة: {c.excluded_courses.join(", ") || "None"}</li>
          </ul>
        </div>
        <div>
          <h3><Sparkles size={16} /> Optional preferences · تفضيلات اختيارية</h3>
          <ul>
            <li>Free days · أيام فاضية: {p.free_days.join(", ") || "None"}</li>
            <li>
              Avoid early classes · تجنّب المحاضرات المبكرة:{" "}
              {p.avoid_early
                ? p.avoid_before_min
                  ? `Yes — before ${formatMinutes(p.avoid_before_min)}`
                  : "Yes"
                : "No"}
            </li>
            <li>Prefer compact schedule · تفضيل جدول متراص: {p.prefer_compact ? "Yes" : "No"}</li>
          </ul>
          <p className={styles.prefNote}>
            {hasAnyPreference
              ? "Preferences are optional: they are satisfied whenever possible, and any unmet preference is explained for each generated schedule."
              : "No optional preferences were detected — only the mandatory conditions above will be enforced."}
          </p>
        </div>
      </div>
    </section>
  );
}
