import type { GuideArticle, GuideQuote } from "./types.ts";

const ARABIC_DIACRITICS_REGEX = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const EASTERN_ARABIC_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/**
 * Converts Arabic-Indic (٠-٩) and Persian (۰-۹) digits to ASCII 0-9.
 */
export function normalizeDigits(input: string): string {
  let out = "";
  for (const ch of input) {
    const idx1 = ARABIC_INDIC_DIGITS.indexOf(ch);
    if (idx1 !== -1) {
      out += String(idx1);
      continue;
    }
    const idx2 = EASTERN_ARABIC_DIGITS.indexOf(ch);
    if (idx2 !== -1) {
      out += String(idx2);
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Normalizes Arabic & English text for resilient matching WITHOUT mutating original verbatim text.
 * - أ / إ / آ / ٱ -> ا
 * - ة -> ه
 * - ى -> ي
 * - strips diacritics (tashkeel) and tatweel (ـ)
 * - normalizes digits to ASCII
 */
export function normalizeArabic(input: string): string {
  return normalizeDigits(input)
    .toLowerCase()
    .replace(ARABIC_DIACRITICS_REGEX, "")
    .replace(/\u0640/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseGuideMarkdown(markdown: string): GuideArticle[] {
  const raw = markdown.replace(/\r\n/g, "\n");
  if (!raw.trim()) return [];

  const lines = raw.split("\n");
  const articles: GuideArticle[] = [];
  let currentPage: number | undefined;
  let currentArticle: {
    article_no: number;
    page?: number;
    title: string;
    bodyLines: string[];
  } | null = null;

  const pageMarkerRegex = /(?:^|\s)(?:page|صفحة|صفحه|p\.?)\s*[:#\-]?\s*(\d+)/i;
  const articleHeadingRegex =
    /^(?:#{1,4}\s*|\*\*\s*)?(?:article|المادة|الماده|مادة|ماده)\s*(\d+)\s*(?:[:.\-–—]\s*(.*))?$/i;

  function flush() {
    if (!currentArticle) return;
    const text = currentArticle.bodyLines.join("\n").trim();
    articles.push({
      article_no: currentArticle.article_no,
      page: currentArticle.page,
      title: currentArticle.title.trim() || `Article ${currentArticle.article_no}`,
      text: text || currentArticle.title.trim(),
    });
    currentArticle = null;
  }

  for (const line of lines) {
    const trimmed = line.trim();

    // Detect explicit page divider markers like <!-- page 3 --> or "--- Page 3 ---"
    if (/^(?:<!--|---|\*\*|#+)?\s*(?:page|صفحة|صفحه)/i.test(trimmed)) {
      const pm = normalizeDigits(trimmed).match(pageMarkerRegex);
      if (pm) {
        currentPage = Number(pm[1]);
        continue;
      }
    }

    const normalizedLine = normalizeDigits(trimmed)
      .replace(/^\*{2}(.+)\*{2}$/, "$1")
      .trim();
    const am = normalizedLine.match(articleHeadingRegex);
    if (am) {
      flush();
      const articleNo = Number(am[1]);
      const restTitle = (am[2] || "").replace(/\*+$/, "").trim();
      currentArticle = {
        article_no: articleNo,
        page: currentPage,
        title: restTitle || `Article ${articleNo}`,
        bodyLines: [],
      };
      continue;
    }

    if (currentArticle) {
      if (trimmed.length > 0 || currentArticle.bodyLines.length > 0) {
        currentArticle.bodyLines.push(line);
      }
    }
  }

  flush();

  // Fallback: if markdown had no explicit "Article N" headings, split by ## headings
  if (articles.length === 0) {
    const sections = raw.split(/\n(?=#{1,3}\s+)/);
    sections.forEach((sec, idx) => {
      const secLines = sec.trim().split("\n");
      if (secLines.length === 0 || !secLines[0].trim()) return;
      const title = secLines[0].replace(/^#{1,3}\s+/, "").trim();
      const text = secLines.slice(1).join("\n").trim() || title;
      articles.push({
        article_no: idx + 1,
        title,
        text,
      });
    });
  }

  return articles.sort((a, b) => a.article_no - b.article_no);
}

/**
 * Returns an exact word-for-word quote from the given article number.
 * Never fabricates text if the guide does not contain the article.
 */
export function getQuoteForArticle(
  guide: GuideArticle[],
  articleNo: number,
  keyword?: string | string[]
): GuideQuote | null {
  const article = guide.find((a) => a.article_no === articleNo);
  if (!article) return null;

  const lines = article.text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));

  if (lines.length === 0) {
    return {
      article_no: article.article_no,
      page: article.page,
      quote: article.title,
    };
  }

  if (keyword) {
    const kwList = Array.isArray(keyword) ? keyword : [keyword];
    for (const kw of kwList) {
      const normKw = normalizeArabic(kw);
      if (!normKw) continue;
      const matching = lines.find((line) =>
        normalizeArabic(line).includes(normKw)
      );
      if (matching) {
        return {
          article_no: article.article_no,
          page: article.page,
          quote: matching,
        };
      }
    }
  }

  // Return first substantive sentence/line verbatim
  const best = lines.find((l) => l.length >= 15) ?? lines[0];
  return {
    article_no: article.article_no,
    page: article.page,
    quote: best,
  };
}

const STOP_WORDS = new Set([
  "the",
  "is",
  "a",
  "an",
  "of",
  "in",
  "to",
  "for",
  "on",
  "and",
  "or",
  "what",
  "where",
  "when",
  "how",
  "can",
  "i",
  "my",
  "me",
  "do",
  "does",
  "في",
  "من",
  "على",
  "الى",
  "عن",
  "ما",
  "هل",
  "كم",
  "شو",
  "كيف",
  "وين",
  "اذا",
  "لا",
  "او",
  "و",
  "يا",
  "هو",
  "هي",
  "هذا",
  "هذه",
]);

function tokenize(text: string): string[] {
  return normalizeArabic(text)
    .split(" ")
    .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok));
}

export interface GuideSearchHit {
  article: GuideArticle;
  score: number;
  snippet: string;
}

/**
 * Arabic-normalized keyword & stem-lite search over the guide.
 * Returns [] when no article meets the relevance threshold so callers refuse to guess.
 */
export function searchGuide(
  guide: GuideArticle[],
  query: string,
  topK = 3
): GuideSearchHit[] {
  if (!guide.length || !query.trim()) return [];
  const normQuery = normalizeArabic(query);
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const hits: GuideSearchHit[] = [];

  for (const article of guide) {
    const normTitle = normalizeArabic(article.title);
    const normText = normalizeArabic(article.text);
    const combined = `${normTitle} ${normText}`;

    let matchedCount = 0;
    let score = 0;

    if (normQuery.length >= 4 && combined.includes(normQuery)) {
      score += 6;
    }

    for (const tok of tokens) {
      // Basic Arabic definite article "ال" stripping for resilient matching
      const stripped = tok.startsWith("ال") && tok.length > 3 ? tok.slice(2) : tok;
      if (normTitle.includes(tok) || (stripped.length >= 3 && normTitle.includes(stripped))) {
        score += 3;
        matchedCount++;
      } else if (
        normText.includes(tok) ||
        (stripped.length >= 3 && normText.includes(stripped))
      ) {
        score += 1.5;
        matchedCount++;
      }
    }

    // Require at least one real token hit and a non-trivial score ratio
    const coverage = matchedCount / tokens.length;
    if (matchedCount === 0 || (score < 2.5 && coverage < 0.5)) {
      continue;
    }

    // Extract verbatim line containing the best hit
    const lines = article.text
      .split(/\n+/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const bestLine =
      lines.find((line) => {
        const nl = normalizeArabic(line);
        return tokens.some((tok) => {
          const stripped = tok.startsWith("ال") && tok.length > 3 ? tok.slice(2) : tok;
          return nl.includes(tok) || (stripped.length >= 3 && nl.includes(stripped));
        });
      }) ??
      lines[0] ??
      article.title;

    hits.push({
      article,
      score: Number(score.toFixed(2)),
      snippet: bestLine,
    });
  }

  return hits.sort((a, b) => b.score - a.score || a.article.article_no - b.article.article_no).slice(0, topK);
}
