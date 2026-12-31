export type State = "Draft" | "Captured" | "Processing" | "NeedsRetake" | "ReviewRequired" | "Reviewed" | "Approved"
  | "Rejected" | "WorkOrderCreated" | "Failed";
export type Region = { x: number; y: number; width: number; height: number; peak: number };
export type Summary = {
  id: string; code: string; state: State; source: "live" | "recorded" | "synthetic"; capturedAt: string; receivedAt: string;
  decision: "review_required" | "no_anomaly_flagged" | "retake_required" | null; anomalyScore: number | null;
  threshold: number | null; inferenceMs: number | null; modelVersion: string | null; imageQuality: string | null;
  asset: string; location: string; category: string; imageUrl: string;
};
export type Detail = Summary & {
  heatmapUrl: string | null; regions: Region[]; failureReason: string | null; version: number; assetName: string;
  workOrder: { number: string; title: string; createdAt: string; simulated: true } | null;
  events: { from: State; to: State; actor: string; note: string | null; at: string }[];
};
export type Asset = { id: string; tag: string; name: string; location: string; category: string };
export type Overview = { total: number; states: Partial<Record<State, number>>; flagged: number; workOrders: number; meanInferenceMs: number | null };
export type Session = { name: string; role: string; token: string };

const KEY = "vanta.session";
export function session(): Session | null {
  try { return JSON.parse(sessionStorage.getItem(KEY) ?? "null"); } catch { return null; }
}
export function setSession(s: Session | null) {
  if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); else sessionStorage.removeItem(KEY);
}

export async function signIn(role: string) {
  setSession(await call<Session>("/auth/demo", { method: "POST", json: { role } }));
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function call<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = session()?.token;
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.json !== undefined) headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  } catch { throw new ApiError("No connection to the server.", 0); }
  if (response.status === 401) { setSession(null); location.assign("/sign-in"); }
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw new ApiError(problem?.detail ?? (response.status === 403 ? "Your role cannot do this." : `The server returned ${response.status}.`), response.status);
  }
  return response.json();
}

export const stateLabel: Record<State, string> = {
  Draft: "Draft", Captured: "Waiting for analysis", Processing: "Analysing", NeedsRetake: "Retake needed",
  ReviewRequired: "Needs review", Reviewed: "Reviewed, no action", Approved: "Anomaly confirmed", Rejected: "Result rejected",
  WorkOrderCreated: "Work order created", Failed: "Analysis failed",
};
export const decisionLabel = {
  review_required: "Visual anomaly", no_anomaly_flagged: "No anomaly flagged", retake_required: "Not scored",
};
export const time = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const num = (n: number | null | undefined, digits = 1, unit = "") => n == null ? "Not measured" : `${n.toFixed(digits)}${unit}`;
