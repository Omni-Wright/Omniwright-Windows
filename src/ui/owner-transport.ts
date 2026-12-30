type Invoke = <T>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;
const changed = () =>
  Object.assign(
    new Error("The account session changed. Reopen this view and try again."),
    { code: "OWNER_CHANGED" },
  );

// Scope promises capture the session before any delayed component work begins.
export class OwnerTransport {
  private generation?: string;
  private revision = 0;
  private lifetime = new AbortController();
  get ownerSignal() {
    return this.lifetime.signal;
  }
  private pending?: Promise<string>;
  constructor(private readonly native: Invoke) {}
  private current(): Promise<string> {
    if (this.generation) return Promise.resolve(this.generation);
    if (!this.pending) {
      const revision = this.revision;
      const request = this.native<{ ownerGeneration: string }>(
        "data_info",
      ).then((info) => {
        if (revision !== this.revision) throw changed();
        if (!info?.ownerGeneration)
          throw new Error(
            "The native account session is unavailable. Restart Omniwright.",
          );
        if (this.generation && this.generation !== info.ownerGeneration) throw changed();
        return (this.generation = info.ownerGeneration);
      });
      this.pending = request;
      void request
        .finally(() => {
          if (this.pending === request) this.pending = undefined;
        })
        .catch(() => {});
    }
    return this.pending;
  }
  private adopt(generation?: string) {
    if (generation === this.generation) return;
    ++this.revision;
    this.generation = generation;
    this.pending = undefined;
    // Native cancellation can close a channel without delivering a final event.
    const previous = this.lifetime;
    this.lifetime = new AbortController();
    previous.abort();
  }
  scope() {
    const revision = this.revision;
    const generation = this.current();
    void generation.catch(() => {});
    return <T>(command: string, args?: Record<string, unknown>) =>
      this.execute<T>(command, args, { revision, generation });
  }
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    return this.execute<T>(command, args, {
      revision: this.revision,
      generation:
        command === "data_info" || command === "auth_status"
          ? Promise.resolve("")
          : this.current(),
    });
  }
  private async execute<T>(
    command: string,
    args: Record<string, unknown> | undefined,
    scope: { revision: number; generation: Promise<string> },
  ): Promise<T> {
    const metadata = command === "data_info" || command === "auth_status";
    const generation = metadata ? undefined : await scope.generation;
    if (scope.revision !== this.revision) throw changed();
    const result = await this.native<T>(command, {
      ...args,
      ...(command === "auth_logout" ? { resultVersion: 2 } : {}),
      ...(generation ? { _ownerGeneration: generation } : {}),
    });
    if (command === "auth_logout" && result && typeof result === "object") {
      const reply = result as { revoked?: unknown; generation?: unknown };
      if (
        typeof reply.revoked !== "boolean" ||
        typeof reply.generation !== "string" ||
        !reply.generation
      )
        throw changed();
      const beforeRead = this.revision;
      const info = await this.native<{
        ownerGeneration: string;
        member: boolean;
      }>("data_info");
      if (
        info.member ||
        info.ownerGeneration !== reply.generation ||
        (beforeRead !== this.revision && this.generation !== reply.generation)
      )
        throw changed();
      this.adopt(reply.generation);
      return reply.revoked as T;
    }
    if (scope.revision !== this.revision) {
      if (metadata) return this.invoke<T>(command, args);
      if (
        !["auth_login", "auth_code"].includes(command) ||
        (result as { generation?: string } | null)?.generation !==
          this.generation
      )
        throw changed();
    }
    if (
      command === "auth_login" ||
      command === "auth_code" ||
      command === "auth_status"
    ) {
      const identity = result as { generation?: string; storageKey?: string } | null;
      const next = identity?.generation;
      if (identity !== null &&
          (!next || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(identity?.storageKey ?? ""))) {
        this.adopt(undefined);
        throw changed();
      }
      // The first status and bootstrap metadata can arrive in either order.
      // A real transition must still invalidate the captured scope.
      if (next && command === "auth_status" && !this.generation && !this.revision)
        this.generation = next;
      else if (next) this.adopt(next);
      else if (command === "auth_status") {
        const info = await this.native<{ ownerGeneration: string }>(
          "data_info",
        );
        if (scope.revision !== this.revision) {
          if (this.generation !== info.ownerGeneration) throw changed();
        } else this.adopt(info.ownerGeneration);
      }
    } else if (command === "auth_logout") {
      this.adopt(undefined);
      await this.current();
    } else if (command === "data_info") {
      const next = (result as { ownerGeneration?: string })?.ownerGeneration;
      if (!this.generation) this.generation = next;
      else this.adopt(next);
    }
    return result;
  }
}
