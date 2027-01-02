import { Fragment, type KeyboardEvent, memo, type RefObject } from "react";
import theme from "../theme/seixo.module.css";
import styles from "./conversation-parts.module.css";
import { tailLine } from "./reply-lines.js";
import { type LineHost, LineView, Reply } from "./reply-parts.js";
import { type Replies, shownUnder } from "./reply-view.js";
import { localDayKey, savedAtLabelOn } from "./saved-at.js";
import type { ShownMessage } from "./use-project-conversation.js";
import { useStreamEnd } from "./use-stream-end.js";

/** One saved message. Its label depends on the local day and the time zone, so both are inputs. */
const Message = memo(function Message(
  props: Readonly<{ message: ShownMessage; today: string; timeZone: string }>,
) {
  const { message } = props;
  return (
    <li className={styles["message"]}>
      <div className={styles["meta"]}>
        <span className={styles["author"]}>You</span>
        <time className={styles["time"]} dateTime={message.savedAt}>
          {savedAtLabelOn(message.savedAt, props.today, props.timeZone)}
        </time>
      </div>
      <p className={styles["text"]}>{message.text}</p>
    </li>
  );
});

/** What the stream knows of the replies. */
type RepliesShown = Readonly<{ replies: Replies; readOnly: boolean; host: LineHost }>;

/**
 * The saved messages, each with its replies under it. Memoized, as its rows are: a key press leaves
 * all of them alone, and new text of a reply draws only that reply.
 */
const MessageList = memo(function MessageList(
  props: RepliesShown & Readonly<{ messages: ShownMessage[]; today: string; timeZone: string }>,
) {
  const { messages, replies, readOnly, host } = props;
  // A newer start that gave no reply has a line of its own, with the button.
  const lastId = messages.at(-1)?.id;
  const settled = replies.ask?.messageId !== lastId || replies.ask?.outcome.kind === "pending";
  return (
    <ol className={styles["messages"]} aria-label="Messages">
      {messages.map((message) => {
        const under = shownUnder(replies, message.id);
        return (
          <Fragment key={message.id}>
            <Message message={message} today={props.today} timeZone={props.timeZone} />
            {under.map((reply, index) => (
              <Reply
                key={reply.attemptId}
                reply={reply}
                last={settled && message.id === lastId && index === under.length - 1}
                readOnly={readOnly}
                stopping={replies.stopping === reply.attemptId}
                saving={replies.saving === reply.attemptId}
                host={host}
              />
            ))}
          </Fragment>
        );
      })}
    </ol>
  );
});

/** What stands after the last message and its replies, with the one button that can help. */
function Tail({ messages, replies, readOnly, host }: RepliesShown & { messages: ShownMessage[] }) {
  const lastId = messages.at(-1)?.id;
  const line = tailLine(replies, lastId, readOnly);
  if (line === undefined) return null;
  const reloading = replies.load.kind === "failed" && replies.load.reloading;
  return (
    <div className={styles["tail"]}>
      <LineView
        // Another line is another alert.
        key={line.title}
        line={line}
        host={host}
        waits={reloading}
        messageId={lastId}
        attemptId={undefined}
      />
    </div>
  );
}

/** The ordered stream of saved messages and replies. Only the alerts in it announce themselves. */
export function MessageStream(
  props: RepliesShown & Readonly<{ messages: ShownMessage[]; loaded: boolean }>,
) {
  const { messages, replies, readOnly, host } = props;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { stream, onScroll } = useStreamEnd(messages.length, props.loaded, replies);
  const empty = props.loaded && messages.length === 0;
  return (
    <div ref={stream} className={styles["stream"]} data-conversation-stream="" onScroll={onScroll}>
      {empty ? (
        <div className={styles["empty"]}>
          <p className={styles["emptyTitle"]}>No messages yet</p>
          <p className={styles["emptyText"]}>
            Messages are saved on this computer and sent to Claude.
          </p>
        </div>
      ) : null}
      <MessageList
        messages={messages}
        today={localDayKey(new Date(), timeZone)}
        timeZone={timeZone}
        replies={replies}
        readOnly={readOnly}
        host={host}
      />
      <Tail messages={messages} replies={replies} readOnly={readOnly} host={host} />
    </div>
  );
}

/** The composer: a labelled field and the one Send button. Ctrl+Enter sends. */
export function Composer(
  props: Readonly<{
    text: string;
    pending: boolean;
    readOnly: boolean;
    unavailable: boolean;
    invalid: boolean;
    describedBy: string | undefined;
    /** Save's own visible reason, when it has one (decisions log §54). */
    reason: string | undefined;
    /** What a reply makes Send wait for, under the field. */
    replyReason: string | undefined;
    /** The field's hint; a read-only Project has none, its Read only line explains. */
    placeholder: string | undefined;
    composer: RefObject<HTMLTextAreaElement | null>;
    saveButton: RefObject<HTMLButtonElement | null>;
    onText(text: string): void;
    onSave(): void;
  }>,
) {
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && event.ctrlKey) {
      event.preventDefault();
      props.onSave();
    }
  };
  return (
    <div className={styles["composer"]}>
      <div className={`${theme["composerField"]} ${styles["field"]}`} data-conversation-field="">
        <textarea
          ref={props.composer}
          className={styles["textarea"]}
          aria-label="Message"
          placeholder={props.placeholder}
          value={props.text}
          readOnly={props.readOnly}
          aria-describedby={props.describedBy}
          aria-invalid={props.invalid ? "true" : undefined}
          onChange={(event) => props.onText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {/* Save sits in a bar inside the field, bottom right (ui-ux C2). */}
        <div className={styles["composerBar"]}>
          {props.reason === undefined ? null : (
            <p id="conversation-save-reason" className={styles["reason"]}>
              {props.reason}
            </p>
          )}
          <button
            ref={props.saveButton}
            type="button"
            className={`${theme["button"]} ${theme["primary"]} ${styles["save"]}`}
            aria-disabled={props.unavailable ? "true" : undefined}
            aria-describedby={props.describedBy}
            onClick={props.onSave}
          >
            {props.pending ? "Sending…" : "Send"}
          </button>
        </div>
      </div>
      {props.replyReason === undefined ? null : (
        <p
          id="conversation-reply-reason"
          className={`${styles["reason"]} ${styles["replyReason"]}`}
        >
          {props.replyReason}
        </p>
      )}
    </div>
  );
}
