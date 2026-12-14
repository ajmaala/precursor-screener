"use client";

import { useState, type ReactNode } from "react";

/** Minimal tab strip: server-rendered panels passed in, one shown at a time. */
export function Tabs({ labels, children }: { labels: string[]; children: ReactNode[] }) {
  const [active, setActive] = useState(0);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {labels.map((label, i) => (
          <button
            key={label}
            type="button"
            onClick={() => setActive(i)}
            className={`rounded border px-2 py-1 text-xs ${
              i === active
                ? "border-sky-500/60 bg-sky-500/10 text-sky-200"
                : "border-neutral-800 text-neutral-400 hover:text-neutral-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {children.map((child, i) => (
        <div key={labels[i]} hidden={i !== active}>
          {child}
        </div>
      ))}
    </div>
  );
}
