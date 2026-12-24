import { useEffect, useReducer, useRef } from "preact/hooks";
import { blockDates, carryDates } from "../lib/blockDates";
import { splitBlocks } from "../lib/blocks";
import { subscribeNoteChanges } from "../lib/noteChanges";
import { listVersions, loadVersion } from "../lib/noteHistory";

const VERSION_LIMIT = 30;
const REFRESH_DELAY = 250;

export function useBlockDates(noteId: string, blocks: string[], enabled: boolean): number[] | null {
  const cache = useRef(new Map<string, Promise<string[]>>()).current;
  const previousBlocks = useRef(blocks);
  if (previousBlocks.current !== blocks && (
    previousBlocks.current.length !== blocks.length || blocks.some((block, index) => block !== previousBlocks.current[index])
  )) previousBlocks.current = blocks;
  const snapshot = previousBlocks.current;
  const [, rerender] = useReducer((count: number) => count + 1, 0);

  // Carried over to every edit, so the dates never blink out while the
  // history is read again.
  const shown = useRef<{ noteId: string; blocks: string[]; dates: number[] } | null>(null);
  if (!enabled || shown.current?.noteId !== noteId) shown.current = null;
  else if (shown.current.blocks !== snapshot) {
    const { blocks: before, dates } = shown.current;
    shown.current = { noteId, blocks: snapshot, dates: carryDates(before, dates, snapshot, Date.now()) };
  }

  useEffect(() => {
    if (!enabled || !noteId) return;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;

    function readBlocks(cid: string) {
      const cached = cache.get(cid);
      cache.delete(cid);
      const pending = cached ?? loadVersion(cid).then(splitBlocks).catch((error: unknown) => {
        if (cache.get(cid) === pending) cache.delete(cid);
        throw error;
      });
      cache.set(cid, pending);
      if (cache.size > VERSION_LIMIT) cache.delete(cache.keys().next().value!);
      return pending;
    }

    async function update(request: number) {
      const entries = listVersions(noteId).slice(0, VERSION_LIMIT);
      const loaded = await Promise.allSettled(entries.map(({ cid }) => readBlocks(cid)));
      if (request !== generation) return;
      const versions: { at: number; blocks: string[] }[] = [];
      for (const [index, body] of loaded.entries()) {
        const at = entries[index].at;
        // A missing body breaks the chain of known matching versions.
        versions.push({ at, blocks: body.status === "fulfilled" ? body.value : [] });
        if (body.status === "rejected") break;
      }
      const newest = versions[0]?.at;
      const carried = shown.current?.dates;
      // An edit that is not saved yet is newer than the newest version.
      const dates = blockDates(snapshot, versions).map((at, index) =>
        at === newest && carried ? Math.max(at, carried[index]) : at);
      shown.current = { noteId, blocks: snapshot, dates };
      rerender(undefined);
    }

    function schedule() {
      clearTimeout(timer);
      const request = ++generation;
      timer = setTimeout(() => void update(request), shown.current ? REFRESH_DELAY : 0);
    }

    schedule();
    const unsubscribe = subscribeNoteChanges(schedule);
    return () => {
      clearTimeout(timer);
      generation++;
      unsubscribe();
    };
  }, [noteId, snapshot, enabled, cache]);

  return shown.current?.dates ?? null;
}
