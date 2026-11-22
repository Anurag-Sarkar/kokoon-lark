"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { Building2, LogIn } from "lucide-react";
import { createOrg, enterOrg, updateOrg, type OrgFormState } from "@/lib/orgActions";
import type { OrganizationDTO } from "@/lib/types";
import { useAction } from "@/components/useAction";

export const ORG_COLORS = ["#0b0b0b", "#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#6250d6", "#e34948"];

export function OrgColorPicker({ name, value, onChange }: { name?: string; value?: string; onChange?: (c: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Organization colour">
      {ORG_COLORS.map((c, i) => (
        <label key={c} className="cursor-pointer" title={c}>
          <input type="radio" name={name} value={c} className="peer sr-only" defaultChecked={value === undefined ? i === 0 : undefined} checked={value === undefined ? undefined : value === c} onChange={() => onChange?.(c)} />
          <span className="block size-7 rounded-lg ring-2 ring-transparent ring-offset-2 ring-offset-surface peer-checked:ring-ink peer-focus-visible:ring-accent transition" style={{ backgroundColor: c }} />
        </label>
      ))}
    </div>
  );
}

/** Site admins only: a new organization, with the person who creates it as its first admin. */
export function CreateOrgForm() {
  const [state, action, pending] = useActionState<OrgFormState, FormData>(createOrg, undefined);
  return (
    <form action={action} className="card p-5 grid gap-3">
      <div className="flex items-center gap-2 mb-1">
        <Building2 className="size-4" />
        <h2 className="text-sm font-semibold">New organization</h2>
      </div>
      <div><label className="label" htmlFor="org-name">Name</label><input id="org-name" name="name" required minLength={2} maxLength={80} className="input" placeholder="Kokoon, Shadrians…" /></div>
      <div><div className="label">Colour</div><OrgColorPicker name="color" /></div>
      <p className="text-[11px] text-ink-3">You become its first admin. Add people from Manage → People once you're in; teams, tasks and the bulletin board inside it are separate from every other organization.</p>
      {state?.error && <p role="alert" className="text-sm text-critical-text bg-critical-soft rounded-lg px-3 py-2">{state.error}</p>}
      <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? "Creating…" : "Create organization"}</button>
    </form>
  );
}

/** Site admins only: step into an organization they aren't part of yet, as one of its admins. */
export function EnterOrgButton({ org }: { org: Pick<OrganizationDTO, "id" | "name"> }) {
  const router = useRouter();
  const { run, pending, error } = useAction();
  return (
    <div className="grid gap-1 justify-items-end">
      <button type="button" disabled={pending} onClick={() => run(() => enterOrg(org.id), () => { router.push("/dashboard"); router.refresh(); })} className="btn btn-secondary btn-sm" title={`Join ${org.name} as an admin and open it`}>
        <LogIn className="size-3.5" />{pending ? "Opening…" : "Enter as admin"}
      </button>
      {error && <p role="alert" className="text-[11px] text-critical-text">{error}</p>}
    </div>
  );
}

/** Name and colour of the current organization, for its admins. */
export function OrgSettingsForm({ org }: { org: OrganizationDTO }) {
  const [name, setName] = useState(org.name);
  const [color, setColor] = useState(org.color);
  const [saved, setSaved] = useState(false);
  const { run, pending, error } = useAction();
  const dirty = name.trim() !== org.name || color !== org.color;
  return (
    <div className="card p-5 grid gap-4">
      <div><label className="label" htmlFor="org-settings-name">Name</label><input id="org-settings-name" value={name} onChange={(e) => { setName(e.target.value); setSaved(false); }} maxLength={80} className="input" /></div>
      <div><div className="label">Colour</div><OrgColorPicker value={color} onChange={(c) => { setColor(c); setSaved(false); }} /></div>
      {error && <p role="alert" className="text-sm text-critical-text bg-critical-soft rounded-lg px-3 py-2">{error}</p>}
      {saved && !dirty && <p className="text-sm text-good-text bg-good-soft rounded-lg px-3 py-2">Saved.</p>}
      <div><button type="button" className="btn btn-primary" disabled={pending || !dirty || name.trim().length < 2} onClick={() => run(() => updateOrg({ name, color }), () => setSaved(true))}>{pending ? "Saving…" : "Save"}</button></div>
    </div>
  );
}
