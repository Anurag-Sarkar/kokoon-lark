"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

/** A value to copy: one line in an input, or a block of code. The copy button says when it worked. */
export function CopyField({ value, label, block = false, className = "" }: { value: string; label: string; block?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard blocked; the text is selectable */ }
  };
  const button = (
    <button type="button" onClick={copy} className="btn btn-secondary btn-sm shrink-0" aria-label={`Copy ${label}`}>
      {copied ? <><Check className="size-3.5" />Copied</> : <><Copy className="size-3.5" />Copy</>}
    </button>
  );
  if (block) {
    return (
      <div className={`relative min-w-0 max-w-full rounded-lg bg-ink text-white/90 ${className}`}>
        <pre className="overflow-x-auto scrollbar-thin px-3 py-2.5 pr-24 text-[12px] leading-relaxed font-mono whitespace-pre" aria-label={label}>{value}</pre>
        <div className="absolute right-2 top-2">{button}</div>
      </div>
    );
  }
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <input readOnly value={value} onFocus={(e) => e.currentTarget.select()} className="input h-9 font-mono text-xs flex-1 min-w-0" aria-label={label} />
      {button}
    </div>
  );
}
