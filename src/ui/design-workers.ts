import type { DesignMessage } from "@omniwright/uiux/src/ui/design-document.ts";

export type DesignWorkerEvent = {
  jobId: string;
  messageId?: string;
  frame?: string;
  status:
    | "started"
    | "queued"
    | "designing"
    | "validating"
    | "complete"
    | "error"
    | "cancelled";
  message?: DesignMessage;
  error?: string;
  characters?: number;
  saved?: boolean;
  foundationSaved?: boolean;
};
export type DesignWorker = {
  id: string;
  frame: string;
  status:
    | "queued"
    | "designing"
    | "validating"
    | "ready"
    | "saving"
    | "saved"
    | "error"
    | "cancelled";
  message?: DesignMessage;
  error?: string;
  characters: number;
};

// Generation is parallel; canvas commits and their saves stay in arrival order.
export class DesignWorkerQueue {
  private jobs = new Map<string, DesignWorker>();
  private pending: string[] = [];
  private running = false;
  private ready = false;
  private done = false;
  private stopped = false;
  private settled = false;
  constructor(
    private readonly handlers: {
      apply: (job: DesignWorker) => Promise<void>;
      change: (jobs: DesignWorker[], active: boolean) => void;
      settled: (jobs: DesignWorker[]) => void;
      failed: (job: DesignWorker, error: unknown) => void;
    },
  ) {}
  private snapshot() {
    return [...this.jobs.values()].map((job) => ({ ...job }));
  }
  private changed() {
    this.handlers.change(this.snapshot(), !this.settled);
  }
  receive(event: DesignWorkerEvent) {
    if (this.stopped || this.settled) return;
    if (event.jobId === "group") {
      if (event.status === "cancelled") return this.cancel();
      if (event.status === "error") {
        this.jobs.set("group", {
          id: "group",
          frame: "Design generation",
          status: "error",
          error: event.error ?? "The design agents could not start.",
          characters: 0,
        });
        return this.cancel();
      }
      if (event.status === "complete") this.done = true;
      if (event.foundationSaved) this.ready = true;
      this.changed();
      void this.drain();
      return;
    }
    const previous = this.jobs.get(event.jobId);
    if (
      previous &&
      ["ready", "saving", "saved", "error", "cancelled"].includes(
        previous.status,
      )
    )
      return;
    const job: DesignWorker = {
      id: event.jobId,
      frame: event.frame ?? previous?.frame ?? "Design screen",
      status:
        event.status === "complete"
          ? event.saved
            ? "saved"
            : "ready"
          : event.status === "started"
            ? "designing"
            : event.status,
      characters: Math.max(previous?.characters ?? 0, event.characters ?? 0),
      message: event.message ?? previous?.message,
      error: event.error,
    };
    if (job.status === "ready") {
      if (!job.message?.content || job.message.status !== "complete") {
        job.status = "error";
        job.error = "This worker did not return a complete design proposal.";
      } else this.pending.push(job.id);
    }
    this.jobs.set(job.id, job);
    this.changed();
    void this.drain();
  }
  foundationSaved() {
    this.ready = true;
    void this.drain();
  }
  cancel() {
    if (this.stopped) return;
    this.stopped = true;
    this.done = true;
    this.pending = [];
    for (const job of this.jobs.values())
      if (!["saving", "saved", "error"].includes(job.status))
        job.status = "cancelled";
    this.changed();
    this.finish();
  }
  private finish() {
    if (this.settled || !this.done || this.running || this.pending.length)
      return;
    this.settled = true;
    this.changed();
    this.handlers.settled(this.snapshot());
  }
  private async drain() {
    if (!this.ready || this.running || this.stopped) return;
    this.running = true;
    try {
      while (this.pending.length && !this.stopped) {
        const job = this.jobs.get(this.pending.shift()!)!;
        job.status = "saving";
        this.changed();
        try {
          await this.handlers.apply({ ...job });
          job.status = "saved";
        } catch (error) {
          job.status = "error";
          job.error = error instanceof Error ? error.message : String(error);
          this.handlers.failed({ ...job }, error);
          this.cancel();
        }
        this.changed();
      }
    } finally {
      this.running = false;
      this.finish();
    }
  }
}
