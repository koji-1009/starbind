// The elements a template renders (`read`) → its bindings, and what is wrong with them; the ids a
// page, or a component, renders twice for certain with the components it renders; and the
// elements starbindpage checks.

import { type Node, strip } from "./ast.ts";
import { toCamelCaseIdentifier } from "./dom-types.ts";
import {
	type Counted,
	countedIn,
	type Found,
	type FoundElements,
	type Occurrence,
	type Reason,
	read,
	strayOf,
} from "./elements.ts";
import type { Hole } from "./instrument.ts";
import { hasUnknown } from "./marks.ts";
import type { Module } from "./module.ts";
import { attributeOf, isRead, type RenderedPage } from "./page.ts";
import type { Instance, Renderer } from "./render.ts";
import { compiledOf, sourceNode } from "./source.ts";
import type { Rendered } from "./templates.ts";

export interface ElementBinding {
	propName: string;
	/**
	 * The id the browser reads: its text, around the values passed at run time to a binding
	 * whose id is set then. One more item than `params`: one, for an id known at build time.
	 */
	parts: string[];
	/** The names of the values the binding's function is passed; none for a binding known at build time. */
	params: string[];
	tagNames: string[];
	domTypes: string[];
	isNullable: boolean;
	/** Why an element known at build time is nullable; none for one required, or a function. */
	reasons: Reason[];
}

export interface BindingDiagnostic {
	message: string;
	/** The line of the template it is about, from 1. */
	line: number;
}

export interface ParsedAstroBindings {
	bindings: ElementBinding[];
	diagnostics: BindingDiagnostic[];
	counted: Counted;
	/** Where the tags of the elements each binding is of start in the source, by its name. */
	elements: Map<string, number[]>;
}

/**
 * Whether two ids may be the same: text, around values passed at run time, each of which may
 * be any text. So `photo-${p}` may be `photo-cards`, and `${a}-end` may be `photo-${p}`.
 */
function mayBeSame(a: string[], b: string[]): boolean {
	/** One code unit, or null for a value. */
	const units = (parts: string[]) =>
		parts.flatMap((part, i) => [...(i > 0 ? [null] : []), ...part.split("")]);
	const x = units(a);
	const y = units(b);
	const known = new Map<number, boolean>();
	/** Whether what is left from x[i] and from y[j] may be the same text. */
	const match = (i: number, j: number): boolean => {
		const at = i * (y.length + 1) + j;
		let result = known.get(at);
		if (result !== undefined) return result;
		if (i === x.length && j === y.length) result = true;
		// A value may be empty, or take what the other has next.
		else if (x[i] === null)
			result = match(i + 1, j) || (j < y.length && match(i, j + 1));
		else if (y[j] === null)
			result = match(i, j + 1) || (i < x.length && match(i + 1, j));
		else result = x[i] === y[j] && match(i + 1, j + 1);
		known.set(at, result);
		return result;
	};
	return match(0, 0);
}

/** The words of an expression a parameter is named for (`item.id` → `item`, `id`). */
function words(written: Node): string[] {
	const node = strip(written);
	switch (node.type) {
		case "Identifier":
			return [node.name as string];
		case "MemberExpression": {
			const property = node.property as Node;
			const key = node.computed
				? typeof property.value === "string"
					? [property.value]
					: []
				: [property.name as string];
			return [...words(node.object as Node), ...key];
		}
		case "CallExpression":
			return words(node.callee as Node);
		case "AwaitExpression":
			return words(node.argument as Node);
		case "ChainExpression":
			return words(node.expression as Node);
		default:
			return [];
	}
}

/** Whether a name can be a parameter's: Vite's parser reads a declaration of it in a module. */
function isBindable(name: string, renderer: Renderer): boolean {
	const { parseSync } = renderer.realm.dependencies;
	return (
		parseSync("starbind.js", `let ${name};`, {
			lang: "js",
			sourceType: "module",
			showSemanticErrors: true,
		}).errors.length === 0
	);
}

/** The names of the values an id is made of: each its expression's words, else `value`; each once. */
function paramNames({ params }: Occurrence, renderer: Renderer): string[] {
	const names: string[] = [];
	for (const p of params) {
		const source = renderer.pieces[Number(p)] as Node;
		let name = toCamelCaseIdentifier(words(source).join("-")) || "value";
		if (!isBindable(name, renderer)) name += "Value";
		let unique = name;
		for (let n = 2; names.includes(unique); n++) unique = `${name}${n}`;
		names.push(unique);
	}
	return names;
}

/**
 * What `read` found of a template on its own, or, of a page or a component, with the components it
 * renders: the elements starbindpage reads, in the order of the HTML. `fileOf` names the file of a
 * module by its path from the root, and says whether it is a template of the project.
 */
export function pageOf(
	{ html, module: own }: Rendered,
	{ isPage, elements }: FoundElements,
	fileOf: (module: Module) => { name: string; isOwn: boolean },
): RenderedPage {
	// Of the many elements of a page, few are of another module.
	const files = new Map<Module, ReturnType<typeof fileOf>>();
	const fileIn = (module: Module) => {
		const file = files.get(module) ?? fileOf(module);
		files.set(module, file);
		return file;
	};
	const placeOf = ({ tag, module, at }: Found) => ({
		tag,
		name: fileIn(module).name,
		line: line({ module, at, lines: 0 }),
	});
	return {
		name: fileIn(own).name,
		elements: [...elements]
			.sort(([a], [b]) => a - b)
			.map(([, found]) => ({ found, stray: strayOf(found) }))
			.filter(({ found: { attributes }, stray }) =>
				isRead({ attributes, stray }),
			)
			.map(({ found, stray }) => {
				const { isRaw, module, at, ended, ...element } = found;
				return {
					...element,
					...placeOf(found),
					stray: stray && {
						how: stray.how,
						from: stray.from && placeOf(stray.from),
					},
					isReported: fileIn(module).isOwn && !isRaw,
				};
			}),
		isWhole:
			isPage &&
			!hasUnknown(html) &&
			[...elements.values()].every((e) => attributeOf(e, "id") !== null),
	};
}

/** Each element with the id of one before it, after the first with that id. */
function repeats(list: Occurrence[]): [Occurrence, Occurrence][] {
	const firsts = new Map<string, Occurrence>();
	return list.flatMap((o): [Occurrence, Occurrence][] => {
		const first = firsts.get(o.key);
		if (first !== undefined) return [[first, o]];
		firsts.set(o.key, o);
		return [];
	});
}

/** The line of what a module's source writes `lines` lines into its tag. */
function line(o: { module: Module; at: number; lines: number }): number {
	return compiledOf(o.module).positions.lineOf(o.at) + o.lines;
}

/** The bindings and diagnostics of what a template rendered on its own; `found`: as in `read`. */
export function parseAstroBindings(
	rendered: Rendered,
	found?: FoundElements,
): ParsedAstroBindings {
	const { renderer } = rendered;
	// Apart: starbindpage is told of components as if none were read.
	if (found) read(rendered, false, found);
	const { all, list, pending } = read(rendered, false);
	const errors = new Map<string, BindingDiagnostic>();
	const error = (message: string, line: number) =>
		errors.set(`${line} ${message}`, { message, line });
	for (const p of pending) error(p.message, line(p));

	const occurrences: Occurrence[] = [];
	for (const o of all) {
		if (!o.made)
			error(
				`\`id=${o.text}\` on <${o.tagName}> is on no element: the browser makes none of a <${o.tagName}> in a <${o.refusedIn}>. Move it out.`,
				line(o),
			);
		if (o.params.length === 0) {
			o.propName = toCamelCaseIdentifier(o.parts[0] as string);
			if (o.propName === "") {
				error(
					`\`id=${o.text}\` on <${o.tagName}> has no letter or digit to name it by.`,
					line(o),
				);
				continue;
			}
		} else {
			o.params = paramNames(o, renderer);
			o.propName =
				toCamelCaseIdentifier(o.parts.join("-")) ||
				toCamelCaseIdentifier(o.params.join("-"));
		}
		occurrences.push(o);
	}

	/** A binding typed by the element of an occurrence as well. */
	const add = (binding: ElementBinding, o: Occurrence) => {
		if (!binding.tagNames.includes(o.tagName)) binding.tagNames.push(o.tagName);
		for (const domType of o.domTypes)
			if (!binding.domTypes.includes(domType)) binding.domTypes.push(domType);
		binding.reasons.push(...o.reasons);
	};

	const bindings = new Map<
		string,
		{ binding: ElementBinding; first: Occurrence; elements: number[] }
	>();
	for (const o of occurrences) {
		const { propName } = o;
		const merged = bindings.get(propName);
		if (merged === undefined) {
			bindings.set(propName, {
				binding: {
					propName,
					parts: o.parts,
					params: o.params,
					tagNames: [o.tagName],
					domTypes: [...o.domTypes],
					// A function may be passed values no element's id is made of.
					isNullable: o.conditional || o.params.length > 0,
					reasons: [...o.reasons],
				},
				first: o,
				elements: [o.at],
			});
			continue;
		}
		const { binding: existing, first, elements } = merged;
		if (first.key !== o.key) {
			error(
				`ids ${first.text} and ${o.text} collide on "${propName}".`,
				line(o),
			);
			continue;
		}
		// Required when any of its elements is always rendered.
		existing.isNullable &&= o.conditional;
		elements.push(o.at);
		add(existing, o);
	}

	// A function finds the first element with the id its values make: one of any element
	// whose id they may make. An id known at build time is typed by its own elements.
	for (const { binding } of bindings.values())
		if (binding.params.length > 0)
			for (const o of occurrences)
				if (mayBeSame(binding.parts, o.parts)) add(binding, o);

	// An id known at build time that renders twice for certain.
	for (const [first, o] of repeats(list))
		error(
			`\`id=${o.text}\` on <${o.tagName}> repeats the id of <${first.tagName}> on line ${line(first)}: both always render, and an id must be unique.`,
			line(o),
		);

	return {
		bindings: [...bindings.values()].map(({ binding }) => ({
			...binding,
			reasons:
				binding.isNullable && binding.params.length === 0
					? [...new Set(binding.reasons)]
					: [],
		})),
		diagnostics: [...errors.values()],
		counted: countedIn(list),
		elements: new Map(
			[...bindings].map(([name, { elements }]) => [name, elements]),
		),
	};
}

/** A template rendered with the components it renders, and the elements it renders for certain. */
export interface Combined {
	rendered: Rendered;
	list: Occurrence[];
	counted: Counted;
}

/** Reads a page, or a component as a page is, with the components it renders; `found`: as in `read`. */
export function combine(rendered: Rendered, found?: FoundElements): Combined {
	const { list } = read(rendered, true, found);
	return { rendered, list, counted: countedIn(list) };
}

/**
 * The ids a page renders twice for certain, with the components it renders; or a component does.
 * `counted` has, by a template's file, what its own check counts, then what it counts as a
 * component with those it renders. So many elements with an id that a template renders, each time
 * it renders, are one here: its check reports that they repeat it. `name` names a file as a
 * diagnostic does.
 */
export function repeatedIds(
	{ rendered, list }: Combined,
	where: "page" | "component",
	counted: Map<string, Counted[]>,
	name: (file: string) => string,
): BindingDiagnostic[] {
	const { renderer, module: page } = rendered;
	/**
	 * The component written in the page that renders an element of another file: a page renders
	 * another file's elements only through a component.
	 */
	const through = (o: Occurrence) =>
		[...o.instances]
			.reverse()
			.map((n) => renderer.instances[n] as Instance)
			.find((i) => renderer.holes[i.hole]?.module === page) as Instance;
	/** The line of the page an element renders at: its own, or its component's tag's. */
	const pageLine = (o: Occurrence) => {
		if (o.module === page) return line(o);
		const at = (renderer.holes[through(o).hole] as Hole).at;
		const tag = sourceNode(page, at, "JSXOpeningElement") as Node;
		return line({ module: page, at: tag.start, lines: 0 });
	};
	const describe = (o: Occurrence) =>
		o.module === page
			? `<${o.tagName}> on line ${line(o)}`
			: `<${o.tagName}> at ${name(o.module.file)}:${line(o)} through <${through(o).name}> on line ${pageLine(o)}`;
	/** How many elements with an id each template has rendered so far, each time it renders. */
	const times: Counted = new Map();
	/** Whether a template's check, of those `checks` holds, reports the element. */
	const reports = (o: Occurrence, checks: Counted | undefined, of: string) => {
		const time = (times.get(`${of} ${o.key}`) ?? 0) + 1;
		times.set(`${of} ${o.key}`, time);
		return time > 1 && time <= (checks?.get(o.key) ?? 0);
	};
	const counts = list.filter((o) => {
		// What the template checked counts with its components is what is checked here.
		const own = reports(o, counted.get(page.file)?.[0], "own");
		const within = o.instances.map((n) => {
			const { file } = renderer.instances[n] as Instance;
			return reports(o, counted.get(file)?.at(-1), `${n}`);
		});
		return !own && !within.includes(true);
	});
	return repeats(counts).map(([first, o]) => ({
		message: `id "${o.parts[0]}" renders twice ${where === "page" ? "on this page" : "in this component"}: ${describe(first)}, and ${describe(o)}.`,
		line: pageLine(o),
	}));
}
