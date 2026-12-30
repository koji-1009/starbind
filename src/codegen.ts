// Bindings → the `starbind:*` module (JavaScript) and its declaration (TypeScript).

import type { ElementBinding } from "./parser.ts";

/** Each reason an element is nullable, as its doc comment says it. */
const REASONS: Record<ElementBinding["reasons"][number], string> = {
	expression: "in a `{…}` that may not render it",
	return: "the frontmatter may return",
	component: "passed to a component that may not render it",
	fallback: "in the fallback of a `<slot>`",
	spread: "a spread may set another `id`",
	unknown: "after unknown HTML",
	unfinished: "after HTML that may leave markup unfinished",
	around: "where a component's HTML may keep it out of the document",
};

/** Text for a doc comment, which `*\/` would end. */
function commentText(text: string): string {
	return text.replaceAll("*/", "*\\/");
}

/** JavaScript for a binding's id: its text, and `String(p0)`… for the values its function is passed. */
function idExpression(parts: string[]): string {
	return parts
		.flatMap((part, i) => [
			...(i > 0 ? [`String(p${i - 1})`] : []),
			...(part === "" ? [] : [JSON.stringify(part)]),
		])
		.join(" + ");
}

/** A binding's id as a doc comment shows it: `row-${itemId}`. */
function idText(b: ElementBinding): string {
	return b.parts
		.map((part, i) => (i === 0 ? part : `\${${b.params[i - 1]}}${part}`))
		.join("");
}

/** The element with the id: root itself, or in root. The browser escapes the id for the selector. */
const FIND = [
	`function find(root, id) {`,
	// No element has an empty id, for which "#" is no selector.
	`\tif (id === "") return null;`,
	`\tconst selector = "#" + CSS.escape(id);`,
	`\treturn root.matches?.(selector) ? root : root.querySelector(selector);`,
	`}`,
	``,
];

/**
 * The module `starbind:<moduleKey>` resolves to; it imports nothing. Required elements are
 * found when `bind(root)` runs, and a missing one throws; conditional elements are getters,
 * found on each access; an id set at run time is a function, found on each call.
 */
export function generateRuntimeModule(
	moduleKey: string,
	bindings: ElementBinding[],
): string {
	const eagerLines: string[] = [];
	const propLines: string[] = [];

	for (const b of bindings) {
		const id = idExpression(b.parts);
		const key = JSON.stringify(b.propName);
		if (b.params.length > 0) {
			const args = b.params.map((_, i) => `p${i}`).join(", ");
			propLines.push(`\t\t${key}: (${args}) => find(root, ${id}),`);
		} else if (b.isNullable) {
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

/** The `declare module "starbind:<moduleKey>"` block of `bindings.d.ts`. */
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
		const params = b.params.map((p) => `${p}: string | number`).join(", ");
		const [type, mode] =
			b.params.length > 0
				? [
						`(${params}) => ${union} | null`,
						"found on each call; null where no element has the id",
					]
				: b.isNullable
					? [
							`${union} | null`,
							`nullable: ${b.reasons.map((r) => REASONS[r]).join("; ")}`,
						]
					: [union, "eager required"];
		const tags = b.tagNames.map((t) => `<${t}>`).join(" | ");
		lines.push(
			`\t\t/** ${commentText(`Bound to ${tags} \`id="${idText(b)}"\` (${mode}) in \`${relativeAstroPath}\``)} */`,
			`\t\treadonly ${JSON.stringify(b.propName)}: ${type};`,
		);
	}

	lines.push(`\t}`, ``, `\texport function bind(root: ParentNode): Refs;`, `}`);
	return lines.join("\n");
}
