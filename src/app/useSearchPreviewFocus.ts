"use client";

import { useEffect, useRef, type RefObject } from "react";

/** An inline preview is a destination, not a modal. Never move focus away from
 * someone who has already moved on while the fresh record was being read. */
export function useSearchPreviewFocus(
  selection: object | string | undefined,
  field: RefObject<HTMLInputElement | null>,
  heading: RefObject<HTMLHeadingElement | null>,
) {
  const origin = useRef<HTMLButtonElement | null>(null);
  const awaiting = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!selection) return;
    if (awaiting.current && document.activeElement === awaiting.current) heading.current?.focus();
    awaiting.current = null;
  }, [selection, heading]);
  return {
    remember(button: HTMLButtonElement) { origin.current = button; awaiting.current = button; },
    // A paging control inside the preview disappears during the read. Keep a
    // stable focus target without changing which result Close returns to.
    waitAt(control: HTMLButtonElement, status: HTMLElement | null) {
      awaiting.current = document.activeElement === control ? status : null;
      awaiting.current?.focus();
    },
    restore() {
      const target = origin.current?.isConnected ? origin.current : field.current;
      origin.current = null;
      awaiting.current = null;
      target?.focus();
    },
    unavailable() {
      if (awaiting.current && document.activeElement === awaiting.current) field.current?.focus();
      origin.current = null;
      awaiting.current = null;
    },
  };
}
