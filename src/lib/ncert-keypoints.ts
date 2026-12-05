// Data layer for the NCERT Nuggets experience.
//
// A chapter is split into TOPICS (the "6.1", "6.2" … NCERT sections). Each
// topic is a sequence of STEPS: a paragraph rendered on a paper-like page,
// immediately followed by every question that belongs to that paragraph.
//
// Questions come from BOTH sources — not PYQs only:
//   • ncert_book_pyq  — the PYQs explicitly linked to a line (block.pyq_ids)
//   • qb_questions    — the full question bank for the matching chapter,
//                       distributed to the closest topic + paragraph.
//
// All source tables (ncert_book_*, qb_*) are anon-readable, so the browser
// client reads them directly. User answers/progress live in
// ncert_keypoint_answers / ncert_keypoint_progress (RLS scoped to the user).
import {
  getBookChapter,
  runsOf,
  type Run,
  getBookPyqs,
  type BookBlock,
  type BookChapter,
  type BookPyq,
} from "@/lib/ncert-book";

export type { BookChapter, BookBlock, Run };

/** All Nuggets data lives in Hostinger MySQL, read through /api/ncert.php. */
const API = "/api/ncert.php";

async function apiGet<T>(params: Record<string, string>, fallback: T): Promise<T> {
  try {
    const qs = new URLSearchParams(params).toString();
    const res = await fetch(`${API}?${qs}`, { credentials: "include" });
    if (!res.ok) return fallback;
    return ((await res.json()) ?? fallback) as T;
  } catch {
    return fallback;
  }
}

async function apiPost(action: string, body: unknown): Promise<void> {
  const res = await fetch(`${API}?action=${action}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(payload?.error ?? `Request failed (${res.status})`);
  }
}


/* ------------------------------- types ------------------------------- */

export type QuestionSource = "pyq" | "qb";

export type KeyPointQuestion = {
  /** Stable key across both sources, e.g. "qb:1263". */
  key: string;
  source: QuestionSource;
  id: number;
  /** HTML (question bank) or plain text (PYQ) — render with PyqRichText. */
  question: string;
  options: { key: string; text: string }[];
  correctKey: string | null;
  explanation: string | null;
  imageUrl: string | null;
  explanationImageUrl: string | null;
  difficulty: string | null;
  year: number | null;
};

export type KeyPointFigure = { url: string; caption: string; runs: Run[] };

export type KeyPointPara = {
  blockId: number;
  kind: "paragraph" | "heading" | "image";
  text: string;
  /** Formatted runs (highlights + inline figures) for faithful rendering. */
  runs: Run[];
  imageUrl: string | null;
  /** Section/sub-section heading shown on the SAME page as this paragraph. */
  heading: string | null;
  headingRuns: Run[];
  /** Figures shown on the SAME page, each with its own caption. */
  figures: KeyPointFigure[];
  /** Block ids merged into this page (headings/figures) — keeps PYQ links. */
  extraBlockIds: number[];
  questions: KeyPointQuestion[];
};

export type KeyPointStep =
  | { kind: "para"; para: KeyPointPara; index: number }
  | { kind: "question"; para: KeyPointPara; question: KeyPointQuestion; index: number };

export type KeyPointTopic = {
  /** Section number ("6.1") or "intro" — stable across imports. */
  key: string;
  title: string;
  paras: KeyPointPara[];
  steps: KeyPointStep[];
  paraCount: number;
  questionCount: number;
};

export type ChapterKeyPoints = {
  chapter: BookChapter;
  topics: KeyPointTopic[];
  questionTotal: number;
};

const LETTERS = ["A", "B", "C", "D", "E", "F"];

/* ---------------------------- text helpers ---------------------------- */

const STOP = new Set(
  (
    "the a an of and or in on for to with is are was were be been by as at from that this these those " +
    "which what it its into their they them can may also such other more most than then when where " +
    "not no all any some each both between during following above below both very only same so"
  ).split(" "),
);

function stripHtml(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

function tokens(s: string): Set<string> {
  return new Set(
    stripHtml(s)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 3 && !STOP.has(w)),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hits = 0;
  for (const w of a) if (b.has(w)) hits++;
  return hits / Math.sqrt(a.size * b.size);
}

function stemToken(word: string): string {
  if (word.length > 5 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function comparableTokens(text: string): Set<string> {
  return new Set([...tokens(text)].map(stemToken));
}

function labelSimilarity(a: string, b: string): number {
  const left = comparableTokens(a);
  const right = comparableTokens(b);
  if (!left.size || !right.size) return 0;
  let hits = 0;
  for (const word of left) if (right.has(word)) hits++;
  return (2 * hits) / (left.size + right.size);
}

function pageText(p: KeyPointPara): string {
  return [p.heading ?? "", p.text, ...p.figures.map((figure) => figure.caption)].join(" ");
}

function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Stable content signature used to collapse copies imported under new ids. */
function questionSignature(q: KeyPointQuestion): string {
  const text = normName(stripHtml(q.question));
  if (text) return text;
  return q.imageUrl ? `image:${q.imageUrl.toLowerCase().trim()}` : "";
}

/** "6.1.2 Permanent Tissues" -> { section: "6.1", top: "6", title } */
function parseHeading(text: string): { section: string | null; title: string } {
  const m = text.trim().match(/^(\d+(?:\.\d+)*)\s+(.*)$/);
  if (!m) return { section: null, title: text.trim() };
  const parts = m[1].split(".");
  return { section: parts.slice(0, 2).join("."), title: m[2].trim() };
}

/* --------------------------- topic building --------------------------- */

function textOf(b: BookBlock): string {
  if (b.text && b.text.trim()) return b.text.trim();
  const runs = Array.isArray(b.content) ? b.content : [];
  return runs
    .map((r) => (r.t === "br" ? "\n" : (r.s ?? "")))
    .join("")
    .trim();
}

/** Group a chapter's blocks into NCERT sections, dropping the TOC repeat. */
export function buildTopics(blocks: BookBlock[]): KeyPointTopic[] {
  const order: string[] = [];
  const byKey = new Map<string, KeyPointTopic>();

  const ensure = (key: string, title: string): KeyPointTopic => {
    let t = byKey.get(key);
    if (!t) {
      t = {
        key,
        title,
        paras: [],
        steps: [],
        paraCount: 0,
        questionCount: 0,
      };
      byKey.set(key, t);
      order.push(key);
    } else if (title && (t.title === "Introduction" || t.title.length < title.length)) {
      // Prefer the fuller heading text if the TOC entry was shorter.
      if (key !== "intro") t.title = title;
    }
    return t;
  };

  let current = ensure("intro", "Introduction");
  let seenBody = false;

  for (const b of blocks) {
    const text = textOf(b);
    if (b.type === "heading") {
      const { section, title } = parseHeading(text);
      if (section) {
        const topLevel = section.split(".").length === 2 && !/^\d+\.\d+\.\d+/.test(text.trim());
        current = ensure(
          section,
          topLevel ? title : current.key === section ? current.title : title,
        );
        // Sub-headings (6.1.2) are shown as a heading page inside the topic.
        if (/^\d+\.\d+\.\d+/.test(text.trim())) {
          current.paras.push({
            blockId: b.id,
            kind: "heading",
            text,
            runs: runsOf(b),
            imageUrl: null,
            heading: null,
            headingRuns: [],
            figures: [],
            extraBlockIds: [],
            questions: [],
          });
        }
        continue;
      }
      current.paras.push({
        blockId: b.id,
        kind: "heading",
        text,
        runs: runsOf(b),
        imageUrl: null,
        heading: null,
        headingRuns: [],
        figures: [],
        extraBlockIds: [],
        questions: [],
      });
      continue;
    }

    if (b.type === "image") {
      if (!b.image_url) continue;
      current.paras.push({
        blockId: b.id,
        kind: "image",
        text,
        runs: runsOf(b),
        imageUrl: b.image_url,
        heading: null,
        headingRuns: [],
        figures: [],
        extraBlockIds: [],
        questions: [],
      });
      continue;
    }

    const runs = runsOf(b);
    if (!text && !runs.some((r) => r.t === "img")) continue;

    // The very first line of a chapter is its TITLE stored as a paragraph
    // ("Anatomy of Flowering Plants"). Treat it as a heading so it is printed
    // on the same page as the introduction instead of on a page of its own.
    const isChapterTitle =
      !seenBody &&
      current.key === "intro" &&
      text.length > 0 &&
      text.length < 120 &&
      !/[.?!:;]$/.test(text) &&
      !isBulletLine(text) &&
      text.split(/\s+/).length <= 14;

    if (isChapterTitle) {
      current.paras.push({
        blockId: b.id,
        kind: "heading",
        text,
        runs,
        imageUrl: null,
        heading: null,
        headingRuns: [],
        figures: [],
        extraBlockIds: [],
        questions: [],
      });
      continue;
    }
    seenBody = true;

    current.paras.push({
      blockId: b.id,
      kind: "paragraph",
      text,
      runs,
      imageUrl: null,
      heading: null,
      headingRuns: [],
      figures: [],
      extraBlockIds: [],
      questions: [],
    });
  }

  for (const t of byKey.values()) t.paras = mergePages(t.paras);

  return order.map((k) => byKey.get(k)!).filter((t) => t.paras.some((p) => p.kind === "paragraph"));
}

const CAPTION_RE = /^\s*fig(?:ure)?\s*\.?\s*\d/i;
const BULLET_RE = /^\s*(?:[•·▪◦‣∙*–—-]|\(?[ivxIVX]{1,4}\)|\(?[a-zA-Z]\)|\d+[.)])\s+/;

/** A stand-alone bullet / numbered list item — never a page of its own. */
function isBulletLine(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^\d+\.\d/.test(t)) return false; // "6.1 …" is a section heading
  return BULLET_RE.test(t);
}

/**
 * A short line with no sentence punctuation is a title, not a paragraph
 * ("Tissue System", "Meristematic Tissues"). It must share the page with the
 * text that follows it.
 */
function isTitleLike(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 90) return false;
  if (isBulletLine(t)) return false;
  if (/[.?!:;,]$/.test(t)) return false;
  if (t.split(/\s+/).length > 12) return false;
  return true;
}

/**
 * Collapse the raw block stream into real book pages.
 *
 * A heading never gets a page of its own: it is printed above the paragraph
 * that follows it. A figure never gets a page of its own either: it is printed
 * inside the paragraph it belongs to, together with its "Fig 6.2 …" caption.
 * Bullet points are never split across pages: every consecutive list item is
 * printed on the same page as the line (and title) that introduced it.
 */
function mergePages(paras: KeyPointPara[]): KeyPointPara[] {
  const out: KeyPointPara[] = [];
  let pendingHeading: KeyPointPara | null = null;
  let pendingFigures: KeyPointPara[] = [];

  const attachFigures = (host: KeyPointPara, figs: KeyPointPara[]) => {
    for (const f of figs) {
      host.figures.push({ url: f.imageUrl!, caption: f.text, runs: f.runs });
      host.extraBlockIds.push(f.blockId);
      host.questions.push(...f.questions);
    }
  };

  const addHeading = (p: KeyPointPara) => {
    const prev = pendingHeading as KeyPointPara | null;
    if (prev) {
      // Two headings back to back (6.1 then 6.1.2) — keep both lines.
      pendingHeading = {
        ...prev,
        text: `${prev.text}\n${p.text}`,
        runs: [...prev.runs, { t: "br" } as Run, ...p.runs],
        extraBlockIds: [...prev.extraBlockIds, p.blockId],
        questions: [...prev.questions, ...p.questions],
      };
    } else {
      pendingHeading = p;
    }
  };

  /** Print a list item on the page that is already open. */
  const appendLine = (host: KeyPointPara, p: KeyPointPara) => {
    host.text = host.text ? `${host.text}\n${p.text}` : p.text;
    host.runs = [...host.runs, { t: "br" } as Run, ...p.runs];
    host.extraBlockIds.push(p.blockId);
    host.questions.push(...p.questions);
  };

  for (const p of paras) {
    if (p.kind === "heading") {
      addHeading(p);
      continue;
    }

    if (p.kind === "image") {
      if (!p.imageUrl) continue;
      // A figure belongs to the paragraph just before it when there is one.
      if (out.length > 0 && !pendingHeading) attachFigures(out[out.length - 1], [p]);
      else pendingFigures.push(p);
      continue;
    }

    // A bare "Fig 6.2 …" line is a caption, not a page.
    if (CAPTION_RE.test(p.text) && p.text.trim().length < 260) {
      const host = pendingFigures.length ? pendingFigures[pendingFigures.length - 1] : null;
      if (host) {
        host.text = host.text ? `${host.text} ${p.text}`.trim() : p.text;
        host.extraBlockIds.push(p.blockId);
        host.questions.push(...p.questions);
        continue;
      }
      const last = out[out.length - 1];
      if (last && last.figures.length) {
        const fig = last.figures[last.figures.length - 1];
        fig.caption = fig.caption ? `${fig.caption} ${p.text}`.trim() : p.text;
        last.extraBlockIds.push(p.blockId);
        last.questions.push(...p.questions);
        continue;
      }
    }

    // Bullet points belong to the page that introduced them — never alone.
    if (isBulletLine(p.text) && !pendingHeading && out.length > 0) {
      appendLine(out[out.length - 1], p);
      continue;
    }

    // A short title-ish line ("Tissue System") is a heading for the next page,
    // so a title is never printed on a page without its text.
    if (isTitleLike(p.text) && !isBulletLine(p.text)) {
      addHeading({ ...p, kind: "heading" });
      continue;
    }

    const page: KeyPointPara = {
      ...p,
      figures: [...p.figures],
      extraBlockIds: [...p.extraBlockIds],
    };

    const heading = pendingHeading as KeyPointPara | null;
    if (heading) {
      page.heading = heading.text;
      page.headingRuns = heading.runs;
      page.extraBlockIds.push(heading.blockId, ...heading.extraBlockIds);
      page.questions = [...heading.questions, ...page.questions];
      pendingHeading = null;
    }
    if (pendingFigures.length) {
      attachFigures(page, pendingFigures);
      pendingFigures = [];
    }
    out.push(page);
  }

  // Leftovers at the end of a section still have to be shown somewhere.
  const last = out[out.length - 1];
  if (last) {
    if (pendingHeading) {
      // Keep the text visible on the previous page instead of dropping it.
      appendLine(last, pendingHeading);
    }
    if (pendingFigures.length) attachFigures(last, pendingFigures);
  } else {
    if (pendingHeading) out.push(pendingHeading);
    for (const f of pendingFigures) out.push(f);
  }

  return out;
}

/* ------------------------- question normalising ------------------------ */

function pyqToQuestion(p: BookPyq): KeyPointQuestion {
  const raw: [string, string | null][] = [
    ["A", p.option_a],
    ["B", p.option_b],
    ["C", p.option_c],
    ["D", p.option_d],
  ];
  const options = raw
    .filter(([, v]) => !!(v ?? "").trim())
    .map(([k, v]) => ({ key: k, text: (v ?? "").trim() }));

  const answer = (p.answer ?? "").trim();
  let correctKey: string | null = null;
  if (answer) {
    const letter = answer
      .replace(/[^a-dA-D]/g, "")
      .slice(0, 1)
      .toUpperCase();
    if (answer.length <= 3 && LETTERS.includes(letter)) correctKey = letter;
    else {
      const norm = (s: string) => normName(stripHtml(s));
      correctKey =
        options.find((o) => norm(o.text) === norm(answer))?.key ??
        (LETTERS.includes(letter) ? letter : null);
    }
  }

  return {
    key: `pyq:${p.unique_id}`,
    source: "pyq",
    id: Number(p.unique_id),
    question: p.question ?? "",
    options,
    correctKey,
    explanation: p.explanation,
    imageUrl: p.image_url,
    explanationImageUrl: null,
    difficulty: p.difficulty,
    year: null,
  };
}

type QbRow = {
  id: number;
  topic_id: number | null;
  question_html: string;
  options: { text?: string; isCorrect?: boolean }[] | null;
  correct_index: number | null;
  explanation: string | null;
  question_image_url: string | null;
  explanation_image_url: string | null;
  difficulty: string | null;
  year: number | null;
};

function qbToQuestion(r: QbRow): KeyPointQuestion {
  const opts = (r.options ?? []).map((o, i) => ({
    key: LETTERS[i] ?? String(i + 1),
    text: (o?.text ?? "").trim(),
  }));
  let idx = typeof r.correct_index === "number" ? r.correct_index : -1;
  if (idx < 0) idx = (r.options ?? []).findIndex((o) => o?.isCorrect);
  return {
    key: `qb:${r.id}`,
    source: "qb",
    id: Number(r.id),
    question: r.question_html ?? "",
    options: opts,
    correctKey: opts[idx]?.key ?? null,
    explanation: r.explanation,
    imageUrl: r.question_image_url,
    explanationImageUrl: r.explanation_image_url,
    difficulty: r.difficulty,
    year: r.year,
  };
}

/* --------------------------- question bank fetch ------------------------ */

async function fetchQbChapterId(chapter: BookChapter): Promise<number | null> {
  const data = await apiGet<{ chapters?: { id: number; name: string }[] }>(
    { action: "qb_chapters", subject: chapter.subject ?? "" },
    {},
  );
  const rows = data.chapters ?? [];
  const want = normName(chapter.title);
  const exact = rows.find((r) => normName(r.name) === want);
  if (exact) return Number(exact.id);
  const loose = rows.find(
    (r) => normName(r.name).includes(want) || want.includes(normName(r.name)),
  );
  return loose ? Number(loose.id) : null;
}

async function fetchQbQuestions(
  qbChapterId: number,
): Promise<{ rows: QbRow[]; topics: { id: number; name: string }[] }> {
  const PAGE = 2000;
  const rows: QbRow[] = [];
  let topics: { id: number; name: string }[] = [];
  for (let off = 0; off < 20000; off += PAGE) {
    const data = await apiGet<{
      questions?: QbRow[];
      topics?: { id: number; name: string }[];
    }>(
      {
        action: "qb_questions",
        chapter_id: String(qbChapterId),
        limit: String(PAGE),
        offset: String(off),
      },
      {},
    );
    const chunk = data.questions ?? [];
    if (off === 0) topics = data.topics ?? [];
    rows.push(...chunk);
    if (chunk.length < PAGE) break;
  }
  return { rows, topics };
}

/* ------------------------------ assignment ----------------------------- */

/**
 * Attach every question to a paragraph:
 *  1. Linked PYQs go on their exact NCERT line.
 *  2. Bank questions go to their specific topic and paragraph.
 *     Strict guard: Introduction only receives questions that are general
 *     chapter overviews. Detailed or concept-heavy questions are guided to
 *     their specific subtopics.
 */
function assignQuestions(
  topics: KeyPointTopic[],
  pyqsByBlock: Map<number, KeyPointQuestion[]>,
  qb: { rows: QbRow[]; topics: { id: number; name: string }[] },
) {
  const topicTokens = new Map<string, Set<string>>();

  for (const t of topics) {
    const bag = new Set<string>(comparableTokens(t.title));
    for (const p of t.paras) {
      if (p.kind !== "paragraph") continue;
      for (const w of comparableTokens(pageText(p))) bag.add(w);
    }
    topicTokens.set(t.key, bag);
    // 1. linked PYQs (including blocks merged into this page)
    for (const p of t.paras) {
      for (const id of [p.blockId, ...p.extraBlockIds]) {
        const linked = pyqsByBlock.get(id);
        if (linked?.length) p.questions.push(...linked);
      }
    }
  }

  // qb topic -> book topic
  const topicOfQbTopic = new Map<number, KeyPointTopic>();
  for (const qt of qb.topics) {
    const rawName = qt.name.trim().toLowerCase();
    // NEVER bind a generic "Introduction" / "Overview" / "General" QB topic directly to the
    // NCERT preamble 'intro'. In NEET coaching question banks, "Introduction" is a broad bucket
    // of 50-150 questions covering the chapter's opening sections (e.g. 9.1, 8.1, etc.).
    // By skipping the hard binding for intro-named QB topics, questions in those buckets are
    // intelligently routed to their true specific NCERT sections by content matching!
    if (
      rawName === "introduction" ||
      rawName === "intro" ||
      rawName === "general" ||
      rawName === "overview" ||
      rawName.startsWith("introduction to ") ||
      rawName.startsWith("introduction -")
    ) {
      continue;
    }

    const ranked = topics
      .filter((t) => t.key !== "intro")
      .map((t) => ({ topic: t, score: labelSimilarity(qt.name, t.title) }))
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    const next = ranked[1];
    // Bind a bank topic only when its label clearly names one NCERT section.
    // Corpus overlap is intentionally not used here: broad words like "protein"
    // otherwise bind a whole bank topic to the wrong section.
    const exactLabel = best && normName(qt.name) === normName(best.topic.title);
    const clearLabel = best && best.score >= 0.72 && (!next || best.score - next.score >= 0.12);
    if (best && (exactLabel || clearLabel)) topicOfQbTopic.set(qt.id, best.topic);
  }

  const seen = new Set<string>();
  for (const t of topics) for (const p of t.paras) for (const q of p.questions) seen.add(q.key);

  for (const row of qb.rows) {
    const q = qbToQuestion(row);
    if (seen.has(q.key)) continue;
    const qTokens = comparableTokens(q.question + " " + q.options.map((o) => o.text).join(" "));

    let topic = row.topic_id != null ? topicOfQbTopic.get(row.topic_id) : undefined;
    if (!topic || topic.key === "intro") {
      const ranked = topics
        .map((candidate) => {
          let score = overlap(qTokens, topicTokens.get(candidate.key)!);
          if (candidate.key === "intro" || candidate.title.toLowerCase().includes("intro")) {
            score *= 0.25;
          }
          return { topic: candidate, score };
        })
        .sort((a, b) => b.score - a.score);
      const best = ranked[0];
      const next = ranked[1];
      // A broad or ambiguous question stays out of a nugget rather than being
      // assigned to an unrelated topic merely to increase the displayed count.
      if (!best || best.score < 0.12 || (next && best.score - next.score < 0.025)) continue;
      topic = best.topic;
    }

    const paras = topic.paras.filter((p) => p.kind === "paragraph");
    if (paras.length === 0) continue;
    const rankedPages = paras
      .map((p) => {
        const headingScore = overlap(qTokens, comparableTokens(p.heading ?? "")) * 0.8;
        const contentScore = overlap(qTokens, comparableTokens(pageText(p)));
        return { para: p, score: Math.max(headingScore, contentScore) };
      })
      .sort((a, b) => b.score - a.score);
    const bestPage = rankedPages[0];
    const nextPage = rankedPages[1];
    // Headings, body text and figure captions are considered together. If the
    // best page is still weak or tied with another page, keep the question
    // unassigned rather than attaching it to the section's final paragraph.
    if (
      !bestPage ||
      bestPage.score < 0.14 ||
      (nextPage && bestPage.score - nextPage.score < 0.025)
    ) continue;
    bestPage.para.questions.push(q);
    seen.add(q.key);
  }

  // Flatten into the linear step list the player walks through.
  // Drop repeats: the same question can arrive from both sources or sit in the
  // bank more than once, which used to show up 3x in a row during revision.
  const seenText = new Set<string>();
  for (const t of topics) {
    for (const p of t.paras) {
      p.questions = p.questions.filter((q) => {
        const sig = questionSignature(q);
        if (!sig || seenText.has(sig)) return false;
        seenText.add(sig);
        return true;
      });
    }
  }

  for (const t of topics) {
    t.steps = [];
    for (const p of t.paras) {
      t.steps.push({ kind: "para", para: p, index: t.steps.length });
      for (const q of p.questions)
        t.steps.push({ kind: "question", para: p, question: q, index: t.steps.length });
    }
    t.paraCount = t.paras.filter((p) => p.kind === "paragraph").length;
    t.questionCount = t.paras.reduce((n, p) => n + p.questions.length, 0);
  }
}

/* ------------------------ page-wise NCERT questions --------------------- */
//
// Extra question set: NeetBuddy's page-wise NCERT Biology questions, stored as
// static JSON under /ncert/pagewise/. Each question is tied to an NCERT page;
// a whole page is first matched to the closest topic (section) of the chapter,
// then every question goes to the closest paragraph inside that topic.
// Ids live at 1,000,000,000+ so they never collide with bank/PYQ ids.

type PageWiseQuestion = {
  id: number;
  pyq: string | null;
  year: number | null;
  type: string;
  q: string;
  o: string[];
  a: number;
  e: string | null;
};
type PageWisePage = { pg: number; title: string; desc: string; questions: PageWiseQuestion[] };
type PageWiseChapter = { id: string; title: string; pages: PageWisePage[] };
type PageWiseIndex = { chapters: { id: string; title: string; file: string; count: number }[] };

const PAGEWISE_BASE = "/ncert/pagewise";
let pageWiseIndexPromise: Promise<PageWiseIndex | null> | null = null;

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: "force-cache" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function getPageWiseChapter(chapter: BookChapter): Promise<PageWiseChapter | null> {
  if (chapter.subject && !/bio/i.test(String(chapter.subject))) return null;
  pageWiseIndexPromise ??= fetchJson<PageWiseIndex>(`${PAGEWISE_BASE}/index.json`);
  const index = await pageWiseIndexPromise;
  if (!index?.chapters?.length) {
    pageWiseIndexPromise = null;
    return null;
  }
  const want = normName(chapter.title);
  const wantSlug = normName(chapter.slug ?? "");
  let hit =
    index.chapters.find((c) => normName(c.title) === want) ??
    index.chapters.find((c) => wantSlug && normName(c.title) === wantSlug);
  if (!hit) {
    const ranked = index.chapters
      .map((c) => ({
        c,
        score: Math.max(labelSimilarity(c.title, chapter.title), labelSimilarity(c.title, chapter.slug ?? "")),
      }))
      .sort((a, b) => b.score - a.score);
    if (ranked[0] && ranked[0].score >= 0.6 && (!ranked[1] || ranked[0].score > ranked[1].score))
      hit = ranked[0].c;
  }
  if (!hit) return null;
  return fetchJson<PageWiseChapter>(`${PAGEWISE_BASE}/${hit.file}`);
}

function pageWiseToQuestion(q: PageWiseQuestion): KeyPointQuestion {
  const options = q.o.map((text, i) => ({ key: LETTERS[i] ?? String(i + 1), text }));
  return {
    key: `${q.pyq ? "pyq" : "qb"}:${q.id}`,
    source: q.pyq ? "pyq" : "qb",
    id: q.id,
    question: q.pyq ? `${q.q}<br><i>(${q.pyq})</i>` : q.q,
    options,
    correctKey: options[q.a]?.key ?? null,
    explanation: q.e,
    imageUrl: null,
    explanationImageUrl: null,
    difficulty: null,
    year: q.year,
  };
}

/** Adds the page-wise questions to the chapter's paragraphs (never drops one). */
async function attachPageWiseQuestions(chapter: BookChapter, topics: KeyPointTopic[]) {
  const data = await getPageWiseChapter(chapter).catch(() => null);
  if (!data?.pages?.length) return;

  const candidates = topics.filter((t) => t.paras.some((p) => p.kind === "paragraph"));
  if (!candidates.length) return;
  const topicBag = new Map<string, Set<string>>();
  for (const t of candidates) {
    const bag = new Set<string>(comparableTokens(t.title));
    for (const p of t.paras) if (p.kind === "paragraph") for (const w of comparableTokens(pageText(p))) bag.add(w);
    topicBag.set(t.key, bag);
  }
  const paraTokens = new Map<KeyPointPara, Set<string>>();
  const tokensOfPara = (p: KeyPointPara) => {
    let t = paraTokens.get(p);
    if (!t) {
      t = comparableTokens(pageText(p));
      paraTokens.set(p, t);
    }
    return t;
  };

  let prevIndex = 0;
  for (const page of data.pages) {
    const pageTokens = comparableTokens(
      [page.title, page.desc, ...page.questions.map((q) => `${q.q} ${q.o.join(" ")} ${q.e ?? ""}`)].join(" "),
    );
    // NCERT pages run in order, so lean slightly toward the topic the
    // previous page landed in or the one right after it.
    const ranked = candidates
      .map((t, i) => {
        let score = overlap(pageTokens, topicBag.get(t.key)!);
        if (t.key === "intro") score *= 0.6;
        if (i === prevIndex || i === prevIndex + 1) score *= 1.15;
        return { t, i, score };
      })
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    const topic = best.t;
    if (best.score > 0) prevIndex = best.i;
    const paras = topic.paras.filter((p) => p.kind === "paragraph");
    const headerTokens = comparableTokens(`${page.title} ${page.desc}`);

    for (const raw of page.questions) {
      const q = pageWiseToQuestion(raw);
      const qTokens = comparableTokens(`${raw.q} ${raw.o.join(" ")} ${raw.e ?? ""}`);
      let target = paras[0];
      let top = -1;
      for (const p of paras) {
        const pt = tokensOfPara(p);
        const score = overlap(qTokens, pt) + 0.3 * overlap(headerTokens, pt);
        if (score > top) {
          top = score;
          target = p;
        }
      }
      target.questions.push(q);
    }
  }
}

/** Everything the Key Points page needs for one chapter. */
export async function getChapterKeyPoints(slug: string): Promise<ChapterKeyPoints> {
  const bookData = await getBookChapter(slug);
  if (!bookData) {
    throw new Error(`Chapter "${slug}" could not be loaded. Please choose another chapter.`);
  }
  const { chapter, blocks } = bookData;
  const topics = buildTopics(blocks);

  const allPyqIds = blocks.flatMap((b) => b.pyq_ids ?? []);
  const pyqs = await getBookPyqs(allPyqIds);
  const pyqById = new Map(pyqs.map((p) => [Number(p.unique_id), pyqToQuestion(p)]));
  const pyqsByBlock = new Map<number, KeyPointQuestion[]>();
  for (const b of blocks) {
    const list = (b.pyq_ids ?? [])
      .map((id) => pyqById.get(Number(id)))
      .filter((q): q is KeyPointQuestion => !!q);
    if (list.length) pyqsByBlock.set(b.id, list);
  }

  let qb: { rows: QbRow[]; topics: { id: number; name: string }[] } = { rows: [], topics: [] };
  const qbChapterId = await fetchQbChapterId(chapter);
  if (qbChapterId != null) {
    try {
      qb = await fetchQbQuestions(qbChapterId);
    } catch {
      qb = { rows: [], topics: [] };
    }
  }

  await attachPageWiseQuestions(chapter, topics);
  assignQuestions(topics, pyqsByBlock, qb);
  const questionTotal = topics.reduce((n, t) => n + t.questionCount, 0);
  return { chapter, topics, questionTotal };
}

/* ------------------------- answers and progress ------------------------ */

export type KeyPointAnswer = {
  chapter_slug: string;
  topic_key: string;
  block_id: number | null;
  source: QuestionSource;
  question_id: number;
  selected: string | null;
  is_correct: boolean;
  skipped: boolean;
  time_ms: number | null;
  answered_at: string;
};

/** Append one attempt (history is kept so revision runs show up too). */
export async function saveKeyPointAnswer(input: {
  userId: string | null | undefined;
  chapterSlug: string;
  topicKey: string;
  blockId: number | null;
  question: KeyPointQuestion;
  selected: string | null;
  isCorrect: boolean;
  skipped: boolean;
  timeMs: number | null;
}): Promise<void> {
  if (!input.userId) return;
  await apiPost("keypoint_answer", {
    chapter_slug: input.chapterSlug,
    topic_key: input.topicKey,
    block_id: input.blockId,
    source: input.question.source,
    question_id: input.question.id,
    selected: input.selected,
    is_correct: input.isCorrect,
    skipped: input.skipped,
    time_ms: input.timeMs,
  });
}

export async function saveKeyPointProgress(input: {
  userId: string | null | undefined;
  chapterSlug: string;
  topicKey: string;
  stepIndex: number;
  stepsTotal: number;
  completed: boolean;
}): Promise<void> {
  if (!input.userId) return;
  await apiPost("keypoint_progress_save", {
    chapter_slug: input.chapterSlug,
    topic_key: input.topicKey,
    step_index: input.stepIndex,
    steps_total: input.stepsTotal,
    completed: input.completed,
  });
}

export type TopicProgress = {
  topic_key: string;
  step_index: number;
  steps_total: number;
  completed: boolean;
};

/** topic_key -> saved position, for one chapter. */
export async function getChapterProgress(
  _userId: string,
  chapterSlug: string,
): Promise<Record<string, TopicProgress>> {
  const data = await apiGet<{ progress?: TopicProgress[] }>(
    { action: "keypoint_progress", chapter_slug: chapterSlug },
    {},
  );
  const out: Record<string, TopicProgress> = {};
  for (const r of data.progress ?? []) out[r.topic_key] = r;
  return out;
}

/** Every chapter's attempted-question count, for the chapter list. */
export async function getKeyPointChapterStats(
  _userId: string,
): Promise<Record<string, { attempted: number; correct: number }>> {
  const data = await apiGet<{
    stats?: Record<string, { attempted: number; correct: number }>;
  }>({ action: "keypoint_stats" }, {});
  return data.stats ?? {};
}

/** Raw attempts for one chapter — powers the analytics view. */
export async function getChapterAnswers(
  _userId: string,
  chapterSlug: string,
): Promise<KeyPointAnswer[]> {
  const data = await apiGet<{ answers?: KeyPointAnswer[] }>(
    { action: "keypoint_answers", chapter_slug: chapterSlug },
    {},
  );
  return data.answers ?? [];
}
