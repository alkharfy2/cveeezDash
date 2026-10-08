// One live Firestore query per warm server process, shared by all viewers.
// The first read waits for a complete snapshot; later reads use document changes.
// Idle queries unsubscribe so closed dashboards do not keep incurring reads.
export interface QueryChange<T> {
  type: 'added' | 'modified' | 'removed';
  id: string;
  value?: T;
}

interface Options<T> {
  subscribe: (
    receive: (changes: QueryChange<T>[]) => void,
    fail: (error: Error) => void,
  ) => () => void;
  idleMs?: number;
  startupTimeoutMs?: number;
}

export class SharedQueryCache<T> {
  private values = new Map<string, T>();
  private ready: Promise<void> | null = null;
  private unsubscribe: (() => void) | null = null;
  private rejectPending: ((error: Error) => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private lastError: Error | null = null;

  constructor(private readonly options: Options<T>) {}

  async read(): Promise<ReadonlyMap<string, T>> {
    const ready = this.ready ?? this.start();
    const generation = this.generation;
    if (this.ready) this.touch();
    await ready;
    if (generation !== this.generation) throw this.lastError ?? new Error('Shared query closed');
    // Copy the map: a consumer awaiting other work must not observe half a batch.
    return new Map(this.values);
  }

  dispose(): void {
    this.reset(new Error('Shared query closed'));
  }

  private start(): Promise<void> {
    const generation = ++this.generation;
    this.lastError = null;
    let resolve!: () => void;
    const ready = this.ready = new Promise<void>((accept, reject) => {
      resolve = accept;
      this.rejectPending = reject;
    });
    this.startupTimer = setTimeout(() => {
      if (generation === this.generation) this.reset(new Error('Shared query initial snapshot timed out'));
    }, this.options.startupTimeoutMs ?? 20_000);
    this.startupTimer.unref?.();

    try {
      const unsubscribe = this.options.subscribe((changes) => {
        if (generation !== this.generation) return;
        for (const change of changes) {
          if (change.type === 'removed') this.values.delete(change.id);
          else if (change.value !== undefined) this.values.set(change.id, change.value);
        }
        if (this.startupTimer) clearTimeout(this.startupTimer);
        this.startupTimer = null;
        this.rejectPending = null;
        resolve();
      }, (error) => {
        if (generation === this.generation) this.reset(error);
      });
      // A synchronous subscription error may have already reset the cache.
      if (generation === this.generation) this.unsubscribe = unsubscribe;
      else unsubscribe();
    } catch (error) {
      this.reset(error instanceof Error ? error : new Error(String(error)));
    }
    return ready;
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.dispose(), this.options.idleMs ?? 10 * 60_000);
    this.idleTimer.unref?.();
  }

  private reset(error: Error): void {
    ++this.generation;
    this.lastError = error;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.idleTimer = null;
    this.startupTimer = null;
    this.rejectPending?.(error);
    this.rejectPending = null;
    this.ready = null;
    this.values.clear();
  }
}
