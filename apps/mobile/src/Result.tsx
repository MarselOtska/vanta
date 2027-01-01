import { Canvas, Image as SkiaImage } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import { onPhone, overlay, results } from "./infer";
import { type Inspection, inspection, photo, retry, useStore } from "./store";
import { c, type } from "./theme";
import { Button, Notice, Page, ScoreRule, Section } from "./ui";
import { DECISION, partName, problem, QUALITY, QUEUE, when } from "./words";

const WORKING = ["Draft", "Captured", "Processing"];

function Slider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [width, setWidth] = useState(1);
  const set = (v: number) => onChange(Math.min(1, Math.max(0, v)));
  const pan = usePanGesture({ minDistance: 0, onBegin: (e) => { "worklet"; scheduleOnRN(set, e.x / width); }, onUpdate: (e) => { "worklet"; scheduleOnRN(set, e.x / width); } });
  return (
    <GestureDetector gesture={pan}>
      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} accessible accessibilityRole="adjustable" accessibilityLabel="Heatmap strength" accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]} onAccessibilityAction={(e) => set(value + (e.nativeEvent.actionName === "increment" ? 0.1 : -0.1))} style={{ height: 48, justifyContent: "center" }}>
        <View style={{ height: 2, backgroundColor: c.border }}><View style={{ height: 2, width: `${value * 100}%`, backgroundColor: c.text }} /></View>
        <View style={{ position: "absolute", left: `${value * 100}%`, marginLeft: -12, width: 24, height: 24, borderRadius: 12, backgroundColor: c.text }} />
      </View>
    </GestureDetector>
  );
}

export function ResultScreen({ itemKey, onBack }: { itemKey: string; onBack: () => void }) {
  const { items, session, assets, online } = useStore();
  const item = items.find((i) => i.key === itemKey);
  const [local, setLocal] = useState(() => results.get(itemKey) ?? null), [remote, setRemote] = useState<Inspection | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [strength, setStrength] = useState(0.55), [marks, setMarks] = useState(true), [width, setWidth] = useState(0), [ratio, setRatio] = useState(1);
  const id = item?.inspectionId, file = item ? photo(item.image) : null, uri = file?.exists ? file.uri : null;
  const map = useMemo(() => local && overlay(local), [local]);

  useEffect(() => { if (uri) Image.getSize(uri, (w, h) => setRatio(w / h), () => {}); }, [uri]);
  useEffect(() => {
    if (!id || !online) return;
    let stop = false, timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try { const r = await inspection(id); if (stop) return; setRemote(r); setError(""); if (!WORKING.includes(r.state)) return; }
      catch (e) { if (stop) return; setError(problem(e)); }
      timer = setTimeout(ask, 2000);
    };
    void ask();
    return () => { stop = true; clearTimeout(timer); };
  }, [id, online]);

  if (!item) return <Page title="Not on this phone" onBack={onBack}><Text style={type.small}>This inspection was removed from the phone.</Text></Page>;
  const edge = item.edge ? JSON.parse(item.edge) as { score: number | null; decision: keyof typeof DECISION; modelVersion: string; inferenceMs: number | null } : null;
  const regions = remote?.decision ? remote.regions : local?.regions ?? [], height = width / ratio, asset = assets.find((a) => a.id === item.assetId);
  const heatmapUrl = remote?.heatmapUrl && session ? session.server + remote.heatmapUrl : null;
  // The server decides. Its failure is shown as a failure and never covered by the preliminary result.
  const title = remote?.decision ? DECISION[remote.decision] : remote?.state === "Failed" ? "The server could not inspect it" : edge ? `${DECISION[edge.decision]}, preliminary` : item.state === "sent" ? "The server is inspecting" : "No result yet";
  const again = async () => { setBusy(true); setError(""); try { const r = await onPhone(item.image, asset?.category ?? ""); results.set(itemKey, r); setLocal(r); } catch (e) { setError(problem(e)); } setBusy(false); };

  return (
    <Page title={title} onBack={onBack}>
      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ height, backgroundColor: c.surface }}>
        {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} accessibilityLabel={`Photo of ${asset?.tag ?? "the asset"}, ${partName(item.component)}`} /> : <Text style={[type.small, { padding: 20 }]}>The photo is no longer on this phone.</Text>}
        {heatmapUrl ? <Image source={{ uri: heatmapUrl }} style={[StyleSheet.absoluteFill, { opacity: strength }]} />
          : map && width ? <Canvas style={[StyleSheet.absoluteFill, { opacity: strength }]}><SkiaImage image={map} x={0} y={0} width={width} height={height} fit="fill" /></Canvas> : null}
        {marks ? regions.map((r, i) => <View key={i} pointerEvents="none" style={{ position: "absolute", left: r.x * width, top: r.y * height, width: r.width * width, height: r.height * height, borderWidth: 2, borderColor: c.text }}><Text style={s.mark}>{i + 1}</Text></View>) : null}
      </View>
      {heatmapUrl || map ? (
        <View>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}><Text style={type.small}>Photo</Text><Text style={type.small}>{heatmapUrl ? "Heatmap from the server" : "Heatmap from this phone"}</Text></View>
          <Slider value={strength} onChange={setStrength} />
          {regions.length ? <Button onPress={() => setMarks(!marks)}>{marks ? "Hide marked areas" : "Show marked areas"}</Button> : null}
        </View>
      ) : null}
      {error ? <Notice tone="critical">{error}</Notice> : null}

      {item.state !== "sent" ? <Notice tone={item.state === "refused" ? "critical" : "warning"}>{`${QUEUE[item.state]}. ${item.message ?? (online ? "" : "It is sent when the connection returns.")}`}</Notice> : null}
      {item.state === "refused" ? <Button kind="primary" onPress={() => { void retry(item.key); }}>Send again</Button> : null}
      {remote?.failureReason ? <Notice tone="critical">{remote.failureReason}</Notice> : null}

      {remote?.decision ? (
        <Section title="Server result">
          {remote.anomalyScore !== null && remote.threshold !== null ? <ScoreRule score={remote.anomalyScore} threshold={remote.threshold} /> : <Text style={type.small}>{QUALITY[remote.imageQuality as keyof typeof QUALITY] ?? "This photo was not scored."}</Text>}
          <Text style={type.mono}>{remote.code}{"\n"}{remote.modelVersion}{remote.inferenceMs !== null ? `\n${Math.round(remote.inferenceMs)} ms` : ""}</Text>
          <Text style={type.small}>{remote.decision === "review_required" ? "A person has to review this before anything else happens." : "This is not a statement that the part is safe to use."}</Text>
        </Section>
      ) : null}
      {edge ? (
        <Section title="Preliminary result from this phone">
          {edge.score !== null && local ? <ScoreRule score={edge.score} threshold={local.manifest.threshold} /> : edge.score !== null ? <Text style={type.mono}>score {edge.score.toFixed(2)}</Text> : null}
          <Text style={type.mono}>{edge.modelVersion}{edge.inferenceMs !== null ? `\n${Math.round(edge.inferenceMs)} ms on this phone` : ""}</Text>
          {remote?.decision && remote.decision !== edge.decision ? <Notice tone="warning">The server came to a different result. The server result counts.</Notice> : null}
          {local ? null : <Button busy={busy} disabled={!uri} onPress={again}>Show the heatmap again</Button>}
        </Section>
      ) : null}
      <Text style={type.small}>{`${asset?.tag ?? ""} ${partName(item.component)}\n${when(item.capturedAt)}, ${item.source === "live" ? "live photo" : "recorded photo"}`}</Text>
    </Page>
  );
}
const s = StyleSheet.create({ mark: { ...type.mono, alignSelf: "flex-start", backgroundColor: c.canvas, color: c.text, paddingHorizontal: 5 } });
