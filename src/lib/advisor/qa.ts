import type { GuideArticle, GuideQuote } from "../types.ts";
import { searchGuide, normalizeArabic } from "../guide.ts";

export interface QAResult {
  answered: boolean;
  answer_ar: string;
  answer_en: string;
  quotes: GuideQuote[];
}

export function answerGuideQuestion(question: string, guide: GuideArticle[]): QAResult {
  const bridge: Record<string, string> = {
    probation: "الإنذار الأكاديمي",
    overload: "الساعات الإضافية",
    prerequisite: "المتطلب السابق",
    conflict: "التعارض",
    seats: "المقاعد",
  };
  let query = question;
  for (const [english, arabic] of Object.entries(bridge)) {
    if (new RegExp(english, "i").test(question)) query += ` ${arabic}`;
  }
  query = normalizeArabic(query);

  const hits = searchGuide(guide, query, 3);
  if (!hits.length) {
    return {
      answered: false,
      answer_ar: "هذا السؤال غير مغطى في دليل التسجيل، ولا أستطيع التخمين.",
      answer_en: "This question is not covered in the registration guide, so I cannot guess.",
      quotes: [],
    };
  }

  const quotes = hits.map((hit) => ({
    article_no: hit.article.article_no,
    page: hit.article.page,
    quote: hit.snippet,
  }));
  return {
    answered: true,
    answer_ar: "هذه إجابة مجذرة حصراً في دليل التسجيل:",
    answer_en: "This answer is grounded only in the registration guide:",
    quotes,
  };
}
