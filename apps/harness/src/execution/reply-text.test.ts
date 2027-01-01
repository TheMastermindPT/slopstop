import { expect, it } from "vitest";
import { createReplyText, maximumReplyBytes, textFrom } from "./reply-text.js";

it("B3: an emoji whose halves arrive in two pieces is whole", () => {
  const text = createReplyText();
  text.append("a\ud83d");
  expect(text.value()).toBe("a");
  text.append("\ude00b");
  expect(text.value()).toBe("a😀b");
});

it("B3: half an emoji that never gets its other half is left out", () => {
  const text = createReplyText();
  text.append("a\ud83d");
  text.append("b\ude00c");
  expect(text.value()).toBe("abc");
});

it("B13: a reply of exactly the limit fits", () => {
  const text = createReplyText();
  expect(text.append("é".repeat(maximumReplyBytes / 2))).toBe("kept");
  expect(Buffer.byteLength(text.value(), "utf8")).toBe(4_194_304);
});

it("B13: over the limit in bytes, the first ones are kept with no half character", () => {
  const text = createReplyText();
  text.append("x");
  expect(text.append("é".repeat(maximumReplyBytes / 2))).toBe("too-large");
  expect(text.value()).toBe(`x${"é".repeat(maximumReplyBytes / 2 - 1)}`);
  text.append("more");
  expect(Buffer.byteLength(text.value(), "utf8")).toBe(maximumReplyBytes - 1);
});

it("B22: an answer carries at most 256 KiB and never cuts an emoji", () => {
  const whole = `${"a".repeat(262_142)}😀tail`;
  const first = textFrom(whole, 0);
  expect(first).toBe("a".repeat(262_142));
  expect(textFrom(whole, first.length)).toBe("😀tail");
  expect(textFrom(whole, whole.length)).toBe("");
});

it("B22: the limit counts bytes, not characters", () => {
  expect(textFrom("é".repeat(200_000), 0)).toBe("é".repeat(131_072));
});
