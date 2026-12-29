import { Visitor, type Plugin } from "vite-plus";

/**
 * Completes the build's `charset: "ascii"`, which leaves tagged templates as written because a tag
 * can read their raw text. Translated messages are tagged templates, and one "…" in them is
 * enough for V8 to store the whole chunk as UTF-16. `String.raw` keeps its text.
 */
export function asciiTaggedTemplatesPlugin(): Plugin {
  return {
    name: "t3code:ascii-tagged-templates",
    apply: "build",
    enforce: "post",
    transform: {
      filter: { moduleType: ["js", "jsx", "ts", "tsx"], code: /`[^`]*[^\0-\xff]/ },
      handler(code, _id, meta) {
        if (!meta?.ast || !meta.magicString) return;
        const { ast, magicString } = meta;
        new Visitor({
          TaggedTemplateExpression({ tag, quasi }) {
            if (tag.type === "MemberExpression") return;
            for (const { start, end } of quasi.quasis) {
              // An escaped character stays: a backslash before `\u2026` would undo the escape.
              for (const { 0: text, index } of code
                .slice(start, end)
                .matchAll(/\\.|[^\0-\xff]+/gsu)) {
                if (text.startsWith("\\")) continue;
                magicString.update(
                  start + index,
                  start + index + text.length,
                  text.replace(
                    /[^]/g,
                    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
                  ),
                );
              }
            }
          },
        }).visit(ast);
        if (!magicString.hasChanged()) return;
        return { code: magicString.toString(), map: magicString.generateMap({ hires: true }) };
      },
    },
  };
}
