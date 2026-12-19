import { useEffect, useRef, useState } from "react";

export type LiveTopic = "feed" | "friends" | "chat" | "notifications" | "stories" | "events" | "clubs" | "marketplace" | "files" | "lost-found" | "saved" | "admin";
export const LIVE_EVENT = "unisphere:live";

// Keep one event stream per workspace. Other components subscribe to the same
// notifications instead of opening another connection or polling full lists.
export function useLiveUpdates(enabled: boolean, onChange: (topics: Set<LiveTopic>) => void) {
    const [connected, setConnected] = useState(false);
    const callback = useRef(onChange);
    callback.current = onChange;
    useEffect(() => {
        if (!enabled || typeof EventSource === "undefined") return;
        let stream: EventSource | null = null;
        let previous: Record<string, number> | null = null;
        const close = () => {
            stream?.close();
            stream = null;
            setConnected(false);
        };
        const connect = () => {
            if (stream || document.visibilityState !== "visible") return;
            stream = new EventSource("/api/live");
            stream.onopen = () => setConnected(true);
            stream.onerror = () => setConnected(false);
            stream.onmessage = (event) => {
                try {
                    const next = JSON.parse(event.data) as Record<string, number>;
                    const changed = new Set<LiveTopic>();
                    if (previous) {
                        for (const key of Object.keys(next)) {
                            if (next[key] !== previous[key]) changed.add(key as LiveTopic);
                        }
                    }
                    previous = next;
                    setConnected(true);
                    if (changed.size) {
                        callback.current(changed);
                        window.dispatchEvent(new CustomEvent(LIVE_EVENT, { detail: changed }));
                    }
                } catch {
                    setConnected(false);
                }
            };
            stream.addEventListener("signed-out", () => {
                close();
                window.location.href = "/auth/login.html";
            });
        };
        const visibility = () => document.visibilityState === "visible" ? connect() : close();
        connect();
        document.addEventListener("visibilitychange", visibility);
        return () => {
            document.removeEventListener("visibilitychange", visibility);
            close();
        };
    }, [enabled]);
    return connected;
}
