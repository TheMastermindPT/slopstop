import { restrictForeignKey, uniqueIndex } from "./project-storage-conversation-specs.js";
import {
  type ColumnSpec,
  column,
  type ForeignKeySpec,
  identityCheck,
  type NamedCheckSpec,
  type NamedIndexSpec,
  namedCheck,
  nonemptyTextExpression,
  positiveSafeIntegerExpression,
  tableColumns,
} from "./project-storage-spec-builders.js";

const table = "conversation_reply_attempts";
const named = (name: string) => column({ table, name });
const check = (name: string, expression: string) =>
  namedCheck(table, `conversation_reply_attempts_${name}`, expression);

/** The canonical schema-5 reply table (migration `0004_conversation_reply_attempts`). */
export const replyAttemptColumns: readonly ColumnSpec[] = tableColumns({
  table,
  definitions: [
    ["attempt_id", "text", 1, 1],
    ["conversation_id", "text", 1, 0],
    ["branch_id", "text", 1, 0],
    ["answered_message_id", "text", 1, 0],
    ["attempt_number", "integer", 1, 0],
    ["model_requested", "text", 1, 0],
    ["state", "text", 1, 0],
    ["failure_code", "text", 0, 0],
    ["body", "text", 0, 0],
    ["start_record", "text", 1, 0],
    ["end_record", "text", 0, 0],
    ["started_at", "text", 1, 0],
    ["ended_at", "text", 0, 0],
  ],
});

export const replyAttemptChecks: readonly NamedCheckSpec[] = [
  identityCheck({
    table,
    name: "conversation_reply_attempts_id_uuid",
    columnName: "attempt_id",
  }),
  check("number_positive_safe", positiveSafeIntegerExpression({ table, name: "attempt_number" })),
  check("model_nonempty", nonemptyTextExpression({ table, name: "model_requested" })),
  check("state", `${named("state")} in ('started', 'complete', 'stopped', 'failed')`),
  check(
    "end_shape",
    `
    (${named("state")} = 'started' and ${named("body")} is null and ${named("end_record")} is null and ${named("ended_at")} is null)
    or (${named("state")} <> 'started' and ${named("body")} is not null and ${named("end_record")} is not null and ${named("ended_at")} is not null)
  `,
  ),
  check(
    "failure_shape",
    `
    (${named("state")} = 'failed' and ${named("failure_code")} is not null and ${nonemptyTextExpression({ table, name: "failure_code" })})
    or (${named("state")} <> 'failed' and ${named("failure_code")} is null)
  `,
  ),
  check(
    "body_size",
    `${named("body")} is null or (typeof(${named("body")}) = 'text' and length(cast(${named("body")} as blob)) <= 4194304)`,
  ),
  check(
    "complete_text",
    `${named("state")} <> 'complete' or length(cast(${named("body")} as blob)) > 0`,
  ),
  check("start_record_nonempty", nonemptyTextExpression({ table, name: "start_record" })),
  check(
    "end_record_nonempty",
    `${named("end_record")} is null or ${nonemptyTextExpression({ table, name: "end_record" })}`,
  ),
];

export const replyAttemptIndexes: readonly NamedIndexSpec[] = [
  uniqueIndex({
    table,
    name: "conversation_reply_attempts_message_number_uq",
    columns: ["answered_message_id", "attempt_number"],
  }),
  uniqueIndex({
    table,
    name: "conversation_reply_attempts_unfinished_uq",
    columns: ["branch_id"],
    predicate: `${named("state")} = 'started'`,
  }),
];

export const replyAttemptForeignKeys: readonly ForeignKeySpec[] = [
  restrictForeignKey({
    table,
    columns: ["conversation_id", "branch_id", "answered_message_id"],
    referencedTable: "conversation_messages",
    referencedColumns: ["conversation_id", "branch_id", "message_id"],
  }),
];
