import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ReplyLine } from "./reply-lines.js";
import type { ReplyOpening } from "./reply-reading.js";
import { type ReplyStore, useReplyStore } from "./reply-store.js";
import { type ShownReply, shownUnder } from "./reply-view.js";

/** A press of the button on a line, with the message and the reply that the line is about. */
export type ReplyPress = Readonly<{
  action: NonNullable<ReplyLine["action"]>;
  messageId: ShownReply["messageId"] | undefined;
  attemptId: ShownReply["attemptId"] | undefined;
}>;

/** Does what a press asks. A reply that stops already needs nothing more. */
async function answerPress(
  store: ReplyStore,
  opening: ReplyOpening,
  { action, messageId, attemptId }: ReplyPress,
): Promise<void> {
  switch (action) {
    case "stop":
      return store.stop(opening);
    case "try-again":
    case "ask":
      return messageId === undefined ? undefined : store.ask(opening, messageId);
    case "save-again":
      return attemptId === undefined ? undefined : store.saveAgain(opening, attemptId);
    case "reload":
      return store.reload(opening);
    case "stopping":
      return undefined;
  }
}

/** The replies of one opening of a Project, read as its conversation shows, and what asks for them. */
export function useReplies({ projectId, activationId }: ReplyOpening) {
  const store = useReplyStore();
  const replies = useSyncExternalStore(store.subscribe, () => store.get(activationId));
  const opening = useMemo(() => ({ projectId, activationId }), [projectId, activationId]);
  useEffect(() => store.open(opening), [store, opening]);

  /** A message was saved. One that was saved before, and is only confirmed now, may have its reply. */
  const askFor = (messageId: ShownReply["messageId"], confirmed: boolean) => {
    if (confirmed && shownUnder(store.get(activationId), messageId).length > 0) return;
    void store.ask(opening, messageId);
  };

  const press = useCallback(
    (pressed: ReplyPress) => void answerPress(store, opening, pressed),
    [store, opening],
  );

  return { replies, now: () => store.get(activationId), askFor, press };
}
