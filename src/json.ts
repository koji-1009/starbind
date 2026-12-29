// `JSON.stringify(…)` and the `.replace`s after it, as the source writes them → whether its text
// may end the `<script>` it is written in (docs/specification.md, "Unknown HTML").

import { type Node, strip } from "./realm.ts";

/**
 * Whether JSON may end the `<script>` it is written in: "safe", no value leaves a `<` in it;
 * "unsafe", some value does end it; "unknown", neither is certain.
 */
export type Json = "safe" | "unsafe" | "unknown";

/** JSON as the source writes it. */
export interface JsonExpression {
	json: Json;
	/** The call of `JSON.stringify`. */
	call: Node;
}

/**
 * What the browser reads in the text of a `<script>`: the start of a comment, whose `--` may be
 * its end's too (`<!-->`), its end, and the tags of a script.
 */
const MARKS = /<!(?=--)|-->|<\/?script(?=[\t\n\f\r />])/gi;

/**
 * Whether a text ends the `<script>` it is written in, or keeps its end tag from ending it: after
 * `<!--` and `<script`, the browser takes the next `</script>` for text, up to a `-->`.
 */
export function endsScript(text: string): boolean {
	let within: "script" | "comment" | "script in it" = "script";
	for (const [mark] of text.matchAll(MARKS))
		if (mark === "-->") within = "script";
		else if (mark === "<!") {
			if (within === "script") within = "comment";
		} else if (mark.startsWith("</")) {
			if (within !== "script in it") return true;
			within = "comment";
		} else if (within === "comment") within = "script in it";
	return within === "script in it";
}

/** The JSON of a string with each of what does so in it. */
const SAMPLE = JSON.stringify(
	"</script></SCRIPT ></script><!--<script><!--<script>",
);

/** A pattern that matches one character: `<`, or one of a class. */
const ONE = /^(?:<|\\x3c|\\u003c|\[(?:[^\\\]]|\\.)+\])$/i;

/**
 * The flags with which it is replaced wherever it is: `g`, but not `y`, which stops at the first
 * character that is another, nor `v`, with which a class may match more than one.
 */
const ALL = /^(?!.*[vy]).*g/;

/** A `.replace` or `.replaceAll`, of literals. */
interface Replace {
	apply(text: string): string;
	/** Whether it leaves no `<`. */
	removes: boolean;
	/** Whether what it writes has one. */
	writes: boolean;
}

/** Reads a call's `.replace` or `.replaceAll`; null where its arguments are not literals. */
function replaceOf(name: string, args: Node[]): Replace | null {
	const [find, by] = args.map(strip);
	const regex = find?.regex as { pattern: string; flags: string } | undefined;
	const text = by?.value;
	if (typeof text !== "string") return null;
	let pattern: string | RegExp;
	if (regex === undefined) {
		if (typeof find?.value !== "string") return null;
		pattern = find.value;
	} else pattern = new RegExp(regex.pattern, regex.flags);
	const apply = (json: string) =>
		typeof pattern === "string" && name === "replaceAll"
			? json.replaceAll(pattern, text)
			: json.replace(pattern, text);
	const all =
		regex === undefined
			? name === "replaceAll" && pattern === "<"
			: ALL.test(regex.flags) && ONE.test(regex.pattern);
	return {
		apply,
		// `` $` `` in what it writes is what is before the match: another `<`.
		removes: all && !apply("<<").includes("<"),
		writes: text.includes("<"),
	};
}

/**
 * Reads an expression of a template as JSON: `JSON.stringify(…)`, maybe with `.replace`s after it,
 * also through the name of a `const` of the frontmatter; null for any other. `constants`: what the
 * frontmatter declares (`Module`); `shadowed`: the names the functions around the expression do.
 */
export function jsonOf(
	expression: Node,
	constants: Map<string, Node | null>,
	shadowed: string[],
): JsonExpression | null {
	const replaces: (Replace | null)[] = [];
	const seen = new Set<string>();
	let node = strip(expression);
	for (;;) {
		if (node.type === "Identifier") {
			const name = node.name as string;
			// The frontmatter's code is in none of those functions.
			const value =
				seen.size === 0 && shadowed.includes(name) ? null : constants.get(name);
			// `const a = b; const b = a;`
			if (!value || seen.has(name)) return null;
			seen.add(name);
			node = strip(value);
			continue;
		}
		const callee =
			node.type === "CallExpression" ? strip(node.callee as Node) : null;
		if (callee?.type !== "MemberExpression" || callee.computed) return null;
		const on = strip(callee.object as Node);
		const name = (callee.property as Node).name as string;
		if (
			name === "stringify" &&
			on.type === "Identifier" &&
			on.name === "JSON"
		) {
			const isOwn =
				constants.has("JSON") || (seen.size === 0 && shadowed.includes("JSON"));
			return isOwn ? null : { json: judge(replaces), call: node };
		}
		if (name !== "replace" && name !== "replaceAll") return null;
		replaces.unshift(replaceOf(name, node.arguments as Node[]));
		node = on;
	}
}

/** Whether JSON may end its `<script>` once some `.replace`s, in turn, have changed it. */
function judge(replaces: (Replace | null)[]): Json {
	let sample = SAMPLE;
	let isSafe = false;
	for (const replace of replaces) {
		if (replace === null) return "unknown";
		sample = replace.apply(sample);
		isSafe = replace.removes || (isSafe && !replace.writes);
	}
	if (isSafe) return "safe";
	return endsScript(sample) ? "unsafe" : "unknown";
}
