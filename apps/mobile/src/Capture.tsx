import type { Quality } from "@vanta/edge";
import { randomUUID } from "expo-crypto";
import { useLowPowerMode } from "expo-battery";
import { launchImageLibraryAsync } from "expo-image-picker";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Image, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Camera, CommonResolutions, useCameraDevice, useCameraPermission, usePhotoOutput } from "react-native-vision-camera";
import { onPhone, prepare, quality, results } from "./infer";
import { change, photo, refresh, remove, submit, useStore } from "./store";
import { c, GUTTER, type } from "./theme";
import { Button, Notice, Row, Sheet } from "./ui";
import { MODES, partName, problem, QUALITY } from "./words";

const FLASH = { off: "on", on: "auto", auto: "off" } as const;
type Shot = { key: string; image: string; source: "live" | "recorded"; capturedAt: string; quality: Quality | null };

export function useForeground() {
  const [active, setActive] = useState(AppState.currentState !== "background");
  useEffect(() => { const s = AppState.addEventListener("change", (v) => setActive(v === "active")); return () => s.remove(); }, []);
  return active;
}
/** Camera access can be refused for good. Then only the system settings can give it back. */
export function NoCamera({ permission }: { permission: ReturnType<typeof useCameraPermission> }) {
  return (
    <View style={s.middle}>
      <Text style={type.heading}>The camera is off</Text>
      <Text style={[type.small, { textAlign: "center" }]}>VANTA needs the camera to photograph parts. You can still inspect recorded photos.</Text>
      {permission.canRequestPermission
        ? <Button kind="primary" onPress={() => { void permission.requestPermission(); }}>Allow the camera</Button>
        : <Button kind="primary" onPress={() => { void Linking.openSettings(); }}>Open system settings</Button>}
    </View>
  );
}

export function Capture({ onResult, onHistory, onSettings, onMarkers }: { onResult: (key: string) => void; onHistory: () => void; onSettings: () => void; onMarkers: () => void }) {
  const { settings, assets, components, items, online, signedOut } = useStore();
  const screen = useWindowDimensions(), safe = useSafeAreaInsets(), lowPower = useLowPowerMode(), foreground = useForeground();
  const permission = useCameraPermission(), device = useCameraDevice("back");
  const output = usePhotoOutput({ targetResolution: CommonResolutions.FHD_4_3, containerFormat: "jpeg", quality: 0.95, qualityPrioritization: "balanced" });
  const [flash, setFlash] = useState<keyof typeof FLASH>("off");
  const [shot, setShot] = useState<Shot | null>(null), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState(""), [choose, setChoose] = useState(false);
  const working = useRef(false);
  const asset = assets.find((a) => a.id === settings.assetId), replay = settings.mode === "replay";
  const side = Math.min(screen.width - 2 * GUTTER, screen.height - 2 * (safe.bottom + 232), 620);
  const waiting = items.filter((i) => i.state === "waiting" || i.state === "sending").length;
  const ready = !!asset && !!device && permission.hasPermission && !replay && !busy;

  const work = async (label: string, f: () => Promise<void>) => {
    if (working.current) return; // A double tap must not take two photos.
    working.current = true; setBusy(label); setError("");
    try { await f(); } catch (e) { setError(problem(e)); }
    working.current = false; setBusy(null);
  };
  const take = async (uri: string, source: Shot["source"], capturedAt: string, framed: boolean) => {
    const key = randomUUID(), image = await prepare(uri, key, framed ? screen : null, side);
    setShot({ key, image, source, capturedAt, quality: await quality(image, asset!.category) });
  };
  const capture = () => work("Taking the photo", async () => {
    const capturedAt = new Date().toISOString();
    const file = await output.capturePhotoToFile({ flashMode: device?.hasFlash ? flash : "off" }, {});
    await take(file.filePath.startsWith("file:") ? file.filePath : "file://" + file.filePath, "live", capturedAt, true);
  });
  const pick = () => work("Opening the photo", async () => {
    const r = await launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
    if (!r.canceled) await take(r.assets[0].uri, "recorded", new Date().toISOString(), false);
  });
  const discard = () => { if (shot) remove(shot.image); setShot(null); setError(""); };
  const use = (onThisPhone: boolean) => work(onThisPhone ? "Inspecting on this phone" : "Saving", async () => {
    if (!shot || !asset) return;
    let edge: string | null = null;
    if (onThisPhone) {
      const r = await onPhone(shot.image, asset.category);
      results.set(shot.key, r);
      edge = JSON.stringify({ modelVersion: r.modelVersion, score: r.score, decision: r.decision, inferenceMs: r.inferenceMs });
    }
    await submit({ key: shot.key, image: shot.image, assetId: asset.id, component: settings.component, source: shot.source, capturedAt: shot.capturedAt, edge });
    setShot(null);
    onResult(shot.key);
  });

  if (shot) {
    const bad = shot.quality !== null && shot.quality !== "acceptable", local = settings.mode === "phone";
    return (
      <View style={[s.confirm, { paddingTop: safe.top + 16, paddingBottom: safe.bottom + 16 }]}>
        <Text accessibilityRole="header" style={type.heading}>{asset?.tag}, {partName(settings.component)}</Text>
        <Image source={{ uri: photo(shot.image).uri }} resizeMode="contain" style={{ flex: 1, backgroundColor: c.surface, borderRadius: 10 }} accessibilityLabel="The photo that will be inspected" />
        <Notice tone={bad ? "warning" : "info"}>{shot.quality ? QUALITY[shot.quality] : "The server checks light and sharpness, because no model is installed on this phone."}{shot.source === "recorded" ? " This is a recorded photo." : ""}</Notice>
        {error ? <Notice tone="critical">{error}</Notice> : null}
        {busy ? <Text style={type.small}>{busy}</Text> : null}
        {bad ? null : <Button kind="primary" busy={!!busy} onPress={() => use(local || (replay && shot.quality !== null))}>{local ? "Inspect on this phone" : "Inspect this photo"}</Button>}
        {local && error ? <Button disabled={!!busy} onPress={() => use(false)}>Send to the server instead</Button> : null}
        <Button kind={bad ? "primary" : "plain"} disabled={!!busy} onPress={discard}>{shot.source === "recorded" ? "Choose another photo" : "Take it again"}</Button>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: c.canvas }}>
      {!replay && permission.hasPermission && device
        ? <Camera style={StyleSheet.absoluteFill} device={device} isActive={foreground} outputs={[output]} resizeMode="cover" enableNativeZoomGesture enableNativeTapToFocusGesture onError={(e) => setError(problem(e))} />
        : replay ? <View style={s.middle}><Text style={type.heading}>Replay</Text><Text style={[type.small, { textAlign: "center" }]}>{MODES.replay.says}</Text></View>
        : !permission.hasPermission ? <NoCamera permission={permission} />
        : <View style={s.middle}><Text style={type.heading}>No rear camera found</Text><Text style={type.small}>Use Gallery or Replay.</Text></View>}

      {replay || !permission.hasPermission || !device ? null : (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}>
          <View style={{ width: side, height: side, alignItems: "center", justifyContent: "center" }}>
            <View style={[s.corner, { left: 0, top: 0, borderLeftWidth: 2, borderTopWidth: 2 }]} /><View style={[s.corner, { right: 0, top: 0, borderRightWidth: 2, borderTopWidth: 2 }]} />
            <View style={[s.corner, { left: 0, bottom: 0, borderLeftWidth: 2, borderBottomWidth: 2 }]} /><View style={[s.corner, { right: 0, bottom: 0, borderRightWidth: 2, borderBottomWidth: 2 }]} />
            <View style={{ width: side * 0.82, height: side * 0.82, borderRadius: side, borderWidth: 1, borderStyle: "dashed", borderColor: "rgba(241,244,247,0.45)" }} />
          </View>
        </View>
      )}

      <View style={[s.top, { paddingTop: safe.top + 8 }]}>
        <Pressable onPress={() => setChoose(true)} accessibilityRole="button" accessibilityLabel={`Change asset and part. Now ${asset?.tag ?? "none"}, ${partName(settings.component)}`} style={s.asset}>
          <Text style={type.heading} numberOfLines={1}>{asset?.tag ?? "Choose an asset"}</Text>
          <Text style={type.small} numberOfLines={1}>{partName(settings.component)}</Text>
        </Pressable>
        <View style={{ alignItems: "flex-end", gap: 2 }} accessible>
          <Text style={[type.small, { color: c.text }]}>{MODES[settings.mode].name}</Text>
          <Text style={[type.small, !online && { color: c.warning }]}>{online ? "Online" : "Offline"}{waiting ? `, ${waiting} waiting` : ""}</Text>
          {lowPower ? <Text style={[type.small, { color: c.warning }]}>Power saving</Text> : null}
        </View>
      </View>

      <View style={[s.bottom, { paddingBottom: safe.bottom + 12 }]}>
        {signedOut ? <Row title="Sign in to send" detail="Photos stay on this phone until then." onPress={onSettings} /> : null}
        {error ? <Notice tone="critical">{error}</Notice> : null}
        {busy ? <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}><ActivityIndicator color={c.text} /><Text style={type.small}>{busy}</Text></View>
          : <Text style={type.small} numberOfLines={1}>{asset ? `Checks ${asset.category.replace("_", " ")} surfaces` : "Assets load when you are signed in and online"}</Text>}
        <View style={s.controls}>
          <View style={{ flex: 1 }}><Button onPress={pick} disabled={!asset || !!busy}>Gallery</Button></View>
          <Pressable onPress={capture} disabled={!ready} accessibilityRole="button" accessibilityLabel="Take the photo" accessibilityState={{ disabled: !ready }} style={({ pressed }) => [s.shutter, { opacity: ready ? 1 : 0.35, transform: [{ scale: pressed ? 0.95 : 1 }] }]}><View style={s.inner} /></Pressable>
          <View style={{ flex: 1 }}>{device?.hasFlash && !replay ? <Button onPress={() => setFlash(FLASH[flash])} label={`Flash is ${flash}`}>{`Flash ${flash}`}</Button> : <Button onPress={onHistory}>History</Button>}</View>
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {device?.hasFlash && !replay ? <View style={{ flex: 1 }}><Button onPress={onHistory}>History</Button></View> : null}
          <View style={{ flex: 1 }}><Button onPress={onMarkers}>Markers</Button></View>
          <View style={{ flex: 1 }}><Button onPress={onSettings}>Settings</Button></View>
        </View>
      </View>

      <Sheet open={choose} onClose={() => setChoose(false)} title="What are you inspecting?">
        {assets.length ? null : <Notice tone="warning">No assets on this phone yet. Sign in with a connection to load them.</Notice>}
        {assets.map((a) => <Row key={a.id} title={a.tag} detail={`${a.name}, ${a.location}`} chosen={a.id === settings.assetId} onPress={() => { change({ assetId: a.id, component: null }); refresh().catch((e) => setError(problem(e))); }} />)}
        {components.length ? <Text style={[type.heading, { marginTop: 20 }]}>Part</Text> : null}
        {components.map((p) => <Row key={p} title={partName(p)} chosen={p === settings.component} onPress={() => change({ component: p })} />)}
      </Sheet>
    </View>
  );
}
const s = StyleSheet.create({
  middle: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 40, paddingBottom: 200 },
  corner: { position: "absolute", width: 28, height: 28, borderColor: c.text },
  top: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12, paddingHorizontal: GUTTER, paddingBottom: 10, backgroundColor: c.scrim },
  asset: { flex: 1, minHeight: 48, justifyContent: "center" },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, gap: 12, paddingHorizontal: GUTTER, paddingTop: 12, backgroundColor: c.scrim },
  controls: { flexDirection: "row", alignItems: "center", gap: 16 },
  shutter: { width: 76, height: 76, borderRadius: 38, borderWidth: 3, borderColor: c.signal, padding: 5 }, inner: { flex: 1, borderRadius: 33, backgroundColor: c.text },
  confirm: { flex: 1, backgroundColor: c.canvas, paddingHorizontal: GUTTER, gap: 14 },
});
