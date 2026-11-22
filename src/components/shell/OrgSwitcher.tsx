"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Building2, Check, ChevronsUpDown } from "lucide-react";
import type { OrgMembershipDTO } from "@/lib/types";
import { switchHref } from "@/lib/orgSwitch";

/* Switching sets a cookie on the server and reloads, so the items are plain links: Next would prefetch a <Link> and switch on hover. */

/**
 * The organization the person is working in, with a menu of the others they belong to. Someone in no
 * organization sees a pointer to the page that explains what to do.
 */
export function OrgSwitcher({ current, orgs }: { current: OrgMembershipDTO | null; orgs: OrgMembershipDTO[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  if (!current) {
    return (
      <Link href="/orgs" className="flex items-center gap-2.5 rounded-xl border border-dashed border-line-2 px-3 py-2 text-left hover:bg-surface-2 transition">
        <Building2 className="size-4 text-ink-3 shrink-0" />
        <span className="min-w-0">
          <span className="block text-sm font-semibold truncate">No organization</span>
          <span className="block text-[11px] text-ink-3 truncate">See what to do</span>
        </span>
      </Link>
    );
  }

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-xl border border-line px-3 py-2 text-left hover:bg-surface-2 transition"
        title="Switch organization"
      >
        <span className="size-6 shrink-0 rounded-lg" style={{ backgroundColor: current.color }} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold truncate">{current.name}</span>
          <span className="block text-[11px] text-ink-3 truncate">{current.role === "admin" ? "Admin" : "Member"}{orgs.length > 1 ? ` · ${orgs.length} organizations` : ""}</span>
        </span>
        <ChevronsUpDown className="size-4 text-ink-3 shrink-0" />
      </button>
      {open && (
        <div role="menu" className="absolute left-0 right-0 z-40 mt-1 card p-1 fade-up" style={{ boxShadow: "var(--shadow-pop)" }}>
          <div className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-ink-3">Your organizations</div>
          {orgs.map((o) => (
            <a key={o.id} role="menuitem" href={switchHref(o.id)} className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm hover:bg-surface-2 ${o.id === current.id ? "font-semibold" : ""}`}>
              <span className="size-4 shrink-0 rounded-md" style={{ backgroundColor: o.color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{o.name}</span>
              <span className="text-[10px] text-ink-3">{o.role === "admin" ? "Admin" : ""}</span>
              {o.id === current.id && <Check className="size-3.5 text-ink-2" />}
            </a>
          ))}
          <div className="my-1 border-t border-line" />
          <Link role="menuitem" href="/orgs" onClick={() => setOpen(false)} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm hover:bg-surface-2">
            <Building2 className="size-4 text-ink-3 shrink-0" />All organizations
          </Link>
        </div>
      )}
    </div>
  );
}
