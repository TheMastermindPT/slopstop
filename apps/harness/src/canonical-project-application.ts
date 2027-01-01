import type {
  CanonicalProjectCommandRequest,
  CanonicalProjectCommandResult,
} from "@slopstop/protocol";
import {
  CanonicalProjectActivationResultSchema,
  CanonicalProjectCommandResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrictResult,
  ProjectConversationReadResultSchema,
  ProjectConversationSaveResultSchema,
  ProjectReplyReadResultSchema,
  ProjectReplySaveResultSchema,
  ProjectReplyStartResultSchema,
  ProjectReplyStopResultSchema,
  ProjectUpgradeResultSchema,
} from "@slopstop/protocol";
import { Data, Result, type Schema } from "effect";
import type { ActiveProjectCoordinator } from "./active-project-coordinator.js";
/** The coordinator's surface, with every result validated before it leaves the harness. */
export type CanonicalProjectApplication = ActiveProjectCoordinator;
export class CanonicalProjectApplicationError extends Data.TaggedError(
  "CanonicalProjectApplicationError",
)<{ readonly message: string }> {
  constructor() {
    super({ message: "Canonical Project application returned an invalid result." });
  }
}

type CommandCorrelation = Pick<CanonicalProjectCommandRequest, "projectId" | "activationId"> & {
  command: Pick<CanonicalProjectCommandRequest["command"], "commandId" | "type" | "version">;
};

function commandMatches(
  result: CanonicalProjectCommandResult,
  request: CommandCorrelation,
): boolean {
  return [
    result.projectId === request.projectId,
    result.activationId === request.activationId,
    result.commandId === request.command.commandId,
    result.status !== "settled" ||
      [
        result.receipt.projectId === request.projectId,
        result.receipt.commandId === request.command.commandId,
        result.receipt.commandType === request.command.type,
        result.receipt.commandVersion === request.command.version,
      ].every(Boolean),
  ].every(Boolean);
}

export function createCanonicalProjectApplication(
  coordinator: ActiveProjectCoordinator,
): CanonicalProjectApplication {
  return {
    activate: async (request) =>
      validatedResult(
        CanonicalProjectActivationResultSchema,
        await coordinator.activate(request),
        (result) => result.request.projectId === request.projectId,
      ),
    switchProject: async (request) =>
      validatedResult(
        CanonicalProjectSwitchResultSchema,
        await coordinator.switchProject(request),
        (result) =>
          [
            result.request.from.projectId === request.from.projectId,
            result.request.from.activationId === request.from.activationId,
            result.request.to.projectId === request.to.projectId,
          ].every(Boolean),
      ),
    execute: async (request) => {
      const expected: CommandCorrelation = {
        projectId: request.projectId,
        activationId: request.activationId,
        command: {
          commandId: request.command.commandId,
          type: request.command.type,
          version: request.command.version,
        },
      };
      return validatedResult(
        CanonicalProjectCommandResultSchema,
        await coordinator.execute(request),
        (result) => commandMatches(result, expected),
      );
    },
    upgrade: async (request) =>
      validatedResult(
        ProjectUpgradeResultSchema,
        await coordinator.upgrade(request),
        (result) => result.request.projectId === request.projectId,
      ),
    conversationRead: async (request) =>
      validatedResult(
        ProjectConversationReadResultSchema,
        await coordinator.conversationRead(request),
        (result) => sameRequest(result.request, request),
      ),
    conversationSave: async (request) =>
      validatedResult(
        ProjectConversationSaveResultSchema,
        await coordinator.conversationSave(request),
        (result) => sameRequest(result.request, request),
      ),
    replyStart: async (request) =>
      validatedResult(
        ProjectReplyStartResultSchema,
        await coordinator.replyStart(request),
        (result) => sameRequest(result.request, request),
      ),
    replyRead: async (request) =>
      validatedResult(
        ProjectReplyReadResultSchema,
        await coordinator.replyRead(request),
        (result) => sameRequest(result.request, request),
      ),
    replyStop: async (request) =>
      validatedResult(
        ProjectReplyStopResultSchema,
        await coordinator.replyStop(request),
        (result) => sameRequest(result.request, request),
      ),
    replySave: async (request) =>
      validatedResult(
        ProjectReplySaveResultSchema,
        await coordinator.replySave(request),
        (result) => sameRequest(result.request, request),
      ),
    holdsProject: () => coordinator.holdsProject?.() ?? true,
    stop: () => coordinator.stop(),
  };
}

/** Whether a result echoes the exact request it answers, field by field. */
function sameRequest<Request extends Readonly<Record<string, unknown>>>(
  echoed: Request,
  sent: Request,
): boolean {
  const keys = Object.keys(sent);
  return (
    Object.keys(echoed).length === keys.length &&
    keys.every((key) => Object.is(echoed[key], sent[key]))
  );
}

function validatedResult<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown,
  matches: (result: S["Type"]) => boolean,
): S["Type"] {
  const parsed = decodeStrictResult(schema, value);
  if (Result.isFailure(parsed)) throw new CanonicalProjectApplicationError();
  if (!matches(parsed.success)) throw new CanonicalProjectApplicationError();
  return parsed.success;
}
