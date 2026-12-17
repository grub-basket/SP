import type { Reading } from "./typed-reading";

/** RL-8: the line under an input that says how it's read, kept up to date while
 *  typing. Returns a repaint, for when the code changes the value itself. */
export function showReading(input: HTMLInputElement | HTMLTextAreaElement, line: HTMLElement, read: (value: string) => Reading): () => void {
  line.addClass("stashpad-typed-reading");
  line.setAttr("aria-live", "polite");
  const paint = (): void => {
    const r = read(input.value);
    if (line.textContent !== r.text) line.setText(r.text);
    line.toggleClass("is-bad", !!r.bad);
  };
  input.addEventListener("input", paint);
  paint();
  return paint;
}
