import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (file: string) => readFileSync(file, "utf8");
const tokenBlock = (file: string) =>
  read(file).match(/:root \{[\s\S]*?\n\}/)?.[0] ?? read(file).match(/@theme \{[\s\S]*?\n\}/)?.[0] ?? "";
const variables = (file: string) =>
  Object.fromEntries([...tokenBlock(file).matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value]));

it("serves SwiftPost tokens and keeps the theme and desktop components aligned", () => {
  const source = variables("design/variables.css");
  expect(read("web/variables.css")).toBe(read("design/variables.css"));
  expect(read("web/index.html")).toMatch(/href="\/variables.css"[\s\S]+href="\/styles.css"/);
  expect(read("web/index.html")).toContain('id="palette"');
  expect(read("web/index.html")).toContain('id="review"');
  expect(source).toMatchObject(variables("design/theme.css"));

  const tokens = JSON.parse(read("design/tokens.json"));
  for (const group of ["color", "surface", "spacing", "radius"]) {
    for (const key of Object.keys(tokens[group])) {
      expect(source[group + "-" + key]).toBe(tokens[group][key].$value);
    }
  }
  for (const [role, key] of Object.entries({ caption: "sm", body: "base", heading: "2xl" })) {
    const reference = tokens.typography[key].$value;
    expect(source["text-" + role]).toBe(reference.fontSize);
    expect(Number(source["leading-" + role])).toBe(reference.lineHeight);
  }
  expect(source["font-ui"]).toContain(tokens.typography.base.$value.fontFamily);
  expect(source["font-display"]).toContain(tokens.typography["2xl"].$value.fontFamily);
  const css = read("web/styles.css");
  expect(css).not.toMatch(/box-shadow:|gradient\(|#[\da-f]{3,8}\b|rgba?\(|hsla?\(/i);
  for (const [, name] of css.matchAll(/var\(--([\w-]+)\)/g)) {
    expect(name! in source || css.includes("--" + name + ":") || read("design/variables.css").includes("--" + name + ":")).toBe(true);
  }
  expect(read("web/app.js")).not.toContain("/mark.svg");
  expect(read("design/DESIGN.md")).toContain("graphite ink on warm paper");
  expect(read("design/tokens.json")).toContain("sidebar-mist");
});
