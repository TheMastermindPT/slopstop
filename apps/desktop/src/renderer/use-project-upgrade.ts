import {
  type CanonicalProjectActivationResult,
  type ProjectDatabaseHealth,
  type ProjectId,
  type ProjectUpgradeResult,
  projectUpgradeDiagnostics,
} from "@slopstop/protocol";
import { Match } from "effect";

/** What the progress line says while a Project is opened or updated. */
export type Busy = "opening" | "updating" | undefined;

/** Why an update failed, and whether the same one can work. */
export type UpdateProblem = Extract<ProjectUpgradeResult, { diagnostic: unknown }>["diagnostic"];

/** How the update ended before the opening that follows it. */
export type UpdateEnd = "upgraded" | "not-required";

export type UpgradeFlowHost = Readonly<{
  isCurrent(generation: number): boolean;
  setBusy(busy: Busy): void;
  /** The opening after an update answered. */
  present(result: CanonicalProjectActivationResult, after: UpdateEnd): void;
  refresh(): void;
  /** An update of the Project starts: what was known of an earlier one is over. */
  started(projectId: ProjectId): void;
  /** The harness has no saved data of the Project. */
  notRegistered(projectId: ProjectId): void;
  /** The update did not work, or the Project still needs it. */
  notUpdated(projectId: ProjectId, diagnostic: UpdateProblem): void;
}>;

type Health = ProjectDatabaseHealth["status"];

/**
 * Whether a Project needs only the update that the window asks for by itself: its canonical
 * database must be updated before it can be used, and the harness can update it. A runtime database
 * that is not healthy refuses the upgrade, so the window shows the reason instead of asking.
 */
export function onlyUpdateMissing(canonical: Health, runtime: Health): boolean {
  return canonical === "migration-required" && runtime === "healthy";
}

/** An opened Project that needs only its update. */
export function needsUpgrade(result: CanonicalProjectActivationResult): boolean {
  return (
    result.status === "safe-mode" &&
    onlyUpdateMissing(result.canonicalHealth.status, result.runtimeHealth.status)
  );
}

/** A safe-mode Project whose canonical database still needs migration, whatever its runtime. */
function canonicalNeedsMigration(
  result: CanonicalProjectActivationResult,
): result is Extract<CanonicalProjectActivationResult, { status: "safe-mode" }> {
  return result.status === "safe-mode" && result.canonicalHealth.status === "migration-required";
}

/**
 * The update flow after an open answered `migration-required`: one upgrade request, then one
 * follow-up activation. The host learns how it ended; a rejected call propagates to the caller's
 * open guard, and a result whose epoch is stale is dropped.
 */
export function projectUpgrade(host: UpgradeFlowHost) {
  async function activateAfterUpgrade(projectId: ProjectId, generation: number, after: UpdateEnd) {
    const activation = await window.slopstop.activateProject({ projectId });
    if (!host.isCurrent(generation)) return;
    host.present(activation, after);
    if (canonicalNeedsMigration(activation)) {
      // The harness said the upgrade succeeded, but the Project still needs it (G5, U7).
      host.notUpdated(projectId, projectUpgradeDiagnostics.storageBroken);
    } else if (activation.status === "active") {
      host.refresh();
    }
  }

  async function update(projectId: ProjectId, generation: number) {
    host.setBusy("updating");
    host.started(projectId);
    const result = await window.slopstop.upgradeProject({ projectId });
    if (!host.isCurrent(generation)) return;
    await Match.value(result).pipe(
      Match.discriminators("status")({
        upgraded: ({ status }) => activateAfterUpgrade(projectId, generation, status),
        "not-required": ({ status }) => activateAfterUpgrade(projectId, generation, status),
        "not-registered": async () => host.notRegistered(projectId),
      }),
      Match.orElse(async ({ diagnostic }) => host.notUpdated(projectId, diagnostic)),
    );
  }

  return { update };
}
