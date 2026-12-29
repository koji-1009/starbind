// What a template renders, as its marks say, → its bindings: the elements with an id, and what
// is wrong with them; and the ids a page, or a component, renders twice for certain with the
// components it renders.

import { resolveDomType, toCamelCaseIdentifier } from "./dom-types.ts";
import {
	asRead,
	end,
	ended,
	endTagStart,
	holdsText,
	isBoundary,
	isInForm,
	isTemplate,
	markupAt,
	nextTag,
	type OpenElement,
	type OpenElements,
	type Placed,
	start,
	type Tag,
	textEnd,
	type Written,
} from "./html.ts";
import { type Stray, strays } from "./nesting.ts";
import { isRead, type RenderedElement, type RenderedPage } from "./page.ts";
import { type Module, type Node, strip } from "./realm.ts";
import {
	compiledOf,
	type Hole,
	hasUnknown,
	type Instance,
	linesToId,
	MARK,
	PARAM,
	type Rendered,
	type RenderedId,
	type Renderer,
	type Site,
	sourceElement,
	sourceNode,
} from "./render.ts";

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

/** How many elements with an id a check has render for certain, by the id (`Occurrence.key`). */
export type Counted = Map<string, number>;

/**
 * Where the browser's parser is at a point of the template: the elements open, the element
 * whose content is text it is in, and the parts of the HTML that markup not finished yet spans
 * (what `set:html` renders may leave a comment or a tag unfinished).
 */
interface State {
	open: OpenElements;
	text: string | null;
	tail: [number, number][];
	/**
	 * Whether HTML the build does not decide comes before: a value not known, or markup not
	 * finished across all of what may render any number of times. Where the browser is after it
	 * is not known: what it reads there, it may read otherwise.
	 */
	lost: boolean;
}

/**
 * The states that stand for where the browser may be after HTML the build does not decide, by
 * the namespace an element after it may be in: HTML, SVG, MathML. An element with no name stands
 * for all that HTML may leave open in SVG or MathML.
 */
const UNKNOWN: State[] = [
	[],
	[{ tag: "", ns: "svg" as const, takes: null }],
	[{ tag: "", ns: "mathml" as const, takes: null }],
].map((open) => ({ open, text: null, tail: [], lost: true }));

/** Whether an open element stands for any, as in `UNKNOWN`. */
const isAny = (e: OpenElement | undefined) => e?.tag === "";

/** The open elements with one that stands for those that HTML not known may leave open in them. */
function withAny(open: OpenElements): OpenElements {
	const last = open.at(-1);
	if (isAny(last)) return open;
	const { ns, takes } = last ?? { ns: "html" as const, takes: null };
	return [...open, { tag: "", ns, takes }];
}

function distinct(states: State[]): State[] {
	return [
		...new Map(states.map((state) => [JSON.stringify(state), state])).values(),
	];
}

/** Whether a state is another with more elements open after the same ones. */
function opensMore(state: State, other: State): boolean {
	const rest = (s: State) => JSON.stringify([s.text, s.tail, s.lost]);
	return (
		rest(state) === rest(other) &&
		state.open.length > other.open.length &&
		JSON.stringify(state.open.slice(0, other.open.length)) ===
			JSON.stringify(other.open)
	);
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
		else
			result =
				i < x.length && j < y.length && x[i] === y[j] && match(i + 1, j + 1);
		known.set(at, result);
		return result;
	};
	return match(0, 0);
}

/** A mark in the rendered HTML, where it is once the marks are taken out. */
interface Mark {
	kind: string;
	n: number;
	at: number;
}

/** What renders around a part of the HTML: a `{…}`, the ways it may go, a component. */
interface Region {
	kind: string;
	n: number;
	items: Item[];
	worlds: Item[][];
	/** For a fork: the ids every way it may go renders. */
	certain?: Set<string>;
}

type Item = { from: number; to: number } | Region;

/** What a part of the HTML renders in: a region that may not render, forks, a `{…}`, components. */
interface Walking {
	maybe: boolean;
	/** Whether it is what `set:html` renders, which the browser reads, but which binds nothing. */
	raw: boolean;
	forks: Region[];
	hole: number;
	instances: number[];
	/**
	 * Where the tags start of the elements in which it may be in others that are not known: what a
	 * component or a function not known puts it in; undefined for in none.
	 */
	within: ReadonlySet<number | undefined>;
}

/** One element with an id, before elements with the same id are merged. */
interface Occurrence {
	parts: string[];
	params: string[];
	/** What makes two ids the same: their text, and where values go in it. */
	key: string;
	/** The id's text in the template, which a diagnostic quotes. */
	text: string;
	propName: string;
	tagName: string;
	domTypes: string[];
	/** Whether a spread not known may set its id, which makes it nullable. */
	spread: boolean;
	maybe: boolean;
	forks: Region[];
	/** Whether the browser may read its tag as text: it is an element in some states only. */
	partial: boolean;
	/** Whether it may not render: nullable. */
	conditional: boolean;
	/** The module that writes it, and where its tag starts in the source. */
	module: Module;
	at: number;
	/** How many lines into the tag the `id` is. */
	lines: number;
	/** The components it renders in, outermost first. */
	instances: number[];
	/** Whether the browser may make no element of it in any of the ways it is read (`Placed`). */
	droppable: boolean;
	/** The element in which the browser makes none of it, in the first way it is read so (`Placed`). */
	refusedIn: string | null;
	/** Whether the browser makes an element of it in some way it is read. */
	made: boolean;
}

/** An element, with an id or without, for what is checked of a page (`pageOf`). */
interface Found
	extends Omit<RenderedElement, "stray" | "isReported" | "name" | "line"> {
	/** The module that writes it, and where its tag, or the `{…}` it is of, starts in the source. */
	module: Module;
	at: number;
	/** Whether `set:html` renders it. */
	isRaw: boolean;
	/** Why it is not where it is written, in the first state that has it elsewhere. */
	stray: { how: Stray["how"]; from: Found | null } | null;
	/** What others have ended around it in each state that has no such reason; null for no state. */
	ended: (Found | undefined)[] | null;
}

/** Why an element is not where it is written, in every state; null where it may be. */
const strayOf = ({ stray, ended }: Found): Found["stray"] =>
	ended === null ||
	(stray?.how === "ends" && ended.includes(stray.from as Found))
		? stray
		: null;

/** The elements a check reads besides those it binds. */
export interface FoundElements {
	/** Whether they are of a page, around which there is no other element. */
	isPage: boolean;
	/** By where the tag of each starts. */
	elements: Map<number, Found>;
}

/** What a part of the HTML has, each with how many of the states before it read it. */
interface Reads {
	ids: Map<Occurrence, number>;
	elements: Map<Found, number>;
}

function count<T>(counts: Map<T, number>, item: T): void {
	counts.set(item, (counts.get(item) ?? 0) + 1);
}

/** The HTML without its marks, the marks in it, and the regions they make. */
function regions(html: string) {
	let clean = "";
	const inline: Mark[] = [];
	const root: Region = { kind: "", n: 0, items: [], worlds: [] };
	const stack = [root];
	let from = 0;
	let last = 0;
	const flush = () => {
		if (clean.length > from)
			(stack.at(-1) as Region).items.push({ from, to: clean.length });
		from = clean.length;
	};
	for (const m of html.matchAll(MARK)) {
		clean += html.slice(last, m.index);
		last = m.index + m[0].length;
		const kind = m[1] as string;
		const n = Number(m[2]);
		const top = stack.at(-1) as Region;
		if ("hfmrc".includes(kind)) {
			flush();
			const region: Region = { kind, n, items: [], worlds: [] };
			top.items.push(region);
			stack.push(region);
		} else if ("xt".includes(kind)) {
			flush();
			top.items.push({ kind, n, items: [], worlds: [] });
		} else if (kind === "w") {
			flush();
			top.worlds.push(top.items);
			top.items = [];
		} else if ("HFMRC".includes(kind)) {
			flush();
			if (kind === "F") top.worlds.push(top.items);
			stack.pop();
		} else inline.push({ kind, n, at: clean.length });
	}
	clean += html.slice(last);
	flush();
	return { clean, inline, root };
}

/** An attribute's value as written: without its quotes. */
function unquote(text: string): string {
	return /^["']/.test(text) ? text.slice(1, -1) : text;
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

/**
 * Reads what a template rendered: its elements, in each state the browser may be in. In a page's
 * check, HTML not known is taken to leave nothing open. `found` takes all its elements, where they
 * are asked for.
 */
function read(rendered: Rendered, isPage: boolean, found?: FoundElements) {
	const { renderer } = rendered;
	const { clean, inline, root } = regions(rendered.html);
	const occurrences = new Map<number, Occurrence>();
	const pending: {
		module: Module;
		at: number;
		lines: number;
		message: string;
	}[] = [];
	/** The index of the first mark after `at`: they are in the order of where they are. */
	const firstAfter = (at: number) => {
		let low = 0;
		let high = inline.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if ((inline[mid] as Mark).at > at) high = mid;
			else low = mid + 1;
		}
		return low;
	};
	const marksIn = (from: number, to: number) =>
		inline.slice(firstAfter(from), firstAfter(to - 1));

	/** The mark of an element written in a template. */
	const siteOf = (tag: Tag) =>
		marksIn(tag.start - 1, tag.start + 1).find((m) => m.kind === "e");
	/** Whether a mark in a tag is of a spread not known. */
	const isSpread = (m: Mark) =>
		m.kind === "u" && renderer.holes[m.n]?.attribute === null;
	/** The id of a tag that is rendered from a value; null for one written in HTML. */
	const idOf = (tag: Tag, marks: Mark[]): RenderedId | null => {
		const id = tag.attrs.find((a) => a.name === "id");
		if (id === undefined || id.text === null) return null;
		const to = id.start + id.text.length;
		const v = marks.find(
			(m) => m.kind === "v" && m.at >= id.start && m.at <= to,
		);
		return v === undefined ? null : (renderer.ids[v.n] as RenderedId);
	};
	/** The module that writes an element, and where in its source; `hole`: for one not at a site. */
	const writtenAt = (site: Mark | undefined, hole: number) => {
		if (site !== undefined) {
			const origin = renderer.sites[site.n] as Site;
			return { module: origin.module, at: sourceElement(origin) as number };
		}
		const { module, at } = renderer.holes[hole] as Hole;
		return {
			module,
			at: compiledOf(module).positions.sourceOf(at) as number,
		};
	};

	/** The occurrence of an element with an id, if it is bound. */
	const occurrence = (
		tag: Tag,
		placed: Placed,
		marks: Mark[],
		ctx: Walking,
	): Occurrence | null => {
		const id = tag.attrs.find((a) => a.name === "id");
		if (id === undefined || id.text === null) return null;
		const site = siteOf(tag);
		// An element written in the template: a spread before its id may set the id the
		// browser keeps.
		if (site !== undefined && marks.some((m) => isSpread(m) && m.at < id.start))
			return null;
		const value = idOf(tag, marks);
		const { module, at } = writtenAt(site, value?.hole ?? ctx.hole);
		const { positions } = compiledOf(module);
		const lines =
			site === undefined
				? 0
				: (linesToId(module, at) ??
					clean.slice(tag.start, id.start).split("\n").length - 1);
		const written = unquote(id.text);
		// An id written in HTML: `&` may start a character reference, which this does not read.
		if (value === null && written.includes("&")) {
			pending.push({
				module,
				at,
				lines,
				message: `\`id="${written}"\` on <${tag.name}> has \`&\`, which the browser may read as a character reference: write the id as \`id={"…"}\`.`,
			});
			return null;
		}
		// The id's text, and the numbers of the values not known in it, one after another.
		const split = asRead(value?.value ?? written).split(PARAM);
		const parts = split.filter((_, i) => i % 2 === 0);
		const expression =
			value?.hole === null || value === null
				? null
				: (renderer.holes[value.hole] as Hole).expression;
		return {
			parts,
			params: split.filter((_, i) => i % 2 === 1),
			key: JSON.stringify(parts),
			text:
				expression === null
					? `"${value?.value ?? written}"`
					: `{${positions.source.slice(expression.start, expression.end)}}`,
			propName: "",
			tagName: placed.tag,
			domTypes: [],
			spread: site === undefined && marks.some((m) => m.kind === "s"),
			maybe: ctx.maybe,
			forks: ctx.forks,
			partial: false,
			conditional: false,
			module,
			at,
			lines,
			instances: ctx.instances,
			droppable: false,
			refusedIn: null,
			made: false,
		};
	};

	/** A tag's attributes as the parser keeps them, and those a mark in it sets at run time. */
	const attributesOf = (tag: Tag, marks: Mark[]) => {
		const attrs = new Map<string, string | null>(
			tag.attrs.map((a) => [a.name, a.text === null ? "" : unquote(a.text)]),
		);
		for (const m of marks) {
			const name = m.kind === "u" ? renderer.holes[m.n]?.attribute : null;
			if (name && !attrs.has(name)) attrs.set(name, null);
		}
		return attrs;
	};

	/**
	 * Whether a tag may have attributes not known: of one that a value names, `s` marks a spread,
	 * and `a` that Astro is not given all.
	 */
	const mayHaveMore = (marks: Mark[]) =>
		marks.some((m) => isSpread(m) || "sa".includes(m.kind));

	/** An open element, as it was read; undefined for one of HTML not known, or in several parts. */
	const foundOf = (e: OpenElement) => found?.elements.get(e.at as number);

	/**
	 * An element as it is first read; each state that reads it then settles `isInForm`,
	 * `template`, `isCertain`, `stray` and `ended`.
	 */
	const element = (
		tag: Tag,
		placed: Placed,
		marks: Mark[],
		ctx: Walking,
	): Found => {
		const site = siteOf(tag);
		const id = idOf(tag, marks);
		const attributes = new Map(
			[...attributesOf(tag, marks)].map(([name, text]) => [
				name.toLowerCase(),
				// `&` may start a character reference, which this does not read.
				text?.includes("&") ? null : text,
			]),
		);
		if (id !== null)
			attributes.set("id", PARAM.test(id.value) ? null : asRead(id.value));
		return {
			tag: placed.tag,
			isHtml: placed.ns === "html",
			attributes,
			mayHaveMore: mayHaveMore(marks),
			isInForm: true,
			template: undefined,
			isCertain: !ctx.maybe && ctx.forks.length === 0,
			isRaw: ctx.raw,
			stray: null,
			ended: null,
			...writtenAt(site, ctx.hole),
		};
	};

	/**
	 * Reads the tags of a part of the HTML in each state the browser may be in before it, and
	 * counts the states that read each element: the states it may be in after it.
	 */
	const tokenize = (
		item: { from: number; to: number },
		before: State[],
		ctx: Walking,
		read: Reads,
	): State[] => {
		// Markup not finished spans this part again: all of what renders any number of times.
		const again = ({ tail }: State) =>
			tail.some(([from, to]) => from >= item.from && to === item.to);
		/** The states to go on in, by where in the part. */
		const reading = new Map([
			[item.from, before.flatMap((s) => (again(s) ? UNKNOWN : [s]))],
		]);
		const after: State[] = [];
		while (reading.size > 0) {
			const from = Math.min(...reading.keys());
			const states = reading.get(from) as State[];
			reading.delete(from);
			for (const state of states) {
				const left = tokenizeIn({ from, to: item.to }, state, ctx, read);
				if (!Array.isArray(left)) {
					after.push(left);
					continue;
				}
				// Of the states that read the end tag there, those after which the browser may be
				// anywhere stand for all.
				const [next, at] = left;
				const met = reading.get(at) ?? [];
				reading.set(
					at,
					next === UNKNOWN || met === UNKNOWN ? UNKNOWN : [...met, ...next],
				);
			}
		}
		return distinct(after);
	};

	/**
	 * The state the part leaves the browser in; or, after HTML not known, the states an end tag
	 * that may close what that HTML left open leaves it in, and where in the part it ends.
	 */
	const tokenizeIn = (
		item: { from: number; to: number },
		state: State,
		ctx: Walking,
		read: Reads,
	): State | [State[], number] => {
		let { open, text } = state;
		const { lost } = state;
		let next: State[] | null = null;
		let at = item.from;
		// The HTML up to the part's end: markup it ends in is read on with the part after it.
		const part = clean.slice(0, item.to);
		const cdataIn = (elements: OpenElements) =>
			(elements.at(-1)?.ns ?? "html") !== "html";
		/** What the browser does of the tag last read, where it does not leave it where it is written. */
		let stray: Found["stray"] = null;
		/**
		 * Reads a tag, which starts at `from`: the elements open after it, and the element whose
		 * content is text it opens.
		 */
		const place = (tag: Tag, marks: Mark[], from: number): Placed | null => {
			if (tag.isEnd) {
				const left = end(open, tag.name);
				// Where it closes none of the elements opened since HTML not known, it may close one
				// that HTML left open, and the browser be anywhere; in an HTML element, it ignores it.
				if (lost && isBoundary(tag.name))
					next =
						left === open && open.every((e) => e.ns !== "html")
							? UNKNOWN
							: [{ open: left, text: null, tail: [], lost }];
				open = left;
				return null;
			}
			const attrs = attributesOf(tag, marks);
			let written: Written | undefined;
			if (found) {
				const { within } = ctx;
				const last = open.findLastIndex((e) => isAny(e) || within.has(e.at));
				const isKnown = last === -1 && !lost && !within.has(undefined);
				const strayed = strays(
					open,
					tag.name,
					attrs.has("type") || !mayHaveMore(marks) ? attrs.get("type") : null,
					isKnown ? null : last + 1,
				);
				const left = strayed?.from && foundOf(strayed.from);
				written = { at: from };
				stray = null;
				if (strayed !== null && left !== undefined) {
					const { how } = strayed;
					written.stray = how;
					if (how === "ends")
						open = ended(open, open.indexOf(strayed.from as OpenElement));
					// HTML may leave out the end tag of the last element `set:html` renders.
					if (how !== "ends" || !(left as Found).isRaw)
						stray = { how, from: left };
				}
			}
			const placed = start(open, tag.name, attrs, tag.selfClosing, written);
			open = placed.open;
			if (holdsText(placed)) text = placed.tag;
			return placed;
		};
		if (state.tail.length > 0) {
			const spans: [number, number][] = [...state.tail, [item.from, item.to]];
			const source = spans.map(([from, to]) => clean.slice(from, to)).join("");
			// In an element whose content is text, the parts before may have begun its end tag; if
			// they did not, they are text.
			if (text !== null && textEnd(source, 0, text) === 0) text = null;
			if (text !== null) {
				if (endTagStart(source, 0, text) === 0)
					return { open, text, tail: spans, lost };
			} else {
				const markup = markupAt(source, 0, cdataIn(open));
				if (markup === null) return { open, text, tail: spans, lost };
				at =
					item.to -
					source.length +
					(typeof markup === "number" ? markup : markup.next);
				// A tag a part before starts binds nothing.
				if (typeof markup !== "number") {
					const covered: [number, number][] = [...state.tail, [item.from, at]];
					place(
						markup,
						covered.flatMap(([from, to]) => marksIn(from, to)),
						(covered[0] as [number, number])[0],
					);
				}
			}
		}
		for (;;) {
			if (next !== null) return [next, at];
			if (text !== null) {
				const close = textEnd(part, at, text);
				if (close >= item.to) {
					const begun = endTagStart(part, at, text);
					return {
						open,
						text,
						tail: begun === null ? [] : [[begun, item.to]],
						lost,
					};
				}
				at = close;
				text = null;
			}
			const tag = nextTag(part, at, cdataIn(open));
			if (tag === null) return { open, text, tail: [], lost };
			if (typeof tag === "number")
				return { open, text, tail: [[tag, item.to]], lost };
			at = tag.next;
			const marks = marksIn(tag.start, tag.next);
			const template = open.findLast(isTemplate);
			const placed = place(tag, marks, tag.start);
			if (placed === null) continue;
			if (found && (stray !== null || placed.refusedIn === null)) {
				const e =
					found.elements.get(tag.start) ?? element(tag, placed, marks, ctx);
				found.elements.set(tag.start, e);
				count(read.elements, e);
				e.stray ??= stray;
				if (stray === null) {
					const now = open.filter((o) => o.isEnded).map(foundOf);
					e.ended = e.ended?.filter((o) => now.includes(o)) ?? now;
				}
				e.isInForm &&= isInForm(open);
				e.template ??= template?.at;
				// What a component is placed in may have the browser make none of it.
				e.isCertain &&= !lost && (found.isPage || !placed.droppable);
			}
			if (template !== undefined || ctx.raw) continue;
			let o = occurrences.get(tag.start);
			const domType = resolveDomType(placed.tag, placed.ns);
			if (o === undefined) {
				const made = occurrence(tag, placed, marks, ctx);
				if (made === null) continue;
				o = made;
				occurrences.set(tag.start, o);
			}
			count(read.ids, o);
			o.partial ||= lost;
			o.droppable ||= placed.droppable;
			o.refusedIn ??= placed.refusedIn;
			o.made ||= placed.refusedIn === null;
			if (!o.domTypes.includes(domType)) o.domTypes.push(domType);
		}
	};

	interface Walked {
		states: State[];
		keys: Set<string>;
		list: Occurrence[];
	}
	const walk = (items: Item[], input: State[], ctx: Walking): Walked => {
		let states = input;
		const keys = new Set<string>();
		const list: Occurrence[] = [];
		for (const item of items) {
			if (!("kind" in item)) {
				const read: Reads = { ids: new Map(), elements: new Map() };
				const before = states.length;
				states = tokenize(item, states, ctx, read);
				for (const [e, times] of read.elements) e.isCertain &&= times >= before;
				for (const [o, times] of read.ids) {
					o.partial ||= times < before;
					if (!o.spread && !o.partial) {
						keys.add(o.key);
						if (o.params.length === 0 && !o.droppable) list.push(o);
					}
				}
				continue;
			}
			if (item.kind === "x") {
				if (!isPage || states.some((s) => s.tail.length > 0)) states = UNKNOWN;
				// Of elements not where they are written, what `set:html` renders may leave some open.
				else if (found && (renderer.holes[ctx.hole] as Hole).isHtml)
					states = states.map((s) => ({ ...s, open: withAny(s.open) }));
				continue;
			}
			// Text not known, which Astro escapes, makes no markup, but may finish what is not.
			if (item.kind === "t") {
				if (states.some((s) => s.tail.length > 0)) states = UNKNOWN;
				continue;
			}
			if (item.kind === "m") {
				// What may render may render any number of times: it is read again in the states
				// it leaves, until it leaves none it has not, or only the elements it left open
				// each time open again. Each time it may close one more of the elements open
				// before it; past that, what it leaves open keeps changing, and where the browser
				// is after it the build does not decide.
				const innermost = states.map((s) => s.open.at(-1)?.at);
				const within = new Set([...ctx.within, ...innermost]);
				const maybe = { ...ctx, maybe: true, within };
				const passes = Math.max(...states.map((s) => s.open.length)) + 1;
				let entering = states;
				for (let pass = 1; ; pass++) {
					const seen = new Set(states.map((s) => JSON.stringify(s)));
					const fresh = distinct(
						walk(item.items, entering, maybe).states,
					).filter((s) => !seen.has(JSON.stringify(s)));
					states = [...states, ...fresh];
					if (fresh.every((s) => entering.some((e) => opensMore(s, e)))) break;
					if (pass === passes) {
						states = distinct([
							...states,
							...walk(item.items, UNKNOWN, maybe).states,
							...UNKNOWN,
						]);
						break;
					}
					entering = fresh;
				}
				continue;
			}
			if (item.kind === "f") {
				const results = item.worlds.map((world) =>
					walk(world, states, { ...ctx, forks: [...ctx.forks, item] }),
				);
				states = distinct(results.flatMap((r) => r.states));
				const [first, ...others] = results.map((r) => r.keys);
				item.certain = new Set(
					[...(first as Set<string>)].filter((key) =>
						others.every((o) => o.has(key)),
					),
				);
				for (const key of item.certain) keys.add(key);
				list.push(...fewest(results.map((r) => r.list)));
				continue;
			}
			const inner = walk(item.items, states, {
				...ctx,
				raw: item.kind === "r",
				hole: item.kind === "h" ? item.n : ctx.hole,
				instances:
					item.kind === "c" ? [...ctx.instances, item.n] : ctx.instances,
			});
			states = inner.states;
			for (const key of inner.keys) keys.add(key);
			list.push(...inner.list);
		}
		return { states, keys, list };
	};

	const { list } = walk(
		root.items,
		[{ open: [], text: null, tail: [], lost: false }],
		{
			maybe: false,
			raw: false,
			forks: [],
			hole: -1,
			instances: [],
			// Nor is it known what a component is placed in.
			within: new Set(found?.isPage ? [] : [undefined]),
		},
	);
	// In the order of the template: states read its parts in other orders.
	const all = [...occurrences].sort(([a], [b]) => a - b).map(([, o]) => o);
	for (const o of all)
		o.conditional =
			o.spread ||
			o.partial ||
			o.maybe ||
			o.forks.some((f) => !(f.certain as Set<string>).has(o.key));
	return { all, list, pending };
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
			[...elements.values()].every(
				(e) => !e.mayHaveMore && e.attributes.get("id") !== null,
			),
	};
}

/** Of the elements each way a fork may go renders, those every way renders, in the first. */
function fewest(lists: Occurrence[][]): Occurrence[] {
	const counts = lists.map(countedIn);
	const seen: Counted = new Map();
	return (lists[0] as Occurrence[]).filter((o) => {
		const n = (seen.get(o.key) ?? 0) + 1;
		seen.set(o.key, n);
		return counts.every((count) => (count.get(o.key) ?? 0) >= n);
	});
}

function countedIn(list: Occurrence[]): Counted {
	const counted: Counted = new Map();
	for (const { key } of list) count(counted, key);
	return counted;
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
	const { all, list, pending } = read(rendered, false, found);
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
			// Each value is named for its expression's words, else `value`; each once.
			const names: string[] = [];
			for (const p of o.params) {
				const source = renderer.pieces[Number(p)] as Node;
				let name = toCamelCaseIdentifier(words(source).join("-")) || "value";
				if (!isBindable(name, renderer)) name += "Value";
				let unique = name;
				for (let n = 2; names.includes(unique); n++) unique = `${name}${n}`;
				names.push(unique);
			}
			o.params = names;
			o.propName =
				toCamelCaseIdentifier(o.parts.join("-")) ||
				toCamelCaseIdentifier(names.join("-"));
		}
		occurrences.push(o);
	}

	/** A binding typed by the element of an occurrence as well. */
	const add = (binding: ElementBinding, o: Occurrence) => {
		if (!binding.tagNames.includes(o.tagName)) binding.tagNames.push(o.tagName);
		for (const domType of o.domTypes)
			if (!binding.domTypes.includes(domType)) binding.domTypes.push(domType);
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
		bindings: [...bindings.values()].map((m) => m.binding),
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
