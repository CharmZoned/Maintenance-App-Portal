import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every screen uses the one type scale in src/client/styles.css (lg-title,
 * lg-section, lg-subsection, lg-body, lg-body-medium, lg-label, lg-caption,
 * lg-stat, lg-micro, plus
 * Tailwind's text-sm / text-xs, which match lg-body / lg-caption). A one-off
 * size, or a raw Tailwind size outside the scale, fails here.
 */
const ROOT = path.resolve(__dirname, "../../src/client");
/** Form controls keep their own sizes (they are controls, not text levels). */
const CONTROLS = new Set([
  "components/ui/button.tsx",
  "components/ui/input.tsx",
  "components/ui/select.tsx",
  "components/ui/textarea.tsx",
]);
const OFF_SCALE =
  /(?<![\w-])(?:[a-z0-9@[\]-]+:)*(text-\[[0-9.]+(?:px|rem|em)\]|text-(?:base|lg|xl|[2-9]xl)|lg-heading|lg-display)(?![\w\]-])/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(tsx|ts)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("type scale", () => {
  it("components use the scale's levels, not one-off font sizes", () => {
    const offenders: string[] = [];
    for (const file of sources(ROOT)) {
      const rel = path.relative(ROOT, file).split(path.sep).join("/");
      if (CONTROLS.has(rel)) continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          for (const match of line.matchAll(OFF_SCALE)) offenders.push(`${rel}:${i + 1} ${match[1]}`);
        });
    }
    expect(
      offenders,
      "use a scale level: lg-title, lg-section, lg-subsection, lg-body (text-sm), lg-body-medium, lg-label, lg-caption (text-xs), lg-stat, lg-micro",
    ).toEqual([]);
  });

  it("defines each level once in styles.css", () => {
    const css = readFileSync(path.join(ROOT, "styles.css"), "utf8");
    for (const level of ["lg-title", "lg-section", "lg-subsection", "lg-body", "lg-body-medium", "lg-label", "lg-caption", "lg-stat", "lg-micro"]) {
      expect(css.match(new RegExp(`@utility ${level} \\{`, "g")), level).toHaveLength(1);
    }
  });
});
