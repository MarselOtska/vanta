"use client";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { call, type Latest, type Telemetry } from "./api";

export type LiveEvent = { key: string; at: string; id?: string; text: string };
type Live = { link: string; latest: Record<string, Latest>; events: LiveEvent[] };
export const LiveContext = createContext<Live>({ link: "Connecting", latest: {}, events: [] });
export const useLive = () => useContext(LiveContext);

/** History from the API, with the newest reading pushed over the live connection. */
export function useTelemetry(assetId: string | undefined, minutes = 5) {
  const live = useLive().latest[assetId ?? ""];
  const q = useQuery({ queryKey: ["telemetry", assetId, minutes], enabled: !!assetId, refetchInterval: 5000, queryFn: () => call<Telemetry>(`/assets/${assetId}/telemetry?minutes=${minutes}`) });
  const stored = q.data?.latest ?? null;
  return { ...q, latest: live && (!stored || live.at > stored.at) ? live : stored, until: q.dataUpdatedAt };
}
