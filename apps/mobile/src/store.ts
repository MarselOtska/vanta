// Everything the phone keeps: session, settings, models and the queue of inspections.
import { type Capture, install, type Item, type Manifest, type ModelFiles, outcome, type Outcome, Queue } from "@vanta/edge";
import { CryptoDigestAlgorithm, digest } from "expo-crypto";
import { fetch } from "expo/fetch";
import { Directory, File, Paths } from "expo-file-system";
import { getNetworkStateAsync } from "expo-network";
import * as SecureStore from "expo-secure-store";
import { openDatabaseSync } from "expo-sqlite";
import { useSyncExternalStore } from "react";

export type Mode = "server" | "phone" | "replay";
export type Asset = { id: string; tag: string; name: string; location: string; category: string };
export type Session = { server: string; name: string; role: string; token: string };
/** Focal length in pixels of the detection image, measured by the user on this phone. */
export type Calibration = { focal: number; width: number; at: string };
export type Settings = { mode: Mode; assetId: string | null; component: string | null; markerSize: number; markers: Record<string, string>; calibration: Calibration | null; blocked: string[] };
export type Inspection = {
  id: string; code: string; state: string; decision: "review_required" | "no_anomaly_flagged" | "retake_required" | null; anomalyScore: number | null; threshold: number | null;
  modelVersion: string | null; imageQuality: string | null; heatmapUrl: string | null; failureReason: string | null; inferenceMs: number | null;
  regions: { x: number; y: number; width: number; height: number; peak: number }[];
};

const db = openDatabaseSync("vanta.db");
db.execSync("pragma journal_mode = wal; create table if not exists kept (name text primary key, value text not null)");
function read<T>(name: string, otherwise: T): T {
  const row = db.getFirstSync<{ value: string }>("select value from kept where name = ?", name);
  return row ? JSON.parse(row.value) as T : otherwise;
}
const keep = (name: string, value: unknown) => { db.runSync("insert or replace into kept (name, value) values (?, ?)", name, JSON.stringify(value)); };

const queue = new Queue({ run: async (sql, ...args) => { await db.runAsync(sql, args); }, all: (sql, ...args) => db.getAllAsync(sql, args) });
const readSession = () => { try { const s = SecureStore.getItem("session"); return s ? JSON.parse(s) as Session : null; } catch { return null; } };

type State = { session: Session | null; signedOut: boolean; settings: Settings; assets: Asset[]; components: string[]; items: Item[]; installed: Manifest[]; online: boolean };
let state: State = {
  session: readSession(), signedOut: false, assets: read("assets", []), components: read("components", []), items: [], installed: read("models", []), online: true,
  settings: { mode: "server", assetId: null, component: null, markerSize: 0.06, markers: {}, calibration: null, blocked: [], ...read<Partial<Settings>>("settings", {}) },
};
const listeners = new Set<() => void>();
function set(next: Partial<State>) { state = { ...state, ...next }; listeners.forEach((f) => f()); }
export const get = () => state;
export const useStore = () => useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, get);
export function change(next: Partial<Settings>) { const settings = { ...state.settings, ...next }; keep("settings", settings); set({ settings }); }

// --- server -----------------------------------------------------------------------------------------------------------
/** Passwords and photos only go over plain http to a machine on the own network. */
export function serverAddress(text: string) {
  let url: URL;
  try { url = new URL(text.trim()); } catch { throw new Error("Enter the full address, for example https://vanta.example.com"); }
  const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname) || url.hostname.endsWith(".local");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("Use https. Plain http is only allowed for a server on your own network.");
  return url.origin;
}
export class ServerError extends Error { constructor(message: string, readonly status: number, readonly body: Record<string, unknown> | null) { super(message); } }
async function call<T>(server: string, path: string, json?: unknown, token?: string): Promise<T> {
  const r = await fetch(server + "/api" + path, {
    method: json === undefined ? "GET" : "POST", body: json === undefined ? undefined : JSON.stringify(json), signal: AbortSignal.timeout(15_000),
    headers: { ...(json === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  }).catch(() => { throw new ServerError("The server did not answer.", 0, null); });
  const body = await r.json().catch(() => null) as Record<string, unknown> | null;
  if (r.ok) return body as T;
  if (r.status === 401 && token) set({ signedOut: true });
  throw new ServerError(String(body?.detail ?? body?.title ?? `The server answered ${r.status}.`), r.status, body);
}
function authed<T>(path: string) {
  if (!state.session) throw new ServerError("Sign in first.", 401, null);
  return call<T>(state.session.server, path, undefined, state.session.token);
}
export const demoRoles = async (server: string) => (await call<{ demo: boolean }>(server, "/auth/options")).demo;
export async function signIn(server: string, body: { role: string } | { email: string; password: string; newPassword?: string }) {
  const s = await call<Omit<Session, "server">>(server, "role" in body ? "/auth/demo" : "/auth/login", body);
  const session = { server, name: s.name, role: s.role, token: s.token };
  // Another account or server must not inherit cached assets. Queued photos stay: they carry no account data.
  if (state.session && (state.session.server !== server)) { keep("assets", []); keep("components", []); set({ assets: [], components: [] }); }
  await SecureStore.setItemAsync("session", JSON.stringify(session), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  set({ session, signedOut: false });
  await refresh();
}
export async function signOut() { await SecureStore.deleteItemAsync("session"); set({ session: null, signedOut: false }); }
/** Assets and parts are cached so that an inspection can start without a connection. */
export async function refresh() {
  const assets = await authed<Asset[]>("/assets");
  const assetId = assets.some((a) => a.id === state.settings.assetId) ? state.settings.assetId : assets[0]?.id ?? null;
  const components = assetId ? (await authed<{ all: string[] }>(`/assets/${assetId}`)).all : [];
  keep("assets", assets); keep("components", components);
  set({ assets, components });
  change({ assetId });
}
export const inspection = (id: string) => authed<Inspection>(`/inspections/${id}`);
export const offered = () => authed<Manifest[]>("/edge/models");

// --- queue ------------------------------------------------------------------------------------------------------------
const folder = (name: string) => { const d = new Directory(Paths.document, name); if (!d.exists) d.create({ intermediates: true }); return d; };
// iOS moves the app folder on every update, so only the file name is stored.
export const photo = (name: string) => new File(folder("captures"), name);
const reload = async () => set({ items: await queue.list() });
async function send(item: Item): Promise<Outcome> {
  const s = state.session;
  if (!s || state.signedOut) return { kind: "signedOut" };
  const file = photo(item.image);
  if (!file.exists) return { kind: "refused", message: "The photo is no longer on this phone." };
  await reload();
  const r = await file.upload(`${s.server}/api/inspections`, {
    httpMethod: "POST", uploadType: 1, fieldName: "image", mimeType: "image/jpeg", headers: { Authorization: `Bearer ${s.token}`, "Idempotency-Key": item.key },
    parameters: { assetId: item.assetId, capturedAt: item.capturedAt, source: item.source, ...(item.component ? { component: item.component } : {}), ...(item.edge ? { edge: item.edge } : {}) },
  });
  let body = null;
  try { body = JSON.parse(r.body); } catch { /* an error page from a proxy */ }
  const out = outcome(r.status, body);
  if (out.kind === "signedOut") set({ signedOut: true });
  return out;
}
export async function sync(connectionReturned = false) { await queue.sync(send, connectionReturned); await reload(); }
export async function submit(capture: Capture) { await queue.add(capture); await reload(); void sync(); }
export async function retry(key: string) { await queue.retry(key); await sync(); }
export async function discard(item: Item) { await queue.remove(item.key); await reload(); if (!state.items.some((i) => i.key === item.key)) remove(item.image); }
export function remove(image: string) { const f = photo(image); if (f.exists) f.delete(); }
export async function start() {
  await queue.open();
  // A photo that the server has is kept for seven days.
  for (const image of await queue.clearSent(Date.now() - 7 * 86_400_000)) remove(image);
  await reload();
  set({ online: (await getNetworkStateAsync()).isInternetReachable !== false });
  if (state.session) { refresh().catch(() => {}); void sync(true); }
}
export function network(online: boolean) {
  const returned = online && !state.online;
  if (online !== state.online) set({ online });
  if (returned) void sync(true);
}

// --- models -----------------------------------------------------------------------------------------------------------
const modelName = (version: string) => { if (!/^[\w.-]{1,100}$/.test(version)) throw new Error("The model has an unusable version name."); return version + ".onnx"; };
export const modelFile = (version: string) => new File(folder("models"), modelName(version));
export const files: ModelFiles = {
  installed: async () => state.installed,
  async sizeAndHash(version) {
    const f = modelFile(version);
    if (!f.exists) return null;
    const hash = new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, await f.bytes()));
    return { size: f.size, sha256: Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") };
  },
  async download(m) {
    const s = state.session;
    if (!s) throw new Error("Sign in first.");
    await File.downloadFileAsync(`${s.server}/api/edge/models/${encodeURIComponent(m.modelVersion)}/file`, modelFile(m.modelVersion), { headers: { Authorization: `Bearer ${s.token}` }, idempotent: true });
  },
  async record(m) { const installed = [m, ...state.installed.filter((x) => x.modelVersion !== m.modelVersion)]; keep("models", installed); set({ installed }); },
  async remove(version) { const f = modelFile(version); if (f.exists) f.delete(); const installed = state.installed.filter((x) => x.modelVersion !== version); keep("models", installed); set({ installed }); },
};
export async function installModel(m: Manifest) { await install(files, m); change({ blocked: state.settings.blocked.filter((v) => v !== m.modelVersion) }); }
