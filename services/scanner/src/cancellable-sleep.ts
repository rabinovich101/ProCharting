/** A single cancellable delay whose cancelled state also covers waits created after cancellation. */
export class CancellableSleep {
  private cancelled = true;
  private timer: NodeJS.Timeout | null = null;
  private resolve: (() => void) | null = null;

  reset(): void {
    this.cancel();
    this.cancelled = false;
  }

  cancel(): void {
    this.cancelled = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const resolve = this.resolve;
    this.resolve = null;
    resolve?.();
  }

  wait(ms: number): Promise<void> {
    if (this.cancelled) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.resolve = resolve;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.resolve = null;
        resolve();
      }, ms);
      this.timer.unref?.();
    });
  }
}
