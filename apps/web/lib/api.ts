import type { Part } from "@vanta/motor/parts";

export type State = "Draft" | "Captured" | "Processing" | "NeedsRetake" | "ReviewRequired" | "Reviewed" | "Approved"
  | "Rejected" | "WorkOrderCreated" | "Failed";
export type Region = { x: number; y: number; width: number; height: number; peak: number };
export type Summary = {
  id: string; code: string; state: State; source: "live" | "recorded" | "synthetic"; capturedAt: string; receivedAt: string;
  decision: "review_required" | "no_anomaly_flagged" | "retake_required" | null; anomalyScore: number | null;
  threshold: number | null; inferenceMs: number | null; modelVersion: string | null; imageQuality: string | null;
  asset: string; location: string; category: string;
  assetId: string; component: Part | null; imagesDeletedAt: string | null;
  /** Null once the images were deleted by an administrator or the retention policy. */
  imageUrl: string | null;
};
export type Detail = Summary & {
  heatmapUrl: string | null; regions: Region[]; failureReason: string | null; version: number; assetName: string;
  edge: { modelVersion: string; score: number | null; decision: NonNullable<Summary["decision"]>; inferenceMs: number | null } | null;
  workOrder: { number: string; title: string; createdAt: string; simulated: true } | null;
  events: { from: State; to: State; actor: string; note: string | null; at: string }[];
};
export type Asset = { id: string; tag: string; name: string; location: string; category: string };
export type Overview = { total: number; states: Partial<Record<State, number>>; flagged: number; workOrders: number; meanInferenceMs: number | null };
export type AssetDetail = Asset & {
  all: Part[];
  history: (Pick<Summary, "id" | "code" | "state" | "decision" | "anomalyScore" | "threshold" | "modelVersion" | "capturedAt" | "source" | "component"> & { workOrder: string | null })[];
};
export type Reading = { at: string; temperature: number; vibration: number; rpm: number; powerKw: number };
export type Latest = Reading & { sequence: number; operatingHours: number; scenario: string };
export type Telemetry = { source: "simulated"; minutes: number; bucketSeconds: number; status: "never" | "offline" | "online" | "stale"; latest: Latest | null; points: Reading[] };
export type Run = {
  id: string; type: string; name: string; inspectionId: string | null; createdAt: string; processedAt: string | null; failedAt: string | null;
  attempts: number; lastError: string | null; engine: string | null; externalId: string | null; status: "done" | "failed" | "retrying" | "running";
  steps: { name: string; engine: string; at: string; result: string | null }[];
};
export type Workflows = { engine: string; definitions: { type: string; name: string; trigger: string; steps: string[]; counts: { total: number; done: number; failed: number } | null }[]; runs: Run[] };
export type Daily = { received: number; states: Partial<Record<State, number>>; sources: Partial<Record<Summary["source"], number>>; flagged: number; confirmed: number; inferenceP50Ms: number | null; inferenceP95Ms: number | null; medianReviewMinutes: number | null };
export type ModelCheck = { days: number; minReviewed: number; models: { modelVersion: string; inspections: number; flagged: number; reviewed: number; rejectedShare: number | null; retakeShare: number | null; inferenceP50Ms: number | null; inferenceP95Ms: number | null; alerts: string[] }[] };
export type Report = { id: string; day: string; generatedAt: string } & ({ kind: "daily"; content: Daily } | { kind: "model"; content: ModelCheck });
export type Notice = { id: string; title: string; body: string; inspectionId: string | null; createdAt: string; readAt: string | null };
export type User = { id: string; name: string; email: string | null; role: Role; active: boolean; mustChangePassword: boolean; demo: boolean; lockedUntil: string | null };

export type Role = "Technician" | "Supervisor" | "QualityEngineer" | "PlantManager" | "Administrator";
export const roleLabel: Record<Role, string> = {
  Technician: "Technician", Supervisor: "Supervisor", QualityEngineer: "Quality engineer", PlantManager: "Plant manager", Administrator: "Administrator",
};
// These only hide controls that would be refused. The API enforces the same rules.
const allowed = {
  capture: ["Technician", "Supervisor", "QualityEngineer"], review: ["Supervisor", "QualityEngineer"],
  report: ["PlantManager", "QualityEngineer", "Administrator"], retryRun: ["Administrator", "Supervisor", "QualityEngineer"], administer: ["Administrator"],
} satisfies Record<string, Role[]>;
export const can = (action: keyof typeof allowed) => (allowed[action] as string[]).includes(session()?.role ?? "");

export type Session = { name: string; role: Role; token: string };

const KEY = "vanta.session";
export function session(): Session | null {
  try { return JSON.parse(sessionStorage.getItem(KEY) ?? "null"); } catch { return null; }
}
export function setSession(s: Session | null) {
  if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); else sessionStorage.removeItem(KEY);
}

export async function signInDemo(role: Role) {
  setSession(await call<Session>("/auth/demo", { method: "POST", json: { role } }));
}
export async function signIn(email: string, password: string, newPassword?: string) {
  setSession(await call<Session>("/auth/login", { method: "POST", json: { email, password, newPassword } }));
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly body?: Record<string, unknown> | null) { super(message); }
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
  if (response.status === 401 && !path.startsWith("/auth/")) { setSession(null); location.assign("/sign-in"); }
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw new ApiError(problem?.detail ?? (response.status === 403 ? "Your role cannot do this." : `The server returned ${response.status}.`), response.status, problem);
  }
  const text = await response.text(); // Some commands answer with an empty body.
  return (text ? JSON.parse(text) : undefined) as T;
}

export const stateLabel: Record<State, string> = {
  Draft: "Draft", Captured: "Waiting for analysis", Processing: "Analysing", NeedsRetake: "Retake needed",
  ReviewRequired: "Needs review", Reviewed: "Reviewed, no action", Approved: "Anomaly confirmed", Rejected: "Result rejected",
  WorkOrderCreated: "Work order created", Failed: "Analysis failed",
};
export const decisionLabel = {
  review_required: "Visual anomaly", no_anomaly_flagged: "No anomaly flagged", retake_required: "Not scored",
};
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB");
export const date = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
export const time = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const num = (n: number | null | undefined, digits = 1, unit = "") => n == null ? "Not measured" : `${n.toFixed(digits)}${unit}`;
