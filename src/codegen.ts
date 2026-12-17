// Bindings → the `starbind:*` module (JavaScript) and its declaration (TypeScript).

import type { ElementBinding } from "./parser.ts";

/** Text for a doc comment, which `*\/` would end. */
function commentText(text: string): string {
	return text.replaceAll("*/", "*\\/");
}

/** The element with the id: root itself, or in root. The browser escapes the id for the selector. */
const FIND = [
	`function find(root, id) {`,
	`\tconst selector = "#" + CSS.escape(id);`,
	`\treturn root.matches?.(selector) ? root : root.querySelector(selector);`,
	`}`,
	``,
];

/**
 * The module `starbind:<moduleKey>` resolves to; it imports nothing. Required elements are
 * found when `bind(root)` runs, and a missing one throws; conditional elements are getters,
 * found on each access.
 */
export function generateRuntimeModule(
	moduleKey: string,
	bindings: ElementBinding[],
): string {
	const eagerLines: string[] = [];
	const propLines: string[] = [];

	for (const b of bindings) {
		const id = JSON.stringify(b.id);
		const key = JSON.stringify(b.propName);
		if (b.isNullable) {
			propLines.push(`\t\tget ${key}() { return find(root, ${id}); },`);
		} else {
			const varName = `_e${eagerLines.length}`;
			eagerLines.push(`\tconst ${varName} = required(root, ${id});`);
			propLines.push(`\t\t${key}: ${varName},`);
		}
	}

	const required = [
		`function required(root, id) {`,
		`\tconst element = find(root, id);`,
		`\tif (element === null)`,
		`\t\tthrow new Error("[starbind] Missing required bound element with id " + JSON.stringify(id) + ${JSON.stringify(` in component "${moduleKey}".`)});`,
		`\treturn element;`,
		`}`,
		``,
	];

	return `${[
		...(bindings.length > 0 ? FIND : []),
		...(eagerLines.length > 0 ? required : []),
		`export function bind(root) {`,
		...eagerLines,
		`\treturn {`,
		...propLines,
		`\t};`,
		`}`,
	].join("\n")}\n`;
}

/** The `declare module "starbind:<moduleKey>"` block of the injected `types.d.ts`. */
export function generateTypeDeclarationBlock(
	moduleKey: string,
	relativeAstroPath: string,
	bindings: ElementBinding[],
): string {
	const lines = [
		`declare module ${JSON.stringify(`starbind:${moduleKey}`)} {`,
		`\texport interface Refs {`,
	];

	for (const b of bindings) {
		const union = b.domTypes.join(" | ");
		const type = b.isNullable ? `${union} | null` : union;
		const tags = b.tagNames.map((t) => `<${t}>`).join(" | ");
		const mode = b.isNullable
			? "live conditional/nullable getter"
			: "eager required";
		lines.push(
			`\t\t/** ${commentText(`Bound to ${tags} \`id="${b.id}"\` (${mode}) in \`${relativeAstroPath}\``)} */`,
			`\t\treadonly ${JSON.stringify(b.propName)}: ${type};`,
		);
	}

	lines.push(`\t}`, ``, `\texport function bind(root: ParentNode): Refs;`, `}`);
	return lines.join("\n");
}
