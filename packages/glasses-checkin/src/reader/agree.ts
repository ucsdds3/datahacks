/**
 * Two-frame agreement: a value counts only once two different frames read the same thing within a short window.
 * A QR code's own error correction makes a wrong read rare; this makes a one-frame fluke (and an OCR misread) never
 * reach the server. Several reads within one frame count once.
 */
export class Agreement {
  private seen = new Map<string, { frame: number; at: number }[]>();

  constructor(
    private readonly windowMs = 2_500,
    private readonly need = 2,
  ) {}

  /** Records a read of `value` in frame `frame` at time `now`. Returns the value once enough frames agree, else null. */
  see(value: string, frame: number, now: number): string | null {
    for (const [v, list] of this.seen) {
      const kept = list.filter(r => now - r.at <= this.windowMs);
      if (kept.length) this.seen.set(v, kept);
      else this.seen.delete(v);
    }
    const list = this.seen.get(value) ?? [];
    if (!list.some(r => r.frame === frame)) list.push({ frame, at: now });
    this.seen.set(value, list);
    if (list.length >= this.need) {
      this.seen.delete(value);
      return value;
    }
    return null;
  }

  clear() {
    this.seen.clear();
  }
}
