/**
 * Issue reader — shows one issue's body and comments as Markdown in an
 * overlay. Every piece of GitHub-authored text passes the content gate before
 * it is drawn: an issue that fails is not shown, only the reason.
 */

import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type { SingleProjectConfig } from "../config/forge-toml";
import type { ForgeGitHubClient } from "../github/client";
import { screenContent, type Ask } from "../security/content-gate";

/** One screened comment: author plus text that passed the gate. */
export interface ReaderComment {
  author: string;
  body: string;
}

/** What the reader may draw. `blocked` is set when the issue failed screening. */
export interface ReaderContent {
  ok: boolean;
  title: string;
  body: string;
  comments: ReaderComment[];
  /** Why nothing is shown; set when `ok` is false. */
  blocked: string | null;
  /** Links outside GitHub found in the shown text. */
  externalLinks: string[];
}

/** An issue as downloaded, before any of its text is screened. */
interface RawIssue {
  title: string;
  body: string;
  comments: ReaderComment[];
}

function block(message: string): ReaderContent {
  return { ok: false, title: "", body: "", comments: [], blocked: message, externalLinks: [] };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Download one issue with its comments; unscreened. */
async function fetchIssue(
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  issue: number,
): Promise<RawIssue> {
  const [owner, repoName] = config.repo.split("/");
  const [issueResponse, commentResponse] = await Promise.all([
    client.rest.issues.get({ owner: owner ?? "", repo: repoName ?? "", issue_number: issue }),
    client.rest.issues.listComments({
      owner: owner ?? "",
      repo: repoName ?? "",
      issue_number: issue,
      per_page: 100,
    }),
  ]);
  return {
    title: issueResponse.data.title,
    body: issueResponse.data.body ?? "",
    comments: commentResponse.data.map((c) => ({
      author: c.user?.login ?? "unknown",
      body: c.body ?? "",
    })),
  };
}

/**
 * Fetch and screen one issue. The body and each comment are screened
 * separately, so one bad comment hides only itself.
 */
export async function loadIssue(
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  issue: number,
  ask: Ask,
): Promise<ReaderContent> {
  let raw: RawIssue;
  try {
    raw = await fetchIssue(client, config, issue);
  } catch (error) {
    return block(`Could not load #${issue}: ${errorMessage(error)}`);
  }

  const bodyResult = await screenContent(raw.body, ask);
  if (!bodyResult.ok) return block(`#${issue} was not shown: ${bodyResult.reason}.`);
  const externalLinks = [...bodyResult.externalLinks];
  const hidden = raw.comments.length;
  const comments: ReaderComment[] = [];
  for (const comment of raw.comments) {
    const result = await screenContent(comment.body, ask);
    if (!result.ok) continue;
    externalLinks.push(...result.externalLinks);
    comments.push(comment);
  }
  const skipped = hidden - comments.length;
  return {
    ok: true,
    title: raw.title,
    body: raw.body,
    comments,
    blocked: skipped === 0 ? null : `${skipped} comment(s) failed screening and are hidden.`,
    externalLinks,
  };
}

/** Assemble the Markdown document the reader draws. */
export function readerMarkdown(content: ReaderContent): string {
  const parts = [`# ${content.title}`, "", content.body.trim(), ""];
  parts.push(`## Comments (${content.comments.length})`, "");
  if (content.comments.length === 0) parts.push("_No comments._", "");
  for (const comment of content.comments) {
    parts.push(`**@${comment.author}**`, "", comment.body.trim(), "", "---", "");
  }
  if (content.blocked !== null) {
    parts.push(`> ${content.blocked}`, "");
  }
  if (content.externalLinks.length > 0) {
    parts.push("## Links outside GitHub", "");
    for (const link of content.externalLinks) parts.push(`- ${link}`);
    parts.push("", "_Forge never opens these itself; open one only if you trust it._", "");
  }
  return parts.join("\n");
}

const NOT_SHOWN = "Nothing from this issue was read by the agent.";

/**
 * Open the reader overlay; returns when the person presses Esc.
 *
 * The view is imported on demand: it renders pi-tui JSX, which only the host
 * provides, so importing it eagerly would break anything that loads this
 * module without omp (tests, scripts).
 */
export async function openIssueReader(
  ctx: ExtensionCommandContext,
  content: ReaderContent,
): Promise<void> {
  const text = content.ok
    ? readerMarkdown(content)
    : `# Issue not shown\n\n${content.blocked ?? ""}\n\n${NOT_SHOWN}`;
  if (ctx.mode !== "tui") {
    if (ctx.hasUI) ctx.ui.notify(text, content.ok ? "info" : "warning");
    return;
  }
  const view = await import("./issue-reader-view.tsx");
  await view.showDocument(ctx, text);
}
