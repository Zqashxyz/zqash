// Now clicks the account has not recorded yet. The page writes them down at once: the account worker may be waiting
// for a slow relayer, and the tab may close before it gets to the click. Only a random operation id is stored.
const KEY = "zqash:now";
type Box = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function pendingNow(box: () => Box) {
  const list = (): string[] => {
    try {
      const x: unknown = JSON.parse(box().getItem(KEY) ?? "[]");
      return Array.isArray(x) ? x.filter((i) => typeof i === "string") : [];
    } catch {
      return [];
    }
  };
  const save = (l: string[]) => {
    try {
      l.length ? box().setItem(KEY, JSON.stringify(l)) : box().removeItem(KEY);
    } catch {
      // No page storage: the click still goes to the account the usual way.
    }
  };
  return {
    list,
    add: (id: string) => save([...new Set([...list(), id])]),
    done: (id: string) => save(list().filter((x) => x !== id)),
    clear: () => save([]),
  };
}
