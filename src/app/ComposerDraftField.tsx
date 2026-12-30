"use client";

import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { submitComposerOnEnter } from "@/lib/chat-ui";
import styles from "./ChatComposer.module.css";

type Props = Pick<ComponentPropsWithoutRef<"textarea">, "aria-label" | "aria-describedby" | "placeholder" | "disabled">
  & { value: string; onValueChange: (text: string) => void };

function fitField(field: HTMLTextAreaElement) {
  // CSS caps the visible height; native scrolling preserves access to longer drafts.
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight}px`;
}

/** Measure the controlled value, not just input events: context switches, branch
 * edits, and recovered drafts also change its content. Never move keyboard focus. */
export function ComposerDraftField({ value, onValueChange, ...attrs }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { if (ref.current) fitField(ref.current); }, [value]);
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field || typeof ResizeObserver === "undefined") return;
    let lastWidth = field.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const width = field.getBoundingClientRect().width;
      if (width !== lastWidth) { lastWidth = width; fitField(field); }
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, []);
  return <textarea {...attrs} ref={ref} className={styles.draft} rows={1} value={value}
    onChange={e => onValueChange(e.target.value)} onKeyDown={submitComposerOnEnter} />;
}
