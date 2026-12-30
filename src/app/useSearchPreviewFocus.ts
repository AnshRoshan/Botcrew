"use client";

import { useEffect, useRef, type RefObject } from "react";

/** An inline preview is a destination, not a modal. Never move focus away from
 * someone who has already moved on while the fresh record was being read. */
export function useSearchPreviewFocus(
  recordId: string | undefined,
  field: RefObject<HTMLInputElement | null>,
  heading: RefObject<HTMLHeadingElement | null>,
) {
  const origin = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (recordId && origin.current && document.activeElement === origin.current) heading.current?.focus();
  }, [recordId, heading]);
  return {
    remember(button: HTMLButtonElement) { origin.current = button; },
    restore() {
      const target = origin.current?.isConnected ? origin.current : field.current;
      origin.current = null;
      target?.focus();
    },
    unavailable() {
      if (origin.current && document.activeElement === origin.current) field.current?.focus();
      origin.current = null;
    },
  };
}
