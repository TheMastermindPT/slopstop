import { maximumReplyBytes } from "./reply-attempt-rows.js";

export { maximumReplyBytes };

/** The most reply text one answer to the window carries, in UTF-8 bytes. */
export const maximumAnswerBytes = 256 * 1024;

const encoder = new TextEncoder();
const loneHalves = /\p{Surrogate}/gu;
const endsInFirstHalf = /[\ud800-\udbff]$/;

/** The longest beginning of `text` that fits in `bytes`; it never holds half a character. */
function beginning(text: string, bytes: number): string {
  // A UTF-16 unit is at least one byte, so a longer candidate never fits.
  const candidate = text.slice(0, bytes).replace(endsInFirstHalf, "");
  return candidate.slice(0, encoder.encodeInto(candidate, new Uint8Array(bytes)).read);
}

/** What one answer carries of `text` from `position`, counted in UTF-16 units. */
export function textFrom(text: string, position: number): string {
  return beginning(text.slice(position, position + maximumAnswerBytes), maximumAnswerBytes);
}

/** The text of a reply while it arrives: always well formed, and never over the limit. */
export type ReplyText = Readonly<{
  /** Adds a piece; `too-large` says it did not fit whole, and then nothing more is added. */
  append(piece: string): "kept" | "too-large";
  value(): string;
}>;

export function createReplyText(): ReplyText {
  let text = "";
  let bytes = 0;
  // The first half of a character whose other half has not arrived.
  let half = "";
  let full = false;
  return {
    append: (piece) => {
      if (full) return "too-large";
      const arrived = half + piece;
      half = endsInFirstHalf.exec(arrived)?.[0] ?? "";
      const whole = arrived.slice(0, arrived.length - half.length).replace(loneHalves, "");
      const size = Buffer.byteLength(whole, "utf8");
      full = bytes + size > maximumReplyBytes;
      text += full ? beginning(whole, maximumReplyBytes - bytes) : whole;
      bytes += size;
      return full ? "too-large" : "kept";
    },
    value: () => text,
  };
}
