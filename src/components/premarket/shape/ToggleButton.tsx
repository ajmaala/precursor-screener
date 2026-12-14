"use client";

import type { ReactNode } from "react";

/** Small on/off button used in the rows of chart options above the shape-of-day charts. */
export function ToggleButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      // Form-filler browser extensions add attributes to buttons before React hydrates.
      suppressHydrationWarning
      className={`rounded border px-2 py-1 ${
        active ? "border-sky-500/60 bg-sky-500/10 text-sky-200" : "border-neutral-800 text-neutral-400 hover:text-neutral-200"
      }`}
    >
      {children}
    </button>
  );
}
