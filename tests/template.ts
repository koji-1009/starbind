// What a template binds, run and rendered by Astro in the dev server of one project
// (tests/project.ts): a test file that imports this has the project opened before its tests, and
// closed after them.

import { afterAll, beforeAll, expect } from "vitest";
import { type Namespace, resolveDomType } from "../src/dom-types.ts";
import type { ElementBinding, ParsedAstroBindings } from "../src/parser.ts";
import { type Project, project } from "./project.ts";

let astro: Project;
beforeAll(async () => {
	astro = await project();
}, 60_000);
afterAll(() => astro.close());

/**
 * A template, rendered on its own and read; `files` are written beside it. Whatever it is, it has a
 * reason for each element that is nullable, and for no other.
 */
export const parse = async (source: string, files?: Record<string, string>) => {
	const parsed = await astro.parse(source, files);
	for (const { propName, isNullable, params, reasons } of parsed.bindings)
		expect(reasons.length > 0, `the reasons of ${propName}: ${source}`).toBe(
			isNullable && params.length === 0,
		);
	return parsed;
};

export const dom = (tag: string, namespace: Namespace = "html") =>
	resolveDomType(tag, namespace);

/** A binding's id as text, with `{name}` for each value its function is passed. */
export const idOf = (b: ElementBinding) =>
	b.parts
		.map((part, i) => (i === 0 ? part : `{${b.params[i - 1]}}${part}`))
		.join("");
export const ids = (parsed: ParsedAstroBindings) =>
	parsed.bindings.map((b) => [b.propName, idOf(b)]);

/** The bindings of a template with these names of its props, each with whether it is nullable. */
export const bound = async (
	source: string,
	frontmatter = "const { a, b, c, items, f } = Astro.props;",
	files: Record<string, string> = {},
) =>
	(await parse(`---\n${frontmatter}\n---\n${source}`, files)).bindings.map(
		(x) => [x.propName, x.isNullable],
	);
