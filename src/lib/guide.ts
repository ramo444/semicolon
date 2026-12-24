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

// The most recently loaded guide, used by the one-argument convenience API
// (`searchGuide(query)` / `getQuoteForArticle(articleNo)`) described in the contract.
// Callers that already hold a guide array (Person 2 & 3) can keep passing it explicitly.
let activeGuide: GuideArticle[] = [];

export function setActiveGuide(guide: GuideArticle[]): void {
  activeGuide = Array.isArray(guide) ? guide : [];
}

export function getActiveGuide(): GuideArticle[] {
  return activeGuide;
}

const ARTICLE_HEADING_REGEX =
  /^(?:article|المادة|الماده|مادة|ماده)\s*(?:no\.?|رقم)?\s*[:#\-]?\s*[(\[]?\s*(\d+)\s*[)\]]?\s*(?:[:.\-–—]\s*)?(.*)$/i;

/** Removes markdown heading/emphasis decoration for heading matching while keeping readable text. */
function stripGuideHeading(line: string): string {
  let s = line.trim();
  s = s.replace(/^#{1,6}\s*/, "").trim();
  s = s.replace(/\s+#+\s*$/, "").trim();
  s = s
    .replace(/^[*_`~]{1,3}\s*/, "")
    .replace(/\s*[*_`~]{1,3}$/, "")
    .trim();
  s = s.replace(/[*_`~]+/g, "").replace(/\s+/g, " ").trim();
  return s;
}

/**
 * Returns the page number if the line is a page marker such as:
 * <!-- page: 2 -->, <!--page 7-->, --- Page 3 ---, **Page 3**, [Page 3],
 * ## صفحة 3, الصفحة 3, صفحة رقم 3, p. 3, Page 3 of 10.
 */
function parseGuidePageMarker(line: string): number | null {
  let probe = normalizeDigits(line).trim();
  if (!probe) return null;

  const comment = probe.match(/^<!--([\s\S]*?)-->$/);
  if (comment) probe = comment[1].trim();

  probe = probe
    .replace(/[*_#>`~[\]]/g, " ")
    .replace(/^[-\u2013\u2014\s]+|[-\u2013\u2014\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  probe = probe.replace(/^(?:ال)?صفح[ةه]\s*(?:رقم\s*)?/i, "page ");
  probe = probe.replace(/^p\.?\s*(?=\d)/i, "page ");

  const match = probe.match(/^page\s*[:#\-]?\s*(\d+)(?:\s*(?:\/|of)\s*\d+)?$/i);
  return match ? Number(match[1]) : null;
}

function isGuideSeparatorOrComment(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^<!--[\s\S]*-->$/.test(t)) return true;
  if (/^(?:[-*_]\s*){3,}$/.test(t)) return true;
  return false;
}

function isGuideNoiseLine(line: string): boolean {
  return parseGuidePageMarker(line) !== null || isGuideSeparatorOrComment(line);
}

export function parseGuideMarkdown(markdown: string): GuideArticle[] {
  const raw = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!raw.trim()) return [];

  const lines = raw.split("\n");
  const articles: GuideArticle[] = [];
  let currentPage: number | undefined;
  let currentArticle: {
    article_no: number;
    page?: number;
    title: string;
    headingText: string;
    rawHeading: string;
    bodyLines: string[];
  } | null = null;

  function flush() {
    if (!currentArticle) return;
    const bodyText = currentArticle.bodyLines.join("\n").trim();
    // Never fabricate or normalize text when an article has no body: keep the original
    // heading line as the verbatim fallback text.
    const fallbackText = currentArticle.rawHeading.trim() || currentArticle.title.trim();
    articles.push({
      article_no: currentArticle.article_no,
      page: currentArticle.page,
      title:
        currentArticle.title.trim() ||
        currentArticle.headingText.trim() ||
        fallbackText,
      text: bodyText || fallbackText,
    });
    currentArticle = null;
  }

  for (const line of lines) {
    const trimmed = line.trim();

    // Page markers and pure separators/comments never belong to article text.
    const pageNo = parseGuidePageMarker(trimmed);
    if (pageNo !== null) {
      currentPage = pageNo;
      continue;
    }
    if (isGuideSeparatorOrComment(trimmed)) {
      continue;
    }

    // Handle heading variants: "## Article 3: Title", "## **Article 2: B**",
    // "## Article 3 ##", "Article No. 4", "**Article 5:** E", "Article 6: F",
    // "### المادة (٩): العنوان", etc. Inside an article, require a heading signal
    // (markdown/emphasis/bullet or an explicit colon/dash/end after the number) so
    // ordinary body sentences starting with "المادة 12 ..." are not misparsed.
    const hasHeadingSignal =
      currentArticle === null ||
      /^(?:#{1,6}\s|[*-]\s+|\*\*|__)/.test(trimmed) ||
      /^(?:article|المادة|الماده|مادة|ماده)\s*(?:no\.?|رقم)?\s*[:#\-]?\s*[(\[]?\s*\d+\s*[)\]]?\s*(?:[:.\-–—]|$)/i.test(
        normalizeDigits(trimmed)
      );
    if (hasHeadingSignal) {
      const headingText = stripGuideHeading(trimmed);
      const headingProbe = normalizeDigits(headingText);
      const am = headingProbe.match(ARTICLE_HEADING_REGEX);
      if (am) {
        flush();
        const articleNo = Number(am[1]);
        const restTitle = (am[2] || "").trim();
        currentArticle = {
          article_no: articleNo,
          page: currentPage,
          title: restTitle || headingText,
          headingText,
          rawHeading: trimmed,
          bodyLines: [],
        };
        continue;
      }
    }

    if (currentArticle) {
      if (trimmed.length > 0 || currentArticle.bodyLines.length > 0) {
        currentArticle.bodyLines.push(line);
      }
    }
  }

  flush();

  // Fallback only for real Markdown documents without explicit "Article N" headings.
  // Arbitrary text / CSV / JSON must NOT be accepted as a guide.
  const hasMarkdownHeadings = /^\s*#{1,6}\s+\S/m.test(raw);
  if (articles.length === 0 && hasMarkdownHeadings) {
    const sections = raw.split(/\n(?=#{1,6}\s+)/);
    sections.forEach((sec, idx) => {
      const secLines = sec.trim().split("\n");
      if (secLines.length === 0 || !secLines[0].trim()) return;
      const headingLine = secLines[0].trim();
      const title = stripGuideHeading(headingLine);
      const numbered = normalizeDigits(title).match(
        /^(?:article\s+|المادة\s+|الماده\s+|مادة\s+|ماده\s+)?[(\[]?(\d+)[)\]]?\s*[:.\-–—]?\s*(.*)$/i
      );
      const cleanTitle = numbered && numbered[2] ? numbered[2].trim() : title;
      const body = secLines
        .slice(1)
        .filter((l) => !isGuideNoiseLine(l))
        .join("\n")
        .trim();
      articles.push({
        article_no: numbered ? Number(numbered[1]) : idx + 1,
        title: cleanTitle || title,
        text: body || headingLine,
      });
    });
  }

  const sorted = articles.sort((a, b) => a.article_no - b.article_no);
  if (sorted.length > 0) setActiveGuide(sorted);
  return sorted;
}

/**
 * Returns an exact word-for-word quote from the given article number.
 * Never fabricates text if the guide does not contain the article.
 */
export function getQuoteForArticle(
  articleNo: number,
  keyword?: string | string[]
): GuideQuote | null;
export function getQuoteForArticle(
  guide: GuideArticle[],
  articleNo: number,
  keyword?: string | string[]
): GuideQuote | null;
export function getQuoteForArticle(
  guideOrArticleNo: GuideArticle[] | number,
  articleNoOrKeyword?: number | string | string[],
  maybeKeyword?: string | string[]
): GuideQuote | null {
  let guide: GuideArticle[];
  let articleNo: number;
  let keyword: string | string[] | undefined;

  if (Array.isArray(guideOrArticleNo)) {
    guide = guideOrArticleNo;
    articleNo = typeof articleNoOrKeyword === "number" ? articleNoOrKeyword : NaN;
    keyword = maybeKeyword;
  } else {
    guide = activeGuide;
    articleNo = guideOrArticleNo;
    keyword =
      typeof articleNoOrKeyword === "string" || Array.isArray(articleNoOrKeyword)
        ? articleNoOrKeyword
        : undefined;
  }

  const article = guide.find((a) => a.article_no === articleNo);
  if (!article) return null;

  const rawLines = article.text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const lines = rawLines.filter((l) => !l.startsWith("#") && !isGuideNoiseLine(l));

  if (lines.length === 0) {
    return {
      article_no: article.article_no,
      page: article.page,
      quote: rawLines[0] ?? article.title,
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

const RAW_STOP_WORDS = [
  "the", "is", "are", "was", "were", "a", "an", "of", "in", "to", "for", "on", "at",
  "and", "or", "what", "where", "when", "how", "why", "which", "who", "can", "could",
  "should", "would", "will", "shall", "may", "might", "must", "i", "my", "me", "we",
  "you", "your", "do", "does", "did", "about", "from", "by", "with", "this", "that",
  "these", "those", "there", "here", "it", "its", "if", "then", "than", "not", "no",
  "yes", "please", "tell", "show", "give", "explain", "much", "many", "has", "have",
  "had", "be", "been", "being",
  // Arabic question words / fillers (stored normalized so they actually filter tokens)
  "في", "من", "على", "الى", "إلى", "عن", "ما", "ماذا", "هل", "كم", "شو", "كيف",
  "وين", "أين", "اين", "اذا", "إذا", "لا", "او", "أو", "و", "يا", "هو", "هي",
  "هذا", "هذه", "ذلك", "تلك", "التي", "الذي", "الذين", "متى", "لماذا", "ليش",
  "ايش", "وش", "عند", "عندي", "مع", "بعد", "قبل", "يمكن", "ممكن", "أريد", "اريد",
  "بدي", "أبغى", "ابغى", "لو", "سمحت", "من فضلك", "اشرح", "وضح", "عطني", "اعطني",
];

// Tokens are normalized before comparison, so stopwords must be normalized too
// (e.g. على -> علي, إلى -> الي), otherwise they would never match.
const STOP_WORDS = new Set(RAW_STOP_WORDS.map((w) => normalizeArabic(w)).filter(Boolean));

const ARTICLE_QUERY_TOKENS = new Set(["article", "الماده", "ماده"]);

function tokenize(text: string): string[] {
  return Array.from(
    new Set(
      normalizeArabic(text)
        .split(" ")
        .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok))
    )
  );
}

function tokenHitsLine(line: string, tokens: string[]): boolean {
  const nl = normalizeArabic(line);
  return tokens.some((tok) => {
    const stripped = tok.startsWith("ال") && tok.length > 3 ? tok.slice(2) : tok;
    return nl.includes(tok) || (stripped.length >= 3 && nl.includes(stripped));
  });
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
export function searchGuide(query: string, topK?: number): GuideSearchHit[];
export function searchGuide(
  guide: GuideArticle[],
  query: string,
  topK?: number
): GuideSearchHit[];
export function searchGuide(
  guideOrQuery: GuideArticle[] | string,
  queryOrTopK: string | number = 3,
  maybeTopK = 3
): GuideSearchHit[] {
  let guide: GuideArticle[];
  let query: string;
  let topK: number;

  if (Array.isArray(guideOrQuery)) {
    guide = guideOrQuery;
    query = typeof queryOrTopK === "string" ? queryOrTopK : "";
    topK = maybeTopK;
  } else {
    guide = activeGuide;
    query = guideOrQuery;
    topK = typeof queryOrTopK === "number" ? queryOrTopK : 3;
  }

  if (!guide.length || !query.trim() || !Number.isFinite(topK) || topK <= 0) return [];
  const normQuery = normalizeArabic(query);

  // Explicit article-number lookups ("Article 6", "المادة ٦", "مادة 12") are deterministic.
  const numberMatch = normalizeDigits(query).match(
    /(?:article|المادة|الماده|مادة|ماده)\s*(?:no\.?|رقم)?\s*[:#\-]?\s*[(\[]?\s*(\d+)/i
  );
  const requestedArticleNo = numberMatch ? Number(numberMatch[1]) : null;
  const tokens = tokenize(query).filter(
    (tok) => !(requestedArticleNo !== null && ARTICLE_QUERY_TOKENS.has(tok))
  );
  if (tokens.length === 0 && requestedArticleNo === null) return [];

  const hits: GuideSearchHit[] = [];

  for (const article of guide) {
    const normTitle = normalizeArabic(article.title);
    const normText = normalizeArabic(article.text);
    const combined = `${normTitle} ${normText}`;

    let matchedCount = 0;
    let score = 0;
    const numberHit =
      requestedArticleNo !== null && article.article_no === requestedArticleNo;
    if (numberHit) score += 8;

    if (tokens.length > 0 && normQuery.length >= 4 && combined.includes(normQuery)) {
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

    // Explicit article number always qualifies; otherwise require a real token hit
    // and a non-trivial score/coverage ratio (weak matches are refused).
    const coverage = tokens.length > 0 ? matchedCount / tokens.length : 0;
    if (!numberHit && (matchedCount === 0 || (score < 2.5 && coverage < 0.5))) {
      continue;
    }

    // Extract verbatim line containing the best hit (filter page markers, headings, rules)
    const rawLines = article.text
      .split(/\n+/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const substantive = rawLines.filter(
      (l) => !/^#{1,6}\s/.test(l) && !isGuideNoiseLine(l)
    );
    const lines = substantive.length > 0 ? substantive : rawLines;
    const bestLine =
      lines.find((line) => tokenHitsLine(line, tokens)) ??
      lines[0] ??
      article.title;

    hits.push({
      article,
      score: Number(score.toFixed(2)),
      snippet: bestLine,
    });
  }

  return hits
    .sort((a, b) => b.score - a.score || a.article.article_no - b.article.article_no)
    .slice(0, Math.floor(topK));
}
