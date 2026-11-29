/** Sliding-window counter per key, in memory. Fine for one server process; move it to the database before running two. */
export class Limiter {
  private hits = new Map<string, number[]>();
  max: number; windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }
  /** Returns true if this hit is allowed. */
  allow(key: string, now = Date.now()): boolean {
    const from = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > from);
    if (list.length >= this.max) { this.hits.set(key, list); return false; }
    list.push(now); this.hits.set(key, list);
    if (this.hits.size > 5000) this.sweep(from);
    return true;
  }
  private sweep(from: number) { for (const [k, v] of this.hits) if (!v.some((t) => t > from)) this.hits.delete(k); }
}
