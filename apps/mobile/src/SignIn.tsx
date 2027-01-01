import { useState } from "react";
import { Text } from "react-native";
import { demoRoles, get, serverAddress, ServerError, signIn } from "./store";
import { type } from "./theme";
import { Button, Field, Notice, Page, Row, Section } from "./ui";
import { problem } from "./words";

const ROLES = { Technician: "Technician", Supervisor: "Supervisor", QualityEngineer: "Quality engineer", PlantManager: "Plant manager", Administrator: "Administrator" };

export function SignIn({ onDone }: { onDone: () => void }) {
  const [address, setAddress] = useState(get().session?.server ?? "");
  const [server, setServer] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [next, setNext] = useState("");
  const [change, setChange] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const run = async (f: () => Promise<void>) => { setBusy(true); setError(""); try { await f(); } catch (e) { setError(problem(e)); } setBusy(false); };
  const enter = (body: Parameters<typeof signIn>[1]) => run(async () => {
    try { await signIn(server!, body); onDone(); }
    catch (e) { if (e instanceof ServerError && e.body?.passwordChangeRequired) { setChange(true); return; } throw e; }
  });
  if (!server) return (
    <Page title="Connect to your plant">
      <Text style={type.small}>Enter the address of the VANTA server. You need a connection to sign in once. After that, inspections also work without one.</Text>
      <Field label="Server address" value={address} onChangeText={setAddress} placeholder="https://vanta.example.com" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      {error ? <Notice tone="critical">{error}</Notice> : null}
      <Button kind="primary" busy={busy} onPress={() => run(async () => { const s = serverAddress(address); setDemo(await demoRoles(s)); setServer(s); })}>Connect</Button>
    </Page>
  );
  return (
    <Page title="Sign in">
      <Text style={type.small}>{server}</Text>
      <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" />
      <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" />
      {change ? <><Notice>Your administrator asks you to choose a new password.</Notice><Field label="New password" value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" /></> : null}
      {error ? <Notice tone="critical">{error}</Notice> : null}
      <Button kind="primary" busy={busy} disabled={!email || !password || (change && !next)} onPress={() => enter({ email, password, ...(change ? { newPassword: next } : {}) })}>Sign in</Button>
      <Button onPress={() => { setServer(null); setError(""); }}>Use another server</Button>
      {demo ? <Section title="Demo accounts">{Object.entries(ROLES).map(([role, name]) => <Row key={role} title={name} onPress={busy ? undefined : () => enter({ role })} />)}</Section> : null}
    </Page>
  );
}
