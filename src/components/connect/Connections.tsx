"use client";

import { useState } from "react";
import { Bot, KeyRound, Plus, Trash2 } from "lucide-react";
import { createAccessToken, revokeConnection } from "@/lib/tokenActions";
import { useAction } from "@/components/useAction";
import { CopyField } from "@/components/ui/CopyField";
import { Modal } from "@/components/ui/Modal";

export interface ConnectionRow {
  id: string;
  kind: "personal" | "oauth";
  name: string;
  prefix: string;
  created: string;
  lastUsed: string | null;
}

/** Your tokens and connected apps in this organization, a way to make a token, and revoke for each. */
export function Connections({ rows, orgName }: { rows: ConnectionRow[]; orgName: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ConnectionRow | null>(null);
  const create = useAction();
  const revoke = useAction();

  const close = () => { setOpen(false); setName(""); setToken(null); create.clearError(); };

  return (
    <section className="card overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-line">
        <div>
          <h2 className="text-sm font-semibold">Your connections</h2>
          <p className="text-xs text-ink-3">Apps and tokens acting as you in {orgName}.</p>
        </div>
        <button type="button" onClick={() => setOpen(true)} className="btn btn-secondary btn-sm"><Plus className="size-3.5" />Access token</button>
      </div>
      {revoke.error && <p className="m-3 text-sm text-critical-text bg-critical-soft rounded-lg px-3 py-2">{revoke.error}</p>}
      {rows.length === 0 ? (
        <p className="px-4 py-5 text-sm text-ink-3">Nothing connected yet. Add Kokoon Task to your AI app with the steps on this page, or create an access token for one that asks for a key.</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.id} className="px-4 py-3 flex items-center gap-3">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-ink-2">{r.kind === "oauth" ? <Bot className="size-4" /> : <KeyRound className="size-4" />}</span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate">{r.name}</div>
                <div className="text-[11px] text-ink-3 truncate">{r.kind === "oauth" ? "Signed in with OAuth" : <span className="font-mono">{r.prefix}…</span>} · added {r.created} · {r.lastUsed ? `last used ${r.lastUsed}` : "not used yet"}</div>
              </div>
              <button type="button" onClick={() => setRevoking(r)} className="btn btn-ghost btn-sm px-2" aria-label={`Disconnect ${r.name}`} title="Disconnect"><Trash2 className="size-4" /></button>
            </li>
          ))}
        </ul>
      )}

      <Modal open={open} onClose={close} title={token ? "Copy your token now" : "New access token"}>
        {token ? (
          <div className="grid gap-3">
            <p className="text-sm text-ink-2">This is the only time it's shown. Anyone with it can act as you in {orgName}, so keep it somewhere private, like your AI app's settings.</p>
            <CopyField value={token} label="Access token" />
            <div className="flex justify-end"><button type="button" className="btn btn-primary" onClick={close}>Done</button></div>
          </div>
        ) : (
          <div className="grid gap-3">
            <div>
              <label className="label" htmlFor="token-name">Where will you use it?</label>
              <input id="token-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="input" placeholder="Claude Code on my laptop" autoFocus />
              <p className="mt-1 text-[11px] text-ink-3">Shown on every change it makes, as “via {name.trim() || "this name"}”. It works in {orgName} only, with your permissions, until you revoke it.</p>
            </div>
            {create.error && <p role="alert" className="text-sm text-critical-text bg-critical-soft rounded-lg px-3 py-2">{create.error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={create.pending || name.trim().length < 2} onClick={() => create.run(() => createAccessToken(name), (r) => setToken(r.token))}>{create.pending ? "Creating…" : "Create token"}</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!revoking} onClose={() => setRevoking(null)} title={`Disconnect ${revoking?.name ?? ""}?`}>
        <div className="grid gap-3">
          <p className="text-sm text-ink-2">It stops working right away. Anything it already did stays. {revoking?.kind === "oauth" ? "To use it again, connect it again from the app." : "Make a new token if you need one."}</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => setRevoking(null)}>Cancel</button>
            <button type="button" className="btn btn-danger" disabled={revoke.pending} onClick={() => revoking && revoke.run(() => revokeConnection(revoking.id), () => setRevoking(null))}>{revoke.pending ? "Disconnecting…" : "Disconnect"}</button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
