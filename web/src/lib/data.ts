import {
  keepPreviousData,
  QueryClient,
  type UseMutationResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ApiError, api } from "../api";
import type { JobKind, JobState } from "../types";
import { toast } from "../ui/overlay";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      retry: (failures, error) => failures < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
});

const MINUTE = 60_000;

export const useOverview = () =>
  useQuery({ queryKey: ["overview"], queryFn: api.overview, refetchInterval: MINUTE });

export const useItems = (status: "active" | "archived" | "purchased" = "active") =>
  useQuery({
    queryKey: ["items", status],
    queryFn: async () => (await api.listItems({ status, trend: true })).items,
    refetchInterval: MINUTE,
    placeholderData: keepPreviousData,
  });

export const useItem = (id: number | null) =>
  useQuery({
    queryKey: ["item", id],
    queryFn: () => api.getItemDetail(id as number),
    enabled: id !== null,
  });

export const useComparisons = () => useQuery({ queryKey: ["comparisons"], queryFn: () => api.listComparisons() });

export const useComparison = (id: number | null) =>
  useQuery({
    queryKey: ["comparison", id],
    queryFn: () => api.getComparison(id as number),
    enabled: id !== null,
  });

export const useSettings = () =>
  useQuery({ queryKey: ["settings"], queryFn: async () => (await api.getSettings()).settings, staleTime: 5 * MINUTE });

export const useHealth = () => useQuery({ queryKey: ["health"], queryFn: api.health, staleTime: 5 * MINUTE });

/** Polls quickly while work is running and slowly otherwise. */
export const useJobs = () =>
  useQuery({
    queryKey: ["jobs"],
    queryFn: async () => (await api.jobs()).jobs,
    refetchInterval: (query) => (query.state.data?.some((job) => job.status === "running") ? 1500 : 30_000),
  });

export function useJob(kind: JobKind): JobState | undefined {
  return useJobs().data?.find((job) => job.kind === kind);
}

/** Mounted once: when a background run ends, everything on screen is read again. */
export function useJobWatcher(): void {
  const client = useQueryClient();
  const jobs = useJobs().data;
  const running = useRef(new Set<string>());
  useEffect(() => {
    if (!jobs) return;
    for (const job of jobs) {
      if (job.status === "running") {
        running.current.add(job.kind);
      } else if (running.current.delete(job.kind)) {
        void client.invalidateQueries();
        if (job.trigger === "manual") {
          toast(job.message, { tone: job.status === "error" || (job.updated === 0 && job.blocked > 0) ? "bad" : "good" });
        }
      }
    }
  }, [jobs, client]);
}

/**
 * Runs a change on the server, then reads everything again. Errors become a message with the server's own words.
 * `done` may return the text to show, or nothing to stay quiet.
 */
export function useAction<TArgs = void, TResult = unknown>(
  run: (args: TArgs) => Promise<TResult>,
  done?: string | ((result: TResult, args: TArgs) => string | null | undefined),
): UseMutationResult<TResult, Error, TArgs> {
  const client = useQueryClient();
  return useMutation<TResult, Error, TArgs>({
    mutationFn: run,
    onSuccess: async (result, args) => {
      const text = typeof done === "function" ? done(result, args) : done;
      if (text) toast(text);
      await client.invalidateQueries();
    },
    onError: (error) => toast(error.message, { tone: "bad" }),
  });
}

/** Starts a price check of everything. Progress and result come through the job watcher. */
export function useCheckAllPrices() {
  const job = useJob("price_refresh");
  const start = useAction(api.refreshAll, (result) =>
    result.alreadyRunning ? "A price check is already running." : null,
  );
  return { run: () => start.mutate(), busy: start.isPending || job?.status === "running", job };
}
