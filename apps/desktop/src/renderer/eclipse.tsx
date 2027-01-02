import type { ReactNode } from "react";
import styles from "./eclipse.module.css";
import { RunaIcon } from "./icons/runa-icon.js";
import type { CentreTone } from "./project-row-state.js";

const toneWords = {
  amber: "Needs you",
  blood: "Failed",
  broken: "Broken",
  frost: "Working",
} as const satisfies Record<CentreTone, string>;

/** The word of a failure, in the eclipse's look: a small mark says it too. */
export const FailedWord = () => (
  <span className={`${styles["word"]} ${styles["small"]}`}>{toneWords.blood}</span>
);

const outer = "M12 1.5L22.5 12L12 22.5L1.5 12Z";

/** What is inside each tone's diamond, so that the shape alone tells them apart. */
const glyphs = {
  amber: null,
  blood: <path d="M9.7 9.7L14.3 14.3M14.3 9.7L9.7 14.3" />,
  broken: <path d="M12 4.6L19.4 12L12 19.4L4.6 12ZM12 8.4V12.6M12 15.3V15.5" />,
  frost: <circle className={styles["pulse"]} cx="12" cy="12" r="1.6" />,
} as const satisfies Record<CentreTone, ReactNode>;

/** The diamond of a tone with its glyph, over its halo: decoration, since the word says it too. */
function Sign({ tone }: Readonly<{ tone: CentreTone }>) {
  return (
    <span className={styles["sign"]} aria-hidden="true">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path className={styles["diamond"]} d={outer} />
        {glyphs[tone]}
      </svg>
      {tone === "amber" ? <RunaIcon name="flame" className={styles["flame"]} /> : null}
    </span>
  );
}

/** The small sign of work in progress. */
export const WorkingDot = () => <span className={styles["dot"]} aria-hidden="true" />;

/** The small sign of something that the person stopped: the diamond, hollow, with a dash. */
export const StoppedSign = () => (
  <svg
    className={styles["stoppedSign"]}
    width="14"
    height="14"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path d={`${outer}M8 12H16`} />
  </svg>
);

/** What opens the closed Details of an eclipse; `small` is the one inside a conversation. */
export const DetailsSummary = ({ small = false }: Readonly<{ small?: boolean }>) => (
  <summary className={`${styles["summary"]} ${small ? styles["smallSummary"] : ""}`}>
    <RunaIcon name="chevron-right" />
    Details
  </summary>
);

/** The look of a code, for a place that is not a paragraph. */
export const referenceLook = styles["reference"];

export const Reference = (props: Readonly<{ code: string; className?: string | undefined }>) => (
  <p className={`${referenceLook} ${props.className ?? ""}`}>Reference: {props.code}</p>
);

/**
 * The eclipse: one sign, one state word, one title and one sentence for something that stops the
 * person's work. Broken also shows its reference. A failure is an alert, so each new answer needs
 * a new element: the caller gives it a new key. `children` are its button and its Details.
 *
 * In the centre it is a section with a heading, which takes focus by `titleId`. `compact` is the
 * smaller one inside a conversation, a part of its message, with no heading of its own.
 */
export function Eclipse(
  props: Readonly<{
    tone: CentreTone;
    title: string;
    reference: string | undefined;
    children: ReactNode;
  }> &
    Readonly<{ compact: true } | { compact?: false; titleId: string; sentence: string }>,
) {
  const { tone, title } = props;
  const says = (
    <div
      className={styles["says"]}
      role={tone === "blood" || tone === "broken" ? "alert" : undefined}
    >
      <p className={styles["word"]}>{toneWords[tone]}</p>
      {props.compact ? (
        <p className={styles["title"]}>{title}</p>
      ) : (
        <h3 id={props.titleId} className={styles["title"]} tabIndex={-1}>
          {title}
        </h3>
      )}
      <div className={styles["rule"]} aria-hidden="true">
        <span className={styles["knot"]} />
      </div>
      {props.compact ? null : <p className={styles["sentence"]}>{props.sentence}</p>}
      {tone === "broken" && props.reference !== undefined ? (
        <Reference code={props.reference} />
      ) : null}
    </div>
  );
  if (props.compact)
    return (
      <div className={`${styles["eclipse"]} ${styles["compact"]}`} data-tone={tone}>
        <Sign tone={tone} />
        {says}
        {props.children}
      </div>
    );
  return (
    <section className={styles["eclipse"]} data-tone={tone} aria-labelledby={props.titleId}>
      <Sign tone={tone} />
      {says}
      {props.children}
    </section>
  );
}
