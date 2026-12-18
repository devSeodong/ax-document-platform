"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  ErrorBanner,
  FOCUS_RING,
  PageHeader,
  ProofreadCategoryBadge,
} from "@/components/ui/primitives";
import { useAuth } from "@/components/auth/AuthProvider";
import { TextEditor, type TextEditorHandle } from "@/components/proofread/TextEditor";
import { SaveAsDocumentDialog } from "@/components/proofread/SaveAsDocumentDialog";
import { TextDiffModal } from "@/components/proofread/TextDiffModal";
import { startTextProofread, getTextProofreadJob, listTextProofreadJobs } from "@/lib/ai";
import { errorMessage } from "@/lib/api";
import type { Document, FindingStatus, TextProofreadFinding } from "@/lib/types";

type Finding = TextProofreadFinding & { status: FindingStatus };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const POLL_INTERVAL_MS = 2000;
const POLL_MAX_ATTEMPTS = 90;
const POPOVER_WIDTH = 288;
const POPOVER_EST_HEIGHT = 180;
const VIEWPORT_MARGIN = 12;

const DRAFT_KEY = "proofread:draft-markdown";
const DISMISSED_JOB_KEY = "proofread:dismissed-job-id";

function loadDraft(): string {
  if (typeof window === "undefined") return "";
  try {
    return localStorage.getItem(DRAFT_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(markdown: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(DRAFT_KEY, markdown);
  } catch {
    // no-op
  }
}

function loadDismissedJobId(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(DISMISSED_JOB_KEY);
    return raw ? Number(raw) : null;
  } catch {
    return null;
  }
}

function saveDismissedJobId(id: number | null) {
  if (typeof window === "undefined") return;
  try {
    if (id == null) localStorage.removeItem(DISMISSED_JOB_KEY);
    else localStorage.setItem(DISMISSED_JOB_KEY, String(id));
  } catch {
    // no-op
  }
}

// "새 문서로 저장"은 하이라이트 검토 UI를 우선 노출하기 위해 잠시 숨긴다. 되돌릴 땐 이 값만 true로.
const SHOW_SAVE_BUTTON = false;

type HighlightSegment = { text: string; finding?: Finding };

// finding.original은 위치 정보가 없는 부분 문자열이라, 텍스트를 앞에서부터 훑으며
// 이미 다른 finding이 차지한 구간과 겹치지 않는 첫 occurrence를 순서대로 배정한다.
function computeHighlightSegments(text: string, findings: Finding[]): HighlightSegment[] {
  const ranges: { start: number; end: number; finding: Finding }[] = [];
  for (const f of findings) {
    if (!f.original) continue;
    let searchFrom = 0;
    let start = -1;
    for (;;) {
      const idx = text.indexOf(f.original, searchFrom);
      if (idx === -1) break;
      const end = idx + f.original.length;
      const overlaps = ranges.some((r) => idx < r.end && end > r.start);
      if (!overlaps) {
        start = idx;
        break;
      }
      searchFrom = idx + 1;
    }
    if (start !== -1) ranges.push({ start, end: start + f.original.length, finding: f });
  }
  ranges.sort((a, b) => a.start - b.start);

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) segments.push({ text: text.slice(cursor, r.start) });
    segments.push({ text: text.slice(r.start, r.end), finding: r.finding });
    cursor = r.end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments;
}

// 카테고리별 하이라이트 색상(대기 상태) — 네이버 맞춤법 검사기의 색상 구분을 참고.
// 승인 상태는 카테고리와 무관하게 초록으로 통일해 "확정됨"을 바로 알아볼 수 있게 한다.
const HIGHLIGHT_CATEGORY_STYLES: Record<string, string> = {
  spelling: "bg-rose-100 text-rose-900 hover:bg-rose-200",
  spacing: "bg-sky-100 text-sky-900 hover:bg-sky-200",
  grammar: "bg-amber-100 text-amber-900 hover:bg-amber-200",
  expression: "bg-violet-100 text-violet-900 hover:bg-violet-200",
};
const HIGHLIGHT_CATEGORY_FALLBACK = "bg-surface-2 text-ink-muted hover:bg-surface";

function highlightClass(finding: Finding, selected: boolean): string {
  const ring = selected ? " ring-2 ring-primary ring-offset-1" : "";
  if (finding.status === "rejected") {
    return `cursor-pointer rounded-sm px-0.5 py-px line-through opacity-60 bg-surface-2 text-ink-muted${ring} ${FOCUS_RING}`;
  }
  if (finding.status === "accepted") {
    return `cursor-pointer rounded-sm px-0.5 py-px bg-emerald-100 text-emerald-800${ring} ${FOCUS_RING}`;
  }
  const catClass = HIGHLIGHT_CATEGORY_STYLES[finding.category] ?? HIGHLIGHT_CATEGORY_FALLBACK;
  return `cursor-pointer rounded-sm px-0.5 py-px transition-colors ${catClass}${ring} ${FOCUS_RING}`;
}

// 대기/승인 상태는 이미 교정이 적용된 것처럼 교정안을 보여주고, 반려된 항목만 원문을 보여준다.
function HighlightSpan({
  finding,
  selected,
  onSelect,
}: {
  finding: Finding;
  selected: boolean;
  onSelect: (id: string, el: HTMLElement) => void;
}) {
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={(e) => onSelect(finding.id, e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(finding.id, e.currentTarget);
        }
      }}
      className={highlightClass(finding, selected)}
    >
      {finding.status === "rejected" ? finding.original : finding.suggestion}
    </span>
  );
}

export default function ProofreadTextPage() {
  const { loading: authLoading } = useAuth();
  const editorRef = useRef<TextEditorHandle>(null);
  const [draftMarkdown] = useState(loadDraft);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [checkError, setCheckError] = useState<string | null>(null);
  // 검사에 실제로 보낸 평문 — 하이라이트 뷰가 finding.original 위치를 이 텍스트 기준으로 찾는다.
  const [checkedText, setCheckedText] = useState("");
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const resultsScrollRef = useRef<HTMLDivElement>(null);
  // 에디터 ↔ 결과 패널 스크롤 동기화 중 서로를 되튕기지 않도록 막는 가드.
  const scrollSyncRef = useRef<"editor" | "results" | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveMarkdown, setSaveMarkdown] = useState("");
  const [saveOriginalMarkdown, setSaveOriginalMarkdown] = useState("");
  const [saved, setSaved] = useState<Document | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffOriginal, setDiffOriginal] = useState("");
  const [diffCorrected, setDiffCorrected] = useState("");
  // 진행 중인 폴링 루프를 취소하기 위한 토큰. AiPanel의 오탈자 검증 폴링과 같은 패턴.
  const pollRef = useRef<{ cancelled: boolean } | null>(null);
  // 마운트 시 이어받았거나 방금 시작한 job의 id. 초기화 시 이 id를 "무시할 job"으로 기록한다.
  const currentJobIdRef = useRef<number | null>(null);
  const restoreSuppressedRef = useRef(false);
  // 검사를 걸었던 시점의 마크다운 — "새 문서로 저장" 시 V1(원본)으로 남겨 교정 전후를 구분한다.
  const originalMarkdownRef = useRef(draftMarkdown);
  // 타이핑 중 draft 자동저장을 지연시키는 타이머. 검사/적용/초기화/저장처럼 draft를
  // 명시적으로 다시 쓰는 지점에서는 오래된 값으로 덮어쓰지 않도록 먼저 취소한다.
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const acceptedCount = findings.filter((f) => f.status === "accepted").length;

  function cancelDraftAutosave() {
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
  }

  function handleEditorChange(markdown: string) {
    cancelDraftAutosave();
    draftSaveTimerRef.current = setTimeout(() => saveDraft(markdown), 600);
  }

  useEffect(() => cancelDraftAutosave, []);

  // 프로그램적으로 발생시킨 스크롤(반대쪽 동기화 결과)은 되튕기지 않도록 무시한다.
  // 에코 scroll 이벤트가 안 오는 경우(이미 같은 위치라 변화가 없을 때)를 대비해 타임아웃으로도 해제한다.
  function withScrollSyncGuard(who: "editor" | "results", fn: () => void) {
    scrollSyncRef.current = who;
    fn();
    window.setTimeout(() => {
      if (scrollSyncRef.current === who) scrollSyncRef.current = null;
    }, 50);
  }

  function handleEditorScroll() {
    if (scrollSyncRef.current === "editor") return;
    const el = resultsScrollRef.current;
    if (!el) return;
    const ratio = editorRef.current?.getScrollRatio() ?? 0;
    withScrollSyncGuard("results", () => {
      const max = el.scrollHeight - el.clientHeight;
      el.scrollTop = Math.max(0, Math.min(max, max * ratio));
    });
  }

  function handleResultsScroll() {
    if (scrollSyncRef.current === "results") return;
    const el = resultsScrollRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    const ratio = max > 0 ? el.scrollTop / max : 0;
    withScrollSyncGuard("editor", () => {
      editorRef.current?.setScrollRatio(ratio);
    });
  }

  useEffect(() => {
    const unsubscribe = editorRef.current?.onScroll(handleEditorScroll);
    return () => unsubscribe?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function closePopover() {
    setSelectedFindingId(null);
    setPopoverPos(null);
  }

  function selectFinding(id: string, el: HTMLElement) {
    if (selectedFindingId === id) {
      closePopover();
      return;
    }
    const rect = el.getBoundingClientRect();
    let left = rect.left;
    let top = rect.bottom + 6;
    if (left + POPOVER_WIDTH + VIEWPORT_MARGIN > window.innerWidth) {
      left = window.innerWidth - POPOVER_WIDTH - VIEWPORT_MARGIN;
    }
    if (top + POPOVER_EST_HEIGHT + VIEWPORT_MARGIN > window.innerHeight) {
      top = rect.top - POPOVER_EST_HEIGHT - 6;
    }
    setPopoverPos({ top: Math.max(VIEWPORT_MARGIN, top), left: Math.max(VIEWPORT_MARGIN, left) });
    setSelectedFindingId(id);
  }

  // 팝오버 바깥 클릭/Esc/스크롤 시 닫는다.
  useEffect(() => {
    if (!selectedFindingId) return;
    function onPointerDown(e: MouseEvent) {
      if (popoverRef.current?.contains(e.target as Node)) return;
      closePopover();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") closePopover();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [selectedFindingId]);

  function stopPolling() {
    if (pollRef.current) pollRef.current.cancelled = true;
  }

  async function pollJob(jobId: number, token: { cancelled: boolean }) {
    let done = false;
    for (let i = 0; i < POLL_MAX_ATTEMPTS && !done; i++) {
      await sleep(POLL_INTERVAL_MS);
      if (token.cancelled) return;
      let job;
      try {
        job = await getTextProofreadJob(jobId);
      } catch {
        continue;
      }
      if (token.cancelled) return;
      if (job.status === "COMPLETED") {
        setFindings(job.findings.map((f) => ({ ...f, status: "pending" as FindingStatus })));
        setChecked(true);
        setChecking(false);
        done = true;
      } else if (job.status === "FAILED") {
        setCheckError(job.error || "검사에 실패했습니다.");
        setChecking(false);
        done = true;
      }
    }
    if (!done) {
      setCheckError("검사 시간이 초과되었습니다. 다시 시도해 주세요.");
      setChecking(false);
    }
  }

  // 마운트 시 내 최근 job을 조회해 이어받는다
  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    listTextProofreadJobs()
      .then(async (list) => {
        const latest = [...list].sort(
          (a, b) => +new Date(b.created_at) - +new Date(a.created_at),
        )[0];
        if (!latest || cancelled) return;
        if (latest.id === loadDismissedJobId()) return;
        const full = await getTextProofreadJob(latest.id);
        if (cancelled) return;
        if (restoreSuppressedRef.current) {
          // 응답을 기다리는 사이에 사용자가 이미 초기화를 눌렀다 — 이 job을 이어받는 대신
          // dismiss 기록만 남겨서, 이후 다른 메뉴에 갔다 와도 다시 복원되지 않게 한다.
          saveDismissedJobId(full.id);
          return;
        }
        currentJobIdRef.current = full.id;
        if (full.status === "RUNNING") {
          setChecking(true);
          const token = { cancelled: false };
          pollRef.current = token;
          void pollJob(latest.id, token);
        } else if (full.status === "COMPLETED") {
          setCheckedText(editorRef.current?.getText() ?? "");
          setFindings(full.findings.map((f) => ({ ...f, status: "pending" as FindingStatus })));
          setChecked(true);
        } else if (full.status === "FAILED") {
          setCheckError(full.error || "검사에 실패했습니다.");
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [authLoading]);

  async function handleCheck() {
    const plainText = editorRef.current?.getText() ?? "";
    if (!plainText.trim()) return;
    stopPolling();
    setChecking(true);
    setChecked(false);
    setCheckError(null);
    setSaved(null);
    closePopover();
    setCheckedText(plainText);
    const currentMarkdown = editorRef.current?.getMarkdown() ?? "";
    cancelDraftAutosave();
    saveDraft(currentMarkdown);
    originalMarkdownRef.current = currentMarkdown;
    restoreSuppressedRef.current = false;
    try {
      const started = await startTextProofread(plainText);
      currentJobIdRef.current = started.id;
      saveDismissedJobId(null);
      const token = { cancelled: false };
      pollRef.current = token;
      await pollJob(started.id, token);
    } catch (e) {
      setCheckError(errorMessage(e, "검사에 실패했습니다."));
      setChecking(false);
    }
  }

  function setFindingStatus(id: string, status: FindingStatus) {
    setFindings((prev) => prev.map((f) => (f.id === id ? { ...f, status } : f)));
  }

  // 승인 시 원문→교정안, 승인 취소(반려/대기로 되돌리기) 시 교정안→원문으로 에디터를 되돌린다.
  function applyFindingToMarkdown(markdown: string, finding: Finding, apply: boolean): string {
    return apply
      ? markdown.split(finding.original).join(finding.suggestion)
      : markdown.split(finding.suggestion).join(finding.original);
  }

  // 승인/반려는 즉시 에디터에 반영(또는 되돌림)된다 — 별도의 "적용" 버튼이 없다.
  // toast-ui의 setMarkdown()은 내부적으로 커서를 문서 끝으로 옮기고 scrollIntoView를
  // 예약하는데, 그 시점이 동기/다음 프레임/그 이후인지 보장되지 않아 한 번의 복원으로는
  // 못 이길 수 있다 — 여러 시점에 반복 복원한다. 그 사이 발생하는 "끝으로 튀는" 스크롤
  // 이벤트가 결과 패널까지 동기화되지 않도록 잠시 가드를 걸어둔다.
  function setMarkdownPreservingScroll(current: TextEditorHandle, markdown: string) {
    const scrollRatio = current.getScrollRatio();
    scrollSyncRef.current = "editor";
    current.setMarkdown(markdown);
    const restore = () => current.setScrollRatio(scrollRatio);
    requestAnimationFrame(restore);
    [0, 50, 150].forEach((ms) => {
      window.setTimeout(() => {
        restore();
        if (ms === 150) scrollSyncRef.current = null;
      }, ms);
    });
  }

  function setFindingDecision(id: string, nextStatus: FindingStatus) {
    const finding = findings.find((f) => f.id === id);
    if (!finding) return;
    const wasApplied = finding.status === "accepted";
    const willApply = nextStatus === "accepted";
    if (wasApplied !== willApply) {
      const current = editorRef.current;
      if (current) {
        const next = applyFindingToMarkdown(current.getMarkdown(), finding, willApply);
        setMarkdownPreservingScroll(current, next);
        if (willApply) {
          // 스크롤 복원(최대 150ms)이 끝난 뒤에 표시해야 위치가 다시 밀리지 않는다.
          window.setTimeout(() => current.flashText(finding.suggestion), 200);
        }
        cancelDraftAutosave();
        saveDraft(next);
      }
    }
    setFindingStatus(id, nextStatus);
  }

  function setAllFindings(nextStatus: FindingStatus) {
    const willApply = nextStatus === "accepted";
    const current = editorRef.current;
    if (current) {
      let markdown = current.getMarkdown();
      for (const f of findings) {
        if ((f.status === "accepted") !== willApply) {
          markdown = applyFindingToMarkdown(markdown, f, willApply);
        }
      }
      setMarkdownPreservingScroll(current, markdown);
      cancelDraftAutosave();
      saveDraft(markdown);
    }
    setFindings((prev) => prev.map((f) => ({ ...f, status: nextStatus })));
  }

  function openSaveDialog() {
    setSaveMarkdown(editorRef.current?.getMarkdown() ?? "");
    setSaveOriginalMarkdown(originalMarkdownRef.current);
    setSaveOpen(true);
  }

  function openDiff() {
    setDiffOriginal(originalMarkdownRef.current);
    setDiffCorrected(editorRef.current?.getMarkdown() ?? "");
    setDiffOpen(true);
  }

  function resetAll() {
    stopPolling();
    editorRef.current?.setMarkdown("");
    cancelDraftAutosave();
    saveDraft("");
    originalMarkdownRef.current = "";
    restoreSuppressedRef.current = true;
    if (currentJobIdRef.current != null) {
      saveDismissedJobId(currentJobIdRef.current);
      currentJobIdRef.current = null;
    }
    setChecking(false);
    setChecked(false);
    setFindings([]);
    setCheckError(null);
    setSaved(null);
    closePopover();
    setCheckedText("");
  }

  const selectedFinding = findings.find((f) => f.id === selectedFindingId) ?? null;
  const highlightSegments = useMemo(
    () => computeHighlightSegments(checkedText, findings),
    [checkedText, findings],
  );

  return (
    <div className="flex w-full flex-col gap-5 lg:h-full">
      <PageHeader
        title="맞춤법 검사기"
        description="텍스트를 바로 입력해 맞춤법과 띄어쓰기를 검사하고, 승인한 교정을 반영해 새 문서로 저장할 수 있어요."
      />

      <div className={`grid flex-1 min-h-0 gap-5 ${checked ? "lg:grid-cols-2" : ""}`}>
        <Card className="flex h-full min-w-0 flex-col overflow-hidden">
          <CardHeader>
            <CardTitle>텍스트 입력</CardTitle>
            <button
              type="button"
              onClick={resetAll}
              className={`rounded-sm text-xs text-ink-muted hover:text-ink ${FOCUS_RING}`}
            >
              초기화
            </button>
          </CardHeader>
          <div className="flex flex-1 min-h-0 flex-col overflow-y-auto p-4">
            <div className="min-h-[240px] flex-1">
              <TextEditor
                ref={editorRef}
                initialValue={draftMarkdown}
                placeholder="검사할 텍스트를 입력하거나 붙여넣으세요."
                height="100%"
                onChange={handleEditorChange}
              />
            </div>
            {checking && (
              <div className="mt-3 progress-track" role="progressbar" aria-label="맞춤법 검사 진행 중">
                <span />
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-ink-muted">
                {checking
                  ? "검사가 진행 중이에요. 다른 페이지로 이동해도 계속 진행되고, 끝나면 알림으로 알려드려요."
                  : "텍스트를 입력하거나 붙여넣은 뒤 검사를 눌러주세요."}
              </p>
              <Button onClick={handleCheck} disabled={checking}>
                {checking ? "검사 중…" : "맞춤법 검사"}
              </Button>
            </div>
            {checkError && (
              <div className="mt-3">
                <ErrorBanner message={checkError} />
              </div>
            )}
          </div>
        </Card>

        {checked && (
          <Card className="flex h-full min-w-0 flex-col overflow-hidden">
            <CardHeader>
              <CardTitle>검사 결과</CardTitle>
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-ink-muted">{findings.length}건 발견</span>
                {findings.length > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={findings.every((f) => f.status === "accepted")}
                      onClick={() => setAllFindings("accepted")}
                      className={`rounded-full border border-border px-2.5 py-1 text-xs font-medium text-ink-muted transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
                    >
                      전체 승인
                    </button>
                    <button
                      type="button"
                      disabled={findings.every((f) => f.status === "pending")}
                      onClick={() => setAllFindings("pending")}
                      className={`rounded-full border border-border px-2.5 py-1 text-xs font-medium text-ink-muted transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
                    >
                      전체 선택 해제
                    </button>
                  </>
                )}
              </div>
            </CardHeader>
            <div
              ref={resultsScrollRef}
              className="flex-1 min-h-0 overflow-y-auto p-4"
              onScroll={() => {
                closePopover();
                handleResultsScroll();
              }}
            >
              {findings.length === 0 ? (
                <p className="py-4 text-center text-sm text-ink-muted">발견된 문제가 없습니다</p>
              ) : (
                <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink">
                  {highlightSegments.map((seg, i) =>
                    seg.finding ? (
                      <HighlightSpan
                        key={i}
                        finding={seg.finding}
                        selected={seg.finding.id === selectedFindingId}
                        onSelect={selectFinding}
                      />
                    ) : (
                      <span key={i}>{seg.text}</span>
                    ),
                  )}
                </div>
              )}
            </div>

            {findings.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3">
                <p className="text-xs text-ink-muted">
                  {saved ? (
                    <>
                      <span className="font-medium text-emerald-700">{saved.name}</span>
                      (으)로 저장했어요.
                    </>
                  ) : acceptedCount > 0 ? (
                    `승인한 교정 ${acceptedCount}건이 에디터에 반영됐어요.`
                  ) : (
                    "하이라이트를 눌러 자세한 이유를 보고 승인/반려해 주세요."
                  )}
                </p>
                <div className="flex items-center gap-2">
                  <Button variant="outline" onClick={openDiff}>
                    원본과 비교
                  </Button>
                  {SHOW_SAVE_BUTTON && <Button onClick={openSaveDialog}>새 문서로 저장</Button>}
                </div>
              </div>
            )}
          </Card>
        )}
      </div>

      {selectedFinding && popoverPos && (
        <div
          ref={popoverRef}
          style={{ top: popoverPos.top, left: popoverPos.left, width: POPOVER_WIDTH }}
          className="fixed z-50 flex flex-col gap-2 rounded-panel border border-border bg-canvas p-3 text-sm shadow-lg"
        >
          <div className="flex items-center justify-between gap-2">
            <ProofreadCategoryBadge category={selectedFinding.category} />
            <button
              type="button"
              onClick={closePopover}
              aria-label="닫기"
              className={`rounded-sm text-xs text-ink-muted hover:text-ink ${FOCUS_RING}`}
            >
              닫기
            </button>
          </div>
          <p>
            <span className="text-ink-muted line-through">{selectedFinding.original}</span>
            <span className="mx-1.5 text-ink-muted">→</span>
            <span className="font-medium text-ink">{selectedFinding.suggestion}</span>
          </p>
          <p className="text-xs leading-relaxed text-ink-muted">{selectedFinding.reason}</p>

          <div className="mt-1 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setFindingDecision(
                  selectedFinding.id,
                  selectedFinding.status === "accepted" ? "pending" : "accepted",
                )
              }
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                selectedFinding.status === "accepted"
                  ? "bg-emerald-100 text-emerald-700"
                  : "border border-border text-ink-muted hover:bg-surface"
              } ${FOCUS_RING}`}
            >
              {selectedFinding.status === "accepted" ? "승인됨" : "승인"}
            </button>
            <button
              type="button"
              onClick={() =>
                setFindingDecision(
                  selectedFinding.id,
                  selectedFinding.status === "rejected" ? "pending" : "rejected",
                )
              }
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                selectedFinding.status === "rejected"
                  ? "bg-primary-soft text-primary"
                  : "border border-border text-ink-muted hover:bg-surface"
              } ${FOCUS_RING}`}
            >
              {selectedFinding.status === "rejected" ? "반려됨" : "반려"}
            </button>
          </div>
        </div>
      )}

      <TextDiffModal
        open={diffOpen}
        onClose={() => setDiffOpen(false)}
        original={diffOriginal}
        corrected={diffCorrected}
      />

      <SaveAsDocumentDialog
        open={saveOpen}
        markdown={saveMarkdown}
        originalMarkdown={saveOriginalMarkdown}
        onCancel={() => setSaveOpen(false)}
        onSaved={(doc) => {
          setSaved(doc);
          setSaveOpen(false);
          cancelDraftAutosave();
          saveDraft("");
          if (currentJobIdRef.current != null) {
            saveDismissedJobId(currentJobIdRef.current);
            currentJobIdRef.current = null;
          }
        }}
      />
    </div>
  );
}
