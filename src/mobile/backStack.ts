import { useEffect, useRef } from "react";

/**
 * Android Back for the phone UI.
 *
 * Every closable layer (sub-page, sheet, lyrics mode...) pushes one browser-history entry.
 * wry forwards the hardware Back button to the WebView history (goBack() while canGoBack()),
 * so Back fires `popstate`, and we close the top layer. When nothing is open the history has
 * no entry to go back to, and MainActivity sends the app to the background.
 *
 * A layer closed from the UI (X button, swipe, tap on the backdrop) removes its entry with
 * history.go(-n); the `popstate` that follows is ours and is skipped. Entries carry no data:
 * only their count has to match the stack.
 */

interface Layer {
  id: number;
  close: () => void;
}

const stack: Layer[] = [];
let seq = 0;
/** `popstate` events caused by our own history.go(-n) calls, to ignore. */
let skipPops = 0;
/** pushState calls held back until those traversals land (a push made while a traversal is
 *  pending could otherwise be undone by it). */
let deferredPushes = 0;
let installed = false;

function flushPushes() {
  while (deferredPushes > 0) {
    deferredPushes -= 1;
    history.pushState({ vsLayer: true }, "");
  }
}

function onPopState() {
  if (skipPops > 0) {
    skipPops -= 1;
    if (skipPops === 0) flushPushes();
    return;
  }
  const top = stack.pop();
  top?.close();
}

function install() {
  if (installed) return;
  installed = true;
  window.addEventListener("popstate", onPopState);
}

/** Registers a layer; Back will call `close`. Returns its id for removeLayers(). */
export function pushLayer(close: () => void): number {
  install();
  seq += 1;
  stack.push({ id: seq, close });
  if (skipPops > 0) deferredPushes += 1;
  else history.pushState({ vsLayer: true }, "");
  return seq;
}

/** The layers were closed from the UI: drop them and their history entries. */
export function removeLayers(ids: number[]) {
  let n = 0;
  for (const id of ids) {
    const idx = stack.findIndex((l) => l.id === id);
    if (idx >= 0) {
      stack.splice(idx, 1);
      n += 1;
    }
  }
  if (!n) return;
  const cancelled = Math.min(n, deferredPushes);
  deferredPushes -= cancelled;
  n -= cancelled;
  if (n > 0) {
    skipPops += 1;
    history.go(-n);
  }
}

export function hasLayer(id: number | null | undefined): boolean {
  return id != null && stack.some((l) => l.id === id);
}

/** While `open`, Back calls `close`. Closing it any other way also drops its history entry. */
export function useBackLayer(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const id = pushLayer(() => closeRef.current());
    return () => removeLayers([id]);
  }, [open]);
}
