import type { JobKind, JobState } from "../types.js";

export interface JobStart {
  job: JobState;
  alreadyRunning: boolean;
  /** What the work found so far. Complete once `finished` resolves. */
  result: object;
  /** Resolves when the work ended, whether it worked or not. */
  finished: Promise<JobState>;
}

export interface StartedJob extends JobStart {
  /** Rejects when the work failed. */
  outcome: Promise<void>;
}

/** The latest run of each kind of long work. A kind never runs twice at once. */
export class JobBoard {
  private readonly latest = new Map<JobKind, StartedJob>();

  start(
    kind: JobKind,
    trigger: JobState["trigger"],
    work: (job: JobState) => Promise<void>,
    result: object = {},
  ): StartedJob {
    const current = this.latest.get(kind);
    if (current && current.job.status === "running") {
      return { ...current, alreadyRunning: true };
    }
    const job: JobState = {
      kind,
      status: "running",
      trigger,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      total: 0,
      done: 0,
      updated: 0,
      blocked: 0,
      failed: 0,
      alertsSent: 0,
      message: "Starting",
    };
    const outcome = (async () => work(job))().then(
      () => {
        job.status = "done";
        job.finishedAt = new Date().toISOString();
        if (job.message === "Starting") job.message = "Finished";
      },
      (error) => {
        job.status = "error";
        job.finishedAt = new Date().toISOString();
        job.message = "The run stopped on an error. The server log has the details.";
        console.error(`[vantage] ${kind} failed`, error);
        throw error;
      },
    );
    const finished = outcome.then(
      () => job,
      () => job,
    );
    const started: StartedJob = { job, alreadyRunning: false, result, finished, outcome };
    this.latest.set(kind, started);
    return started;
  }

  list(): JobState[] {
    return [...this.latest.values()].map((entry) => entry.job);
  }
}
