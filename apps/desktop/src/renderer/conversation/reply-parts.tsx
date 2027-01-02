import { memo, type ReactNode, type RefObject, useCallback } from "react";
import {
  DetailsSummary,
  Eclipse,
  FailedWord,
  Reference,
  StoppedSign,
  WorkingDot,
} from "../eclipse.js";
import { RunaIcon } from "../icons/runa-icon.js";
import theme from "../theme/seixo.module.css";
import messageStyles from "./conversation-parts.module.css";
import { endLine, type ReplyLine } from "./reply-lines.js";
import styles from "./reply-parts.module.css";
import type { ShownReply } from "./reply-view.js";
import type { ReplyPress } from "./use-replies.js";

/** What every line needs besides its words. */
export type LineHost = Readonly<{
  /** Nothing new may be asked now: a message is being saved, or a reply is not settled. */
  asksWait: boolean;
  onPress(press: ReplyPress): void;
  /** Takes the focus of a button that leaves. */
  composer: RefObject<HTMLTextAreaElement | null>;
}>;

const buttonWords = {
  stop: "Stop",
  stopping: "Stop",
  "try-again": "Try again",
  ask: "Ask Claude",
  "save-again": "Save again",
  reload: "Reload",
} as const satisfies Record<ReplyPress["action"], string>;
const withoutIcon: ReadonlySet<ReplyPress["action"]> = new Set(["stop", "stopping", "ask"]);

type ButtonLook = "primary" | "secondary" | "ghost";
const buttonLooks = {
  primary: `${theme["primary"]} ${styles["small"]} ${styles["primary"]}`,
  secondary: `${styles["small"]} ${styles["secondary"]}`,
  ghost: theme["ghostSm"],
} as const satisfies Record<ButtonLook, string | undefined>;

/** The one button of a line. When it leaves with the focus, the message field takes it. */
function LineButton(
  props: Readonly<{
    action: ReplyPress["action"];
    look: ButtonLook;
    waits: boolean;
    composer: LineHost["composer"];
    onPress(): void;
  }>,
) {
  const { action, composer } = props;
  const handBack = useCallback(
    (button: HTMLButtonElement) => () => {
      if (document.activeElement === button) composer.current?.focus();
    },
    [composer],
  );
  return (
    <button
      ref={handBack}
      type="button"
      className={`${theme["button"]} ${buttonLooks[props.look]}`}
      aria-disabled={props.waits ? "true" : undefined}
      onClick={props.waits ? undefined : props.onPress}
    >
      {withoutIcon.has(action) ? null : <RunaIcon name="rotate-ccw" />}
      {buttonWords[action]}
    </button>
  );
}

/** The closed Details of a failure. It opens downwards, where the stream may end: it stays in view. */
const Details = ({ code }: Readonly<{ code: string }>) => (
  <details
    className={styles["details"]}
    onToggle={({ currentTarget }) => {
      if (currentTarget.open) currentTarget.scrollIntoView({ block: "nearest" });
    }}
  >
    <DetailsSummary small />
    <Reference code={code} />
  </details>
);

/** The small sign of each look that has no eclipse; its words carry the state too. */
const marks = {
  working: <WorkingDot />,
  stopped: <StoppedSign />,
  quiet: <RunaIcon name="circle-x" />,
  unknown: <RunaIcon name="circle-help" />,
  "no-reply": <RunaIcon name="clock" />,
} as const satisfies Record<Exclude<ReplyLine["look"], "failure" | "broken">, ReactNode>;

type LineProps = Readonly<{ line: ReplyLine; host: LineHost; waits?: boolean }> &
  Pick<ReplyPress, "messageId" | "attemptId">;

/** Whether the button waits: for its own answer, or for whatever comes before another reply. */
function buttonWaits(action: ReplyPress["action"], { host, waits = false }: LineProps) {
  if (action === "ask" || action === "try-again") return waits || host.asksWait;
  return waits || action === "stopping";
}

/** The button of a line, when it has one. */
function LineAction({ look, ...of }: LineProps & Readonly<{ look: ButtonLook }>) {
  const { action } = of.line;
  if (action === undefined) return null;
  const { host, messageId, attemptId } = of;
  return (
    <LineButton
      // Stop stays the same button while it stops.
      key={action === "stopping" ? "stop" : action}
      action={action}
      look={look}
      waits={buttonWaits(action, of)}
      composer={host.composer}
      onPress={() => host.onPress({ action, messageId, attemptId })}
    />
  );
}

/**
 * A line of a reply: the compact eclipse for what stops the person's work, and a small mark for
 * everything else. It decides nothing: `reply-lines.ts` says the look, the words and the button.
 */
export function LineView(props: LineProps) {
  const { code, look, title } = props.line;
  const details = code === undefined ? null : <Details code={code} />;
  if (look === "broken")
    return (
      <Eclipse compact tone="broken" title={title} reference={code}>
        <div className={styles["row"]}>
          <LineAction {...props} look="secondary" />
        </div>
      </Eclipse>
    );
  if (look === "failure")
    return (
      <Eclipse compact tone="blood" title={title} reference={undefined}>
        <div className={styles["row"]}>
          <LineAction {...props} look="primary" />
          {details}
        </div>
      </Eclipse>
    );
  return (
    <div className={styles["mark"]} data-look={look}>
      {marks[look]}
      {look === "quiet" ? <FailedWord /> : null}
      <p className={styles["title"]}>{title}</p>
      <LineAction {...props} look="ghost" />
      {details}
    </div>
  );
}

/** One reply under its message: its text, whether all was sent, and how it ended. */
export const Reply = memo(function Reply(
  props: Readonly<{
    reply: ShownReply;
    last: boolean;
    readOnly: boolean;
    stopping: boolean;
    saving: boolean;
    host: LineHost;
  }>,
) {
  const { reply } = props;
  const line = endLine(reply, props);
  return (
    <li className={styles["reply"]}>
      <span className={messageStyles["author"]}>Claude</span>
      {reply.text === "" ? null : <p className={messageStyles["text"]}>{reply.text}</p>}
      {reply.olderOmitted ? (
        <p className={`${styles["mark"]} ${styles["omitted"]}`}>Older messages were not sent.</p>
      ) : null}
      {line === undefined ? null : (
        <LineView
          line={line}
          host={props.host}
          waits={props.saving}
          messageId={reply.messageId}
          attemptId={reply.attemptId}
        />
      )}
    </li>
  );
});
