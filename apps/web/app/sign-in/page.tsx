"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { signIn } from "@/lib/api";
import { Failure } from "@/lib/ui";

const roles = [
  ["Supervisor", "Supervisor", "Reviews results and confirms anomalies"],
  ["Technician", "Technician", "Photographs parts and sends them for analysis"],
  ["QualityEngineer", "Quality engineer", "Reviews results and studies model quality"],
];

export default function SignIn() {
  const router = useRouter();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<Error>();
  async function enter(role: string) {
    setBusy(role); setError(undefined);
    try { await signIn(role); router.replace("/overview"); } catch (e) { setError(e as Error); setBusy(undefined); }
  }
  return (
    <main className="signin">
      <p className="brand">VANTA</p>
      <h1>Find the part that looks wrong. Let a person decide.</h1>
      <p className="lead">Choose a demo role. There is no password: this build has no identity provider and must not be exposed publicly.</p>
      <ul>{roles.map(([role, label, text]) => (
        <li key={role}><button onClick={() => enter(role)} disabled={!!busy}><b>{label}</b><span>{busy === role ? "Signing in" : text}</span></button></li>
      ))}</ul>
      {error && <Failure error={error} />}
    </main>
  );
}
