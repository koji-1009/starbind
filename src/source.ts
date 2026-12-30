// Where the source of a template writes what an offset of the code Astro's compile wrote is of.

import type { Node } from "./ast.ts";
import type { Module } from "./module.ts";

/** Where something of a template comes from: an offset of the code Astro's compile wrote. */
export interface Site {
	module: Module;
	at: number;
}

/** The code Astro's compile wrote for a template's module, and where it is in the source. */
export const compiledOf = (module: Module) =>
	module.compiled as NonNullable<Module["compiled"]>;

/**
 * The node of a type in the template that an offset of the code Astro's compile wrote was
 * compiled from: the one that starts where the map's segment at or before the offset points,
 * or after only the HTML whitespace there, which the compiler leaves out before an element.
 * The offset is of a `{…}` or in one, whose `${` has a segment.
 */
export function sourceNode(
	module: Module,
	codeAt: number,
	type: keyof NonNullable<Module["template"]>,
): Node | null {
	const { positions } = compiledOf(module);
	const at = afterSpace(positions.source, positions.sourceOf(codeAt) as number);
	const nodes = (module.template as NonNullable<Module["template"]>)[type];
	return nodes.find((n) => n.start === at) ?? null;
}

/** Where the HTML whitespace at `from` ends: the compiler leaves it out before an element. */
function afterSpace(source: string, from: number): number {
	const space = /[ \t\n\f\r]*/y;
	space.lastIndex = from;
	space.exec(source);
	return space.lastIndex;
}

/**
 * Where a source opens an element with `open` (`<` and its name): at `from`, or after the
 * HTML whitespace there; else null, as for no `from`.
 */
function opensAt(
	source: string,
	from: number | null | undefined,
	open: string,
): number | null {
	if (from == null) return null;
	const at = afterSpace(source, from);
	const end = at + open.length;
	// The source writes `{` after a name for an attribute.
	return source.startsWith(open, at) &&
		/^[\s/>{]/.test(source.slice(end, end + 1))
		? at
		: null;
}

/**
 * Where an element the code Astro's compile wrote writes starts in the source, by the map:
 * where the segment on its line at or before its `<` points; null if the source does not open
 * it there.
 */
export function sourceElement({ module, at }: Site): number | null {
	const { code, positions } = compiledOf(module);
	const { source } = positions;
	// The code writes `${` after a name for an attribute.
	const name = /<[^\s/>$]*/y;
	name.lastIndex = at;
	const open = (name.exec(code) as RegExpExecArray)[0];
	/**
	 * Markup Astro renders as written (`is:raw`), which the map does not place, is the text of
	 * the source but for line ends, which the compiler makes LF, and the characters it escapes
	 * (`` ` ``, `${`, `\`): the element is as many tags after where the segment before it points.
	 */
	const copied = () => {
		const segment = positions.segmentBefore(at);
		const tag = /<[A-Za-z]/g;
		const before = [...code.slice(segment.code, at).matchAll(tag)].length;
		return [...source.matchAll(tag)].filter((m) => m.index >= segment.source)[
			before
		]?.index;
	};
	// For the first element of a slot's function, the segment is the slot's object before it,
	// which only its own code follows.
	return (
		opensAt(source, positions.sourceOf(at), open) ??
		opensAt(source, copied(), open)
	);
}

/**
 * How many lines into its tag the source writes the `id` of the element that starts at `at`, or the
 * tag itself where a spread gives it; null in markup rendered as written (`is:raw`).
 */
export function linesToId(module: Module, at: number): number | null {
	const { positions } = compiledOf(module);
	const tag = (
		module.template as NonNullable<Module["template"]>
	).JSXOpeningElement.find((n) => n.start === at);
	if (tag === undefined) return null;
	const id = (tag.attributes as Node[]).find(
		(a) =>
			a.type === "JSXAttribute" &&
			((a.name as Node).name as string).toLowerCase() === "id",
	);
	return positions.lineOf((id ?? tag).start) - positions.lineOf(at);
}
