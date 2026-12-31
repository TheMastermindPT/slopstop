import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { decodeStrict, RegisteredProjectSchema } from "@slopstop/protocol";
import { expect, it } from "vitest";
import { createProjectRegistrationOwner } from "../../src/registration/project-registration-owner.js";
import { RepositoryTrustDecisionSchema } from "../../src/registration/repository-trust.js";
import { createControlledIdentityConsent } from "./registration-consent-fixture.js";

/** The repositories' folder names, comma-separated in the environment; by default the journey's two. */
const seedNames = () =>
  process.env["PC_UI_REPOSITORY_NAMES"]?.split(",") ?? ["repository-a", "repository-b"];

const git = path.join(process.env["ProgramFiles"] ?? "C:/Program Files", "Git/cmd/git.exe");

const storageOptions = (root: string) => ({
  applicationStorageRoot: path.join(root, "storage"),
  migrationResourcesRoot: path.resolve(import.meta.dirname, "../../drizzle"),
  applicationVersion: "0.0.0",
});

/** Writes each step before it runs, so the last line of a cut run names the step it was in. */
function stepLog(root: string) {
  const started = performance.now();
  return (step: string) =>
    appendFileSync(
      path.join(root, "seed-steps.log"),
      `${Math.round(performance.now() - started)} ms: ${step}\n`,
    );
}

// Invoked only by the Electron E2E fixture, never a fake renderer data source.
it.runIf(process.env["PC_UI_USER_DATA"] !== undefined)(
  "seeds real registered Projects for the Electron entry journey",
  async () => {
    const root = process.env["PC_UI_USER_DATA"];
    if (root === undefined) throw new Error("Missing disposable userData root");
    await mkdir(root, { recursive: true });
    const options = storageOptions(root);
    const stepStarts = stepLog(root);
    const projects = [];
    for (const name of seedNames()) {
      const directory = path.join(root, name);
      stepStarts(`${name}: git init`);
      execFileSync(git, ["init", "--quiet", directory]);
      stepStarts(`${name}: Git version and its consent`);
      const scenario = await createControlledIdentityConsent(
        root,
        { select: async () => ({ status: "selected", directory }) },
        git,
        options,
      );
      const owner = createProjectRegistrationOwner(scenario.registry, options, root);
      try {
        stepStarts(`${name}: folder choice, trust and query consent`);
        const selected = await scenario.registry.selectRepository();
        if (selected.status !== "prepared") throw new Error("No selection");
        const trust = {
          repositorySelectionId: selected.repositorySelectionId,
          trustId: randomUUID(),
        };
        expect(
          await scenario.registry.decideRepositoryTrust(
            decodeStrict(RepositoryTrustDecisionSchema, { ...trust, decision: "accepted" }),
          ),
        ).toEqual({ status: "recorded" });
        expect(
          await scenario.registry.decideIdentityQueries({
            ...scenario.request,
            decision: "accepted",
          }),
        ).toEqual({ status: "recorded" });
        const preparation = {
          version: 1,
          requestId: randomUUID(),
          admission: { ...scenario.request, ...trust },
        };
        stepStarts(`${name}: prepare`);
        const proposal = await owner.prepare(preparation);
        if (proposal.status !== "prepared")
          throw new Error(`No proposal: ${JSON.stringify(proposal)}`);
        stepStarts(`${name}: confirm`);
        projects.push(
          decodeStrict(
            RegisteredProjectSchema,
            await owner.confirm({
              version: 1,
              requestId: randomUUID(),
              preparation,
              proposalId: proposal.proposalId,
              proposalFingerprint: proposal.proposalFingerprint,
            }),
          ),
        );
      } finally {
        stepStarts(`${name}: close`);
        await owner.close();
        await scenario.observer.close();
        await scenario.registry.stop();
      }
    }
    stepStarts("done");
    await writeFile(path.join(root, "fixture-projects.json"), JSON.stringify(projects));
  },
  // Each repository is a real git init and registration: the limit grows with their number. It
  // stays inside the 120 s the journeys give the whole run.
  Math.max(45_000, seedNames().length * 6_000),
);
