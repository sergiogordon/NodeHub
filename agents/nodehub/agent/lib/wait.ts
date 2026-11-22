import { sleep } from "eve/workflow";

const SLICE_MS = 5_000;

/** Waits in short slices, so a new message during a long provider pause is noticed within seconds. */
export async function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  for (let left = ms; left > 0 && !signal.aborted; left -= SLICE_MS) await sleep(Math.min(left, SLICE_MS));
}
