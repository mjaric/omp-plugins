/**
 * Worker tracking for the kanban's In progress section.
 *
 * The `task` tool reports one settled result per spawned subagent, including
 * the task text it was given. A forge dispatch prompt names its issue, so a
 * result whose task text holds exactly one issue number is that issue's
 * worker. Anything ambiguous is ignored: wrong worker attribution is worse
 * than none.
 */

import type { WorkerInfo } from "../commands/kanban-model";

interface TaskResultLike {
  id: string;
  task: string;
}

/** Extract the single issue number named in a task text, or null. */
export function issueNumberFromTask(task: string): number | null {
  const found = new Set<number>();
  for (const match of task.matchAll(/#(\d+)\b/g)) {
    const issue = Number.parseInt(match[1] ?? "", 10);
    if (!Number.isNaN(issue)) found.add(issue);
  }
  if (found.size !== 1) return null;
  return found.values().next().value ?? null;
}

function taskResults(details: unknown): TaskResultLike[] {
  if (typeof details !== "object" || details === null || !("results" in details)) return [];
  const { results } = details;
  if (!Array.isArray(results)) return [];

  const parsed: TaskResultLike[] = [];
  for (const result of results) {
    if (typeof result !== "object" || result === null) continue;
    const id = "id" in result ? result.id : undefined;
    const task = "task" in result ? result.task : undefined;
    if (typeof id === "string" && typeof task === "string") parsed.push({ id, task });
  }
  return parsed;
}

/** Record settled task results into the worker map. Returns how many landed. */
export function recordTaskResults(workers: Map<number, WorkerInfo>, details: unknown): number {
  let recorded = 0;
  for (const result of taskResults(details)) {
    const issue = issueNumberFromTask(result.task);
    if (issue === null) continue;
    const round = (workers.get(issue)?.round ?? 0) + 1;
    workers.set(issue, { agentId: result.id, round });
    recorded += 1;
  }
  return recorded;
}
