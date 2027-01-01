import type { Item, Quality } from "@vanta/edge";
import type { Mode } from "./store";

export const MODES: Record<Mode, { name: string; says: string }> = {
  server: { name: "Server", says: "The server inspects the photo. Without a connection it waits on this phone." },
  phone: { name: "Phone", says: "This phone gives a preliminary result. The server decides after the photo is sent." },
  replay: { name: "Replay", says: "Uses recorded photos instead of the camera. They are marked as recorded." },
};
export const QUALITY: Record<Quality, string> = {
  acceptable: "Light and sharpness are fine", underexposed: "Too dark. Add light and take it again.", overexposed: "Too bright. Avoid direct reflections and take it again.", blurred: "Not sharp. Hold still, tap the part to focus and take it again.",
};
export const DECISION = { review_required: "Visual anomaly", no_anomaly_flagged: "No anomaly flagged", retake_required: "Not scored" } as const;
export const QUEUE: Record<Item["state"], string> = { waiting: "Waiting to send", sending: "Sending", sent: "Sent", refused: "Refused" };
export const partName = (p: string | null) => p ? p[0].toUpperCase() + p.slice(1).replace("-", " ") : "No part chosen";
export const when = (iso: string | number) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const problem = (e: unknown) => e instanceof Error ? e.message : "Something went wrong.";
