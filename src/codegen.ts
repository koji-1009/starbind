// Bindings → the `starbind:*` module (JavaScript) and its declaration (TypeScript).

import type { Copies, ElementBinding } from "./parser.ts";

/** Text for a doc comment, which `*\/` would end. */
function commentText(text: string): string {
	return text.replaceAll("*/", "*\\/");
}

/** JavaScript for an id: its parts, around the expressions of its values. */
function idExpression(parts: string[], values: string[]): string {
	return parts
		.flatMap((part, i) => [
			...(i > 0 ? [values[i - 1] as string] : []),
			...(part === "" ? [] : [JSON.stringify(part)]),
		])
		.join(" + ");
}

/** JavaScript for an array of strings or numbers: `["p", "span"]`. */
function arrayOf(items: (string | number)[]): string {
	return `[${items.map((item) => JSON.stringify(item)).join(", ")}]`;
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

/** Whether root has an element with the id, root included, of one of the tags. */
const HAS = [
	`function has(root, id, tags) {`,
	`\treturn tags.includes(find(root, id)?.localName);`,
	`}`,
	``,
];

/** Root, if it has an id, and the elements in it with one, in the order of the document. */
const WITH_IDS = [
	`function withIds(root) {`,
	`\tconst elements = [...root.querySelectorAll("[id]")];`,
	`\treturn root.matches?.("[id]") ? [root, ...elements] : elements;`,
	`}`,
	``,
];

/**
 * Each way an id is its parts with values between them, earlier values shortest first, the
 * values of one slot the same: the values, by their slots.
 */
const SPLIT = [
	`function split(id, parts, slots) {`,
	`\tconst ways = [];`,
	`\tconst from = (at, i, values) => {`,
	`\t\tif (!id.startsWith(parts[i], at)) return;`,
	`\t\tconst end = at + parts[i].length;`,
	`\t\tif (i === slots.length) {`,
	`\t\t\tif (end === id.length) ways.push(values);`,
	`\t\t\treturn;`,
	`\t\t}`,
	`\t\tconst known = values[slots[i]];`,
	`\t\tif (known !== undefined) {`,
	`\t\t\tif (id.startsWith(known, end)) from(end + known.length, i + 1, values);`,
	`\t\t\treturn;`,
	`\t\t}`,
	`\t\tfor (let to = end; to <= id.length; to++) {`,
	`\t\t\tconst next = [...values];`,
	`\t\t\tnext[slots[i]] = id.slice(end, to);`,
	`\t\t\tfrom(to, i + 1, next);`,
	`\t\t}`,
	`\t};`,
	`\tfrom(0, 0, []);`,
	`\treturn ways;`,
	`}`,
	``,
];

/**
 * The properties of the object of a binding's references: required elements found when it is
 * made, by `eager` (an expression for each id); conditional ones on each access; an id with
 * values not given, a function of them, found on each call. `given` is the expression of each
 * value of a copy, by the numbers in a binding's `copy`; without it, `bind`'s, none is given.
 */
function properties(
	bindings: ElementBinding[],
	indent: string,
	eager: (id: string) => string,
	given?: string[],
): string[] {
	return bindings.map((b) => {
		const key = JSON.stringify(b.propName);
		const fromCopy = b.params.map((_, i) =>
			given === undefined ? null : (b.copy.values[i] as number | null),
		);
		let passed = 0;
		const values = fromCopy.map((n) =>
			n === null ? `String(p${passed++})` : ((given as string[])[n] as string),
		);
		const id = idExpression(b.parts, values);
		const isNullable = given === undefined ? b.isNullable : b.copy.isNullable;
		if (passed > 0) {
			const args = Array.from({ length: passed }, (_, i) => `p${i}`).join(", ");
			return `${indent}${key}: (${args}) => find(root, ${id}),`;
		}
		return isNullable
			? `${indent}get ${key}() { return find(root, ${id}); },`
			: `${indent}${key}: ${eager(id)},`;
	});
}

/**
 * `bindAll`: each copy in root, found by each element with a tag of the anchor and an id its
 * parts and values may make, the first way of them with which every check is there; with no
 * anchor, one copy if every check is there; with neither, none.
 */
function bindAll(bindings: ElementBinding[], copies: Copies): string[] {
	const { anchor, checks } = copies;
	if (anchor === null && checks.length === 0)
		return [`export function bindAll(root) {`, `\treturn [];`, `}`];
	const width = Math.max(-1, ...(anchor?.values ?? [])) + 1;
	const given = Array.from({ length: width }, (_, i) => `v[${i}]`);
	const has = (indent: string, otherwise: string) =>
		checks.map(
			(c) =>
				`${indent}if (!has(root, ${idExpression(
					c.parts,
					c.values.map((n) => given[n] as string),
				)}, ${arrayOf(c.tagNames)})) ${otherwise};`,
		);
	const required = (id: string) => `required(root, ${id})`;
	if (anchor === null)
		return [
			`export function bindAll(root) {`,
			...has("\t", "return []"),
			`\treturn [{`,
			...properties(bindings, "\t\t", required, given),
			`\t}];`,
			`}`,
		];
	return [
		`export function bindAll(root) {`,
		`\tconst copies = [];`,
		`\tfor (const element of withIds(root)) {`,
		`\t\tif (!${arrayOf(anchor.tagNames)}.includes(element.localName)) continue;`,
		`\t\tfor (const v of split(element.id, ${arrayOf(anchor.parts)}, ${arrayOf(anchor.values)})) {`,
		...has("\t\t\t", "continue"),
		`\t\t\tcopies.push({`,
		...properties(bindings, "\t\t\t\t", required, given),
		`\t\t\t});`,
		`\t\t\tbreak;`,
		`\t\t}`,
		`\t}`,
		`\treturn copies;`,
		`}`,
	];
}

/**
 * The module `starbind:<moduleKey>` resolves to; it imports nothing. `bind`'s required elements
 * are found when it runs, and a missing one throws; conditional elements are getters, found on
 * each access; an id set at run time is a function, found on each call. `bindAll` binds each
 * copy it finds in the same way, the copy's values given.
 */
export function generateRuntimeModule(
	moduleKey: string,
	bindings: ElementBinding[],
	copies: Copies,
): string {
	const eagerLines: string[] = [];
	const bindProperties = properties(bindings, "\t\t", (id) => {
		const varName = `_e${eagerLines.length}`;
		eagerLines.push(`\tconst ${varName} = required(root, ${id});`);
		return varName;
	});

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
		// A copy has every required element `bind` has, and those made of its values.
		...(bindings.some((b) => !b.copy.isNullable) ? required : []),
		...(copies.checks.length > 0 ? HAS : []),
		...(copies.anchor !== null ? [...WITH_IDS, ...SPLIT] : []),
		`export function bind(root) {`,
		...eagerLines,
		`\treturn {`,
		...bindProperties,
		`\t};`,
		`}`,
		``,
		...bindAll(bindings, copies),
	].join("\n")}\n`;
}

/** The interface of a binding's references: `copy`, those of a copy `bindAll` finds. */
function refsInterface(
	name: string,
	relativeAstroPath: string,
	bindings: ElementBinding[],
	copy: boolean,
): string[] {
	const lines = [`\texport interface ${name} {`];
	for (const b of bindings) {
		const union = b.domTypes.join(" | ");
		const passed = b.params.filter(
			(_, i) => !copy || b.copy.values[i] === null,
		);
		const isNullable = copy ? b.copy.isNullable : b.isNullable;
		const params = passed.map((p) => `${p}: string | number`).join(", ");
		const [type, mode] =
			passed.length > 0
				? [`(${params}) => ${union} | null`, "found on each call"]
				: isNullable
					? [`${union} | null`, "live conditional/nullable getter"]
					: [union, "eager required"];
		const tags = b.tagNames.map((t) => `<${t}>`).join(" | ");
		lines.push(
			`\t\t/** ${commentText(`Bound to ${tags} \`id="${idText(b)}"\` (${mode}) in \`${relativeAstroPath}\``)} */`,
			`\t\treadonly ${JSON.stringify(b.propName)}: ${type};`,
		);
	}
	lines.push(`\t}`);
	return lines;
}

/** The `declare module "starbind:<moduleKey>"` block of `bindings.d.ts`. */
export function generateTypeDeclarationBlock(
	moduleKey: string,
	relativeAstroPath: string,
	bindings: ElementBinding[],
	copies: Copies,
): string {
	// With nothing to find a copy by, bindAll finds none.
	const found =
		copies.anchor === null && copies.checks.length === 0 ? "[]" : "CopyRefs[]";
	return [
		`declare module ${JSON.stringify(`starbind:${moduleKey}`)} {`,
		...refsInterface("Refs", relativeAstroPath, bindings, false),
		``,
		...refsInterface("CopyRefs", relativeAstroPath, bindings, true),
		``,
		`\texport function bind(root: ParentNode): Refs;`,
		`\texport function bindAll(root: ParentNode): ${found};`,
		`}`,
	].join("\n");
}
