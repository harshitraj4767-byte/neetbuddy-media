import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileText,
  ImageOff,
  Loader2,
  MapPin,
  RotateCcw,
  ScanLine,
  X,
} from "lucide-react";
import { PageShell } from "@/components/page-shell";
import { HubHero } from "@/components/nav-tiles";
import { SafeRichText } from "@/components/safe-rich-text";
import { useAuth } from "@/hooks/use-auth";
import { publicMediaAsset } from "@/lib/media-assets";
import { cn } from "@/lib/utils";
import { getBookChapter, resolveBookImage, runImageSrc, runsOf, type BookBlock } from "@/lib/ncert-book";
import {
  chapterOf,
  figureUrl,
  getPPChapter,
  listPPChapters,
  subjectOf,
  type PPSubject,
  loadPPProgress,
  pageImageUrl,
  saveLocalProgress,
  syncAnswer,
  syncBookmark,
  syncReset,
  type PPChapter,
  type PPChapterMeta,
  type PPProgress,
  type PPQuestion,
  type SourceBox,
  bookSlugFor,
} from "@/lib/ncert-page-practice";

export const Route = createFileRoute("/ncert-pages")({
  head: () => ({
    meta: [
      { title: "NCERT Page Practice — Neet Buddy" },
      {
        name: "description",
        content:
          "Practice NEET Biology and Chemistry page by page: every NCERT page with its own questions, PYQs and the exact NCERT line each answer comes from.",
      },
      { property: "og:title", content: "NCERT Page Practice — Neet Buddy" },
      {
        property: "og:description",
        content: "Page-wise NCERT Biology and Chemistry questions with PYQs and source-line highlights.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (s: Record<string, unknown>) => ({
    ch: typeof s.ch === "string" && /^ch?1[12]-\d{1,2}$/.test(s.ch) ? s.ch : undefined,
    pg: s.pg != null && Number.isFinite(Number(s.pg)) ? Number(s.pg) : undefined,
  }),
  component: NcertPagesRoute,
});

const LETTERS = ["a", "b", "c", "d"];
type Filter = "all" | "pyq" | "un" | "wrong" | "bm";

/* ------------------------------------------------------------------ */
/* shared progress hook                                                */
/* ------------------------------------------------------------------ */

function useProgress() {
  const { user } = useAuth();
  const signedIn = !!user;
  const [p, setP] = useState<PPProgress>({ attempts: {}, bookmarks: [] });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    loadPPProgress(signedIn).then((v) => {
      if (live) {
        setP(v);
        setReady(true);
      }
    });
    return () => {
      live = false;
    };
  }, [signedIn]);

  const update = useCallback((fn: (prev: PPProgress) => PPProgress) => {
    setP((prev) => {
      const next = fn(prev);
      saveLocalProgress(next);
      return next;
    });
  }, []);

  return { p, ready, update, signedIn };
}

function NcertPagesRoute() {
  const { ch } = Route.useSearch();
  return ch ? <ChapterPlayer chapterId={ch} /> : <ChapterHub />;
}

/* ------------------------------------------------------------------ */
/* hub: chapter list                                                   */
/* ------------------------------------------------------------------ */

function ChapterHub() {
  const [cls, setCls] = useState<11 | 12>(11);
  const [subject, setSubjectState] = useState<PPSubject>("biology");
  useEffect(() => {
    try {
      if (sessionStorage.getItem("nb-ncert-pages-subject") === "chemistry") setSubjectState("chemistry");
    } catch {
      /* storage blocked */
    }
  }, []);
  const setSubject = (sj: PPSubject) => {
    setSubjectState(sj);
    try {
      sessionStorage.setItem("nb-ncert-pages-subject", sj);
    } catch {
      /* storage blocked */
    }
  };
  const { p } = useProgress();
  const q = useQuery({ queryKey: ["ncert-pages", "chapters"], queryFn: listPPChapters, staleTime: 1000 * 60 * 30 });

  const allChapters = q.data ?? [];
  const chapters = allChapters.filter((c) => subjectOf(c) === subject);
  const totals = useMemo(
    () => ({
      chapters: chapters.length,
      questions: chapters.reduce((n, c) => n + c.questions, 0),
      pyqs: chapters.reduce((n, c) => n + c.pyqs, 0),
    }),
    [chapters],
  );

  const doneByChapter = useMemo(() => {
    const out: Record<string, number> = {};
    for (const id of Object.keys(p.attempts)) {
      const c = chapterOf(id);
      out[c] = (out[c] ?? 0) + 1;
    }
    return out;
  }, [p.attempts]);

  const shown = chapters.filter((c) => c.cls === cls);
  const subjectName = subject === "chemistry" ? "Chemistry" : "Biology";

  return (
    <PageShell>
      <HubHero
        eyebrow="Books"
        title="NCERT Page"
        highlight="Practice"
        description={`Every NCERT ${subjectName} page with its own questions. Answer, then see the exact NCERT line it came from.`}
        Icon={FileText}
        accent="blue"
        variant="banner"
        image={publicMediaAsset("illustrations/i3d-highlighted-ncert.png")}
        imageAlt="Highlighted NCERT page illustration"
      >
        {totals.chapters > 0 && (
          <>
            <Chip>{totals.chapters} chapters</Chip>
            <Chip>{totals.questions.toLocaleString()} questions</Chip>
            <Chip>{totals.pyqs.toLocaleString()} PYQs</Chip>
          </>
        )}
      </HubHero>

      <div className="mb-3 mr-3 inline-flex rounded-full border bg-card p-1 shadow-soft">
        {(["biology", "chemistry"] as const).map((sj) => (
          <button
            key={sj}
            type="button"
            onClick={() => setSubject(sj)}
            className={cn(
              "rounded-full px-5 py-2 text-sm font-semibold transition",
              subject === sj ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {sj === "chemistry" ? "Chemistry" : "Biology"}
          </button>
        ))}
      </div>

      <div className="mb-4 inline-flex rounded-full border bg-card p-1 shadow-soft">
        {([11, 12] as const).map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setCls(c)}
            className={cn(
              "rounded-full px-5 py-2 text-sm font-semibold transition",
              cls === c ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            Class {c}
          </button>
        ))}
      </div>

      {q.isPending && (
        <div className="flex justify-center py-20">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      )}
      {q.isError && (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-6 text-center text-sm text-destructive">
          {(q.error as Error).message}
          <button onClick={() => q.refetch()} className="ml-2 font-semibold underline">
            Retry
          </button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((c) => (
          <ChapterCard key={c.id} c={c} done={doneByChapter[c.id] ?? 0} />
        ))}
      </div>
    </PageShell>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-full border border-white/50 bg-white/60 px-3 py-1 text-xs font-semibold text-foreground backdrop-blur dark:border-white/10 dark:bg-white/10">
      {children}
    </span>
  );
}

function ChapterCard({ c, done }: { c: PPChapterMeta; done: number }) {
  const pct = c.questions ? Math.min(100, Math.round((done / c.questions) * 100)) : 0;
  return (
    <Link
      to="/ncert-pages"
      search={{ ch: c.id, pg: undefined }}
      className="group flex flex-col gap-3 rounded-2xl border border-border/70 bg-card/80 p-4 shadow-soft transition hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-indigo-500 text-sm font-extrabold text-white shadow">
          {c.ch}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Class {c.cls} · Chapter {c.ch}
          </div>
          <div className="font-bold leading-snug">{c.title}</div>
        </div>
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5" />
      </div>
      <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold text-muted-foreground">
        <span className="rounded-full bg-secondary px-2 py-0.5">{c.pages} pages</span>
        <span className="rounded-full bg-secondary px-2 py-0.5">{c.questions} Qs</span>
        {c.pyqs > 0 && (
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-700 dark:text-amber-300">{c.pyqs} PYQs</span>
        )}
      </div>
      <div>
        <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          {done > 0 ? `${done}/${c.questions} attempted` : "Not started"}
        </div>
      </div>
    </Link>
  );
}

/* ------------------------------------------------------------------ */
/* player: one chapter, page by page                                   */
/* ------------------------------------------------------------------ */

function ChapterPlayer({ chapterId }: { chapterId: string }) {
  const { pg } = Route.useSearch();
  const navigate = useNavigate({ from: "/ncert-pages" });
  const { p, update, signedIn } = useProgress();
  const q = useQuery({
    queryKey: ["ncert-pages", "chapter", chapterId],
    queryFn: () => getPPChapter(chapterId),
    staleTime: 1000 * 60 * 30,
  });
  const chapter = q.data;

  const pageIndex = useMemo(() => {
    if (!chapter) return 0;
    const i = chapter.secs.findIndex((s) => s.pg === pg);
    return i >= 0 ? i : 0;
  }, [chapter, pg]);
  const page = chapter?.secs[pageIndex];

  const [filter, setFilter] = useState<Filter>("all");
  const [highlight, setHighlight] = useState<{ box: SourceBox; wrong: boolean } | null>(null);
  const [mobileTab, setMobileTab] = useState<"qs" | "page">("qs");
  // Collapsible questions (like NCERT Key Points): first question open by default.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggleQ = (id: string) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  // The header is fixed (body overflow rules break position: sticky), so a
  // spacer of the same height keeps content from sliding under it.
  const headerRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const [headerH, setHeaderH] = useState(150);
  // The footer is fixed too; its real height keeps the split panes above it.
  const footerRef = useRef<HTMLElement>(null);
  const [footerH, setFooterH] = useState(64);
  useEffect(() => {
    const el = headerRef.current;
    const ft = footerRef.current;
    const sync = () => {
      if (el) setHeaderH(el.offsetHeight);
      if (ft) setFooterH(ft.offsetHeight);
    };
    sync();
    const ro = new ResizeObserver(sync);
    if (el) ro.observe(el);
    if (ft) ro.observe(ft);
    return () => ro.disconnect();
  }, [chapter]);

  useEffect(() => {
    setHighlight(null);
    setFilter("all");
    const first = chapter?.secs[pageIndex]?.qs[0];
    setExpanded(first ? { [first.id]: true } : {});
    window.scrollTo({ top: 0 });
    listRef.current?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIndex, chapterId, !!chapter]);

  const goPage = (i: number) => {
    if (!chapter) return;
    const s = chapter.secs[Math.max(0, Math.min(chapter.secs.length - 1, i))];
    navigate({ search: { ch: chapterId, pg: s.pg }, replace: true });
  };

  const bm = useMemo(() => new Set(p.bookmarks), [p.bookmarks]);

  const stats = useMemo(() => {
    let total = 0,
      done = 0,
      right = 0;
    for (const s of chapter?.secs ?? [])
      for (const x of s.qs) {
        total++;
        const a = p.attempts[x.id];
        if (a !== undefined) {
          done++;
          if (a === x.a) right++;
        }
      }
    return { total, done, right, wrong: done - right };
  }, [chapter, p.attempts]);

  const answer = (x: PPQuestion, j: number) => {
    if (p.attempts[x.id] !== undefined) return;
    update((prev) => ({ ...prev, attempts: { ...prev.attempts, [x.id]: j } }));
    syncAnswer(signedIn, chapterId, x, j);
    if (x.src) setHighlight({ box: x.src, wrong: j !== x.a });
  };

  const toggleBm = (x: PPQuestion) => {
    const on = !bm.has(x.id);
    update((prev) => ({
      ...prev,
      bookmarks: on ? [...prev.bookmarks, x.id] : prev.bookmarks.filter((b) => b !== x.id),
    }));
    syncBookmark(signedIn, chapterId, x.id, on);
  };

  const resetChapter = () => {
    if (!chapter) return;
    if (!window.confirm("Clear all your answers in this chapter?")) return;
    const ids = new Set(chapter.secs.flatMap((s) => s.qs.map((x) => x.id)));
    update((prev) => ({
      ...prev,
      attempts: Object.fromEntries(Object.entries(prev.attempts).filter(([k]) => !ids.has(k))),
    }));
    syncReset(signedIn, chapterId);
    setHighlight(null);
  };

  const showSource = (x: PPQuestion) => {
    if (!x.src) return;
    setHighlight({ box: x.src, wrong: p.attempts[x.id] !== undefined && p.attempts[x.id] !== x.a });
    setMobileTab("page");
  };

  const counts = useMemo(() => {
    const c = { all: 0, pyq: 0, un: 0, wrong: 0, bm: 0 };
    for (const x of page?.qs ?? []) {
      c.all++;
      const a = p.attempts[x.id];
      if (a === undefined) c.un++;
      else if (a !== x.a) c.wrong++;
      if (x.pyq) c.pyq++;
      if (bm.has(x.id)) c.bm++;
    }
    return c;
  }, [page, p.attempts, bm]);

  const visible = (page?.qs ?? []).filter((x) => {
    const a = p.attempts[x.id];
    if (filter === "pyq") return !!x.pyq;
    if (filter === "un") return a === undefined;
    if (filter === "wrong") return a !== undefined && a !== x.a;
    if (filter === "bm") return bm.has(x.id);
    return true;
  });

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {/* top bar */}
      <header ref={headerRef} className="fixed inset-x-0 top-0 z-30 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1500px] items-center gap-2 px-3 py-2.5 sm:px-5">
          <Link
            to="/ncert-pages"
            search={{ ch: undefined, pg: undefined }}
            aria-label="All chapters"
            className="-ml-1 rounded-full p-1.5 transition hover:bg-secondary"
          >
            <ChevronLeft className="h-6 w-6" />
          </Link>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {chapter ? `Class ${chapter.cls} · Ch ${chapter.ch}` : "NCERT Page Practice"}
            </div>
            <h1 className="truncate text-base font-bold leading-tight sm:text-lg">{chapter?.title ?? "Loading…"}</h1>
          </div>
          <div className="hidden items-center gap-1.5 sm:flex">
            <Stat label="Done" value={`${stats.done}/${stats.total}`} />
            <Stat label="Right" value={stats.right} tone="ok" />
            <Stat label="Wrong" value={stats.wrong} tone="bad" />
          </div>
          <button
            type="button"
            onClick={resetChapter}
            aria-label="Reset chapter"
            title="Reset chapter"
            className="rounded-full p-2 text-muted-foreground transition hover:bg-secondary hover:text-foreground"
          >
            <RotateCcw className="h-4.5 w-4.5" />
          </button>
        </div>
        <div className="mx-auto max-w-[1500px] px-3 sm:px-5">
          <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-500"
              style={{ width: `${stats.total ? (stats.done / stats.total) * 100 : 0}%` }}
            />
          </div>
        </div>
        {/* mobile tabs */}
        {chapter && (
          <div className="flex border-t lg:hidden">
            {(["qs", "page"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setMobileTab(t)}
                className={cn(
                  "flex-1 py-2 text-sm font-semibold transition",
                  mobileTab === t ? "border-b-2 border-primary text-primary" : "text-muted-foreground",
                )}
              >
                {t === "qs" ? `Questions (${page?.qs.length ?? 0})` : "NCERT page"}
              </button>
            ))}
          </div>
        )}
      </header>

      <div aria-hidden style={{ height: headerH }} />

      {q.isPending && (
        <div className="flex flex-1 justify-center py-24">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      )}
      {q.isError && (
        <div className="mx-auto mt-10 max-w-md rounded-2xl border border-destructive/30 bg-destructive/5 p-6 text-center text-sm text-destructive">
          {(q.error as Error).message}
          <button onClick={() => q.refetch()} className="ml-2 font-semibold underline">
            Retry
          </button>
        </div>
      )}

      {chapter && page && (
        <main
          style={{ ["--pp-h" as string]: `${headerH + footerH}px` }}
          className="mx-auto grid w-full max-w-[1500px] flex-1 gap-5 px-3 pb-28 pt-4 sm:px-5 lg:h-[calc(100dvh-var(--pp-h))] lg:max-h-[calc(100dvh-var(--pp-h))] lg:flex-none lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden lg:pb-3"
        >
          {/* NCERT page */}
          <section className={cn("min-w-0 lg:block lg:h-full lg:min-h-0 lg:overflow-hidden", mobileTab === "page" ? "block" : "hidden")}>
            <div className="lg:h-full lg:min-h-0">
              <NcertPageView
                chapter={chapter}
                pg={highlight?.box.p ?? page.pg}
                sectionPg={page.pg}
                topic={page.title}
                position={pageIndex / Math.max(1, chapter.secs.length - 1)}
                highlight={highlight}
                onClear={() => setHighlight(null)}
              />
            </div>
          </section>

          {/* questions */}
          <section
            ref={listRef}
            className={cn("min-w-0 lg:block lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pb-8 lg:pr-1", mobileTab === "qs" ? "block" : "hidden")}
          >
            <div className="mb-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-primary">NCERT page {page.pg}</div>
              <h2 className="mt-0.5 text-xl font-extrabold leading-tight tracking-tight sm:text-2xl">{page.title}</h2>
              {page.desc && <p className="mt-1 text-sm text-muted-foreground">{page.desc}</p>}
            </div>

            <div className="mb-4 flex flex-wrap gap-1.5">
              {(
                [
                  ["all", "All"],
                  ["pyq", "PYQ"],
                  ["un", "Unattempted"],
                  ["wrong", "Wrong"],
                  ["bm", "Bookmarked"],
                ] as [Filter, string][]
              )
                .filter(([f]) => f !== "pyq" || counts.pyq > 0)
                .map(([f, label]) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-semibold transition",
                      filter === f
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label} <span className="opacity-70">{counts[f]}</span>
                  </button>
                ))}
            </div>

            {visible.length > 0 && (
              <div className="mb-3 flex items-center justify-end gap-2 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setExpanded(Object.fromEntries(visible.map((x) => [x.id, true])))}
                  className="text-primary hover:underline"
                >
                  Expand all
                </button>
                <span className="text-muted-foreground">·</span>
                <button type="button" onClick={() => setExpanded({})} className="text-muted-foreground hover:underline">
                  Collapse all
                </button>
              </div>
            )}

            {visible.length === 0 && (
              <p className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">
                Nothing here for this filter.
              </p>
            )}

            <ol className="space-y-3">
              {visible.map((x) => (
                <QuestionCard
                  key={x.id}
                  n={page.qs.indexOf(x) + 1}
                  x={x}
                  picked={p.attempts[x.id]}
                  bookmarked={bm.has(x.id)}
                  onPick={(j) => answer(x, j)}
                  onBookmark={() => toggleBm(x)}
                  onSource={() => showSource(x)}
                  open={!!expanded[x.id]}
                  onToggle={() => toggleQ(x.id)}
                />
              ))}
            </ol>
          </section>
        </main>
      )}

      {/* footer nav */}
      {chapter && (
        <footer ref={footerRef} className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
          <div className="mx-auto flex max-w-[1500px] items-center gap-3 px-3 py-2.5 sm:px-5">
            <button
              type="button"
              disabled={pageIndex === 0}
              onClick={() => goPage(pageIndex - 1)}
              className="inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-sm font-semibold transition hover:bg-secondary disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" /> Prev
            </button>
            <div className="flex-1 text-center text-xs font-semibold tabular-nums text-muted-foreground">
              Page {pageIndex + 1} of {chapter.secs.length}
              <span className="sm:hidden"> · {stats.done}/{stats.total} done</span>
            </div>
            {pageIndex < chapter.secs.length - 1 ? (
              <button
                type="button"
                onClick={() => goPage(pageIndex + 1)}
                className="inline-flex items-center gap-1 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
              >
                Next <ChevronRight className="h-4 w-4" />
              </button>
            ) : (
              <Link
                to="/ncert-pages"
                search={{ ch: undefined, pg: undefined }}
                className="inline-flex items-center gap-1 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
              >
                Finish
              </Link>
            )}
          </div>
        </footer>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: "ok" | "bad" }) {
  return (
    <div className="min-w-[3.5rem] rounded-lg border bg-card px-2 py-1 text-center">
      <div
        className={cn(
          "text-sm font-extrabold tabular-nums leading-tight",
          tone === "ok" && "text-emerald-600 dark:text-emerald-400",
          tone === "bad" && "text-destructive",
        )}
      >
        {value}
      </div>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* NCERT page image with source-line highlight                         */
/* ------------------------------------------------------------------ */

function NcertPageView({
  chapter,
  pg,
  sectionPg,
  topic,
  position,
  highlight,
  onClear,
}: {
  chapter: PPChapter;
  pg: number;
  sectionPg: number;
  topic: string;
  position: number;
  highlight: { box: SourceBox; wrong: boolean } | null;
  onClear: () => void;
}) {
  const src = pageImageUrl(chapter, pg);
  const [failed, setFailed] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<"scan" | "text">("scan");

  useEffect(() => setFailed(false), [src]);
  // Answering a question always shows the source line on the scan.
  useEffect(() => {
    if (highlight) setView("scan");
  }, [highlight]);

  // Scroll the highlighted line into view.
  useEffect(() => {
    const el = scroller.current;
    const img = imgRef.current;
    if (!el || !img) return;
    const go = () => {
      const top = highlight?.box.b[0] ? highlight.box.b[0][1] * img.clientHeight : 0;
      if (el.scrollHeight > el.clientHeight + 1) {
        // Desktop: the page pane has its own scroll.
        el.scrollTop = Math.max(0, top - el.clientHeight * 0.3);
      } else if (highlight) {
        // Mobile: the page scrolls freely with the window.
        const y = img.getBoundingClientRect().top + window.scrollY + top - window.innerHeight * 0.35;
        window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
      }
    };
    if (img.complete) go();
    else img.onload = go;
  }, [highlight, src]);

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border bg-card shadow-soft lg:h-full lg:min-h-0">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2 text-xs font-semibold">
        <BookOpen className="h-4 w-4 text-primary" />
        <span>{view === "scan" ? `NCERT page ${pg}` : "NCERT chapter text"}</span>
        <div className="ml-auto flex rounded-lg bg-muted p-0.5">
          {(
            [
              ["scan", "Page", ScanLine],
              ["text", "Chapter text", FileText],
            ] as const
          ).map(([v, label, Icon]) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={cn(
                "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition",
                view === v ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>
      {view === "text" ? (
        <ChapterText chapterId={chapter.id} topic={topic} position={position} />
      ) : (
      <>
      {highlight && (
        <div
          className={cn(
            "flex shrink-0 items-center gap-2 px-3 py-2 text-xs font-semibold",
            highlight.wrong
              ? "bg-destructive/10 text-destructive"
              : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
          )}
        >
          <MapPin className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">
            {highlight.wrong ? "Wrong — this is the NCERT line it came from" : "Source line highlighted"}
            {highlight.box.p !== sectionPg && ` · page ${highlight.box.p}`}
          </span>
          <button type="button" onClick={onClear} className="rounded-md px-2 py-0.5 underline">
            {highlight.box.p !== sectionPg ? `Back to page ${sectionPg}` : "Clear"}
          </button>
        </div>
      )}
      <div ref={scroller} className="bg-muted/30 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain">
        {failed ? (
          <div className="flex flex-col items-center gap-2 px-6 py-16 text-center text-sm text-muted-foreground">
            <ImageOff className="h-8 w-8" />
            <p>The scan for this page isn't available yet.</p>
            <button type="button" onClick={() => setView("text")} className="font-semibold text-primary hover:underline">
              Read the chapter text instead
            </button>
          </div>
        ) : (
          <div className="relative">
            <img
              ref={imgRef}
              src={src}
              alt={`NCERT page ${pg}`}
              loading="lazy"
              onError={() => setFailed(true)}
              className="block w-full select-none"
            />
            {highlight &&
              highlight.box.p === pg &&
              highlight.box.b.map((b, i) => (
                <span
                  key={i}
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute rounded-sm mix-blend-multiply",
                    highlight.wrong ? "bg-red-400/45" : "bg-yellow-300/60",
                  )}
                  style={{
                    left: `${b[0] * 100 - 0.5}%`,
                    top: `${b[1] * 100 - 0.3}%`,
                    width: `${(b[2] - b[0]) * 100 + 1}%`,
                    height: `${(b[3] - b[1]) * 100 + 0.6}%`,
                  }}
                />
              ))}
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* chapter text (from the NCERT section's book data)                   */
/* ------------------------------------------------------------------ */

function cleanBookText(s: string): string {
  return s
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?)\]])/g, "$1")
    .replace(/([(\[])\s+/g, "$1");
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

const STOP = new Set(
  "about after also among and are because been being between both but can could does each from have into more most only other over same such than that their them then there these they this those through very what when where which while with would your chapter opening rules unit opener scientist scientists introduction figs".split(" "),
);

/**
 * Block in the chapter text that best matches this page's topic line, so the
 * text opens near where the scanned page is. Section numbers differ between
 * the two NCERT editions, so topic keywords are matched instead, weighted
 * towards the block at the same relative position in the chapter.
 */
function findTopicBlock(blocks: BookBlock[], topic: string, position: number): number {
  const words = Array.from(
    new Set(norm(topic.replace(/\b\d+(\.\d+)*\b/g, " ")).split(" ").filter((w) => w.length > 3 && !STOP.has(w))),
  );
  const n = blocks.length || 1;
  let best = -1;
  let bestScore = 0;
  blocks.forEach((b, i) => {
    const raw = b.type === "heading" ? b.text ?? "" : runsOf(b).map((r) => r.s ?? "").join(" ");
    if (!raw.trim()) return;
    const t = norm(raw);
    let hits = 0;
    for (const w of words) if (t.includes(w)) hits += b.type === "heading" ? 2 : 1;
    if (!hits) return;
    const score = hits - 3 * Math.abs(i / n - position);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

function ChapterText({ chapterId, topic, position }: { chapterId: string; topic: string; position: number }) {
  const navigate = useNavigate();
  const slug = bookSlugFor(chapterId);
  const q = useQuery({
    queryKey: ["ncert-book", "chapter", slug],
    queryFn: () => getBookChapter(slug!),
    enabled: !!slug,
    staleTime: 1000 * 60 * 30,
  });
  const box = useRef<HTMLDivElement>(null);
  const blocks = q.data?.blocks ?? [];
  const target = useMemo(() => findTopicBlock(blocks, topic, position), [blocks, topic, position]);

  useEffect(() => {
    const el = box.current;
    if (!el || target < 0) return;
    const node = el.querySelector<HTMLElement>(`[data-blk="${target}"]`);
    if (!node) return;
    if (el.scrollHeight > el.clientHeight + 1) el.scrollTop = Math.max(0, node.offsetTop - 12);
    else window.scrollTo({ top: Math.max(0, node.getBoundingClientRect().top + window.scrollY - 160) });
    node.classList.add("ring-2", "ring-primary/40", "rounded-lg");
    const t = setTimeout(() => node.classList.remove("ring-2", "ring-primary/40", "rounded-lg"), 2200);
    return () => clearTimeout(t);
  }, [target, q.data]);

  const practise = (ids: number[], blockId: number) =>
    navigate({
      to: "/ncert-practice",
      search: {
        ids: ids.join(","),
        slug: slug ?? undefined,
        block: blockId,
        subject: q.data?.chapter.subject,
        title: q.data?.chapter.title,
      } as never,
    });

  return (
    <div
      ref={box}
      className="relative bg-background px-4 py-3 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain"
    >
      {!slug || q.isError || (q.isFetched && !q.data) ? (
        <p className="py-16 text-center text-sm text-muted-foreground">The chapter text isn't available right now.</p>
      ) : q.isLoading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        blocks.map((b, i) => <BookBlockView key={b.id} block={b} idx={i} onPyq={(ids) => practise(ids, b.id)} />)
      )}
    </div>
  );
}

function BookBlockView({ block, idx, onPyq }: { block: BookBlock; idx: number; onPyq: (ids: number[]) => void }) {
  if (block.type === "heading") {
    const lvl = block.level ?? 2;
    return (
      <h3
        data-blk={idx}
        className={cn(
          "whitespace-pre-line font-bold tracking-tight",
          lvl <= 2 ? "mt-6 text-lg" : "mt-4 text-[15px]",
        )}
      >
        {cleanBookText(block.text ?? "")}
      </h3>
    );
  }
  if (block.type === "image") {
    const src = resolveBookImage(block.image_url);
    return src ? <BookFigure data-blk={idx} src={src} caption={block.text ?? undefined} /> : null;
  }
  const runs = runsOf(block);
  const figs = runs.filter((r) => r.t === "img" && runImageSrc(r));
  const text = runs.filter((r) => r.t !== "img");
  const pyq = block.pyq_ids ?? [];
  const markAll = pyq.length > 0 && !text.some((r) => r.t === "hl" && (r.s ?? "").trim());
  if (!text.some((r) => (r.s ?? "").trim()) && !figs.length) return null;
  return (
    <div data-blk={idx} className="my-2">
      {pyq.length > 0 && (
        <button
          type="button"
          onClick={() => onPyq(pyq)}
          className="mb-1 inline-flex items-center rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300"
        >
          Practise {pyq.length} PYQ{pyq.length > 1 ? "s" : ""} from this line
        </button>
      )}
      <p className="whitespace-pre-line text-[14.5px] leading-[1.8]">
        {text.map((r, i) => {
          if (r.t === "br") return <br key={i} />;
          const s = cleanBookText(r.s ?? "");
          if (!s) return null;
          return r.t === "hl" || markAll ? (
            <mark key={i} className="rounded-[3px] bg-yellow-300/70 px-0.5 text-foreground dark:bg-yellow-400/30">
              {s}
            </mark>
          ) : (
            <span key={i}>{s}</span>
          );
        })}
      </p>
      {figs.map((r, i) => {
        const src = runImageSrc(r);
        return src ? <BookFigure key={i} src={src} /> : null;
      })}
    </div>
  );
}

function BookFigure({ src, caption, ...rest }: { src: string; caption?: string; "data-blk"?: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <figure {...rest} className="my-3 flex flex-col items-center">
      <img
        src={src}
        alt={caption ?? "NCERT diagram"}
        loading="lazy"
        onError={() => setFailed(true)}
        className="max-h-[45vh] w-auto max-w-full rounded-lg border bg-white object-contain"
      />
      {caption && <figcaption className="mt-1 text-center text-xs italic text-muted-foreground">{cleanBookText(caption)}</figcaption>}
    </figure>
  );
}

/* ------------------------------------------------------------------ */
/* question card                                                       */
/* ------------------------------------------------------------------ */

function QuestionCard({
  n,
  x,
  picked,
  bookmarked,
  onPick,
  onBookmark,
  onSource,
  open,
  onToggle,
}: {
  n: number;
  x: PPQuestion;
  picked: number | undefined;
  bookmarked: boolean;
  onPick: (j: number) => void;
  onBookmark: () => void;
  onSource: () => void;
  open: boolean;
  onToggle: () => void;
}) {
  const done = picked !== undefined;
  const right = done && picked === x.a;
  const [figFailed, setFigFailed] = useState(false);

  return (
    <li
      className={cn(
        "overflow-hidden rounded-2xl border bg-card shadow-soft transition",
        done ? (right ? "border-emerald-500/50" : "border-destructive/50") : open && "border-primary/40 ring-1 ring-primary/20",
      )}
    >
      <div className={cn("flex items-center gap-2 px-4 py-3", open && "pb-2")}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
        <span className="text-sm font-extrabold text-muted-foreground">Q{n}</span>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          {x.k}
        </span>
        {x.pyq && (
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
            PYQ · {x.pyq}
          </span>
        )}
        {done && (
          <span
            className={cn(
              "flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold",
              right ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-destructive/10 text-destructive",
            )}
          >
            {right ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
            {right ? "Correct" : "Wrong"}
          </span>
        )}
        </button>
        <button
          type="button"
          onClick={onBookmark}
          aria-label={bookmarked ? "Remove bookmark" : "Bookmark"}
          className={cn(
            "ml-auto rounded-full p-1.5 transition hover:bg-secondary",
            bookmarked ? "text-amber-500" : "text-muted-foreground",
          )}
        >
          {bookmarked ? <BookmarkCheck className="h-4.5 w-4.5" /> : <Bookmark className="h-4.5 w-4.5" />}
        </button>
        <button
          type="button"
          onClick={onToggle}
          aria-label={open ? "Collapse question" : "Expand question"}
          className="rounded-full p-1.5 text-muted-foreground transition hover:bg-secondary"
        >
          {open ? <ChevronUp className="h-4 w-4 text-primary" /> : <ChevronDown className="h-4 w-4" />}
        </button>
      </div>

      {!open ? (
        <button
          type="button"
          onClick={onToggle}
          className="pp-q rich-html line-clamp-2 block w-full px-4 pb-3 text-left text-sm leading-relaxed text-muted-foreground"
        >
          <SafeRichText>{x.q}</SafeRichText>
        </button>
      ) : (
      <div className="px-4 pb-4">
      <div className="pp-q rich-html text-[15.5px] leading-relaxed">
        <SafeRichText>{x.q}</SafeRichText>
      </div>

      {x.img &&
        (figFailed ? (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-dashed p-3 text-xs text-muted-foreground">
            <ImageOff className="h-4 w-4" /> Diagram coming soon
          </div>
        ) : (
          <img
            src={figureUrl(x.img)}
            alt="NCERT diagram"
            loading="lazy"
            onError={() => setFigFailed(true)}
            className="mt-3 max-h-80 w-auto max-w-full rounded-xl border bg-white object-contain"
          />
        ))}

      <div className="mt-3 space-y-2">
        {x.o.map((opt, j) => {
          const isAns = done && j === x.a;
          const isBad = done && j === picked && picked !== x.a;
          return (
            <button
              key={j}
              type="button"
              disabled={done}
              onClick={() => onPick(j)}
              className={cn(
                "flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left transition",
                isAns
                  ? "border-emerald-500 bg-emerald-500/10"
                  : isBad
                    ? "border-destructive bg-destructive/10"
                    : done
                      ? "border-border opacity-70"
                      : "border-border hover:border-primary/50 hover:bg-primary/5",
              )}
            >
              <span
                className={cn(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-bold",
                  isAns
                    ? "border-emerald-500 bg-emerald-500 text-white"
                    : isBad
                      ? "border-destructive bg-destructive text-white"
                      : "border-muted-foreground/40 text-muted-foreground",
                )}
              >
                {isAns ? <Check className="h-4 w-4" /> : isBad ? <X className="h-4 w-4" /> : LETTERS[j]}
              </span>
              <span className="rich-html min-w-0 flex-1 text-[15px] font-medium leading-snug">
                <SafeRichText>{opt}</SafeRichText>
              </span>
            </button>
          );
        })}
      </div>

      {done && (
        <div className="mt-3 rounded-xl bg-secondary/60 p-3">
          <div className={cn("text-sm font-bold", right ? "text-emerald-600 dark:text-emerald-400" : "text-destructive")}>
            {right ? "Correct" : `Wrong · answer is (${LETTERS[x.a]})`}
          </div>
          {x.e && (
            <div className="rich-html mt-1 text-sm leading-relaxed text-muted-foreground">
              <SafeRichText>{x.e}</SafeRichText>
            </div>
          )}
          {x.src && (
            <button
              type="button"
              onClick={onSource}
              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
            >
              <MapPin className="h-3.5 w-3.5" /> Show NCERT line
            </button>
          )}
        </div>
      )}
      </div>
      )}
    </li>
  );
}
