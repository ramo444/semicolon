"use client";

import { AlertTriangle, CheckCircle2 } from "lucide-react";
import type { ParsedRequest } from "@/lib/advisor/intent";
import styles from "@/app/advisor/advisor.module.css";

export function UnderstoodCard({ understood }: { understood: ParsedRequest | null }) {
  if (!understood) return null;
  const c = understood.conditions;
  const p = understood.preferences;
  return (
    <section className={styles.card}>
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
      <div className={styles.sectionHeading}>شو فهمت من طلبك</div>
      <div className={styles.understoodGrid}>
        <div>
          <h3><CheckCircle2 size={16} /> Conditions / شروط</h3>
          <ul>
            <li>Target: {c.target_credits ?? "Not specified"} credits</li>
            <li>Blocked hours: {c.blocked_hours.join(", ") || "None"}</li>
            <li>Blocked days: {c.blocked_days.join(", ") || "None"}</li>
            <li>Required courses: {c.required_courses.join(", ") || "None"}</li>
            <li>Excluded courses: {c.excluded_courses.join(", ") || "None"}</li>
          </ul>
        </div>
        <div>
          <h3><CheckCircle2 size={16} /> Preferences / تفضيلات</h3>
          <ul>
            <li>Free days: {p.free_days.join(", ") || "None"}</li>
            <li>Avoid early: {p.avoid_early ? "Yes" : "No"}</li>
            <li>Prefer compact: {p.prefer_compact ? "Yes" : "No"}</li>
          </ul>
        </div>
      </div>
    </section>
  );
}
