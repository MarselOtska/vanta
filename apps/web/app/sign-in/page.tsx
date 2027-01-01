"use client";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { ApiError, call, type Role, roleLabel, signIn, signInDemo } from "@/lib/api";
import { Failure } from "@/lib/ui";

const roles: [Role, string][] = [
  ["Supervisor", "Reviews results and confirms anomalies"], ["Technician", "Photographs parts and sends them for analysis"],
  ["QualityEngineer", "Reviews results and studies model quality"], ["PlantManager", "Reads results, reports and plant status"],
  ["Administrator", "Manages people, retention and the audit trail"],
];

export default function SignIn() {
  const router = useRouter();
  const [demo, setDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [change, setChange] = useState(false);
  const [error, setError] = useState<Error>();
  useEffect(() => { call<{ demo: boolean }>("/auth/options").then((o) => setDemo(o.demo), setError); }, []);

  async function enter(action: Promise<void>) {
    setBusy(true); setError(undefined);
    try { await action; router.replace("/overview"); } catch (e) {
      if (e instanceof ApiError && e.body?.passwordChangeRequired) setChange(true); else setError(e as Error);
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    enter(signIn(String(f.get("email")), String(f.get("password")), change ? String(f.get("new")) : undefined));
  }
  return (
    <main className="signin">
      <div>
        <p className="brand">VANTA</p>
        <h1>Find the part that looks wrong. Let a person decide.</h1>
      </div>
      <div>
        <form onSubmit={submit}>
          <label className="field">Email <input name="email" type="email" autoComplete="username" required /></label>
          <label className="field">Password <input name="password" type="password" autoComplete="current-password" required /></label>
          {change && <><p>Your password is temporary. Choose a new one to continue.</p>
            <label className="field">New password, at least 12 characters <input name="new" type="password" autoComplete="new-password" minLength={12} required autoFocus /></label></>}
          <button className="primary" disabled={busy}>{busy ? "Signing in" : change ? "Save and sign in" : "Sign in"}</button>
        </form>
        {error && <Failure error={error} />}
        {demo && <><h2>Or enter the demo as</h2>
          <ul>{roles.map(([role, text]) => (
            <li key={role}><button onClick={() => enter(signInDemo(role))} disabled={busy}><b>{roleLabel[role]}</b><span>{text}</span></button></li>))}</ul></>}
      </div>
    </main>
  );
}
