export type LogRow = {
  time: string;
  pid: string;
  tid: string;
  level: string;
  tag: string;
  message: string;
};

type Update = { rows: LogRow[] } | { error: string };
type Listener = (update: Update) => void;
type Feed = { listeners: Set<Listener>; timer?: ReturnType<typeof setTimeout>; latest?: Update };
const feeds = new WeakMap<object, Map<string, Feed>>();

// Log panels share one read loop per client and session. Filtering, pausing,
// scrolling and bookmarks remain local to each panel.
export function subscribeLog(client: object, session: string, read: () => Promise<LogRow[]>, listener: Listener) {
  const sessions = feeds.get(client) ?? new Map<string, Feed>();
  feeds.set(client, sessions);
  const current = sessions.get(session);
  const feed: Feed = current ?? { listeners: new Set() };
  feed.listeners.add(listener);
  if (feed.latest) listener(feed.latest);

  async function poll() {
    if (!feed.listeners.size) return;
    if (!document.hidden) {
      try {
        feed.latest = { rows: await read() };
      } catch (error) {
        feed.latest = { error: error instanceof Error ? error.message : String(error) };
      }
      for (const receive of feed.listeners) receive(feed.latest);
    }
    if (feed.listeners.size) feed.timer = setTimeout(poll, 2200);
  }
  if (!current) {
    sessions.set(session, feed);
    queueMicrotask(poll);
  }
  return () => {
    if (feed.listeners.delete(listener) && !feed.listeners.size) {
      clearTimeout(feed.timer);
      sessions.delete(session);
    }
  };
}
