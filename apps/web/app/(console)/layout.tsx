"use client";
import { HttpTransportType, HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { type Session, session, setSession } from "@/lib/api";

const nav = [["/overview", "Overview"], ["/inspections", "Inspections"], ["/capture", "Capture"], ["/model-lab", "Model lab"]];

export default function Console({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 10_000 } } }));
  const [user, setUser] = useState<Session | null>(null);
  const [link, setLink] = useState<"Connecting" | "Live updates on" | "Live updates off">("Connecting");
  const path = usePathname();
  const router = useRouter();

  useEffect(() => {
    const s = session();
    if (!s) { router.replace("/sign-in"); return; }
    setUser(s);
    const hub = new HubConnectionBuilder()
      .withUrl("/hubs/live", { accessTokenFactory: () => session()?.token ?? "", transport: HttpTransportType.WebSockets | HttpTransportType.LongPolling })
      .withAutomaticReconnect().configureLogging(LogLevel.None).build();
    hub.on("inspectionChanged", () => client.invalidateQueries());
    hub.onreconnecting(() => setLink("Connecting"));
    hub.onreconnected(() => { setLink("Live updates on"); client.invalidateQueries(); });
    hub.onclose(() => setLink("Live updates off"));
    const started = hub.start().then(() => setLink("Live updates on"), () => setLink("Live updates off"));
    return () => { started.then(() => hub.stop()); };
  }, [client, router]);

  if (!user) return null;
  return (
    <QueryClientProvider client={client}>
      <a className="skip" href="#main">Skip to content</a>
      <div className="shell">
        <header className="rail">
          <Link href="/overview" className="brand">VANTA</Link>
          <nav aria-label="Main">{nav.map(([href, label]) =>
            <Link key={href} href={href} aria-current={path.startsWith(href) ? "page" : undefined}>{label}</Link>)}</nav>
          <div className="who">
            <span className="link" data-on={link === "Live updates on"}>{link}</span>
            <span>{user.name}</span>
            <button className="quiet" onClick={() => { setSession(null); router.replace("/sign-in"); }}>Switch role</button>
          </div>
        </header>
        <main id="main">{children}</main>
      </div>
    </QueryClientProvider>
  );
}
