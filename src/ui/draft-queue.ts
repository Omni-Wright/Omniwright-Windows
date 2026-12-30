type Writer = { flush: () => Promise<void> };
const writers = new Set<Writer>();

export function draftWriter(
  save: (key: string, text: string) => Promise<void>,
  report: (error: unknown) => void,
  checkReady?: () => void,
) {
  const pending = new Map<string, string>();
  let working: Promise<void> | undefined,
    disposed = false,
    failure: unknown;
  function drain(): Promise<void> {
    if (working) return working;
    working = (async () => {
      while (pending.size && !disposed) {
        const [key, text] = pending.entries().next().value!;
        pending.delete(key);
        try {
          await save(key, text);
          failure = undefined;
          report(null);
        } catch (error) {
          if (!pending.has(key)) pending.set(key, text);
          failure = error;
          report(error);
          break;
        }
      }
    })().finally(() => {
      working = undefined;
      if (pending.size && !failure && !disposed) void drain();
    });
    return working;
  }
  const writer = {
    write(key: string, text: string) {
      if (disposed) return;
      pending.set(key, text);
      void drain();
    },
    async flush() {
      checkReady?.();
      await drain();
      if (failure) throw failure;
      checkReady?.();
    },
    dispose() {
      disposed = true;
      pending.clear();
      writers.delete(writer);
    },
  };
  writers.add(writer);
  return writer;
}
export async function flushTextDrafts() {
  await Promise.all([...writers].map((writer) => writer.flush()));
}
