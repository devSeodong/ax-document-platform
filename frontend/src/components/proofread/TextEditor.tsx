"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import "@toast-ui/editor/dist/toastui-editor.css";
import type EditorType from "@toast-ui/editor";

export type TextEditorHandle = {
  getMarkdown: () => string;
  getText: () => string;
  setMarkdown: (markdown: string) => void;
  getScrollRatio: () => number;
  setScrollRatio: (ratio: number) => void;
  onScroll: (cb: () => void) => () => void;
  flashText: (text: string) => void;
};

let removeChildGuardInstalled = false;
function installRemoveChildGuard() {
  if (typeof window === "undefined" || removeChildGuardInstalled) return;
  removeChildGuardInstalled = true;
  const original = Node.prototype.removeChild;
  Node.prototype.removeChild = function patchedRemoveChild<T extends Node>(
    this: Node,
    child: T,
  ): T {
    if (child.parentNode !== this) return child;
    return original.call(this, child) as T;
  };
}
installRemoveChildGuard();

export const TextEditor = forwardRef<
  TextEditorHandle,
  {
    initialValue?: string;
    placeholder?: string;
    height?: string;
    onChange?: (markdown: string) => void;
  }
>(function TextEditor({ initialValue = "", placeholder, height = "420px", onChange }, ref) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const elRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorType | null>(null);
  const [isEmpty, setIsEmpty] = useState(!initialValue.trim());
  const [overlayPos, setOverlayPos] = useState<{ top: number; left: number } | null>(null);
  // 에디터는 마운트 시 한 번만 만들어지므로, 매 렌더마다 바뀌는 onChange는
  // ref로 최신값을 잡아 change 리스너 안에서 참조한다.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // 스크롤 동기화용 — Write(CodeMirror)/WYSIWYG(ProseMirror)/Preview 중 현재 보이는
  // 스크롤 컨테이너를 찾아 리스너를 옮겨 붙인다. 콜백은 ref로 잡아 최신값을 유지한다.
  const scrollCbRef = useRef<(() => void) | null>(null);
  const boundScrollElRef = useRef<HTMLElement | null>(null);
  const stableScrollHandler = useRef(() => {
    scrollCbRef.current?.();
  }).current;

  function getScrollEl(): HTMLElement | null {
    const root = elRef.current;
    if (!root) return null;
    const candidates = root.querySelectorAll<HTMLElement>(
      ".ProseMirror, .CodeMirror-scroll, .toastui-editor-md-preview",
    );
    return Array.from(candidates).find((el) => el.offsetParent !== null) ?? null;
  }

  function rebindScroll() {
    const next = getScrollEl();
    if (boundScrollElRef.current === next) return;
    boundScrollElRef.current?.removeEventListener("scroll", stableScrollHandler);
    boundScrollElRef.current = next;
    next?.addEventListener("scroll", stableScrollHandler, { passive: true });
  }

  useEffect(() => {
    let disposed = false;

    function measureOverlay() {
      const wrap = wrapRef.current;
      const candidates = elRef.current?.querySelectorAll<HTMLElement>(".ProseMirror") ?? [];
      const content = Array.from(candidates).find((el) => el.offsetParent !== null);
      if (!wrap || !content) return;
      const wrapRect = wrap.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      const style = getComputedStyle(content);
      setOverlayPos({
        top: contentRect.top - wrapRect.top + parseFloat(style.paddingTop || "0"),
        left: contentRect.left - wrapRect.left + parseFloat(style.paddingLeft || "0"),
      });
    }

    import("@toast-ui/editor").then(({ default: Editor }) => {
      if (disposed || !elRef.current) return;
      const editor = new Editor({
        el: elRef.current,
        height,
        initialEditType: "markdown",
        previewStyle: "tab",
        initialValue,
      });
      editor.on("change", () => {
        const markdown = editor.getMarkdown();
        setIsEmpty(!markdown.trim());
        onChangeRef.current?.(markdown);
      });
      editor.on("changeMode", () =>
        requestAnimationFrame(() => {
          measureOverlay();
          rebindScroll();
        }),
      );
      editorRef.current = editor;
      requestAnimationFrame(() => {
        measureOverlay();
        rebindScroll();
      });
    });

    return () => {
      disposed = true;
      boundScrollElRef.current?.removeEventListener("scroll", stableScrollHandler);
      boundScrollElRef.current = null;
      try {
        editorRef.current?.destroy();
      } catch {
      }
      editorRef.current = null;
    };
    // 최초 마운트 시 한 번만 초기화 — height/placeholder/initialValue 변경은 에디터 재생성 대상이 아니다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useImperativeHandle(ref, () => ({
    getMarkdown: () => editorRef.current?.getMarkdown() ?? "",
    getText: () => {
      if (typeof document === "undefined") return "";
      const div = document.createElement("div");
      // textContent는 <p>/<br> 같은 블록 경계에 줄바꿈을 넣어주지 않아 서로 다른 문단이
      // 그대로 붙어버린다("...있었다." + "특히..." → "있었다.특히...") — 태그 문자열 단계에서
      // 미리 줄바꿈을 심어 둔 뒤 textContent로 뽑는다.
      const html = (editorRef.current?.getHTML() ?? "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|h[1-6]|li|blockquote|tr)>/gi, "\n\n</$1>");
      div.innerHTML = html;
      return (div.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
    },
    setMarkdown: (markdown: string) => {
      editorRef.current?.setMarkdown(markdown);
      setIsEmpty(!markdown.trim());
    },
    getScrollRatio: () => {
      const el = getScrollEl();
      if (!el) return 0;
      const max = el.scrollHeight - el.clientHeight;
      return max > 0 ? el.scrollTop / max : 0;
    },
    setScrollRatio: (ratio: number) => {
      const el = getScrollEl();
      if (!el) return;
      const max = el.scrollHeight - el.clientHeight;
      el.scrollTop = Math.max(0, Math.min(max, max * ratio));
    },
    onScroll: (cb: () => void) => {
      scrollCbRef.current = cb;
      rebindScroll();
      return () => {
        if (scrollCbRef.current === cb) scrollCbRef.current = null;
      };
    },
    // 에디터는 ProseMirror가 관리하는 DOM이라 직접 노드를 끼워 넣으면 다음 입력 때
    // 내부 상태와 어긋나 깨질 수 있다 — 대신 네이티브 Selection API로 텍스트를 잠깐
    // 선택 상태로 만들어 DOM 구조를 건드리지 않고 위치를 보여준다.
    flashText: (text: string) => {
      if (!text || typeof document === "undefined") return;
      const container = getScrollEl();
      if (!container) return;
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let node: Text | null;
      while ((node = walker.nextNode() as Text | null)) {
        const idx = node.textContent?.indexOf(text) ?? -1;
        if (idx === -1) continue;
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + text.length);
        (range.startContainer.parentElement ?? undefined)?.scrollIntoView({
          block: "center",
          behavior: "smooth",
        });
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        window.setTimeout(() => window.getSelection()?.removeAllRanges(), 1400);
        return;
      }
    },
  }));

  return (
    <div ref={wrapRef} className="group relative" style={{ height }}>
      <div ref={elRef} style={{ height: "100%" }} />
      {placeholder && isEmpty && overlayPos && (
        <div
          className="pointer-events-none absolute text-[13px] text-ink-muted group-has-[.toastui-editor-md-preview.active]:hidden"
          style={{ top: overlayPos.top, left: overlayPos.left }}
          aria-hidden
        >
          {placeholder}
        </div>
      )}
    </div>
  );
});
