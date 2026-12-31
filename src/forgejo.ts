import { setTimeout } from "node:timers/promises";
import type { Octokit } from "./octokit.ts";

/**
 * Whether the action is executed by a Forgejo runner.
 *
 * Forgejo's REST API is mostly compatible with GitHub's, but it has no GraphQL
 * API, cannot create git refs or commits like GitHub, and has no draft flag.
 */
export function isForgejo() {
  return process.env.FORGEJO_ACTIONS === "true";
}

/**
 * Retry creating a release while Forgejo is still processing the pushed tag.
 *
 * Forgejo records pushed tags asynchronously as tag-only releases, which the
 * API then turns into full releases. If the tag gets recorded in the middle of
 * the request, it fails with a conflict or a database error instead.
 */
export async function retryForgejoRelease<T>(
  createRelease: () => Promise<T>,
  { retries = 4, delay = 1000 } = {},
): Promise<T> {
  try {
    return await createRelease();
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (retries === 0 || (status !== 409 && status !== 500)) {
      throw err;
    }
    await setTimeout(delay);
    return retryForgejoRelease(createRelease, { retries: retries - 1, delay });
  }
}

// Forgejo marks a pull request as draft through its title. These are the
// default values of its `WORK_IN_PROGRESS_PREFIXES` setting.
const draftTitleRegex = /^(?:WIP:|\[WIP\])/i;

export function isDraftTitle(title: string) {
  return draftTitleRegex.test(title);
}

export function toDraftTitle(title: string) {
  return isDraftTitle(title) ? title : `WIP: ${title}`;
}

/**
 * Find the open pull request for the given branches of the same repository.
 *
 * Forgejo's `head` filter takes a plain branch name instead of GitHub's
 * `owner:branch`, and older versions ignore the `head` and `base` filters,
 * so the results need to be checked here too.
 */
export async function findForgejoPullRequest(
  octokit: Octokit,
  {
    owner,
    repo,
    head,
    base,
  }: { owner: string; repo: string; head: string; base: string },
) {
  const pullRequests = await octokit.paginate(octokit.rest.pulls.list, {
    owner,
    repo,
    state: "open",
    head,
    base,
  });
  // Forgejo returns `null` for pull requests that it failed to load, and a
  // `null` head repo if the fork was deleted.
  return pullRequests.find(
    (pr) =>
      pr?.head.ref === head &&
      pr.base.ref === base &&
      pr.head.repo?.id === pr.base.repo.id,
  );
}
