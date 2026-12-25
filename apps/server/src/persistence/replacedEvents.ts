import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";

const MAX_TRACKED = 4096;
// A row whose write was skipped or rolled back stays listed until these newer ones push it out.
const MAX_REPLACED = 3;

interface Tracked {
  /** The oldest row, which gives the entity its place in a client's lists. */
  readonly place?: { readonly eventId: string; readonly runChanges: number };
  readonly later: ReadonlyArray<string>;
}

/** The entity whose whole state the event carries, when a newer event of it makes this one obsolete. */
const replaceableKey = (event: OrchestrationV2DomainEvent): string | undefined => {
  switch (event.type) {
    case "turn-item.updated":
      switch (event.payload.type) {
        case "assistant_message":
        case "reasoning":
        case "command_execution":
        case "file_change":
        case "file_search":
        case "web_search":
        case "dynamic_tool":
        case "subagent":
          break;
        default:
          return undefined;
      }
      break;
    case "node.updated":
    case "provider-session.updated":
    case "provider-thread.updated":
    case "provider-turn.updated":
    case "subagent.updated":
      break;
    default:
      return undefined;
  }
  return `${event.threadId}\u0000${event.type}\u0000${event.payload.id}`;
};

/**
 * Names the stored events each new event replaces, so the log need not keep every state a tool or
 * a turn went through: a client that replays the log ends with the newest one either way.
 *
 * Only events this process stored are known; the rest stay until the log is pruned.
 */
export const makeReplacedEvents = () => {
  const tracked = new Map<string, Tracked>();
  let runChanges = 0;

  return (event: OrchestrationV2DomainEvent): ReadonlyArray<string> => {
    if (event.type === "run.created" || event.type === "run.updated") {
      runChanges += 1;
      return [];
    }
    if (event.type === "provider-session.detached") {
      // Clients drop the session here, so its next event places it anew.
      tracked.delete(
        `${event.threadId}\u0000provider-session.updated\u0000${event.payload.providerSessionId}`,
      );
      return [];
    }
    const key = replaceableKey(event);
    if (key === undefined) return [];
    const known = tracked.get(key);
    tracked.delete(key);
    if (tracked.size >= MAX_TRACKED) tracked.delete(tracked.keys().next().value!);
    const place = { eventId: event.id, runChanges };
    // Clients only look nodes up by id.
    if (event.type === "node.updated") {
      const later = known?.later ?? [];
      tracked.set(key, { later: [...later, event.id].slice(-MAX_REPLACED) });
      return later;
    }
    if (known?.place === undefined) {
      tracked.set(key, { place, later: [] });
      return [];
    }
    // A client that loaded part of a thread drops an unknown item once its run ended, or when it
    // has no run, so there the first event must stay to introduce it.
    if (
      event.type === "turn-item.updated" &&
      event.payload.type !== "subagent" &&
      event.payload.runId !== null &&
      known.place.runChanges === runChanges
    ) {
      tracked.set(key, { place, later: [] });
      return [known.place.eventId, ...known.later];
    }
    tracked.set(key, {
      place: known.place,
      later: [...known.later, event.id].slice(-MAX_REPLACED),
    });
    // Clients take a turn's usage from its earlier events when the newest has none.
    return event.type === "provider-turn.updated" && event.payload.tokenUsage === undefined
      ? []
      : known.later;
  };
};
