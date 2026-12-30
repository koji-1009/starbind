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
 * compiled from: the one that starts where the map's segment at or before the offset points.
 * The offset is of a `{…}` or in one, whose `${` has a segment.
 */
export function sourceNode(
	module: Module,
	codeAt: number,
	type: keyof NonNullable<Module["template"]>,
): Node | null {
	const at = compiledOf(module).positions.segmentBefore(codeAt).source;
	const nodes = (module.template as NonNullable<Module["template"]>)[type];
	return nodes.find((n) => n.start === at) ?? null;
}

/**
 * Where an element the code Astro's compile wrote writes starts in the source, by the map: as many
 * tags after where the segment before it points as the code has between them. The segment is the
 * element's own; or the slot's object before the first element of a slot's function; or, in markup
 * Astro renders as written (`is:raw`), which the map does not place, one before that markup.
 * Undefined if there are not so many, where a Vite plugin changed the source and gave no map.
 */
export function sourceElement({ module, at }: Site): number | undefined {
	const { code, positions } = compiledOf(module);
	const segment = positions.segmentBefore(at);
	const tag = /<[A-Za-z]/g;
	const before = [...code.slice(segment.code, at).matchAll(tag)].length;
	tag.lastIndex = segment.source;
	return [...positions.source.matchAll(tag)][before]?.index;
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
