"use client";

import { useRef, useState } from "react";

/** A code block with a copy button. If the browser refuses clipboard access, the text is selected instead. */
export function CodeBox({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "selected">("idle");
  const pre = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      const el = pre.current;
      if (el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      setState("selected");
    }
    timer.current = setTimeout(() => setState("idle"), 1800);
  }

  return (
    <div className="codebox">
      <button type="button" className="btn quiet small copy" onClick={copy} aria-label={`Copy ${label}`}>
        {state === "copied" ? "Copied" : state === "selected" ? "Selected" : "Copy"}
      </button>
      <span className="sr-only" role="status">
        {state === "copied" ? "Copied to the clipboard" : state === "selected" ? "Selected. Press Ctrl+C or Cmd+C to copy." : ""}
      </span>
      <pre ref={pre} tabIndex={0} aria-label={label}>
        <code>{text}</code>
      </pre>
    </div>
  );
}
