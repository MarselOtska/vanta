"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { partLabel, parts } from "@vanta/motor/parts";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { type Asset, call, can, type Summary } from "@/lib/api";
import { Failure } from "@/lib/ui";

type Shot = { file: File; url: string; key: string; source: Summary["source"] };
const FRESH = 2 * 60_000;

export default function Page() {
  const router = useRouter();
  const assets = useQuery({ queryKey: ["assets"], queryFn: () => call<Asset[]>("/assets") });
  const [assetId, setAsset] = useState("");
  const [component, setComponent] = useState("");
  const [shot, setShot] = useState<Shot>();
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);
  const chosen = assetId || assets.data?.[0]?.id;

  function pick(file: File | undefined, camera: boolean) {
    if (!file) return;
    // Desktop browsers open a file picker for the camera button, so only a file written just now counts as live.
    const live = camera && Date.now() - file.lastModified < FRESH;
    setShot({ file, url: URL.createObjectURL(file), key: crypto.randomUUID(), source: live ? "live" : "recorded" });
    send.reset();
  }

  const send = useMutation({
    // The key belongs to the photo: sending it again after a dropped connection cannot create a second inspection.
    mutationFn: () => {
      const body = new FormData();
      body.set("image", shot!.file); body.set("assetId", chosen!); body.set("source", shot!.source);
      if (component) body.set("component", component);
      body.set("capturedAt", new Date(shot!.file.lastModified).toISOString());
      return call<Summary>("/inspections", { method: "POST", body, headers: { "Idempotency-Key": shot!.key } });
    },
    onSuccess: (x) => router.push(`/inspections/${x.id}`),
  });

  if (!can("capture")) return <><h1>Capture a part</h1><p className="lead">Technicians, supervisors and quality engineers capture parts. Your role can read the results.</p></>;
  if (assets.error) return <Failure error={assets.error} retry={() => assets.refetch()} />;
  return (
    <div className="capture">
      <h1>Capture a part</h1>
      <label className="field">Asset <select value={chosen ?? ""} onChange={(e) => setAsset(e.target.value)}>
        {assets.data?.map((a) => <option key={a.id} value={a.id}>{a.tag}, {a.name}</option>)}</select></label>
      <label className="field">Component, if you know it <select value={component} onChange={(e) => setComponent(e.target.value)}>
        <option value="">Not linked</option>{parts.map((p) => <option key={p} value={p}>{partLabel[p]}</option>)}</select></label>
      <div className="aim">{shot ? <img src={shot.url} alt="Photo to send" />
        : <p>Fill the frame with one part, from straight above, on a plain dark surface.</p>}</div>
      <div className="pickers">
        <label className="button">{shot ? "Take another photo" : "Take a photo"}<input type="file" accept="image/*" capture="environment" onChange={(e) => pick(e.target.files?.[0], true)} /></label>
        <label className="button">Choose an image<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => pick(e.target.files?.[0], false)} /></label>
      </div>
      {shot && <>
        <label className="check"><input type="checkbox" checked={shot.source === "synthetic"} onChange={(e) => setShot({ ...shot, url: URL.createObjectURL(shot.file), key: crypto.randomUUID(), source: e.target.checked ? "synthetic" : "recorded" })} /> This is a synthetic test image</label>
        <button className="primary" disabled={!chosen || send.isPending} onClick={() => send.mutate()}>{send.isPending ? "Sending" : "Send for analysis"}</button></>}
      {send.error && <><Failure error={send.error} retry={() => send.mutate()} /><p className="muted">The photo stays on this page until you leave it.</p></>}
    </div>
  );
}
