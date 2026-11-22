import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * The one open and close motion for floating windows: they grow out of the
 * control that opened them and shrink back into it, the way a window leaves and
 * returns to the macOS Dock. Timing lives in the `--window-*` tokens.
 *
 * Closing never delays anything. The real window is removed at once, so focus,
 * Escape and the page behind respond immediately; an inert copy plays the exit
 * and is discarded.
 */
type Origin = () => Element | null | undefined;
type Box = { left: number; top: number; width: number; height: number };

const MIN_SCALE = .28, MAX_SCALE = .72, REST_SCALE = .96, REST_SHIFT = 8;

const reduced = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const animates = (element: Element) => typeof element.animate === "function" && !reduced() && document.visibilityState === "visible";

/**
 * Runs `done` once, when the exit ends. The animation clock stops while the page
 * is not being painted, and closing must never depend on it.
 */
function whenEnded(exit: Animation, duration: unknown, done: () => void): () => void {
  let pending = true;
  const finish = () => { if (!pending) return; pending = false; window.clearTimeout(timer); done(); };
  const timer = window.setTimeout(finish, (typeof duration === "number" ? duration : 0) + 120);
  exit.finished.then(finish, () => {});
  return () => { pending = false; window.clearTimeout(timer); };
}

function timing(name: "in" | "out", fallback: number): KeyframeAnimationOptions {
  const style = getComputedStyle(document.documentElement);
  const value = style.getPropertyValue(`--window-${name}-duration`).trim();
  const amount = Number.parseFloat(value) * (value.endsWith("ms") ? 1 : 1000);
  return { duration: Number.isFinite(amount) ? amount : fallback, easing: style.getPropertyValue(`--window-${name}-ease`).trim() || "ease" };
}

const visibleBox = (element: Element | null | undefined): Box | null => {
  if (!element?.isConnected) return null;
  const box = element.getBoundingClientRect();
  const onScreen = box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < window.innerHeight && box.left < window.innerWidth;
  return onScreen ? box : null;
};

/** The transform that puts a window at `box` onto the control it came from. */
export function collapsedTransform(box: Box, origin: Box | null): string {
  if (!origin || !box.width) return `translateY(${REST_SHIFT}px) scale(${REST_SCALE})`;
  const x = origin.left + origin.width / 2 - (box.left + box.width / 2);
  const y = origin.top + origin.height / 2 - (box.top + box.height / 2);
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, origin.width / box.width));
  return `translate(${Math.round(x)}px, ${Math.round(y)}px) scale(${Math.round(scale * 1000) / 1000})`;
}

function playOpen(element: HTMLElement, origin: Origin) {
  if (!animates(element)) return null;
  return element.animate([
    { transform: collapsedTransform(element.getBoundingClientRect(), visibleBox(origin())), opacity: 0 },
    { opacity: 1, offset: .5 },
    { transform: "none", opacity: 1 },
  ], timing("in", 300));
}

function playClose(element: HTMLElement, home: Element, box: Box, scrollTop: number, backdrop: string | null, origin: Origin) {
  const layer = document.createElement("div");
  layer.className = "window-exit";
  layer.inert = true;
  layer.setAttribute("aria-hidden", "true");
  const copy = element.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll("[id], [autofocus]")]) { node.removeAttribute("id"); node.removeAttribute("autofocus"); }
  // A copied field shows its markup value, not what was typed.
  const typed = element.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select");
  copy.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select").forEach((field, index) => {
    if (field instanceof HTMLInputElement && field.type === "file") return;
    field.value = typed[index].value;
    if (field instanceof HTMLInputElement) field.checked = (typed[index] as HTMLInputElement).checked;
  });
  if (copy instanceof HTMLDialogElement) copy.setAttribute("open", "");
  Object.assign(copy.style, { position: "fixed", inset: "auto", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, margin: "0", maxHeight: "none" });
  const shade = backdrop ? document.createElement("div") : null;
  if (shade) { shade.className = "window-exit-backdrop"; shade.style.background = backdrop!; layer.append(shade); }
  layer.append(copy);
  // Beside where it was, so it keeps the tokens scoped there; in the top layer,
  // so no transformed ancestor can move it.
  if (typeof layer.showPopover === "function") layer.popover = "manual";
  home.append(layer);
  if (layer.popover) layer.showPopover();
  copy.scrollTop = scrollTop;
  const options: KeyframeAnimationOptions = { ...timing("out", 220), fill: "forwards" };
  shade?.animate([{ opacity: 1 }, { opacity: 0 }], options);
  const exit = copy.animate([
    { transform: "none", opacity: 1 },
    { opacity: 1, offset: .35 },
    { transform: collapsedTransform(box, visibleBox(origin())), opacity: 0 },
  ], options);
  whenEnded(exit, options.duration, () => layer.remove());
}

/**
 * Plays the motion for as long as the component is mounted, so the window must be
 * that component's own element (see components/modal-window.tsx). `origin` names the
 * control the window belongs to; without one it settles in place. Call it before
 * the component's own focus effect, so the opener is still the active element.
 */
export function useWindowMotion(ref: RefObject<HTMLElement | null>, origin?: Origin) {
  const find = useRef(origin);
  find.current = origin;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const opener = document.activeElement;
    const source: Origin = () => find.current?.() ?? (opener === document.body ? null : opener);
    const modal = element instanceof HTMLDialogElement ? element : null;
    // Modal here, not in a later effect, so the first painted frame is already in place.
    if (modal && !modal.open && typeof modal.showModal === "function") modal.showModal();
    const opening = playOpen(element, source);
    return () => {
      // Measured at rest, even when it is closed while still opening.
      opening?.cancel();
      const box = element.getBoundingClientRect();
      const scrollTop = element.scrollTop;
      const ancestors: Element[] = [];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) ancestors.push(parent);
      const backdrop = modal?.open ? getComputedStyle(modal, "::backdrop").backgroundColor : null;
      const showExit = box.width > 0 && box.height > 0 && animates(element);
      // Native close returns focus to the control that opened it.
      if (modal?.open) modal.close();
      // Only when it really left: an effect can also be replayed on a window that stays.
      if (showExit) queueMicrotask(() => {
        if (!element.isConnected) playClose(element, ancestors.find(parent => parent.isConnected) ?? document.body, box, scrollTop, backdrop, source);
      });
    };
  }, [ref]);
}

/** For a window that stays mounted: shrinks it away, then `done`. Returns a way to take it back. */
export function collapseWindow(element: HTMLElement | null, done: () => void, transform: string): () => void {
  if (!element || !animates(element)) { done(); return () => {}; }
  const options: KeyframeAnimationOptions = { ...timing("out", 220), fill: "forwards" };
  const exit = element.animate([{ transform: "none", opacity: 1 }, { opacity: 1, offset: .35 }, { transform, opacity: 0 }], options);
  // Hidden first, then released, so it is never seen at full size again.
  const keep = whenEnded(exit, options.duration, () => { done(); window.setTimeout(() => exit.cancel(), 50); });
  return () => { keep(); exit.cancel(); };
}
