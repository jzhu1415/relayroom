import { useCallback, useEffect, useMemo, useState } from "react";
import type { Member, Message, MuseStatus, Relay } from "@relayroom/shared";
import { ACTIVITY_TTL, thinkingAgents } from "./agentActivity";

export function useAgentActivity(messages: Message[], members: Member[], muse: MuseStatus[], relays: Relay[]) {
  const [live, setLive] = useState(() => new Map<string, number>());

  const trackMessage = useCallback((message: Message) => {
    if (message.senderRole !== "human" && !message.mentions.length) return;
    const deadline = Date.now() + ACTIVITY_TTL;
    // HTTP and WebSocket can deliver the same message in either order.
    setLive(prev => prev.has(message.id) ? prev : new Map(prev).set(message.id, deadline));
  }, []);

  const stopTracking = useCallback((id: string) => {
    setLive(prev => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!live.size) return;
    const timer = window.setTimeout(() => {
      const now = Date.now();
      setLive(prev => new Map([...prev].filter(([, expires]) => expires > now)));
    }, Math.max(0, Math.min(...live.values()) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [live]);

  const thinking = useMemo(
    () => thinkingAgents(messages, members, muse, relays, live),
    [messages, members, muse, relays, live],
  );
  return { thinking, trackMessage, stopTracking };
}
