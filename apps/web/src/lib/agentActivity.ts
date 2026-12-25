import type { Member, Message, MuseStatus, Relay } from "@relayroom/shared";

export const ACTIVITY_TTL = 5 * 60_000;

export interface ThinkingAgent {
  member: Member;
  step?: number;
}

// Only live messages can start a hint. History (including replies fetched
// after reconnect) can resolve one, but cannot start a new one.
export function thinkingAgents(
  messages: Message[],
  members: Member[],
  muse: MuseStatus[],
  relays: Relay[],
  live: ReadonlyMap<string, number>,
): ThinkingAgent[] {
  if (!live.size) return [];
  const modes = new Map(muse.map(m => [m.memberId, m.mode]));
  const agents = members.filter(m =>
    m.role === "agent" && m.status === "active" && modes.get(m.id) !== "paused",
  );
  const senders = new Map(messages.map(m => [m.id, m.senderId]));
  const pending = new Map<string, Map<string, ThinkingAgent>>();

  for (const msg of messages) {
    const queue = pending.get(msg.senderId);
    if (queue) {
      if (msg.replyToId) queue.delete(msg.replyToId);
      else {
        // Some MCP clients post an unthreaded answer. Relay steps, however,
        // are only advanced by a reply to the exact handoff message.
        for (const [id, item] of queue) if (!item.step) queue.delete(id);
      }
    }
    if (!live.has(msg.id)) continue;

    const relay = relays.find(r => r.currentMessageId === msg.id);
    const mentions = new Set(msg.mentions.map(name => name.toLowerCase()));
    for (const member of agents) {
      if (member.id === msg.senderId) continue;
      if (relay) {
        if (relay.participants[relay.currentIndex]?.memberId !== member.id) continue;
      } else {
        const direct = mentions.has(member.name.toLowerCase());
        const implicit = msg.senderRole === "human" && member.platform === "muse" &&
          (msg.replyToId ? senders.get(msg.replyToId) === member.id
            : !mentions.size && modes.get(member.id) === "public");
        if (!direct && !implicit) continue;
        if (member.platform === "muse" && msg.senderRole === "agent" && msg.replyToId) continue;
      }
      const requests = pending.get(member.id) ?? new Map<string, ThinkingAgent>();
      requests.set(msg.id, { member, step: relay ? relay.currentIndex + 1 : undefined });
      pending.set(member.id, requests);
    }
  }

  // Keep a single bubble per agent, even with several replies outstanding.
  return Array.from(pending.values()).flatMap(queue => Array.from(queue.values()).slice(-1));
}
