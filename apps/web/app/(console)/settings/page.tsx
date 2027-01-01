"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { call, can, type Role, roleLabel, time, type User } from "@/lib/api";
import { Failure } from "@/lib/ui";

type Settings = { name: string; slug: string; imageRetentionDays: number | null };
type Entry = { id: string; at: string; actor: string; action: string; subject: string | null; detail: string | null };

function Retention() {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["settings"], queryFn: () => call<Settings>("/settings") });
  const save = useMutation({ mutationFn: (days: number | null) => call<Settings>("/settings", { method: "PUT", json: { ...q.data, imageRetentionDays: days } }), onSuccess: (s) => { client.setQueryData(["settings"], s ?? undefined); client.invalidateQueries({ queryKey: ["settings"] }); client.invalidateQueries({ queryKey: ["audit"] }); } });
  if (q.error) return <Failure error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  return (
    <form onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get("days")); save.mutate(v ? +v : null); }}>
      <p className="muted">Photos and heatmaps of closed inspections are deleted after this many days. Scores and decisions stay. Leave it empty to keep images.</p>
      <div className="controls"><label>Days <input key={q.data.imageRetentionDays ?? "none"} name="days" type="number" min={1} max={3650} defaultValue={q.data.imageRetentionDays ?? ""} /></label><button disabled={save.isPending}>Save</button>
        {save.isSuccess && <span role="status" className="muted">Saved</span>}</div>{save.error && <Failure error={save.error} />}
    </form>);
}

function People() {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["users"], queryFn: () => call<User[]>("/users") });
  const [secret, setSecret] = useState<{ email: string; password: string }>();
  const after = () => { client.invalidateQueries({ queryKey: ["users"] }); client.invalidateQueries({ queryKey: ["audit"] }); };
  const add = useMutation({ mutationFn: (json: object) => call<{ user: User; temporaryPassword: string }>("/users", { method: "POST", json }), onSuccess: (r) => { setSecret({ email: r.user.email!, password: r.temporaryPassword }); after(); } });
  const change = useMutation({ mutationFn: ({ id, ...json }: { id: string; role?: Role; active?: boolean }) => call(`/users/${id}`, { method: "PATCH", json }), onSettled: after });
  const reset = useMutation({ mutationFn: (u: User) => call<{ temporaryPassword: string }>(`/users/${u.id}/reset-password`, { method: "POST" }), onSuccess: (r, u) => { setSecret({ email: u.email!, password: r.temporaryPassword }); after(); } });
  const error = q.error ?? add.error ?? change.error ?? reset.error;
  return (
    <>
      {error && <Failure error={error} />}
      {secret && <div className="notice secret" role="status"><p>Temporary password for {secret.email}: <b className="mono">{secret.password}</b><br /><span className="muted">It is shown once. The person has to replace it at the first sign-in.</span></p><button onClick={() => setSecret(undefined)}>Done</button></div>}
      <table className="grid"><thead><tr><th>Name</th><th>Role</th><th>Status</th><th><span className="hide">Actions</span></th></tr></thead><tbody>{q.data?.map((u) => (
        <tr key={u.id}><td>{u.name}<br /><span className="muted">{u.email ?? "Demo account, no password"}</span></td>
          <td><select aria-label={`Role of ${u.name}`} value={u.role} disabled={u.demo || change.isPending} onChange={(e) => change.mutate({ id: u.id, role: e.target.value as Role })}>{Object.entries(roleLabel).map(([r, l]) => <option key={r} value={r}>{l}</option>)}</select></td>
          <td>{!u.active ? "Blocked" : u.lockedUntil && Date.parse(u.lockedUntil) > Date.now() ? "Locked after wrong passwords" : u.mustChangePassword ? "Has not signed in yet" : "Active"}</td>
          <td>{!u.demo && <span className="controls"><button onClick={() => change.mutate({ id: u.id, active: !u.active })} disabled={change.isPending}>{u.active ? "Block" : "Unblock"}</button><button onClick={() => reset.mutate(u)} disabled={reset.isPending}>Reset password</button></span>}</td></tr>))}</tbody></table>
      <form className="add" onSubmit={(e) => { e.preventDefault(); const form = e.currentTarget; add.mutate(Object.fromEntries(new FormData(form)), { onSuccess: () => form.reset() }); }}>
        <label className="field">Name <input name="name" required maxLength={100} /></label><label className="field">Email <input name="email" type="email" required /></label>
        <label className="field">Role <select name="role">{Object.entries(roleLabel).map(([r, l]) => <option key={r} value={r}>{l}</option>)}</select></label><button className="primary" disabled={add.isPending}>Add person</button></form>
    </>);
}

function Audit() {
  const q = useQuery({ queryKey: ["audit"], queryFn: () => call<Entry[]>("/audit") });
  if (q.error) return <Failure error={q.error} retry={() => q.refetch()} />;
  if (!q.data?.length) return <p className="muted">Nothing recorded yet.</p>;
  return <table className="grid"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody>{q.data.map((a) => <tr key={a.id}><td>{time(a.at)}</td><td>{a.actor}</td><td className="mono">{a.action}</td><td className="long">{a.detail ?? a.subject}</td></tr>)}</tbody></table>;
}

export default function Page() {
  if (!can("administer")) return <><h1>Settings</h1><p className="lead">Only an administrator can manage people, retention and the audit trail.</p></>;
  return <div className="settings"><h1>Settings</h1><section><h2>Image retention</h2><Retention /></section><section><h2>People</h2><People /></section><section><h2>Audit trail</h2><Audit /></section></div>;
}
