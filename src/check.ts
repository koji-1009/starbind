// What a template writes for the scripts of the page, as starbind hands it to starbindcheck, and
// what is wrong with where it writes it.

import type { ParsedAstroBindings } from "./parser.ts";
import type { Node } from "./realm.ts";
import { compiledOf, type Rendered } from "./render.ts";

/** JSON that the `set:html` of a `<script>` writes. */
export interface WrittenData {
	/** The names of `Refs` that the `<script>` is found by. */
	names: string[];
	/** The line of its expression, from 1. */
	line: number;
	/** Where its `JSON.stringify(` starts in the source; null with a second argument. */
	call: number | null;
	/** Whether what renders may end the `<script>`. */
	breaks: boolean;
}

/** What a template writes for scripts. */
export interface Written {
	/** The name of its module: `starbind:components/OrderForm`. */
	module: string;
	/** Its file, as Vite names it, and by its path from the root, as a message does. */
	file: string;
	name: string;
	data: WrittenData[];
	/** The `data-…` attributes that write JSON, each with the line of its expression, from 1. */
	attributes: { attribute: string; line: number }[];
	/** The lines of its `<script define:vars>`s, from 1. */
	vars: number[];
}

/** The name of a Vite plugin whose `api` starbind hands what the templates write, after each check. */
export const RECEIVER = "vite-plugin-starbindcheck";
export interface Receiver {
	checked(written: Written[]): void;
	/** Whether a change of a file may change what it finds, where no template is read again. */
	reads(file: string): boolean;
}

/** What starbindcheck reports, at a line of a file, by its path from the root. */
export interface Problem {
	name: string;
	line: number;
	message: string;
	/** Fails `astro build` and `astro sync`; else it is only logged. */
	isError: boolean;
}

const ELEMENT = '<script type="application/json">';

/** Which data elsewhere than in an element of its own is reported. */
export interface PlaceChecks {
	/** JSON in the `data-…` attributes of elements. */
	dataAttributes: boolean;
	/** `<script define:vars={…}>`. */
	defineVars: boolean;
}

/**
 * The data templates write for scripts elsewhere than in an element of its own; `csp`: whether
 * the pages have a Content Security Policy (Astro's `security.csp`).
 */
export function misplaced(
	written: Written[],
	csp: boolean,
	{ dataAttributes, defineVars }: PlaceChecks,
): Problem[] {
	return written.flatMap(({ name, attributes, vars }) => [
		...(dataAttributes ? attributes : []).map(({ attribute, line }) => ({
			name,
			line,
			message: `${attribute} holds JSON, which HTML has an element for: write it to ${ELEMENT}.`,
			isError: false,
		})),
		...(defineVars ? vars : []).map((line) => ({
			name,
			line,
			message: csp
				? `define:vars makes an inline script the page's Content Security Policy blocks: write the data to ${ELEMENT}.`
				: `define:vars makes the script inline, one for each copy, with no imports and no types: write the data to ${ELEMENT}.`,
			isError: csp,
		})),
	]);
}

const nameOf = (node: Node) => (node.name as Node).name as string;

/** What a template that rendered on its own writes for scripts. */
export function writtenOf(
	{ renderer, module }: Rendered,
	elements: ParsedAstroBindings["elements"],
	names: Pick<Written, "module" | "file" | "name">,
): Written {
	const tags = (module.template as NonNullable<typeof module.template>)
		.JSXOpeningElement;
	const attributesOf = (tag: Node) => tag.attributes as Node[];
	const { positions } = compiledOf(module);
	const scripts = tags.filter((tag) => nameOf(tag) === "script");
	const json = renderer.json.filter((j) => j.module === module);
	return {
		...names,
		data: json.flatMap(({ attribute, expression, call, breaks }) => {
			const script = scripts.find((s) => attributesOf(s).includes(attribute));
			// Of a `set:html` that does not render, the build writes nothing.
			if (script === undefined || breaks === undefined) return [];
			const [value, ...others] = call.arguments as Node[];
			return {
				names: [...elements]
					.filter(([, starts]) => starts.includes(script.start))
					.map(([name]) => name),
				line: positions.lineOf(expression.start),
				call:
					value?.type === "SpreadElement" || others.length > 0
						? null
						: call.start,
				breaks,
			};
		}),
		attributes: json
			.filter(({ attribute }) => nameOf(attribute) !== "set:html")
			.map(({ attribute, expression }) => ({
				attribute: nameOf(attribute),
				line: positions.lineOf(expression.start),
			})),
		vars: scripts
			.flatMap(attributesOf)
			.filter((a) => a.type === "JSXAttribute" && nameOf(a) === "define:vars")
			.map((a) => positions.lineOf(a.start)),
	};
}
