export type Disposer = () => void | Promise<void>;

export class EffectScope {
  private disposers: Disposer[] = [];
  private disposed = false;
  readonly errors: unknown[] = [];

  add(disposer: Disposer): Disposer {
    if (this.disposed) {
      throw new Error('EffectScope 已释放，不能继续注册副作用');
    }
    this.disposers.push(disposer);
    return disposer;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const list = this.disposers.splice(0).reverse();
    for (const disposer of list) {
      try {
        await disposer();
      } catch (err) {
        this.errors.push(err);
      }
    }
  }
}
