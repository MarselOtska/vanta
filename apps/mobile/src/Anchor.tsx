// Labels that stay on a printed marker. Nothing is drawn unless a marker of known size is tracked.
import { apply, AR, calibrate, type Camera as Lens, cameraFromFov, cover, estimatePose, type Marker, markerCorners, project, type Track, Tracker, uprightSize, uprightToFrame } from "@vanta/edge";
import { Canvas, Path, Skia } from "@shopify/react-native-skia";
import { useLowPowerMode } from "expo-battery";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Camera, type CameraRef, CommonResolutions, useCameraDevice, useCameraPermission, useFrameOutput } from "react-native-vision-camera";
import { useResizer } from "react-native-vision-camera-resizer";
import { createSynchronizable, scheduleOnRN } from "react-native-worklets";
import { NoCamera, useForeground } from "./Capture";
import { change, useStore } from "./store";
import { c, GUTTER, type } from "./theme";
import { Button, Choice, Notice, Row, Sheet } from "./ui";
import { DECISION, partName } from "./words";

const WIDTH = 360, HEIGHT = 480, CALIBRATION_DISTANCE = 0.3;
// Typical main camera, used only when the phone reports no lens data and nothing was calibrated.
const ASSUMED_FOV = 53;
type P = { x: number; y: number };
type Meta = { width: number; height: number; orientation: "up" | "down" | "left" | "right"; focal: number | null; corners: [P, P, P] };
type Drawn = { outline: P[]; stem: P; label: P; opacity: number };
const STATUS = { searching: "Looking for a marker", tracking: "Tracking", lost: "Marker lost" } as const;

export function Anchor({ onBack }: { onBack: () => void }) {
  const { settings, assets, items } = useStore();
  const safe = useSafeAreaInsets(), permission = useCameraPermission(), device = useCameraDevice("back"), foreground = useForeground(), lowPower = useLowPowerMode();
  const camera = useRef<CameraRef>(null);
  const { resizer, error: resizerError } = useResizer({ width: WIDTH, height: HEIGHT, channelOrder: "rgb", dataType: "uint8", scaleMode: "cover", pixelLayout: "interleaved" });
  const detector = useMemo(() => new AR.Detector({ dictionaryName: "ARUCO_MIP_36h12", maxHammingDistance: 3 }), []);
  const rgba = useMemo(() => new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255), []);
  const busy = useMemo(() => createSynchronizable(false), []);
  const tracker = useRef(new Tracker()), view = useRef<{ lens: Lens; toView: (p: P) => P } | null>(null), seen = useRef<Marker | null>(null), lastRun = useRef(0);
  const drawn = useSharedValue<Drawn | null>(null);
  const [status, setStatus] = useState<Track["status"]>("searching"), [marker, setMarker] = useState<number | null>(null), [source, setSource] = useState<"calibrated" | "lens" | "assumed">("assumed");
  const [sheet, setSheet] = useState<"marker" | "calibrate" | null>(null), [note, setNote] = useState(""), [error, setError] = useState("");

  function onPixels(buffer: ArrayBuffer, meta: Meta) {
    try {
      const now = performance.now();
      if (lowPower && now - lastRun.current < 250) return;
      lastRun.current = now;
      const rgb = new Uint8Array(buffer), view3 = camera.current;
      if (!view3) return;
      for (let i = 0, n = WIDTH * HEIGHT; i < n; i++) { rgba[i * 4] = rgb[i * 3]; rgba[i * 4 + 1] = rgb[i * 3 + 1]; rgba[i * 4 + 2] = rgb[i * 3 + 2]; }
      const found = detector.detect({ width: WIDTH, height: HEIGHT, data: rgba }), at = now / 1000;
      // Keep following the same marker while it is visible, otherwise take the largest.
      const span = (m: Marker) => Math.hypot(m.corners[0].x - m.corners[2].x, m.corners[0].y - m.corners[2].y);
      const one = found.find((m) => m.id === seen.current?.id) ?? found.sort((a, b) => span(b) - span(a))[0] ?? null;
      if (one) {
        if (one.id !== seen.current?.id) { tracker.current = new Tracker(); setMarker(one.id); }
        const upright = uprightSize(meta.orientation, meta.width, meta.height), fit = cover(upright.width, upright.height, { width: WIDTH, height: HEIGHT }), own = settings.calibration;
        const focal = own?.width === WIDTH ? own.focal : meta.focal && meta.focal * fit.scale;
        const lens = focal ? { fx: focal, fy: focal, cx: WIDTH / 2, cy: HEIGHT / 2 } : cameraFromFov(WIDTH, HEIGHT, ASSUMED_FOV);
        const [o, x, y] = meta.corners.map((p) => view3.convertCameraPointToViewPoint(p));
        // Detection picture, upright picture, camera buffer, screen.
        const toView = (p: P) => { const f = uprightToFrame({ x: (p.x - fit.x) / fit.scale, y: (p.y - fit.y) / fit.scale }, meta.orientation, meta.width, meta.height); return apply({ o, x, y }, { x: f.x / meta.width, y: f.y / meta.height }); };
        view.current = { lens, toView };
        setSource(own ? "calibrated" : meta.focal ? "lens" : "assumed");
        seen.current = one;
        tracker.current.observe(estimatePose(one.corners, settings.markerSize, lens), at);
      } else tracker.current.observe(null, at);
    } catch (e) { setError(e instanceof Error ? e.message : "Marker tracking stopped."); }
    finally { busy.setBlocking(false); }
  }

  const output = useFrameOutput({
    targetResolution: CommonResolutions.HD_4_3, pixelFormat: "yuv", dropFramesWhileBusy: true, enableCameraMatrixDelivery: true, enablePhysicalBufferRotation: false,
    onFrame(frame) {
      "worklet";
      if (!resizer || busy.getBlocking()) { frame.dispose(); return; }
      busy.setBlocking(true);
      try {
        const small = resizer.resize(frame), pixels = small.getPixelBuffer().slice(0); // The memory belongs to the GPU frame.
        small.dispose();
        const w = frame.width, h = frame.height, matrix = frame.cameraIntrinsicMatrix;
        const corners: [P, P, P] = [frame.convertFramePointToCameraPoint({ x: 0, y: 0 }), frame.convertFramePointToCameraPoint({ x: w, y: 0 }), frame.convertFramePointToCameraPoint({ x: 0, y: h })];
        scheduleOnRN(onPixels, pixels, { width: w, height: h, orientation: frame.orientation, focal: matrix && matrix[0] > 0 ? matrix[0] : null, corners });
      } catch { busy.setBlocking(false); }
      frame.dispose();
    },
  });

  useEffect(() => {
    let id = 0, last: Track["status"] = "searching";
    const draw = () => {
      const t = tracker.current.update(performance.now() / 1000), v = view.current;
      if (t.status !== last) { last = t.status; setStatus(t.status); if (t.status === "searching") { seen.current = null; setMarker(null); } }
      const half = settings.markerSize / 2;
      const points = t.pose && v ? [...markerCorners(settings.markerSize), [0, half, 0] as [number, number, number], [0, half * 3, 0] as [number, number, number]].map((p) => project(t.pose!, v.lens, p)) : [];
      const ok = points.filter((p): p is P => p !== null).map((p) => v!.toView(p));
      drawn.value = ok.length === 6 ? { outline: ok.slice(0, 4), stem: ok[4], label: ok[5], opacity: t.opacity } : null;
      id = requestAnimationFrame(draw);
    };
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, [settings.markerSize, drawn]);

  const path = useDerivedValue(() => {
    const d = drawn.value;
    const text = d ? `M${d.outline.map((p) => `${p.x} ${p.y}`).join("L")}ZM${d.stem.x} ${d.stem.y}L${d.label.x} ${d.label.y}` : "M0 0";
    return Skia.Path.MakeFromSVGString(text)!;
  });
  const opacity = useDerivedValue(() => drawn.value?.opacity ?? 0);
  const label = useAnimatedStyle(() => ({ opacity: drawn.value?.opacity ?? 0, transform: [{ translateX: drawn.value?.label.x ?? 0 }, { translateY: (drawn.value?.label.y ?? 0) - 64 }] }));

  const assetId = marker === null ? undefined : settings.markers[marker], asset = assets.find((a) => a.id === assetId), last = items.find((i) => i.assetId === assetId);
  const verdict = last?.edge ? `Preliminary: ${DECISION[(JSON.parse(last.edge) as { decision: keyof typeof DECISION }).decision]}` : last ? "Inspected from this phone" : "Not inspected from this phone";
  const measure = () => {
    const m = seen.current;
    if (!m || status !== "tracking") { setNote("No marker is visible. Hold it flat, 30 cm from the lens."); return; }
    // A tilted marker looks narrower and would give a wrong focal length.
    const sides = m.corners.map((p, i) => Math.hypot(p.x - m.corners[(i + 1) % 4].x, p.y - m.corners[(i + 1) % 4].y));
    if (Math.max(...sides) / Math.min(...sides) > 1.05) { setNote("The marker is tilted. Hold the phone parallel to it and measure again."); return; }
    const lens = calibrate(m.corners, settings.markerSize, CALIBRATION_DISTANCE, WIDTH, HEIGHT);
    change({ calibration: { focal: lens.fx, width: WIDTH, at: new Date().toISOString() } });
    setNote("Saved for this phone.");
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.canvas }}>
      {permission.hasPermission && device
        ? <Camera ref={camera} style={StyleSheet.absoluteFill} device={device} isActive={foreground} outputs={[output]} resizeMode="cover" onError={(e) => setError(e.message)} />
        : permission.hasPermission ? null : <NoCamera permission={permission} />}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Canvas style={StyleSheet.absoluteFill}><Path path={path} style="stroke" strokeWidth={2} color={c.text} opacity={opacity} /></Canvas>
        <Animated.View style={[s.label, label]}>
          <Text style={type.body} numberOfLines={1}>{asset ? asset.tag : `Marker ${marker ?? ""}`}</Text>
          <Text style={type.small} numberOfLines={1}>{asset ? verdict : "Not linked to an asset"}</Text>
        </Animated.View>
      </View>
      <View style={[s.bar, { bottom: 0, paddingBottom: safe.bottom + 12 }]}>
        <Text accessibilityLiveRegion="polite" style={[type.heading, status === "lost" && { color: c.warning }]}>{STATUS[status]}{marker !== null && status === "tracking" ? ` marker ${marker}` : ""}</Text>
        <Text style={type.small}>{source === "calibrated" ? "Calibrated on this phone" : source === "lens" ? "Uses the lens data of this phone" : "Not calibrated. Labels may sit slightly off."}{last ? `. Last: ${partName(last.component)}` : ""}</Text>
        {error || resizerError ? <Notice tone="critical">{error || `This phone cannot track markers: ${resizerError?.message}`}</Notice> : null}
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}><Button disabled={marker === null} onPress={() => setSheet("marker")}>Link asset</Button></View>
          <View style={{ flex: 1 }}><Button onPress={() => { setNote(""); setSheet("calibrate"); }}>Set up</Button></View>
        </View>
        <Button onPress={onBack}>Back to camera</Button>
      </View>
      <Sheet open={sheet === "marker"} onClose={() => setSheet(null)} title={`Marker ${marker ?? ""}`}>
        <Text style={type.small}>The link is stored on this phone only.</Text>
        {assets.map((a) => <Row key={a.id} title={a.tag} detail={a.name} chosen={a.id === assetId} onPress={() => { if (marker !== null) change({ markers: { ...settings.markers, [marker]: a.id }, assetId: a.id }); setSheet(null); }} />)}
      </Sheet>
      <Sheet open={sheet === "calibrate"} onClose={() => setSheet(null)} title="Marker size and calibration">
        <View style={{ gap: 14 }}>
          <Text style={type.small}>Width of the black square on paper. Measure it after printing: printers often scale.</Text>
          <Choice label="Marker size" value={String(settings.markerSize)} onChange={(v) => change({ markerSize: Number(v) })} options={[0.04, 0.06, 0.1].map((v) => ({ value: String(v), name: `${v * 1000} mm` }))} />
          <Text style={type.small}>To calibrate, lay the marker flat, hold the phone parallel to it with the lens 30 cm away, and measure.</Text>
          {note ? <Notice>{note}</Notice> : null}
          <Button onPress={measure}>Measure at 30 cm</Button>
        </View>
      </Sheet>
    </View>
  );
}
const s = StyleSheet.create({
  label: { position: "absolute", left: 0, top: 0, maxWidth: 260, backgroundColor: c.scrim, borderLeftWidth: 2, borderColor: c.text, paddingHorizontal: 10, paddingVertical: 6 },
  bar: { position: "absolute", left: 0, right: 0, gap: 12, paddingHorizontal: GUTTER, paddingTop: 14, backgroundColor: c.scrim },
});
