import type { VaultController, VaultView } from "@tik-choco/mistvault";

const BUSY: VaultView["status"][] = ["error", "noProvider", "searching", "restoring", "saving"];

/** Shows and controls the note vault and the data vault as one. The mode, room
 * and code are shared by every vault on this origin, so only `notes` sets them. */
export function combineVaults(notes: VaultController, data: VaultController): VaultController {
  // Another tab can switch the app off or on through the note vault alone.
  const followSwitch = () => {
    const { appEnabled } = notes.getView();
    if (data.getView().appEnabled !== appEnabled) data.setAppEnabled(appEnabled);
  };
  const unfollow = notes.subscribe(followSwitch);

  function getView(): VaultView {
    const a = notes.getView();
    const b = data.getView();
    const { error: _error, ...view } = a;
    const error = a.error ?? b.error;
    return { ...view, ...(error !== undefined && { error }),
      status: BUSY.find(status => a.status === status || b.status === status) ?? a.status,
      savedAt: Math.min(a.savedAt, b.savedAt), restoredAt: Math.max(a.restoredAt, b.restoredAt),
      hasParts: a.hasParts || b.hasParts,
      parts: { stored: a.parts.stored + b.parts.stored, pending: a.parts.pending + b.parts.pending,
        omitted: a.parts.omitted + b.parts.omitted } };
  }

  return {
    ...notes,
    getView,
    subscribe(listener) {
      const notify = () => listener(getView());
      const stops = [notes.subscribe(notify), data.subscribe(notify)];
      return () => { for (const stop of stops) stop(); };
    },
    setAppEnabled(on) { notes.setAppEnabled(on); followSwitch(); },
    async saveNow() { await Promise.all([notes.saveNow(), data.saveNow()]); },
    async restoreNow() { await Promise.all([notes.restoreNow(), data.restoreNow()]); },
    dispose() { unfollow(); notes.dispose(); data.dispose(); },
  };
}
