export type StoreSubscriber<T> = (value: T) => void;
export type StoreUpdater<T> = (value: T) => T;

export interface ReadableStore<T> {
  subscribe(run: StoreSubscriber<T>): () => void;
}

export interface WritableStore<T> extends ReadableStore<T> {
  set(value: T): void;
  update(updater: StoreUpdater<T>): void;
}

export function writable<T>(initial: T): WritableStore<T> {
  let value = initial;
  const subscribers = new Set<StoreSubscriber<T>>();
  return {
    set(next: T) {
      value = next;
      for (const subscriber of subscribers) {
        subscriber(value);
      }
    },
    update(updater: StoreUpdater<T>) {
      this.set(updater(value));
    },
    subscribe(run: StoreSubscriber<T>) {
      subscribers.add(run);
      run(value);
      return () => {
        subscribers.delete(run);
      };
    },
  };
}

export function get<T>(store: ReadableStore<T>): T {
  let current!: T;
  const unsubscribe = store.subscribe((value) => {
    current = value;
  });
  unsubscribe();
  return current;
}
