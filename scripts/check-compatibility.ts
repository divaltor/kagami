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
const ast = parse(code, { ecmaVersion: 2022, sourceType: "script" });

function isNode(value: unknown): value is AnyNode {
  return typeof value === "object" && value !== null && "type" in value;
}

function isUnicodeSetsFlag(value: unknown): value is string {
  return typeof value === "string" && value.includes("v");
}

function assertCompatibleRegExpCall(node: AnyNode): void {
  if (node.type !== "CallExpression" && node.type !== "NewExpression") return;
  if (node.callee.type !== "Identifier" || node.callee.name !== "RegExp") return;
  const [, flags] = node.arguments;
  if (flags?.type === "Literal" && isUnicodeSetsFlag(flags.value)) {
    throw new Error("RegExp Unicode sets require iOS 17");
  }
}

function checkNode(root: AnyNode): void {
  const queue: AnyNode[] = [root];
  while (queue.length > 0) {
    const node = queue.pop();
    if (node === undefined) continue;
    assertCompatibleRegExpCall(node);
    for (const child of Object.values(node).flat()) {
      if (isNode(child)) queue.push(child);
    }
  }
}

checkNode(ast);

console.log(`${values.file}: ES2022 syntax and iOS 16.4 RegExp checks passed`);
