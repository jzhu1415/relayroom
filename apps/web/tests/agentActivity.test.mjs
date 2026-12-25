import { test } from "node:test";
import assert from "node:assert/strict";
import { thinkingAgents } from "../src/lib/agentActivity.ts";

const agent = (id, platform) => ({ id, name: id, role: "agent", status: "active", platform });
const members = [agent("奶鼠", "muse"), agent("Codex", "codex"),
  { id: "owner", name: "Owner", role: "human", status: "active" }];
const ask = (id, ...mentions) => ({ id, mentions, senderId: "owner", senderRole: "human" });
const answer = (senderId, replyToId) => ({
  id: "answer-" + replyToId, senderId, senderRole: "agent", replyToId, mentions: [],
});
function show(messages, ids, mode = "mentions", relays = []) {
  const live = new Map(ids.map(id => [id, 1]));
  const result = thinkingAgents(messages, members, [{ memberId: "奶鼠", mode }], relays, live);
  return result.map(({ member, step }) => step ? member.name + "-" + step : member.name);
}

test("live mentions show immediately without read receipts and each reply clears only its sender", () => {
  const q = ask("q", "奶鼠", "codex", "Owner");
  assert.deepEqual(show([q], []), []);
  assert.deepEqual(show([q], ["q", "q"]), ["奶鼠", "Codex"]);
  assert.deepEqual(show([q, answer("奶鼠", "q")], ["q"]), ["Codex"]);
  assert.deepEqual(show([q, answer("奶鼠", "q"), answer("Codex", "q")], ["q"]), []);
});

test("consecutive questions share one bubble until both threaded replies arrive", () => {
  const qs = [ask("1", "奶鼠"), ask("2", "奶鼠")];
  assert.deepEqual(show(qs, ["1", "2"]), ["奶鼠"]);
  assert.deepEqual(show([...qs, answer("奶鼠", "2")], ["1", "2"]), ["奶鼠"]);
  assert.deepEqual(show([...qs, answer("奶鼠", "2"), answer("奶鼠", "1")], ["1", "2"]), []);
  assert.deepEqual(show([...qs, answer("奶鼠", null)], ["1", "2"]), []);
});

test("uses the Muse inbox scope for general chat and direct replies", () => {
  const general = ask("q");
  assert.deepEqual(show([general], ["q"]), []);
  assert.deepEqual(show([general], ["q"], "public"), ["奶鼠"]);
  assert.deepEqual(show([ask("q", "奶鼠")], ["q"], "paused"), []);
  const prev = answer("奶鼠", "prev");
  assert.deepEqual(show([prev, { ...general, replyToId: prev.id }], ["q"]), ["奶鼠"]);
});

test("relay highlights only the current participant and clears on cancellation", () => {
  const participants = members.slice(0, 2).map(m => ({ memberId: m.id }));
  const relay = { currentMessageId: "q", currentIndex: 0, participants };
  const q = ask("q", "奶鼠", "Codex");
  assert.deepEqual(show([q], ["q"], "mentions", [relay]), ["奶鼠-1"]);
  const handoff = { ...ask("next", "Codex"), senderId: "system", senderRole: "system" };
  const next = { ...relay, currentMessageId: "next", currentIndex: 1 };
  const messages = [ask("q", "奶鼠"), answer("奶鼠", "q"), handoff];
  assert.deepEqual(show(messages, ["q", "next"], "mentions", [next]), ["Codex-2"]);
  assert.deepEqual(show(messages, ["q"]), []);
});
