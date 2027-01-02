import { projectConversationDiagnostics } from "@slopstop/protocol";
import { useMemo } from "react";
import { RunaIcon } from "../icons/runa-icon.js";
import { workHeading } from "../shell/focus-headings.js";
import theme from "../theme/seixo.module.css";
import { Composer, MessageStream } from "./conversation-parts.js";
import partStyles from "./conversation-parts.module.css";
import styles from "./conversation-region.module.css";
import { isBrokenLoad, LoadNotice, loadFailureTitle } from "./load-notice.js";
import { sendReasons, spokenLine } from "./reply-lines.js";
import { type Replies, replyBlock } from "./reply-view.js";
import { outcomeLine, pressBlock, type StatusLine, sendBlock, statusSlot } from "./save-outcome.js";
import { OutcomeAlert, StatusSlot, TryAgain } from "./status-row.js";
import { type ConversationActivation, useProjectConversation } from "./use-project-conversation.js";

/** What Claude knows, above every conversation. */
const claudeKnows =
  "Claude knows this conversation and the Project's name. It has not read the code.";

type Conversation = ReturnType<typeof useProjectConversation>;

/**
 * What the composer and the status slot show: Send is unavailable while {@link sendBlock} gives a
 * reason, and is described by the visible one (G26).
 */
function composerState(conversation: Conversation, readOnly: boolean) {
  const pending = conversation.outcome.kind === "pending";
  const overLimit = conversation.textProblem === "too-large";
  const loadFailed = conversation.load.kind === "failed";
  const replyReason = loadFailed || readOnly ? undefined : replyReasonOf(conversation.replies);
  // One condition decides Try again and its wording (deep review I3, re-review Q1): a read-write
  // draft that still keeps its save identity, outside a failed load that conceals the button.
  const resendable = !readOnly && conversation.resendable && !loadFailed;
  const kept = outcomeLine(conversation.outcome, !resendable);
  return {
    pending,
    kept,
    tryAgain: !pending && resendable && kept?.tryAgain === true,
    overLimit,
    line: slotLine(conversation, kept),
    readOnly: pending || readOnly,
    unavailable: sendBlock({ ...conversation, readOnly }) !== undefined,
    replyReason,
    describedBy: describedBy({
      failed: loadFailed,
      readOnly,
      reply: replyReason !== undefined,
      status: overLimit || conversation.loadingShown,
    }),
  };
}

/** Why Send waits for a reply; while the replies load nothing is said. */
function replyReasonOf(replies: Replies) {
  const block = replyBlock(replies);
  return block === undefined || block === "replies-loading" ? undefined : sendReasons[block];
}

/** The status slot's line for the region's current state (G26 precedence). */
function slotLine(conversation: Conversation, kept: StatusLine | undefined) {
  const load = conversation.load;
  const failureTone = load.kind === "failed" && !isBrokenLoad(load.failure);
  return statusSlot({
    loadFailure: failureTone ? loadFailureTitle : undefined,
    overLimit: conversation.textProblem === "too-large",
    saving: conversation.outcome.kind === "pending",
    loading: conversation.loadingShown,
    kept,
  });
}

/** The composer's hint; a read-only Project has none (Pedro's decision, ui-ux review 2). */
const writeHint = "Write a message";

/** Send's reason while the conversation has not loaded (decisions log §54). */
const notLoadedReason = "Sending is off until the conversation loads.";

/** The visible reasons that describe an unavailable Send; the first two each stand alone. */
function describedBy(
  reasons: Readonly<{ failed: boolean; readOnly: boolean; reply: boolean; status: boolean }>,
) {
  if (reasons.failed) return "conversation-save-reason";
  if (reasons.readOnly) return "conversation-read-only";
  const ids = [
    ...(reasons.reply ? ["conversation-reply-reason"] : []),
    ...(reasons.status ? ["conversation-status"] : []),
  ];
  return ids.length === 0 ? undefined : ids.join(" ");
}

/** The read-only reason under the note; Send and the field are described by this line alone. */
function ReadOnlyLine() {
  return (
    <p id="conversation-read-only" className={styles["context"]}>
      <RunaIcon name="lock" />
      {`Read only: ${projectConversationDiagnostics.readOnly.message}`}
    </p>
  );
}

/** Why Send waits, in words that describe it, beside the status under the field. */
function SendReason(props: Readonly<{ id: string; words: string }>) {
  return (
    <p id={props.id} className={partStyles["reason"]}>
      {props.words}
    </p>
  );
}

/** The active Project's Conversation region, in the Seixo look. */
export function ConversationRegion(
  props: Readonly<{ name: string; access: string; activation: ConversationActivation }>,
) {
  const conversation = useProjectConversation(props.activation);
  const { readOnly } = props.activation;
  const state = composerState(conversation, readOnly);
  const { composer, press, replies } = conversation;
  const loadFailed = conversation.load.kind === "failed";
  // A new message on its way, or a reply that is not settled, comes before another reply.
  const asksWait = pressBlock({ ...conversation, readOnly }) !== undefined;
  const host = useMemo(() => ({ asksWait, onPress: press, composer }), [asksWait, press, composer]);
  return (
    <div className={`${theme["seixo"]} ${styles["region"]}`} data-conversation-region="">
      <header className={styles["regionHeader"]}>
        <h2 {...workHeading} className={styles["heading"]} tabIndex={-1}>
          {`Project ${props.name}`}
        </h2>
        <span className={styles["accessWord"]}>{props.access}</span>
        <code className={styles["projectId"]}>{props.activation.projectId}</code>
      </header>
      <p className={styles["context"]}>
        <RunaIcon name="info" />
        {claudeKnows}
      </p>
      {readOnly ? <ReadOnlyLine /> : null}
      <div className={styles["body"]}>
        {conversation.load.kind === "failed" ? (
          <LoadNotice
            failure={conversation.load.failure}
            reloading={conversation.load.reloading}
            reloadButton={conversation.reloadButton}
            title={conversation.noticeTitle}
            onReload={() => void conversation.retry()}
          />
        ) : (
          <MessageStream
            messages={conversation.messages}
            loaded={conversation.load.kind === "loaded"}
            replies={replies}
            readOnly={readOnly}
            host={host}
          />
        )}
      </div>
      <p id="conversation-reply-status" className={partStyles["spoken"]} aria-live="polite">
        {spokenLine(replies)}
      </p>
      <Composer
        text={conversation.text}
        pending={state.pending}
        readOnly={state.readOnly}
        unavailable={state.unavailable}
        invalid={state.overLimit}
        describedBy={state.describedBy}
        placeholder={readOnly ? undefined : writeHint}
        composer={composer}
        saveButton={conversation.saveButton}
        onText={conversation.setText}
        onSave={() => void conversation.save()}
      />
      <OutcomeAlert line={state.kept} />
      {/* One row that is always there, so the field stays where it is when either line comes. */}
      <div className={partStyles["under"]}>
        <StatusSlot
          line={state.line}
          concealed={loadFailed}
          tryAgain={
            state.tryAgain ? (
              <TryAgain unavailable={asksWait} onTryAgain={() => void conversation.tryAgain()} />
            ) : null
          }
        />
        <div className={partStyles["reasonPlace"]}>
          {loadFailed ? <SendReason id="conversation-save-reason" words={notLoadedReason} /> : null}
          {state.replyReason === undefined ? null : (
            <SendReason id="conversation-reply-reason" words={state.replyReason} />
          )}
        </div>
      </div>
    </div>
  );
}
