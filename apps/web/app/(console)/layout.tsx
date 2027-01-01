"use client";
import { HttpTransportType, HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { call, can, type Latest, type Notice, roleLabel, type Session, session, setSession, type State, stateLabel, time } from "@/lib/api";
import { LiveContext, type LiveEvent } from "@/lib/live";

type Item = [href: string, label: string, needs?: Parameters<typeof can>[0]];
const groups: [string, Item[]][] = [
  ["Work", [["/overview", "Overview"], ["/capture", "Capture", "capture"], ["/reviews", "Reviews"], ["/inspections", "Inspections"], ["/compare", "Compare"]]],
  ["Plant", [["/live", "Live"], ["/assets", "Assets"], ["/digital-twin", "Digital twin"]]],
  ["System", [["/automation", "Automation"], ["/reports", "Reports"], ["/model-lab", "Model lab"], ["/settings", "Settings", "administer"]]],
];
const bar: Item[] = [["/overview", "Overview"], ["/reviews", "Reviews"], ["/capture", "Capture", "capture"], ["/live", "Live"]];

function Links({ items }: { items: Item[] }) {
  const path = usePathname();
  return items.filter(([, , needs]) => !needs || can(needs)).map(([href, label]) =>
    <Link key={href} href={href} aria-current={path.startsWith(href) ? "page" : undefined}>{label}</Link>);
}
const AllLinks = () => groups.map(([name, items]) => <div key={name} role="group" aria-label={name}><Links items={items} /></div>);

function Notices() {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["notifications"], queryFn: () => call<Notice[]>("/notifications"), refetchInterval: 60_000 });
  const read = useMutation({ mutationFn: () => call("/notifications/read", { method: "POST" }), onSuccess: () => client.invalidateQueries({ queryKey: ["notifications"] }) });
  const unread = q.data?.filter((n) => !n.readAt).length ?? 0;
  return (
    <>
      <button className="quiet" popoverTarget="notices">Notifications{unread > 0 && ` (${unread})`}</button>
      <section id="notices" popover="auto" className="sheet" aria-label="Notifications">
        <div className="head"><h2>Notifications</h2>{unread > 0 && <button onClick={() => read.mutate()} disabled={read.isPending}>Mark all as read</button>}</div>
        {!q.data?.length ? <p className="muted">Nothing yet. Workflows write here when they need you.</p> : <ul>{q.data.map((n) => (
          <li key={n.id} data-unread={!n.readAt}>{n.inspectionId ? <Link href={`/inspections/${n.inspectionId}`}>{n.title}</Link> : <b>{n.title}</b>}<p>{n.body}</p><p className="source">{time(n.createdAt)}</p></li>))}</ul>}
      </section>
    </>
  );
}

export default function Console({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 10_000 } } }));
  const [user, setUser] = useState<Session | null>(null);
  const [link, setLink] = useState<"Connecting" | "Live updates on" | "Live updates off">("Connecting");
  const [latest, setLatest] = useState<Record<string, Latest>>({});
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const router = useRouter();
  const path = usePathname();

  useEffect(() => {
    const s = session();
    if (!s) { router.replace("/sign-in"); return; }
    setUser(s);
    const log = (text: string, id?: string) => setEvents((all) => [{ key: crypto.randomUUID(), at: new Date().toISOString(), text, id }, ...all].slice(0, 40));
    const hub = new HubConnectionBuilder()
      .withUrl("/hubs/live", { accessTokenFactory: () => session()?.token ?? "", transport: HttpTransportType.WebSockets | HttpTransportType.LongPolling })
      .withAutomaticReconnect().configureLogging(LogLevel.None).build();
    hub.on("inspectionChanged", (x: { id: string; code?: string; state?: State }) => {
      client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "telemetry" });
      log(`${x.code ?? "Inspection"}: ${x.state ? stateLabel[x.state] : "changed"}`, x.id);
    });
    hub.on("telemetry", (r: Latest & { assetId: string }) => setLatest((all) => ({ ...all, [r.assetId]: r })));
    hub.on("telemetryStatus", (r: { assetId: string; online: boolean }) => { client.invalidateQueries({ queryKey: ["telemetry", r.assetId] }); log(r.online ? "Sensor feed connected" : "Sensor feed lost"); });
    hub.onreconnecting(() => setLink("Connecting"));
    hub.onreconnected(() => { setLink("Live updates on"); client.invalidateQueries(); });
    hub.onclose(() => setLink("Live updates off"));
    const started = hub.start().then(() => setLink("Live updates on"), () => setLink("Live updates off"));
    return () => { started.then(() => hub.stop()); };
  }, [client, router]);
  // Popovers live outside the page flow, so they have to be closed when the route changes.
  useEffect(() => { document.querySelectorAll<HTMLElement>(":popover-open").forEach((p) => p.hidePopover()); }, [path]);

  const live = useMemo(() => ({ link, latest, events }), [link, latest, events]);
  if (!user) return null;
  return (
    <QueryClientProvider client={client}>
      <LiveContext value={live}>
        <a className="skip" href="#main">Skip to content</a>
        <div className="shell">
          <header className="rail">
            <Link href="/overview" className="brand">VANTA</Link>
            <nav aria-label="Main" className="full"><AllLinks /></nav>
            <div className="who">
              <span className="link" data-on={link === "Live updates on"}>{link}</span>
              <Notices />
              <span className="name">{user.name}<br /><span className="muted">{roleLabel[user.role]}</span></span>
              <button className="quiet" onClick={() => { setSession(null); router.replace("/sign-in"); }}>Sign out</button>
            </div>
          </header>
          <main id="main">{children}</main>
          <nav aria-label="Shortcuts" className="bar"><Links items={bar} /><button popoverTarget="more">More</button></nav>
          <nav id="more" popover="auto" className="sheet" aria-label="All pages"><AllLinks /></nav>
        </div>
      </LiveContext>
    </QueryClientProvider>
  );
}
