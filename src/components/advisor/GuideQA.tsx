"use client";

import { useState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import styles from "@/app/advisor/advisor.module.css";

interface QAResult {
  answered: boolean;
  answer_ar: string;
  answer_en: string;
  quotes: { article_no: number; page?: number; quote: string }[];
}

export function GuideQA() {
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<QAResult | null>(null);
  const [loading, setLoading] = useState(false);
  async function submit() {
    setLoading(true);
    try {
      const res = await fetch("/api/advisor/qa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });
      setResult(await res.json() as QAResult);
    } finally {
      setLoading(false);
    }
  }
  return (
    <section className={styles.card}>
      <div className={styles.sectionHeading}><MessageCircleQuestion size={18} /> Ask the Registration Guide</div>
      <div className={styles.qaRow}>
        <input dir="auto" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="اسأل عن دليل التسجيل / Ask in English" />
        <button className={styles.secondaryButton} type="button" disabled={loading || !question.trim()} onClick={submit}>Ask</button>
      </div>
      {result ? (
        <div className={result.answered ? styles.answer : styles.refusal}>
          <strong>{result.answer_en}</strong>
          <div>{result.answer_ar}</div>
          {result.quotes.map((quote) => (
            <div className={styles.quote} key={`${quote.article_no}-${quote.quote}`}>
              Article {quote.article_no}{quote.page ? ` · Page ${quote.page}` : ""}: “{quote.quote}”
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
