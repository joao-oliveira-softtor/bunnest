import { Readable, Writable, type ReadableOptions, type WritableOptions } from 'node:stream';

/**
 * A stream class whose constructor does nothing: `Base` sets the instance up on the first access
 * to its state (`_readableState` / `_writableState`), which every stream method and getter reads.
 *
 * Most requests never use the request or the response as a stream, and building and ending both is
 * a large part of what an adapter costs per request. Instances stay `instanceof Base`.
 */
function lazyStream(
  Base: Function,
  stateKey: '_readableState' | '_writableState',
  onInit?: (stream: any) => void,
): any {
  function LazyStream() {}
  LazyStream.prototype = Object.create(Base.prototype, {
    constructor: { value: LazyStream, writable: true, configurable: true },
    [stateKey]: {
      configurable: true,
      get(this: any) {
        // Listeners added before this point survive: both constructors keep an existing `_events`.
        Base.call(this);
        const state = this[stateKey];
        onInit?.(this);
        return state;
      },
      // `Base` assigns the state: from here on it is an ordinary own property.
      set(this: any, value: unknown) {
        Object.defineProperty(this, stateKey, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      },
    },
  });
  return LazyStream;
}

export const LazyReadable: new (options?: ReadableOptions) => Readable = lazyStream(
  Readable,
  '_readableState',
);

/** Calls the instance's `_streamReady()` once its Writable state exists. */
export const LazyWritable: new (options?: WritableOptions) => Writable = lazyStream(
  Writable,
  '_writableState',
  (stream) => stream._streamReady(),
);
