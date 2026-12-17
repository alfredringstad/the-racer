/** Wall-clock time of each stage of building a chunk, to measure what the chunk pipeline costs (redesign step 0). */
export interface StageStat {
  n: number;
  totalMs: number;
  maxMs: number;
}

export class ChunkStats {
  private readonly stages = new Map<string, StageStat>();
  /** Chunks built, and the longest single build. */
  chunks = 0;
  maxChunkMs = 0;

  time<T>(stage: string, run: () => T): T {
    const t0 = performance.now();
    try {
      return run();
    } finally {
      this.add(stage, performance.now() - t0);
    }
  }

  add(stage: string, ms: number) {
    let s = this.stages.get(stage);
    if (!s) this.stages.set(stage, (s = { n: 0, totalMs: 0, maxMs: 0 }));
    s.n++;
    s.totalMs += ms;
    s.maxMs = Math.max(s.maxMs, ms);
  }

  chunkDone(ms: number) {
    this.chunks++;
    this.maxChunkMs = Math.max(this.maxChunkMs, ms);
    this.add('chunk', ms);
  }

  /** Per stage: count, mean and max in ms, slowest mean first. */
  summary(): { stage: string; n: number; meanMs: number; maxMs: number; totalMs: number }[] {
    return [...this.stages]
      .map(([stage, s]) => ({ stage, n: s.n, meanMs: +(s.totalMs / s.n).toFixed(2), maxMs: +s.maxMs.toFixed(2), totalMs: +s.totalMs.toFixed(1) }))
      .sort((a, b) => b.meanMs - a.meanMs);
  }

  reset() {
    this.stages.clear();
    this.chunks = 0;
    this.maxChunkMs = 0;
  }
}
