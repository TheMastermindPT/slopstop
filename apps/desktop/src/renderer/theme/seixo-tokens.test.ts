import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const renderer = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(file, "utf8");
const theme = read(path.join(renderer, "theme/seixo.module.css"));
const tokensFile = path.join(renderer, "theme/tokens.css");
const tokens = read(tokensFile);
const designLines = read(path.resolve(renderer, "../../../../DESIGN.md")).split(/\r?\n/);

/** A flat front-matter block of DESIGN.md: two-space keys with quoted values. */
function designBlock(name: "colors" | "rounded" | "spacing"): [string, string][] {
  const start = designLines.indexOf(`${name}:`);
  if (start === -1) return [];
  const entries: [string, string][] = [];
  for (const line of designLines.slice(start + 1)) {
    const entry = /^ {2}"?([\w-]+)"?: "([^"]*)"$/.exec(line);
    if (entry?.[1] === undefined || entry[2] === undefined) break;
    entries.push([entry[1], entry[2]]);
  }
  return entries;
}

/** Where one token's value is written in DESIGN.md. */
type DesignSource =
  | { component: "button-primary-hover" | "button-secondary-hover" }
  | {
      shadow:
        | "Soft lift"
        | "Button lift"
        | "Frost lift"
        | "Composer lift"
        | "Row lift"
        | "Overlay"
        | "Left overlay";
    }
  | { font: "body" | "code" | "wordmark" };

/**
 * One token's value in DESIGN.md: the `backgroundColor` of an entry under `components`, the code
 * span of a "Shadow Vocabulary" bullet without `box-shadow: ` and any trailing `;`, or the
 * `fontFamily` of an entry under `typography`.
 */
function designValue(source: DesignSource): string {
  if ("component" in source) {
    const start = designLines.indexOf(`  ${source.component}:`);
    const line = designLines
      .slice(start + 1, start + 4)
      .find((next) => next.includes("backgroundColor"));
    return /"([^"]*)"/.exec(line ?? "")?.[1] ?? "";
  }
  if ("shadow" in source) {
    const line = designLines.find((next) => next.startsWith(`- **${source.shadow}** (`)) ?? "";
    return /`box-shadow: ([^`;]*);?`/.exec(line)?.[1] ?? "";
  }
  const start = designLines.indexOf(`  ${source.font}:`, designLines.indexOf("typography:"));
  const line = designLines.slice(start + 1).find((next) => next.includes("fontFamily"));
  return /fontFamily: "([^"]*)"/.exec(line ?? "")?.[1] ?? "";
}

const expectedProperties: [string, string][] = [
  ...designBlock("colors").map(([name, value]): [string, string] => [`--${name}`, value]),
  ...designBlock("rounded").map(([name, value]): [string, string] => [`--radius-${name}`, value]),
  ...designBlock("spacing").map(([name, value]): [string, string] => [`--space-${name}`, value]),
  ["--button-primary-hover", designValue({ component: "button-primary-hover" })],
  ["--button-secondary-hover", designValue({ component: "button-secondary-hover" })],
  ["--shadow-soft-lift", designValue({ shadow: "Soft lift" })],
  ["--shadow-button-lift", designValue({ shadow: "Button lift" })],
  ["--shadow-frost-lift", designValue({ shadow: "Frost lift" })],
  ["--shadow-composer-lift", designValue({ shadow: "Composer lift" })],
  ["--shadow-row-lift", designValue({ shadow: "Row lift" })],
  ["--shadow-overlay", designValue({ shadow: "Overlay" })],
  ["--shadow-left-overlay", designValue({ shadow: "Left overlay" })],
  ["--font-text", designValue({ font: "body" })],
  ["--font-code", designValue({ font: "code" })],
  ["--font-mark", designValue({ font: "wordmark" })],
];

/**
 * Lower-cases a value, writes its quotes as double quotes and collapses its whitespace, as the
 * formatter may rewrap, re-case and re-quote it.
 */
const normalise = (value: string) =>
  value.toLowerCase().replaceAll("'", '"').replace(/\s+/g, " ").trim();

/**
 * One custom property in the token style sheet: every declaration of it, normalised, and the
 * selectors of the rules that hold them.
 */
function tokenDeclarations(property: string) {
  const declaring = new RegExp(`(?:^|[\\s;{])${property}:\\s*([^;]+);`, "g");
  return {
    values: [...tokens.matchAll(declaring)].map((match) => normalise(match[1] ?? "")),
    selectors: rules(tokens)
      .filter((rule) => [...rule.body.matchAll(declaring)].length > 0)
      .map((rule) => rule.selector),
  };
}

/** Every `.css` file under the renderer, at any depth. */
const rendererStyleSheets = readdirSync(renderer, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".css"))
  .map((entry) => path.join(entry.parentPath, entry.name));

/** A style sheet without its comments, with every other line where it was. */
const withoutComments = (css: string) =>
  css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""));

/** The custom properties a style sheet declares, comments removed, in order. */
const customProperties = (css: string) =>
  [...withoutComments(css).matchAll(/(?:^|[\s;{])(--[\w-]+)\s*:/g)].map((match) => match[1] ?? "");

/** The 1-based line of `index` in `source`, whose own first line is `first`. */
const lineAt = (source: string, index: number, first = 1) =>
  first + source.slice(0, index).split("\n").length - 1;

type Rule = { selector: string; body: string; media: string | null; line: number };

/**
 * The style rules of a CSS file, each with the line its selector starts on and the `@media` query
 * that contains it, if any.
 */
function rules(css: string, first = 1): Rule[] {
  const source = withoutComments(css);
  const found: Rule[] = [];
  const pattern = /(@media[^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}|([^{}@]+)\{([^{}]*)\}/g;
  for (const match of source.matchAll(pattern)) {
    if (match[1] !== undefined) {
      const line = lineAt(source, match.index + match[1].length + 1, first);
      for (const inner of rules(match[2] ?? "", line))
        found.push({ ...inner, media: match[1].trim() });
    } else {
      const selector = match[3] ?? "";
      const start = match.index + selector.length - selector.trimStart().length;
      const line = lineAt(source, start, first);
      found.push({ selector: selector.trim(), body: match[4] ?? "", media: null, line });
    }
  }
  return found;
}

/** Splits a selector list on the commas that are not inside parentheses. */
function selectorList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const character of selector) {
    depth += character === "(" ? 1 : character === ")" ? -1 : 0;
    if (character === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }
  return [...parts, current.trim()];
}

const conversation = path.join(renderer, "conversation");
const regionModules = [
  path.join(renderer, "theme/seixo.module.css"),
  ...(existsSync(conversation) ? readdirSync(conversation, { withFileTypes: true }) : [])
    .filter((entry) => entry.isFile() && entry.name.endsWith(".module.css"))
    .map((entry) => path.join(conversation, entry.name)),
];
const colourLiteral =
  /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
/** The 148 CSS named colours (CSS Color 4). */
const namedColours = new Set(
  `
  aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet
  brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan
  darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta
  darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue
  darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey
  dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray
  green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush
  lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray
  lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
  lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine
  mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen
  mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy
  oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise
  palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red
  rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue
  slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise
  violet wheat white whitesmoke yellow yellowgreen
`
    .trim()
    .split(/\s+/),
);

/**
 * Whether a declaration's value holds a colour literal: a hex, a colour function or a named
 * colour. Quoted strings (font names such as "Red Hat Text") are ignored.
 */
function holdsColour(declaration: string): boolean {
  const value = declaration.slice(declaration.indexOf(":") + 1).replace(/"[^"]*"|'[^']*'/g, "");
  const words = value.toLowerCase().match(/[a-z-]+/g) ?? [];
  return colourLiteral.test(value) || words.some((word) => namedColours.has(word));
}

/** Every declaration of a style sheet, in order, as "property: value". */
const declarationsOf = (css: string) =>
  rules(css)
    .flatMap((rule) => rule.body.split(";"))
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration.includes(":"));
const systemColour =
  /\b(?:currentColor|Canvas|CanvasText|ButtonText|ButtonFace|ButtonBorder|Highlight|HighlightText|LinkText|GrayText|Field|FieldText|Mark|MarkText|AccentColor|AccentColorText)\b/;
const forcedColours = "@media (forced-colors: active)";

/** sRGB relative luminance of a `#RRGGBB` colour (WCAG 2.1). */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255);
  const [red, green, blue] = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
}

type ToneName =
  | "frost"
  | "blood"
  | "ink"
  | "ink-muted"
  | "ink-dim"
  | "canvas"
  | "plate"
  | "frost-tint"
  | "ember-tint"
  | "moss-tint"
  | "blood-tint";

function contrast(pair: { foreground: ToneName; background: ToneName }): number {
  const [light, dark] = [luminance(token(pair.foreground)), luminance(token(pair.background))].sort(
    (first, second) => second - first,
  );
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

const token = (name: ToneName) => tokenDeclarations(`--${name}`).values[0] ?? "";

/** A renderer file's path as the LO-B3 rows name it. */
const nameOf = (file: string) => path.relative(renderer, file).replaceAll("\\", "/");

/** Every match of `pattern` in a file's source, as "file:line: match". */
const matchesIn = (file: string, pattern: RegExp, source = withoutComments(read(file))) =>
  [...source.matchAll(pattern)].map(
    (match) => `${nameOf(file)}:${lineAt(source, match.index)}: ${match[0]}`,
  );

/** Every fault `faultsOf` finds in a sheet's rules, as "file:line: selector: fault". */
const ruleFaults = (file: string, faultsOf: (rule: Rule) => string[]) =>
  rules(read(file)).flatMap((rule) =>
    faultsOf(rule).map((fault) => `${nameOf(file)}:${rule.line}: ${rule.selector}: ${fault}`),
  );

const declarationsIn = (rule: Rule) =>
  rule.body
    .split(";")
    .map(normalise)
    .filter((declaration) => declaration !== "");

/** The declarations of a rule that hold a colour literal not derived from a token. */
const ownColours = (rule: Rule) =>
  declarationsIn(rule).filter((declaration) =>
    holdsColour(declaration.replace(/\brgb\(from var\(--[\w-]+\) r g b \/ [\d.]+%?\)/g, "")),
  );

/** What the window-wide sheet may name: the page itself, never an element of a screen. */
const windowWide =
  /^(?::root|html|body|#root|\*|:where\(:focus-visible\)|::selection|::-webkit-scrollbar(?:-[a-z]+)?)$/;

/** All that two window-wide rules may declare, in alphabetical order. */
const windowWideValues: Readonly<Record<string, string[]>> = {
  "*": ["box-sizing: border-box"],
  "::selection": ["background: rgb(from var(--frost) r g b / 0.28)", "color: var(--ink)"],
};
const scrollbarThumb = "::-webkit-scrollbar-thumb";

/** What is wrong with one rule of the window-wide sheet. */
function windowWideFaults(rule: Rule): string[] {
  const declarations = declarationsIn(rule).sort();
  const background = declarations.find((declaration) =>
    /^background(?:-color)?:/.test(declaration),
  );
  return selectorList(rule.selector).flatMap((selector) => {
    const faults = windowWide.test(selector) ? ownColours(rule) : ["names more than the page"];
    const expected = windowWideValues[selector];
    if (expected !== undefined && declarations.join() !== expected.join())
      faults.push(`is not "${expected.join("; ")}"`);
    if (selector === scrollbarThumb && !background?.endsWith(": var(--line-strong)"))
      faults.push("is not the strong line's token");
    return faults;
  });
}

/** One compound of classes, pseudo-classes allowed: nothing wider than a screen's own classes. */
const oneCompound = /^(?:\.[a-zA-Z][\w-]*)+(?::[\w-]+(?:\([^\s>+~]*\))?)*$/;

describe("a renderer without the old layer", () => {
  it("LO-B3: uses only custom properties that tokens.css declares", () => {
    const declared = new Set(customProperties(tokens));
    const undeclared = rendererStyleSheets
      .flatMap((file) => matchesIn(file, /(?<=var\(\s*)--[\w-]+/g))
      .filter((use) => !declared.has(use.slice(use.lastIndexOf(" ") + 1)));
    expect(undeclared).toEqual([]);
  });

  it("LO-B3: has no layer in any style sheet", () => {
    expect(rendererStyleSheets.flatMap((file) => matchesIn(file, /@layer[^{;]*/g))).toEqual([]);
  });

  it("LO-B3: keeps the window-wide sheet to the page and to the tokens", () => {
    const base = path.join(renderer, "theme/base.css");
    const faults = existsSync(base)
      ? ruleFaults(base, windowWideFaults)
      : [`${nameOf(base)}: missing`];
    expect(faults).toEqual([]);
    const selectors = rules(read(base)).flatMap((rule) => selectorList(rule.selector));
    expect(selectors).toEqual(
      expect.arrayContaining([...Object.keys(windowWideValues), scrollbarThumb]),
    );
  });

  it("LO-B3: keeps the workspace's sheet to one compound of classes and to the tokens", () => {
    const faults = ruleFaults(path.join(renderer, "projects-workspace.module.css"), (rule) => [
      ...selectorList(rule.selector)
        .filter((selector) => !oneCompound.test(selector))
        .map((selector) => `"${selector}" is not one compound of classes`),
      ...ownColours(rule),
    ]);
    expect(faults).toEqual([]);
  });

  it("LO-B3: imports no Phosphor icon", () => {
    const imports = readdirSync(renderer, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
      .map((entry) => path.join(entry.parentPath, entry.name))
      .flatMap((file) =>
        matchesIn(file, /(?:from|import)\s*\(?\s*["']@phosphor-icons[^"']*/g, read(file)),
      );
    expect(imports).toEqual([]);
  });
});

describe("the Seixo theme module", () => {
  it.each([
    ["colors", 18],
    ["rounded", 4],
    ["spacing", 9],
  ] as const)("reads the whole DESIGN.md %s block (%i tokens)", (block, size) => {
    expect(designBlock(block)).toHaveLength(size);
  });

  it.each(expectedProperties)("declares %s exactly once, equal to DESIGN.md", (property, value) => {
    expect(value).not.toBe("");
    expect(tokenDeclarations(property)).toEqual({
      values: [normalise(value)],
      selectors: [":root"],
    });
  });

  it("declares the theme tokens in tokens.css only", () => {
    const owned = new Set(customProperties(tokens));
    const elsewhere = rendererStyleSheets
      .filter((file) => file !== tokensFile)
      .flatMap((file) =>
        customProperties(read(file))
          .filter((property) => owned.has(property))
          .map((property) => `${path.relative(renderer, file)}: ${property}`),
      );
    expect(elsewhere).toEqual([]);
  });

  it("LO-B3: declares every custom property in the one root rule of tokens.css", () => {
    const owned = new Set(customProperties(tokens));
    const outside = rendererStyleSheets
      .filter((file) => file !== tokensFile)
      .flatMap((file) => matchesIn(file, /(?<=^|[\s;{])--[\w-]+(?=\s*:)/g));
    expect(outside).toEqual([]);
    expect(rules(tokens).map((rule) => rule.selector)).toEqual([":root"]);
    expect(customProperties(tokens)).toEqual([...owned]);
    expect(tokens.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/@(?:layer|supports|media)\b/);
  });

  it("writes the focus halo from --frost and keeps colour literals in the token declarations", () => {
    // Derived tones are written from their token, never as a new literal (decisions log §54).
    const derived = {
      "--focus-halo": "rgb(from var(--frost) r g b / 0.22)",
      "--fault-edge": "rgb(from var(--blood) r g b / 0.35)",
      "--fault-halo": "rgb(from var(--blood) r g b / 0.14)",
    } as const;
    for (const [property, value] of Object.entries(derived))
      expect(tokenDeclarations(property).values).toEqual([value]);
    const allowed = new Set([
      ...expectedProperties.map(([property]) => property),
      ...Object.keys(derived),
    ]);
    const strays = [...rules(tokens), ...rules(theme)]
      .flatMap((rule) => rule.body.split(";"))
      .map((declaration) => declaration.trim())
      .filter((declaration) => holdsColour(declaration))
      .filter((declaration) => !allowed.has(declaration.split(":")[0]?.trim() ?? ""));
    expect(strays).toEqual([]);
  });

  it("uses transparent and system colours only where the forced-colours and focus rules allow", () => {
    for (const rule of [...rules(tokens), ...rules(theme)]) {
      if (rule.media === forcedColours) continue;
      expect(rule.body).not.toMatch(systemColour);
      const transparent = rule.body
        .split(";")
        .filter((declaration) => declaration.includes("transparent"));
      expect(transparent.map((declaration) => declaration.trim())).toEqual(
        transparent.length === 0 ? [] : ["outline: 2px solid transparent"],
      );
    }
  });

  it("keeps every other region module free of colour literals", () => {
    for (const file of regionModules.slice(1)) {
      const css = read(file);
      expect(declarationsOf(css).filter(holdsColour)).toEqual([]);
      expect(css).not.toMatch(systemColour);
      expect(css).not.toContain("transparent");
    }
  });

  it("keeps the title bar module free of colour literals", () => {
    const css = read(path.join(renderer, "shell/title-bar.module.css"));
    expect(customProperties(css)).toEqual([]);
    const unforced = rules(css).filter((rule) => rule.media !== forcedColours);
    const declarations = unforced
      .flatMap((rule) => rule.body.split(";"))
      .map((declaration) => declaration.trim())
      .filter((declaration) => declaration.includes(":"));
    expect(declarations.filter(holdsColour)).toEqual([]);
    for (const rule of unforced) {
      expect(rule.body).not.toMatch(systemColour);
      expect(rule.body).not.toContain("transparent");
    }
  });

  it("scopes every region selector to a module-local class", () => {
    for (const file of regionModules) {
      for (const rule of rules(read(file))) {
        for (const selector of selectorList(rule.selector)) {
          expect(selector).toMatch(/\.[a-zA-Z][\w-]*/);
          expect(selector).not.toMatch(/:root|:global\(|(^|[\s>+~(])(html|body)\b/);
        }
      }
    }
  });

  it("ports the forced-colours rules of the decided accessibility board", () => {
    const forced = rules(theme).filter((rule) => rule.media === forcedColours);
    const declared = (selector: string) =>
      forced
        .filter((rule) => selectorList(rule.selector).includes(selector))
        .map((rule) => normalise(rule.body));
    expect(declared(".seixo :focus-visible:not(textarea)").join(" ")).toContain(
      "outline: 2px solid transparent; outline-offset: 2px;",
    );
    expect(declared(".seixo .button")).toEqual(["border: 1px solid buttontext;"]);
    const toneEdge = '.seixo .toneEdge:is([data-tone="unknown"], [data-tone="failure"])';
    for (const selector of [toneEdge, ".seixo .notice", ".seixo .failure"]) {
      expect(declared(selector)).toEqual(["border: 1px solid canvastext;"]);
    }
  });

  it("nests the forced-colours block under the region root", () => {
    const forced = rules(theme).filter((rule) => rule.media === forcedColours);
    expect(forced.length).toBeGreaterThan(0);
    const root = /^\.([a-zA-Z][\w-]*)/.exec(
      rules(theme)[0]?.selector.replace(/^:where\(/, "") ?? "",
    )?.[1];
    for (const rule of forced) {
      for (const selector of selectorList(rule.selector))
        expect(selector.startsWith(`.${root}`)).toBe(true);
    }
  });

  it.each([
    ["frost", "canvas", 3],
    ["frost", "plate", 3],
    ["blood", "canvas", 3],
    ["ink-muted", "frost-tint", 4.5],
    ["ink-muted", "ember-tint", 4.5],
    ["ink-muted", "moss-tint", 4.5],
    ["ink-muted", "blood-tint", 4.5],
    ["ink", "canvas", 4.5],
    ["ink", "plate", 4.5],
    ["ink-dim", "canvas", 4.5],
    ["ink-dim", "plate", 4.5],
  ] satisfies [ToneName, ToneName, number][])(
    "gives %s on %s at least %s:1 contrast",
    (foreground, background, minimum) => {
      expect(contrast({ foreground, background })).toBeGreaterThanOrEqual(minimum);
    },
  );
});
