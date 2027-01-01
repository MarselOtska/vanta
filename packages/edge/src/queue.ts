// Inspections taken without a connection. The key is made with the photo, so sending twice cannot create two inspections.
export type Db = { run(sql: string, ...args: (string | number | null)[]): Promise<void>; all<T>(sql: string, ...args: (string | number | null)[]): Promise<T[]> };
export type Capture = { key: string; image: string; assetId: string; component: string | null; source: "live" | "recorded"; capturedAt: string; edge: string | null };
export type Item = Capture & { state: "waiting" | "sending" | "sent" | "refused"; attempts: number; retryAt: number; message: string | null; inspectionId: string | null; createdAt: number };
/** What the server said. "offline" also covers timeouts and 5xx answers, because the server may or may not have stored it. */
export type Outcome = { kind: "stored"; id: string } | { kind: "refused"; message: string } | { kind: "signedOut" } | { kind: "offline" };

export class Queue {
  private busy: Promise<number> | null = null;
  constructor(private db: Db, private now: () => number = Date.now) {}

  async open() {
    await this.db.run(`create table if not exists captures (key text primary key, image text not null, assetId text not null, component text, source text not null, capturedAt text not null,
      edge text, state text not null, attempts integer not null default 0, retryAt integer not null default 0, message text, inspectionId text, createdAt integer not null)`);
    // The app was closed while sending. The key makes sending again safe.
    await this.db.run("update captures set state = ?, retryAt = 0 where state = ?", "waiting", "sending");
  }
  async add(c: Capture) {
    await this.db.run("insert or ignore into captures (key, image, assetId, component, source, capturedAt, edge, state, createdAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      c.key, c.image, c.assetId, c.component, c.source, c.capturedAt, c.edge, "waiting", this.now());
  }
  list() { return this.db.all<Item>("select * from captures order by createdAt desc, rowid desc limit 200"); }
  async retry(key: string) { await this.db.run("update captures set state = ?, retryAt = 0, message = null where key = ? and state = ?", "waiting", key, "refused"); }
  async remove(key: string) { await this.db.run("delete from captures where key = ? and state <> ?", key, "sending"); }
  async clearSent(before: number) {
    const old = await this.db.all<Item>("select * from captures where state = ? and createdAt < ?", "sent", before);
    for (const i of old) await this.remove(i.key);
    return old.map((i) => i.image);
  }

  /** Sends what is due, oldest first. Only one run at a time; a second call joins the first. Returns how many were stored. */
  sync(send: (item: Item) => Promise<Outcome>, connectionReturned = false): Promise<number> {
    return this.busy ??= this.work(send, connectionReturned).finally(() => { this.busy = null; });
  }
  private async work(send: (item: Item) => Promise<Outcome>, connectionReturned: boolean) {
    if (connectionReturned) await this.db.run("update captures set retryAt = 0 where state = ?", "waiting");
    let stored = 0;
    for (;;) {
      const [item] = await this.db.all<Item>("select * from captures where state = ? and retryAt <= ? order by createdAt, rowid limit 1", "waiting", this.now());
      if (!item) return stored;
      await this.db.run("update captures set state = ?, attempts = attempts + 1 where key = ?", "sending", item.key);
      const out = await send(item).catch((): Outcome => ({ kind: "offline" }));
      if (out.kind === "stored") { stored++; await this.db.run("update captures set state = ?, inspectionId = ?, message = null where key = ?", "sent", out.id, item.key); }
      else if (out.kind === "refused") await this.db.run("update captures set state = ?, message = ? where key = ?", "refused", out.message, item.key);
      else {
        const wait = out.kind === "offline" ? Math.min(15 * 60_000, 5_000 * 2 ** item.attempts) : 0;
        await this.db.run("update captures set state = ?, retryAt = ?, message = ? where key = ?", "waiting", this.now() + wait, out.kind === "offline" ? "No connection" : "Sign in to send", item.key);
        return stored; // The next one would fail the same way.
      }
    }
  }
}
/** Status codes of POST /api/inspections. */
export const outcome = (status: number, body: { id?: string; detail?: string; title?: string } | null): Outcome =>
  status >= 200 && status < 300 && body?.id ? { kind: "stored", id: body.id }
    : status === 401 ? { kind: "signedOut" }
    : status === 408 || status === 429 || status >= 500 || status < 300 ? { kind: "offline" }
    : { kind: "refused", message: body?.detail ?? body?.title ?? `The server refused it (${status}).` };
