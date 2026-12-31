/**
 * Path data from the Runa v2 sources (`ragnarok-hero/icons-runa-v2`, accepted by Pedro, decisions
 * log :359). Each stave is drawn on a 24-unit grid with square caps and mitred joins.
 */
const staves = {
  "circle-x": "M12 2.5L21.5 12L12 21.5L2.5 12ZM9 9L15 15M15 9L9 15",
  "triangle-alert": "M12 3L22 20H2ZM12 9V13.5M12 17V17.5",
  "rotate-ccw": "M4.5 9L12 3L21 12L12 21L4.5 13.5M4.5 4.5V9H9",
  check: "M4.5 12L9.5 17L19.5 7",
  lock: "M5 11H19V21H5ZM8 11V6L10 4H14L16 6V11",
  info: "M12 2.5L21.5 12L12 21.5L2.5 12ZM12 7V7.5M10.5 11H12V17H13.5",
  "circle-help": "M12 2.5L21.5 12L12 21.5L2.5 12ZM8.5 9L12 6.5L15.5 9V10.5L12 13V14M12 17V17.5",
  folder: "M3 5.5H9L12 8.5H21V19H3Z",
  /** Kenaz, the Attention rune. */
  flame: "M15.5 4L7.5 12L15.5 20M16 10L18 12L16 14L14 12Z",
  "loader-circle": "M5 9L12 2L22 12L18 16M16 18L12 22L6 16M4 14L2 12",
  "refresh-cw": "M4.5 9L12 3L19.5 9M19.5 4.5V9H15M19.5 15L12 21L4.5 15M4.5 19.5V15H9",
  plus: "M12 4.5V19.5M4.5 12H19.5",
  clock: "M12 2.5L21.5 12L12 21.5L2.5 12ZM12 7.5V12H16",
  minus: "M6 12H18",
  x: "M6 6L18 18M18 6L6 18",
  "folder-git-2": "M3 5.5H9L12 8.5H21V19H3ZM9 16V11M9 15L15.5 11.5",
  cpu: "M6 6H18V18H6ZM12 9L15 12L12 15L9 12ZM12 2.5V6M12 18V21.5M2.5 12H6M18 12H21.5",
  "chevron-right": "M9 6L15 12L9 18",
  "circle-check": "M12 2.5L21.5 12L12 21.5L2.5 12ZM7.5 12L10.5 15L16 9.5",
  "git-branch": "M7.5 8V21M7.5 15L16.5 9V8M7.5 3L10 5.5L7.5 8L5 5.5ZM16.5 3L19 5.5L16.5 8L14 5.5Z",
  ban: "M12 2.5L21.5 12L12 21.5L2.5 12ZM7.5 7.5L16.5 16.5",
  "shield-check": "M12 3L20 6V12L12 21L4 12V6ZM8 11.5L11 14.5L16 9.5",
} as const;

export type RunaIconName = keyof typeof staves;

/** A decorative Runa icon: hidden from assistive technology and never focusable. */
export function RunaIcon(props: Readonly<{ name: RunaIconName; className?: string | undefined }>) {
  return (
    <svg
      className={props.className}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      focusable="false"
    >
      <path d={staves[props.name]} />
    </svg>
  );
}
