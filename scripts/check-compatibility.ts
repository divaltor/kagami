import { parse } from "acorn";
import type { AnyNode } from "acorn";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { file: { type: "string", default: "main.js" }, ios: { type: "string", default: "16.4" } },
  strict: true,
});

if (values.ios !== "16.4") throw new Error("Only the supported iOS 16.4 baseline is checked");

const code = await Bun.file(values.file).text();

// ES2022 also rejects newer syntax such as RegExp /v, import attributes, and `using`.
const ast = parse(code, { ecmaVersion: 2022, sourceType: "script" });

function isNode(value: unknown): value is AnyNode {
  return typeof value === "object" && value !== null && "type" in value;
}

function checkNode(node: AnyNode): void {
  if (
    (node.type === "CallExpression" || node.type === "NewExpression") &&
    node.callee.type === "Identifier" &&
    node.callee.name === "RegExp"
  ) {
    const [, flags] = node.arguments;

    if (flags?.type === "Literal" && typeof flags.value === "string" && flags.value.includes("v")) {
      throw new Error("RegExp Unicode sets require iOS 17");
    }
  }

  const properties: readonly unknown[] = Object.values(node);

  for (const value of properties) {
    if (Array.isArray(value)) {
      const children: readonly unknown[] = value;

      for (const child of children) {
        if (isNode(child)) checkNode(child);
      }
    } else if (isNode(value)) checkNode(value);
  }
}

checkNode(ast);

console.log(`${values.file}: ES2022 syntax and iOS 16.4 RegExp checks passed`);
