import type { AppSettings } from "../types/music";

/** One change, applied to whatever the settings are at that moment. */
export type SettingsEdit = (settings: AppSettings) => AppSettings;

interface Io {
  current(): AppSettings;
  load(): Promise<AppSettings>;
  save(settings: AppSettings): Promise<AppSettings>;
  show(settings: AppSettings): void;
  failed(err: unknown): void;
}

/** Settings show at once and are written one save at a time. What is queued are the changes, not
 *  whole copies: another device or the island may change something else while a save is running,
 *  and an old copy would undo it. */
export function createSettingsQueue(io: Io) {
  let unsaved: SettingsEdit[] = [];
  let turn: Promise<boolean> = Promise.resolve(true);
  const withUnsaved = (settings: AppSettings) => unsaved.reduce((s, edit) => edit(s), settings);

  const flush = async (before: boolean): Promise<boolean> => {
    // The save before this one already took the change along: its result is ours.
    if (!unsaved.length) return before;
    let taken = 0;
    try {
      const base = await io.load();
      taken = unsaved.length;
      const saved = await io.save(withUnsaved(base));
      unsaved = unsaved.slice(taken);
      io.show(withUnsaved(saved));
      return true;
    } catch (err) {
      unsaved = unsaved.slice(taken || unsaved.length);
      io.failed(err);
      // Whatever did get stored is what counts now.
      const stored = await io.load().catch(() => null);
      if (stored) io.show(withUnsaved(stored));
      return false;
    }
  };

  return {
    /** Resolves to whether the change was saved. */
    change(edit: SettingsEdit): Promise<boolean> {
      unsaved.push(edit);
      io.show(edit(io.current()));
      turn = turn.then(flush);
      return turn;
    },
    /** Settings that arrived from elsewhere, with the changes made here still on top. */
    withUnsaved,
    /** Waits for saves in progress; false when the last one failed. */
    settled: (): Promise<boolean> => (unsaved.length ? turn : Promise.resolve(true)),
  };
}
