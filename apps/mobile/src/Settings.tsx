import type { Manifest } from "@vanta/edge";
import { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";
import { change, installModel, type Mode, offered, signOut, useStore } from "./store";
import { type } from "./theme";
import { Button, Choice, Notice, Page, Row, Section } from "./ui";
import { MODES, problem, when } from "./words";

export function Settings({ onBack, onSignIn }: { onBack: () => void; onSignIn: () => void }) {
  const { settings, session, signedOut, installed, items, online } = useStore();
  const [list, setList] = useState<Manifest[] | null>(null), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState("");
  useEffect(() => { if (session && !signedOut && online) offered().then(setList, (e) => setError(problem(e))); }, [session, signedOut, online]);
  const unsent = items.filter((i) => i.state !== "sent").length;
  const versions = [...installed, ...(list ?? []).filter((m) => !installed.some((i) => i.modelVersion === m.modelVersion))];
  const used = new Map<string, string>();
  for (const m of installed) if (!used.has(m.category) && !settings.blocked.includes(m.modelVersion)) used.set(m.category, m.modelVersion);
  return (
    <Page title="Settings" onBack={onBack}>
      <Section title="Where photos are inspected">
        <Choice<Mode> label="Inspection mode" value={settings.mode} onChange={(mode) => change({ mode })} options={(Object.keys(MODES) as Mode[]).map((value) => ({ value, name: MODES[value].name }))} />
        <Text style={type.small}>{MODES[settings.mode].says}</Text>
      </Section>
      <Section title="Models on this phone">
        {error ? <Notice tone="critical">{error}</Notice> : null}
        {versions.length ? null : <Text style={type.small}>{online ? "The server offers no model for phones." : "Connect to see which models the server offers."}</Text>}
        {versions.map((m) => {
          const here = installed.some((i) => i.modelVersion === m.modelVersion), blocked = settings.blocked.includes(m.modelVersion);
          return (
            <View key={m.modelVersion} style={{ gap: 10 }}>
              <Row title={m.modelVersion} detail={`${m.category.replace("_", " ")}, ${(m.sizeBytes / 1e6).toFixed(0)} MB, ${m.status}. ${!here ? "Not installed" : blocked ? "Switched off" : used.get(m.category) === m.modelVersion ? "In use" : "Ready as fallback"}`} />
              {!here ? <Button kind="primary" disabled={!online} busy={busy === m.modelVersion} onPress={async () => { setBusy(m.modelVersion); setError(""); try { await installModel(m); } catch (e) { setError(problem(e)); } setBusy(null); }}>Install</Button>
                : <Button onPress={() => change({ blocked: blocked ? settings.blocked.filter((v) => v !== m.modelVersion) : [...settings.blocked, m.modelVersion] })}>{blocked ? "Use this version again" : "Switch off and go back to the previous version"}</Button>}
            </View>
          );
        })}
        <Text style={type.small}>Speed on phones: not measured. Each result shows the time it took.</Text>
      </Section>
      <Section title="Marker tracking">
        <Row title="Calibration" detail={settings.calibration ? `Measured ${when(settings.calibration.at)}` : "Not measured. Open Markers to do it."} />
        {settings.calibration ? <Button onPress={() => change({ calibration: null })}>Remove calibration</Button> : null}
      </Section>
      <Section title="Account">
        <Row title={session ? session.name : "Not signed in"} detail={session ? `${session.role} at ${session.server}${signedOut ? ". Your session has ended." : ""}` : undefined} />
        {!session || signedOut ? <Button kind="primary" onPress={onSignIn}>Sign in</Button>
          : <Button onPress={() => Alert.alert("Sign out?", unsent ? `${unsent} photos have not been sent. They stay on this phone and are sent by whoever signs in next.` : "You need a connection to sign in again.", [{ text: "Stay signed in", style: "cancel" }, { text: "Sign out", onPress: () => { void signOut().then(onSignIn); } }])}>Sign out</Button>}
      </Section>
    </Page>
  );
}
