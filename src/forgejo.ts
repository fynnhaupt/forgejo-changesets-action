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
