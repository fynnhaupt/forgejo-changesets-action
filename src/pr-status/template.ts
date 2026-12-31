import { getChangedPackagesSinceRef } from "@changesets/git";
import { humanId } from "human-id";
import { isForgejo } from "../forgejo.ts";

export function getNewChangesetUrl(
  headRepoUrl: string,
  headRef: string,
  templateContent: string,
) {
  const fileName = humanId({ separator: "-", capitalize: false });
  if (isForgejo()) {
    // Forgejo does not support prefilling the file content
    const encodedRef = headRef.split("/").map(encodeURIComponent).join("/");
    return `${headRepoUrl}/_new/${encodedRef}?filename=.changeset/${fileName}.md`;
  }
  return `${headRepoUrl}/new/${headRef}?filename=.changeset/${fileName}.md&value=${encodeURIComponent(templateContent)}`;
}

export async function getNewChangesetTemplateContent(
  cwd: string,
  baseRef: string,
  prTitle: string,
) {
  const changedPackages = await getChangedPackagesSinceRef({
    cwd,
    ref: baseRef,
  });

  return `\
---
${changedPackages.map((p) => `"${p.packageJson.name}": patch`).join("\n")}
---

${prTitle}
`;
}
