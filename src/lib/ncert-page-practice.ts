// NCERT Page Practice — page-wise NCERT Biology and Chemistry questions.
//
// Content comes from /api/ncert-pages.php (Hostinger MySQL, ncert_pp_* tables)
// and falls back to the static JSON shipped in /api/ncert-pages/ so the
// feature keeps working even if the PHP API is down.
// Images are read from the upstream neetbuddy-media repo
// (harshitraj4767-byte/neetbuddy-media, where they were uploaded):
//   ncert/pages/<file>-pNN.jpg  — NCERT page scans
//   ncert/fig/<name>.jpg        — diagram questions
const NCERT_MEDIA_BASE = "https://raw.githubusercontent.com/harshitraj4767-byte/neetbuddy-media/main";
const mediaAsset = (path: string) => `${NCERT_MEDIA_BASE}/${path.replace(/^\/+/, "")}`;

const API = "/api/ncert-pages.php";
const STATIC = "/api/ncert-pages";
const LOCAL_KEY = "nb-ncert-pages-v1";

export type SourceBox = { p: number; b: [number, number, number, number][] };

export type PPQuestion = {
  id: string;
  /** Question format, e.g. Single, Match, Diagram, Assertion–Reason. */
  k: string;
  q: string;
  o: string[];
  a: number;
  e: string;
  pyq?: string;
  img?: string;
  src?: SourceBox;
};

export type PPPage = { pg: number; title: string; desc: string; qs: PPQuestion[] };

export type PPSubject = "biology" | "chemistry";

export type PPChapterMeta = {
  id: string;
  /** Missing on older Biology entries, which count as biology. */
  subject?: PPSubject;
  cls: number;
  ch: number;
  ord: number;
  title: string;
  file: string;
  off: number;
  pdf: string | null;
  pages: number;
  questions: number;
  pyqs: number;
};

export type PPChapter = PPChapterMeta & { secs: PPPage[] };

export type PPProgress = {
  /** question id -> selected option index */
  attempts: Record<string, number>;
  bookmarks: string[];
};

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) return null;
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("json")) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function subjectOf(c: Pick<PPChapterMeta, "id" | "subject">): PPSubject {
  return c.subject ?? (c.id.startsWith("ch") ? "chemistry" : "biology");
}

export async function listPPChapters(): Promise<PPChapterMeta[]> {
  const [api, chem] = await Promise.all([
    getJson<{ chapters?: PPChapterMeta[] }>(`${API}?action=chapters`),
    // Chemistry is shipped as static JSON (index-chem.json + ch11-N / ch12-N).
    getJson<{ chapters?: PPChapterMeta[] }>(`${STATIC}/index-chem.json`),
  ]);
  let base = api?.chapters ?? [];
  if (!base.length) {
    const local = await getJson<{ chapters?: PPChapterMeta[] }>(`${STATIC}/index.json`);
    base = local?.chapters ?? [];
  }
  const seen = new Set(base.map((c) => c.id));
  const all = [...base, ...(chem?.chapters ?? []).filter((c) => !seen.has(c.id))];
  if (all.length) return all;
  throw new Error("Could not load chapters. Check your connection and try again.");
}

export async function getPPChapter(id: string): Promise<PPChapter> {
  const api = await getJson<PPChapter>(`${API}?action=chapter&id=${encodeURIComponent(id)}`);
  if (api?.secs?.length) return api;
  const local = await getJson<PPChapter>(`${STATIC}/${encodeURIComponent(id)}.json`);
  if (local?.secs?.length) return local;
  throw new Error("Could not load this chapter. Check your connection and try again.");
}

/* ------------------------------ images ------------------------------ */

/**
 * NCERT page scans are served from the jsDelivr CDN, out of the `media` branch
 * of harshitraj4767-byte/neetbuddy-media (kept out of the app code repo and
 * untouched by the main-branch sync).
 */
const NCERT_PAGES_CDN = "https://cdn.jsdelivr.net/gh/harshitraj4767-byte/neetbuddy-media@media";

/** NCERT page scan for a book page number, e.g. ncert/pages/kebo101-p03.jpg. */
export function pageImageUrl(ch: Pick<PPChapterMeta, "file" | "off">, pg: number): string {
  const n = String(Math.max(pg - (ch.off ?? 0), 1)).padStart(2, "0");
  return `${NCERT_PAGES_CDN}/ncert/pages/${ch.file}-p${n}.jpg`;
}

/** Diagram image used by a question, e.g. ncert/fig/c1-fig1-1.jpg. */
export function figureUrl(img: string): string {
  return mediaAsset(`ncert/fig/${img.replace(/^fig\//, "")}`);
}

/* ----------------------------- progress ----------------------------- */

function readLocal(): PPProgress {
  if (typeof window === "undefined") return { attempts: {}, bookmarks: [] };
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "null");
    return {
      attempts: raw?.attempts && typeof raw.attempts === "object" ? raw.attempts : {},
      bookmarks: Array.isArray(raw?.bookmarks) ? raw.bookmarks : [],
    };
  } catch {
    return { attempts: {}, bookmarks: [] };
  }
}

function writeLocal(p: PPProgress) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(p));
  } catch {
    /* storage full or blocked — progress still lives in memory */
  }
}

/** Local progress merged with the signed-in user's saved progress (server wins). */
export async function loadPPProgress(signedIn: boolean): Promise<PPProgress> {
  const local = readLocal();
  if (!signedIn) return local;
  const remote = await getJson<{ signed_in?: boolean; attempts?: Record<string, number>; bookmarks?: string[] }>(
    `${API}?action=progress`,
  );
  if (!remote?.signed_in) return local;
  const merged: PPProgress = {
    attempts: { ...local.attempts, ...(remote.attempts ?? {}) },
    bookmarks: Array.from(new Set([...(remote.bookmarks ?? []), ...local.bookmarks])),
  };
  writeLocal(merged);
  return merged;
}

async function post(action: string, body: unknown) {
  try {
    await fetch(`${API}?action=${action}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    /* offline — local copy is kept and re-sent on the next answer */
  }
}

export function saveLocalProgress(p: PPProgress) {
  writeLocal(p);
}

export function syncAnswer(signedIn: boolean, chapterId: string, q: PPQuestion, selected: number) {
  if (!signedIn) return;
  void post("answer", { chapter_id: chapterId, question_id: q.id, selected, is_correct: selected === q.a });
}

export function syncBookmark(signedIn: boolean, chapterId: string, questionId: string, on: boolean) {
  if (!signedIn) return;
  void post("bookmark", { chapter_id: chapterId, question_id: questionId, on });
}

export function syncReset(signedIn: boolean, chapterId: string) {
  if (!signedIn) return;
  void post("reset", { chapter_id: chapterId });
}

/** Chapter id a question belongs to ("c11-1:p3:0" -> "c11-1"). */
export function chapterOf(questionId: string): string {
  return questionId.split(":")[0] ?? "";
}

/* --------------------------- chapter text --------------------------- */

/**
 * Chapter ids → slug of the same chapter in the NCERT section's book text
 * (Highlighted NCERT, /api/ncert.php?action=book_chapter). Explicit because a
 * few titles differ between the two sources.
 */
const BOOK_SLUGS: Record<string, string> = {
  "c11-1": "biology-the-living-world",
  "c11-2": "biology-biological-classification",
  "c11-3": "biology-plant-kingdom",
  "c11-4": "biology-animal-kingdom",
  "c11-5": "biology-morphology-of-flowering-plants",
  "c11-6": "biology-anatomy-of-flowering-plants",
  "c11-7": "biology-structural-organisation-in-animals",
  "c11-8": "biology-cell-the-unit-of-life",
  "c11-9": "biology-biomolecules",
  "c11-10": "biology-cell-cycle-and-cell-division",
  "c11-11": "biology-photosynthesis-in-higher-plants",
  "c11-12": "biology-respiration-in-plants",
  "c11-13": "biology-plant-growth-and-development",
  "c11-14": "biology-breathing-and-exchange-of-gases",
  "c11-15": "biology-body-fluids-and-circulation",
  "c11-16": "biology-excretory-products-and-its-elimination",
  "c11-17": "biology-locomotion-and-movement",
  "c11-18": "biology-neural-control-and-coordination",
  "c11-19": "biology-chemical-coordination-and-integration",
  "c12-1": "biology-sexual-reproduction-in-flowering-plants",
  "c12-2": "biology-human-reproduction",
  "c12-3": "biology-reproductive-health",
  "c12-4": "biology-principles-of-inheritance-and-variation",
  "c12-5": "biology-molecular-basis-of-inheritance",
  "c12-6": "biology-evolution",
  "c12-7": "biology-human-health-and-disease",
  "c12-8": "biology-microbes-in-human-welfare",
  "c12-9": "biology-biotechnology-principles-and-processes",
  "c12-10": "biology-biotechnology-applications",
  "c12-11": "biology-organisms-and-population",
  "c12-12": "biology-ecosystem",
  "c12-13": "biology-biodiversity",
};

export function bookSlugFor(chapterId: string): string | null {
  return BOOK_SLUGS[chapterId] ?? null;
}
