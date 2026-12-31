import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sheet = readFileSync(
  path.resolve(import.meta.dirname, "projects-sidebar.module.css"),
  "utf8",
).replaceAll(/\/\*[\s\S]*?\*\//g, "");

/** The selectors of every rule in `css` that sets `property`, to `value` when one is given. */
const selectorsSetting = (css: string, property: string, value = "") =>
  [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) =>
      new RegExp(`(^|[;\\s])${property}\\s*:\\s*${value === "" ? "" : `${value}\\s*(;|$)`}`).test(
        body ?? "",
      ),
    )
    .flatMap(([, selectors]) => (selectors ?? "").split(",").map((selector) => selector.trim()));

describe("the Projects sidebar with reduced motion on", () => {
  it("FX-B6: stops the transition of every button that has one", () => {
    const reduced = sheet.split("@media (prefers-reduced-motion: reduce) {")[1]?.split("@media")[0];
    if (reduced === undefined) throw new Error("The reduced-motion block is missing.");
    const animated = selectorsSetting(sheet, "transition").filter((name) => name !== ".row");
    expect(animated).toEqual([
      ".sidebar .iconButton",
      ".sidebar .addButton",
      ".sidebar .remove",
      ".sidebar .noticeButton",
    ]);
    expect(selectorsSetting(reduced, "transition-duration", "0s")).toEqual(
      expect.arrayContaining(animated),
    );
    // The same weight as the buttons' own rules, so it wins only when it comes after them.
    expect(sheet.lastIndexOf("transition:")).toBeLessThan(sheet.indexOf(reduced));
  });
});
