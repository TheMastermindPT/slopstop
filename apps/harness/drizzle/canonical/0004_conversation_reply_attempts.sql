CREATE TABLE `conversation_reply_attempts` (
	`attempt_id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`answered_message_id` text NOT NULL,
	`attempt_number` integer NOT NULL,
	`model_requested` text NOT NULL,
	`state` text NOT NULL,
	`failure_code` text,
	`body` text,
	`start_record` text NOT NULL,
	`end_record` text,
	`started_at` text NOT NULL,
	`ended_at` text,
	FOREIGN KEY (`conversation_id`,`branch_id`,`answered_message_id`) REFERENCES `conversation_messages`(`conversation_id`,`branch_id`,`message_id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "conversation_reply_attempts_id_uuid" CHECK(
    length("conversation_reply_attempts"."attempt_id") = 36
    and "conversation_reply_attempts"."attempt_id" = lower("conversation_reply_attempts"."attempt_id")
    and substr("conversation_reply_attempts"."attempt_id", 1, 8) not glob '*[^0-9a-f]*'
    and substr("conversation_reply_attempts"."attempt_id", 9, 1) = '-'
    and substr("conversation_reply_attempts"."attempt_id", 10, 4) not glob '*[^0-9a-f]*'
    and substr("conversation_reply_attempts"."attempt_id", 14, 1) = '-'
    and substr("conversation_reply_attempts"."attempt_id", 15, 1) glob '[1-8]'
    and substr("conversation_reply_attempts"."attempt_id", 16, 3) not glob '*[^0-9a-f]*'
    and substr("conversation_reply_attempts"."attempt_id", 19, 1) = '-'
    and substr("conversation_reply_attempts"."attempt_id", 20, 1) glob '[89ab]'
    and substr("conversation_reply_attempts"."attempt_id", 21, 3) not glob '*[^0-9a-f]*'
    and substr("conversation_reply_attempts"."attempt_id", 24, 1) = '-'
    and substr("conversation_reply_attempts"."attempt_id", 25, 12) not glob '*[^0-9a-f]*'
  ),
	CONSTRAINT "conversation_reply_attempts_number_positive_safe" CHECK(
    typeof("conversation_reply_attempts"."attempt_number") = 'integer'
    and "conversation_reply_attempts"."attempt_number" > 0
    and "conversation_reply_attempts"."attempt_number" <= 9007199254740991
  ),
	CONSTRAINT "conversation_reply_attempts_model_nonempty" CHECK(length(trim("conversation_reply_attempts"."model_requested")) > 0),
	CONSTRAINT "conversation_reply_attempts_state" CHECK("conversation_reply_attempts"."state" in ('started', 'complete', 'stopped', 'failed')),
	CONSTRAINT "conversation_reply_attempts_end_shape" CHECK(
        ("conversation_reply_attempts"."state" = 'started' and "conversation_reply_attempts"."body" is null and "conversation_reply_attempts"."end_record" is null and "conversation_reply_attempts"."ended_at" is null)
        or ("conversation_reply_attempts"."state" <> 'started' and "conversation_reply_attempts"."body" is not null and "conversation_reply_attempts"."end_record" is not null and "conversation_reply_attempts"."ended_at" is not null)
      ),
	CONSTRAINT "conversation_reply_attempts_failure_shape" CHECK(
        ("conversation_reply_attempts"."state" = 'failed' and "conversation_reply_attempts"."failure_code" is not null and length(trim("conversation_reply_attempts"."failure_code")) > 0)
        or ("conversation_reply_attempts"."state" <> 'failed' and "conversation_reply_attempts"."failure_code" is null)
      ),
	CONSTRAINT "conversation_reply_attempts_body_size" CHECK("conversation_reply_attempts"."body" is null or (typeof("conversation_reply_attempts"."body") = 'text' and length(cast("conversation_reply_attempts"."body" as blob)) <= 4194304)),
	CONSTRAINT "conversation_reply_attempts_complete_text" CHECK("conversation_reply_attempts"."state" <> 'complete' or length(cast("conversation_reply_attempts"."body" as blob)) > 0),
	CONSTRAINT "conversation_reply_attempts_start_record_nonempty" CHECK(length(trim("conversation_reply_attempts"."start_record")) > 0),
	CONSTRAINT "conversation_reply_attempts_end_record_nonempty" CHECK("conversation_reply_attempts"."end_record" is null or length(trim("conversation_reply_attempts"."end_record")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_reply_attempts_message_number_uq` ON `conversation_reply_attempts` (`answered_message_id`,`attempt_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_reply_attempts_unfinished_uq` ON `conversation_reply_attempts` (`branch_id`) WHERE "conversation_reply_attempts"."state" = 'started';--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_messages_conversation_branch_message_uq` ON `conversation_messages` (`conversation_id`,`branch_id`,`message_id`);