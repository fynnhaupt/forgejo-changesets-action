import path from "node:path";
import * as github from "@actions/github";
import { writeChangeset } from "@changesets/write";
import { exec } from "tinyexec";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { retryForgejoRelease } from "./forgejo.ts";
import { GitHub } from "./github.ts";
import { getNewChangesetUrl } from "./pr-status/template.ts";
import { runVersion } from "./run.ts";
import { createGitHttpRemote, gitdir } from "./test-utils.ts";

const mocks = vi.hoisted(() => ({
  graphql: vi.fn(),
  paginate: vi.fn(),
  create: vi.fn(),
  list: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@actions/github", () => ({
  context: {
    repo: { owner: "owner", repo: "repo" },
    ref: "refs/heads/main",
    sha: "",
  },
  getOctokit: () => ({
    graphql: mocks.graphql,
    paginate: mocks.paginate,
    rest: {
      pulls: { create: mocks.create, list: mocks.list, update: mocks.update },
    },
  }),
}));

const versionBranch = "changeset-release/main";

function createPullRequest(overrides: Record<string, unknown> = {}) {
  return {
    number: 7,
    title: "Version Packages",
    head: { ref: versionBranch, repo: { id: 1 } },
    base: { ref: "main", repo: { id: 1 } },
    ...overrides,
  };
}

async function git(cwd: string, args: string[]) {
  const { stdout } = await exec("git", args, {
    nodeOptions: { cwd },
    throwOnError: true,
  });
  return stdout.trim();
}

async function version(prDraft?: "always" | "create") {
  await using remote = await createGitHttpRemote({ "file.txt": "" });
  await using fixture = await gitdir({
    node_modules: (api) =>
      api.symlink(path.join(import.meta.dirname, "..", "node_modules")),
    ".gitignore": "node_modules\n",
    ".changeset/config.json": "{}",
    "package.json": JSON.stringify({ name: "pkg", version: "1.0.0" }),
    "package-lock.json": "",
  });
  const cwd = fixture.path;
  await writeChangeset(
    { releases: [{ name: "pkg", type: "minor" }], summary: "Feature" },
    cwd,
  );
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-m", "changeset"]);
  await git(cwd, ["remote", "add", "origin", remote.url]);
  github.context.sha = await git(cwd, ["rev-parse", "HEAD"]);

  const result = await runVersion({
    cwd,
    prDraft,
    github: new GitHub({
      cwd,
      githubToken: "token",
      serverUrl: new URL(remote.url).origin,
    }),
  });

  // The commit must have been pushed using git
  expect(
    await git(remote.path, ["show", `${versionBranch}:package.json`]),
  ).toContain('"1.1.0"');
  expect(mocks.graphql).not.toHaveBeenCalled();
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("FORGEJO_ACTIONS", "true");
  mocks.create.mockResolvedValue({ data: { number: 8 } });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Forgejo", () => {
  it("creates a pull request, ignoring unrelated ones", async () => {
    mocks.paginate.mockResolvedValue([
      null,
      createPullRequest({ head: { ref: "other", repo: { id: 1 } } }),
      createPullRequest({ head: { ref: versionBranch, repo: { id: 2 } } }),
      createPullRequest({ head: { ref: versionBranch, repo: null } }),
      createPullRequest({ base: { ref: "next", repo: { id: 1 } } }),
    ]);

    expect(await version()).toEqual({ pullRequestNumber: 8 });
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
      owner: "owner",
      repo: "repo",
      base: "main",
      head: versionBranch,
      title: "Version Packages",
      body: expect.stringContaining("## pkg@1.1.0"),
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("creates a draft pull request using the title", async () => {
    mocks.paginate.mockResolvedValue([]);
    await version("create");
    expect(mocks.create.mock.calls[0][0].title).toBe("WIP: Version Packages");
  });

  it.each([
    ["Old title", undefined, "Version Packages"],
    ["Old title", "create", "Version Packages"],
    ["Old title", "always", "WIP: Version Packages"],
    ["WIP: Old title", undefined, "WIP: Version Packages"],
  ] as const)(
    "updates the pull request %j with pr-draft %j",
    async (title, prDraft, expectedTitle) => {
      mocks.paginate.mockResolvedValue([createPullRequest({ title })]);

      expect(await version(prDraft)).toEqual({ pullRequestNumber: 7 });
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
        owner: "owner",
        repo: "repo",
        pull_number: 7,
        title: expectedTitle,
        body: expect.stringContaining("## pkg@1.1.0"),
      });
      expect(mocks.create).not.toHaveBeenCalled();
    },
  );

  it("retries releases that conflict with the pushed tag", async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce({ status: 409 })
      .mockRejectedValueOnce({ status: 500 })
      .mockResolvedValue("release");
    expect(await retryForgejoRelease(create, { delay: 0 })).toBe("release");
    expect(create).toHaveBeenCalledTimes(3);
  });

  it.each([
    [403, 1],
    [409, 5],
  ])("gives up on status %d after %d attempts", async (status, attempts) => {
    const create = vi.fn().mockRejectedValue({ status });
    await expect(retryForgejoRelease(create, { delay: 0 })).rejects.toEqual({
      status,
    });
    expect(create).toHaveBeenCalledTimes(attempts);
  });

  it("does not link to the new file page for AGit pull requests", () => {
    expect(
      getNewChangesetUrl("https://forgejo.test/o/r", "refs/pull/1/head", ""),
    ).toBeUndefined();
  });

  it("links to Forgejo's new file page", () => {
    expect(
      getNewChangesetUrl("https://forgejo.test/o/r", "feat/a#b", "content"),
    ).toMatch(
      /^https:\/\/forgejo\.test\/o\/r\/_new\/feat\/a%23b\?filename=\.changeset\/[a-z-]+\.md$/,
    );
  });
});
