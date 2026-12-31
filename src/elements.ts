// What a template renders, as its marks say, → its elements, in each state the browser may be in
// where it reads them: those with an id, and all of them for starbindpage.

import type { Node } from "./ast.ts";
import { resolveDomType } from "./dom-types.ts";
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
import type { Hole } from "./instrument.ts";
import { ABSENCES, type Absence, PARAM } from "./marks.ts";
import type { Module } from "./module.ts";
import { type Stray, strays } from "./nesting.ts";
import type { RenderedElement } from "./page.ts";
import {
	type Item,
	type Mark,
	type Region,
	regions,
	type Span,
} from "./regions.ts";
import type { RenderedId, Renderer } from "./render.ts";
import { compiledOf, linesToId, type Site, sourceElement } from "./source.ts";
import {
	distinct,
	isAny,
	isInMarkup,
	isUnfinished,
	opensMore,
	type State,
	UNKNOWN,
	withAny,
} from "./states.ts";
import type { Rendered } from "./templates.ts";

/** How many elements with an id a check has render for certain, by the id (`Occurrence.key`). */
export type Counted = Map<string, number>;

/**
 * Why the browser may have no element of what renders, or one with another id: HTML before it that is
 * not known, or that may leave markup unfinished; what a component has around it; or a spread.
 */
type Doubt = "unknown" | "unfinished" | "around" | "spread";

/** Why an element is nullable. */
export type Reason = Absence | Doubt;

/** What a part of the HTML renders in: a region that may not render, forks, a `{…}`, components. */
interface Walking {
	/** Why it may not render, of each region that may not, outermost first. */
	maybe: Absence[];
	/** Whether it is what `set:html` renders, which the browser reads, but which binds nothing. */
	raw: boolean;
	/** Whether another template writes it, in the types of this one: it binds nothing here. */
	isOther: boolean;
	/** Whether it is what a component whose template the types read is passed. */
	isPassed: boolean;
	/** The regions that render an element for certain only if their `renders` says so of its id. */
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
export interface Occurrence {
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
	maybe: Absence[];
	forks: Region[];
	/** Why the browser may read its tag as text, if it may: it is an element in some states only. */
	partial: Set<Doubt>;
	/** Whether it is in or after a component whose template the types read (`State.past`). */
	past: boolean;
	/** Whether it may not render: nullable. */
	conditional: boolean;
	/**
	 * Why it is: what it is in that may not render it, or, where there is none, why the browser may
	 * not have it. None where that is so of another element with its id, in another way a fork goes.
	 */
	reasons: Reason[];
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

/** What is wrong with the id of an element that binds nothing, and where it is. */
interface Pending {
	module: Module;
	at: number;
	lines: number;
	message: string;
}

/** An element, with an id or without, for what is checked of a page (`pageOf`). */
export interface Found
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
export const strayOf = ({ stray, ended }: Found): Found["stray"] =>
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

/** Where the browser is in a part of the HTML, as it reads it from one state. */
interface Reading extends Pick<State, "open" | "text" | "lost" | "past"> {
	/** After HTML not known: the states an end tag that may close what that left open leaves. */
	next: State[] | null;
	/** What the browser does of the tag last read, where it does not leave it where it is written. */
	stray: Found["stray"];
}

/**
 * What some items render: the states they leave the browser in, the ids of the elements they always
 * render, each with whether the browser has one for certain, and those that count as rendering an id.
 */
interface Walked {
	states: State[];
	keys: Map<string, boolean>;
	list: Occurrence[];
}

/** Adds the ids some items render to those of others: the browser has one that either has. */
function join(keys: Walked["keys"], more: Iterable<[string, boolean]>): void {
	for (const [key, isSure] of more)
		keys.set(key, isSure || keys.get(key) === true);
}

function count<T>(counts: Map<T, number>, item: T): void {
	counts.set(item, (counts.get(item) ?? 0) + 1);
}

export function countedIn(list: Occurrence[]): Counted {
	const counted: Counted = new Map();
	for (const { key } of list) count(counted, key);
	return counted;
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

/** Why what is in a region may not render. */
const absenceIn = ({ n }: Region) => ABSENCES[n] as Absence;

/** An attribute's value as written: without its quotes. */
function unquote(text: string): string {
	return /^["']/.test(text) ? text.slice(1, -1) : text;
}

/** Whether `<![CDATA[` starts a section of text there: in SVG or MathML. */
const hasCdata = (open: OpenElements) => (open.at(-1)?.ns ?? "html") !== "html";

/** Reads an end tag: the elements open after it. */
function close(name: string, now: Reading) {
	const { open, lost, past } = now;
	const left = end(open, name);
	// Where it closes none of the elements opened since HTML not known, it may close one
	// that HTML left open, and the browser be anywhere; in an HTML element, it ignores it.
	if (lost && isBoundary(name))
		now.next =
			left === open && open.every((e) => e.ns !== "html")
				? UNKNOWN
				: [{ open: left, text: null, tail: [], lost, past }];
	now.open = left;
}

/**
 * Reads what a template rendered: its elements, in each state the browser may be in. In a page's
 * check, HTML not known is taken to leave nothing open. `found` takes all its elements, where they
 * are asked for.
 */
export function read(
	rendered: Rendered,
	isPage: boolean,
	found?: FoundElements,
) {
	return new Reader(rendered, isPage, found).read();
}

class Reader {
	readonly #renderer: Renderer;
	readonly #isPage: boolean;
	readonly #found: FoundElements | undefined;
	/** The HTML without its marks. */
	readonly #clean: string;
	/** The marks in it, in the order of where they are. */
	readonly #inline: Mark[];
	readonly #root: Region;
	/** The elements with an id, by where the tag of each starts. */
	readonly #occurrences = new Map<number, Occurrence>();
	readonly #pending: Pending[] = [];
	/** The slots components are passed, by their numbers, and whether a component has rendered each. */
	readonly #given = new Map<
		number,
		{ items: Item[]; ctx: Walking; isPlaced: boolean }
	>();

	constructor(
		{ html, renderer }: Rendered,
		isPage: boolean,
		found: FoundElements | undefined,
	) {
		const { clean, inline, root } = regions(html);
		this.#renderer = renderer;
		this.#isPage = isPage;
		this.#found = found;
		this.#clean = clean;
		this.#inline = inline;
		this.#root = root;
	}

	read() {
		const { list } = this.#walk(
			this.#root.items,
			[{ open: [], text: null, tail: [], lost: false }],
			{
				maybe: [],
				raw: false,
				isOther: false,
				isPassed: false,
				forks: [],
				hole: -1,
				instances: [],
				// Nor is it known what a component is placed in.
				within: new Set(this.#found?.isPage ? [] : [undefined]),
			},
		);
		// In the order of the template: states read its parts in other orders.
		const all = [...this.#occurrences]
			.sort(([a], [b]) => a - b)
			.map(([, o]) => o);
		for (const o of all) {
			const renders = o.forks.map((f) =>
				(f.renders as Walked["keys"]).get(o.key),
			);
			o.conditional =
				o.spread ||
				o.partial.size > 0 ||
				o.maybe.length > 0 ||
				renders.some((isSure) => !isSure);
			const absences = [
				...o.maybe,
				...o.forks.filter((_, i) => renders[i] === undefined).map(absenceIn),
			];
			o.reasons =
				absences.length > 0
					? absences
					: [...(o.spread ? ["spread" as const] : []), ...o.partial];
		}
		return { all, list, pending: this.#pending };
	}

	#walk(items: Item[], states: State[], ctx: Walking): Walked {
		const walked: Walked = { states, keys: new Map(), list: [] };
		for (const item of items) {
			if (!("kind" in item)) this.#part(item, walked, ctx);
			else if (item.kind === "x")
				walked.states = this.#afterUnknown(walked.states, ctx);
			else if (item.kind === "t") {
				// Text not known, which Astro escapes, makes no markup, but may finish what is not.
				if (isUnfinished(walked.states)) walked.states = UNKNOWN;
			} else if (item.kind === "m")
				walked.states = this.#anyTimes(item, walked.states, ctx);
			else if (item.kind === "f") this.#fork(item, walked, ctx);
			else if (item.kind === "k") this.#component(item, walked, ctx);
			else if (item.kind === "q") this.#slot(item, walked);
			else this.#region(item, walked, ctx);
		}
		return walked;
	}

	/** A part of the HTML with no region in it. */
	#part(item: Span, walked: Walked, ctx: Walking) {
		const read: Reads = { ids: new Map(), elements: new Map() };
		const before = walked.states.length;
		walked.states = this.#tokenize(item, walked.states, ctx, read);
		for (const [e, times] of read.elements) e.isCertain &&= times >= before;
		for (const [o, times] of read.ids) {
			if (times < before) o.partial.add("unfinished");
			const isSure = !o.spread && o.partial.size === 0;
			join(walked.keys, [[o.key, isSure]]);
			if (isSure && o.params.length === 0 && !o.droppable && !o.past)
				walked.list.push(o);
		}
	}

	/** The states after HTML not known. */
	#afterUnknown(states: State[], { hole }: Walking): State[] {
		if (!this.#isPage || isUnfinished(states)) return UNKNOWN;
		// Of elements not where they are written, what `set:html` renders may leave some open.
		return this.#found && (this.#renderer.holes[hole] as Hole).isHtml
			? states.map((s) => ({ ...s, open: withAny(s.open) }))
			: states;
	}

	/**
	 * The states after what may render, which may render any number of times: it is read again in
	 * the states it leaves, until it leaves none it has not, or only the elements it left open each
	 * time open again. Each time it may close one more of the elements open before it; past that,
	 * what it leaves open keeps changing, and where the browser is after it the build does not
	 * decide.
	 */
	#anyTimes(region: Region, before: State[], ctx: Walking): State[] {
		const { items } = region;
		const innermost = before.map((s) => s.open.at(-1)?.at);
		const within = new Set([...ctx.within, ...innermost]);
		const maybe = {
			...ctx,
			maybe: [...ctx.maybe, absenceIn(region)],
			within,
		};
		const passes = Math.max(...before.map((s) => s.open.length)) + 1;
		let states = before;
		let entering = before;
		for (let pass = 1; ; pass++) {
			const seen = new Set(states.map((s) => JSON.stringify(s)));
			const fresh = distinct(this.#walk(items, entering, maybe).states).filter(
				(s) => !seen.has(JSON.stringify(s)),
			);
			states = [...states, ...fresh];
			if (fresh.every((s) => entering.some((e) => opensMore(s, e))))
				return states;
			if (pass === passes)
				return distinct([
					...states,
					...this.#walk(items, UNKNOWN, maybe).states,
					...UNKNOWN,
				]);
			entering = fresh;
		}
	}

	/** A `{…}` whose tests may go each way: what each way renders. */
	#fork(item: Region, walked: Walked, ctx: Walking) {
		const results = item.worlds.map((world) =>
			this.#walk(world, walked.states, {
				...ctx,
				forks: [...ctx.forks, item],
			}),
		);
		walked.states = distinct(results.flatMap((r) => r.states));
		const [first, ...others] = results.map((r) => r.keys);
		item.renders = new Map(
			[...(first as Walked["keys"])]
				.filter(([key]) => others.every((o) => o.has(key)))
				.map(([key, isSure]) => [
					key,
					isSure && others.every((o) => o.get(key)),
				]),
		);
		join(walked.keys, item.renders);
		walked.list.push(...fewest(results.map((r) => r.list)));
	}

	/**
	 * A component in the types: its own HTML, in which each slot it is passed is read where it
	 * renders it. What it is not seen to render may render anywhere. What starbindpage is told of a
	 * template alone is what holds whatever the component is.
	 */
	#component(item: Region, walked: Walked, ctx: Walking) {
		const [passed, own] = item.worlds as [Item[], Item[]];
		const before = walked.states;
		if (this.#found) {
			walked.states = this.#anyTimes({ ...item, items: passed }, UNKNOWN, ctx);
			return;
		}
		const slots = passed.filter((i) => "kind" in i && i.kind === "g");
		for (const { n, items } of slots as Region[])
			this.#given.set(n, {
				items,
				ctx: { ...ctx, isPassed: true, forks: [...ctx.forks, item] },
				isPlaced: false,
			});
		const { states, keys } = this.#walk(
			own,
			isUnfinished(before) ? UNKNOWN : before,
			{ ...ctx, isOther: true },
		);
		item.renders = keys;
		join(walked.keys, keys);
		const items = passed.filter(
			(i) => !slots.includes(i) || !this.#given.get((i as Region).n)?.isPlaced,
		);
		this.#anyTimes({ ...item, items }, UNKNOWN, ctx);
		// What it leaves unfinished, what follows it may finish.
		walked.states = states.every(isInMarkup)
			? distinct(states.map((s) => ({ ...s, past: true })))
			: UNKNOWN;
	}

	/** Where a component renders a slot it is passed. */
	#slot({ n }: Region, walked: Walked) {
		const given = this.#given.get(n) as {
			items: Item[];
			ctx: Walking;
			isPlaced: boolean;
		};
		given.isPlaced ||= walked.states.every(isInMarkup);
		const { states, keys } = this.#walk(given.items, walked.states, given.ctx);
		walked.states = states;
		join(walked.keys, keys);
	}

	/** A `{…}`, a component, a slot, or what `set:html` renders. */
	#region({ kind, n, items }: Region, walked: Walked, ctx: Walking) {
		const { states, keys, list } = this.#walk(items, walked.states, {
			...ctx,
			raw: kind === "r",
			hole: kind === "h" ? n : ctx.hole,
			instances: kind === "c" ? [...ctx.instances, n] : ctx.instances,
		});
		walked.states = states;
		join(walked.keys, keys);
		walked.list.push(...list);
	}

	/**
	 * Reads the tags of a part of the HTML in each state the browser may be in before it, and
	 * counts the states that read each element: the states it may be in after it.
	 */
	#tokenize(item: Span, before: State[], ctx: Walking, read: Reads): State[] {
		/** The states to go on in, by where in the part. */
		const reading = new Map([[item.from, before]]);
		const after: State[] = [];
		while (reading.size > 0) {
			const from = Math.min(...reading.keys());
			const states = reading.get(from) as State[];
			reading.delete(from);
			for (const state of states) {
				const left = this.#tokenizeIn({ from, to: item.to }, state, ctx, read);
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
	}

	/**
	 * The state the part leaves the browser in; or, after HTML not known, the states an end tag
	 * that may close what that HTML left open leaves it in, and where in the part it ends.
	 */
	#tokenizeIn(
		item: Span,
		state: State,
		ctx: Walking,
		read: Reads,
	): State | [State[], number] {
		const { open, text, lost, past } = state;
		const now: Reading = { open, text, lost, past, next: null, stray: null };
		/** The state at the part's end, with the parts that markup not finished spans. */
		const left = (tail: State["tail"]): State => ({
			open: now.open,
			text: now.text,
			tail,
			lost,
			past,
		});
		let at = item.from;
		if (state.tail.length > 0) {
			const spans: State["tail"] = [...state.tail, [item.from, item.to]];
			const finished = this.#finish(spans, now, ctx);
			if (finished === null) return left(spans);
			at = finished;
		}
		// The HTML up to the part's end: markup it ends in is read on with the part after it.
		const part = this.#clean.slice(0, item.to);
		for (;;) {
			if (now.next !== null) return [now.next, at];
			if (now.text !== null) {
				const close = textEnd(part, at, now.text);
				if (close >= item.to) {
					const begun = endTagStart(part, at, now.text);
					return left(begun === null ? [] : [[begun, item.to]]);
				}
				at = close;
				now.text = null;
			}
			const tag = nextTag(part, at, hasCdata(now.open));
			if (tag === null) return left([]);
			if (typeof tag === "number") return left([[tag, item.to]]);
			at = tag.next;
			this.#tag(tag, now, ctx, read);
		}
	}

	/**
	 * Reads on markup that parts before the last of `spans` leave unfinished: where in the last it
	 * ends; null if that does not finish it.
	 */
	#finish(spans: State["tail"], now: Reading, ctx: Walking): number | null {
		const [from, to] = spans.at(-1) as [number, number];
		const source = spans.map(([a, b]) => this.#clean.slice(a, b)).join("");
		// In an element whose content is text, the parts before may have begun its end tag; if
		// they did not, they are text.
		if (now.text !== null && textEnd(source, 0, now.text) === 0)
			now.text = null;
		if (now.text !== null)
			return endTagStart(source, 0, now.text) === 0 ? null : from;
		const markup = markupAt(source, 0, hasCdata(now.open));
		if (markup === null) return null;
		const at =
			to - source.length + (typeof markup === "number" ? markup : markup.next);
		// A tag a part before starts binds nothing.
		if (typeof markup !== "number") {
			const covered: State["tail"] = [...spans.slice(0, -1), [from, at]];
			this.#place(
				markup,
				covered.flatMap(([a, b]) => this.#marksIn(a, b)),
				(covered[0] as [number, number])[0],
				now,
				ctx,
			);
		}
		return at;
	}

	/** Reads a tag, and the element it makes, if it makes one. */
	#tag(tag: Tag, now: Reading, ctx: Walking, read: Reads) {
		const marks = this.#marksIn(tag.start, tag.next);
		const templates = now.open.filter(isTemplate);
		const template = templates.findLast((e) => !e.isOther);
		const placed = this.#place(tag, marks, tag.start, now, ctx);
		if (placed === null) return;
		if (this.#found && (now.stray !== null || placed.refusedIn === null)) {
			const { elements, isPage } = this.#found;
			const e =
				elements.get(tag.start) ?? this.#element(tag, placed, marks, ctx);
			elements.set(tag.start, e);
			count(read.elements, e);
			this.#settle(e, now);
			e.template ??= template?.at;
			// What a component is placed in may have the browser make none of it.
			e.isCertain &&= !now.lost && (isPage || !placed.droppable);
		}
		if (template !== undefined || ctx.raw || ctx.isOther) return;
		const o =
			this.#occurrences.get(tag.start) ??
			this.#occurrence(tag, placed, marks, ctx);
		if (o === null) return;
		this.#occurrences.set(tag.start, o);
		count(read.ids, o);
		// In a component, the elements it has around may have the browser make none of it, or put it
		// in no document: that is no error of this template.
		if (now.lost) o.partial.add("unknown");
		else if (
			templates.length > 0 ||
			placed.isOther ||
			(ctx.isPassed && placed.droppable && !/^(form|select)$/.test(placed.tag))
		)
			o.partial.add("around");
		o.past ||= ctx.isPassed || !!now.past;
		o.droppable ||= placed.droppable;
		o.refusedIn ??= placed.refusedIn;
		o.made ||= placed.refusedIn === null || !!placed.isOther;
		const domType = resolveDomType(placed.tag, placed.ns);
		if (!o.domTypes.includes(domType)) o.domTypes.push(domType);
	}

	/** Settles of an element what a state that reads it says of where it is. */
	#settle(e: Found, { open, stray }: Reading) {
		e.stray ??= stray;
		if (stray === null) {
			const now = open.filter((o) => o.isEnded).map((o) => this.#foundOf(o));
			e.ended = e.ended?.filter((o) => now.includes(o)) ?? now;
		}
		e.isInForm &&= isInForm(open);
	}

	/**
	 * Reads a tag, which starts at `from`: the elements open after it, and the element whose
	 * content is text it opens.
	 */
	#place(
		tag: Tag,
		marks: Mark[],
		from: number,
		now: Reading,
		ctx: Walking,
	): Placed | null {
		if (tag.isEnd) {
			close(tag.name, now);
			return null;
		}
		const attrs = this.#attributesOf(tag, marks);
		const written = this.#found
			? { at: from, ...this.#strayed(tag, attrs, marks, now, ctx) }
			: { isOther: ctx.isOther || undefined };
		const placed = start(now.open, tag.name, attrs, tag.selfClosing, written);
		now.open = placed.open;
		if (holdsText(placed)) now.text = placed.tag;
		return placed;
	}

	/** What the browser does of an element it does not leave where it is written. */
	#strayed(
		tag: Tag,
		attrs: Map<string, string | null>,
		marks: Mark[],
		now: Reading,
		{ within }: Walking,
	): Pick<Written, "stray"> {
		const { open, lost } = now;
		const last = open.findLastIndex((e) => isAny(e) || within.has(e.at));
		const isKnown = last === -1 && !lost && !within.has(undefined);
		const strayed = strays(
			open,
			tag.name,
			this.#isSure("type", tag, marks) ? attrs.get("type") : null,
			isKnown ? null : last + 1,
		);
		const from = strayed?.from && this.#foundOf(strayed.from);
		now.stray = null;
		if (strayed === null || from === undefined) return {};
		const { how } = strayed;
		if (how === "ends")
			now.open = ended(open, open.indexOf(strayed.from as OpenElement));
		// HTML may leave out the end tag of the last element `set:html` renders.
		if (how !== "ends" || !(from as Found).isRaw) now.stray = { how, from };
		return { stray: how };
	}

	/** The index of the first mark after `at`. */
	#firstAfter(at: number): number {
		let low = 0;
		let high = this.#inline.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if ((this.#inline[mid] as Mark).at > at) high = mid;
			else low = mid + 1;
		}
		return low;
	}

	#marksIn(from: number, to: number): Mark[] {
		return this.#inline.slice(this.#firstAfter(from), this.#firstAfter(to - 1));
	}

	/** The mark of an element written in a template: the only one where a tag starts. */
	#siteOf(tag: Tag): Mark | undefined {
		return this.#marksIn(tag.start - 1, tag.start + 1)[0];
	}

	/** Whether a mark in a tag is of a spread not known. */
	#isSpread(m: Mark): boolean {
		return m.kind === "u" && this.#renderer.holes[m.n]?.attribute === null;
	}

	/**
	 * Whether a tag may have attributes not known: of one that a value names, `s` marks a spread,
	 * and `a` that Astro is not given all.
	 */
	#mayHaveMore(marks: Mark[]): boolean {
		return marks.some((m) => this.#isSpread(m) || "sa".includes(m.kind));
	}

	/**
	 * Whether the browser has an attribute of a name as the tag has it, or none, whatever a spread
	 * not known gives: it keeps the first of a name. In a tag that a value names, whose attributes
	 * Astro renders from an object, a spread may give any in its place.
	 */
	#isSure(name: string, tag: Tag, marks: Mark[]): boolean {
		const { start } = tag.attrs.find((a) => a.name === name) ?? {};
		return start === undefined
			? !this.#mayHaveMore(marks)
			: !marks.some(
					(m) => m.kind === "s" || (this.#isSpread(m) && m.at < start),
				);
	}

	/** The id of a tag that is rendered from a value; null for one written in HTML. */
	#idOf(tag: Tag, marks: Mark[]): RenderedId | null {
		const id = tag.attrs.find((a) => a.name === "id");
		if (id === undefined || id.text === null) return null;
		const to = id.start + id.text.length;
		// The first `id` is the one the browser keeps: no other is before it.
		const v = marks.find((m) => m.kind === "v" && m.at <= to);
		return v === undefined ? null : (this.#renderer.ids[v.n] as RenderedId);
	}

	/** A tag's attributes as the parser keeps them, and those a mark in it sets at run time. */
	#attributesOf(tag: Tag, marks: Mark[]): Map<string, string | null> {
		const attrs = new Map<string, string | null>(
			tag.attrs.map((a) => [a.name, a.text === null ? "" : unquote(a.text)]),
		);
		for (const m of marks) {
			const name = m.kind === "u" ? this.#renderer.holes[m.n]?.attribute : null;
			if (name && !attrs.has(name)) attrs.set(name, null);
		}
		return attrs;
	}

	/** The module that writes an element, and where in its source; `hole`: for one not at a site. */
	#writtenAt(site: Mark | undefined, hole: number) {
		if (site !== undefined) {
			const origin = this.#renderer.sites[site.n] as Site;
			return { module: origin.module, at: sourceElement(origin) as number };
		}
		const { module, at } = this.#renderer.holes[hole] as Hole;
		return {
			module,
			at: compiledOf(module).positions.segmentBefore(at).source,
		};
	}

	/** An open element, as it was read; undefined for one of HTML not known, or in several parts. */
	#foundOf(e: OpenElement): Found | undefined {
		return this.#found?.elements.get(e.at as number);
	}

	/** The occurrence of an element with an id, if it is bound. */
	#occurrence(
		tag: Tag,
		placed: Placed,
		marks: Mark[],
		ctx: Walking,
	): Occurrence | null {
		const id = tag.attrs.find((a) => a.name === "id");
		if (id === undefined || id.text === null) return null;
		// A spread before its id may set the id the browser keeps.
		if (marks.some((m) => this.#isSpread(m) && m.at < id.start)) return null;
		const site = this.#siteOf(tag);
		const value = this.#idOf(tag, marks);
		const { module, at } = this.#writtenAt(site, value?.hole ?? ctx.hole);
		const { positions } = compiledOf(module);
		const lines =
			linesToId(module, at) ??
			this.#clean.slice(tag.start, id.start).split("\n").length - 1;
		const written = unquote(id.text);
		// An id written in HTML, as one of a value is in the table: `&` may start a character
		// reference, which this does not read.
		if (written.includes("&")) {
			this.#pending.push({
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
		const expression: Node | null =
			value?.hole === null || value === null
				? null
				: (this.#renderer.holes[value.hole] as Hole).expression;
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
			spread: marks.some((m) => m.kind === "s"),
			maybe: ctx.maybe,
			forks: ctx.forks,
			partial: new Set(),
			past: false,
			conditional: false,
			reasons: [],
			module,
			at,
			lines,
			instances: ctx.instances,
			droppable: false,
			refusedIn: null,
			made: false,
		};
	}

	/**
	 * An element as it is first read; each state that reads it then settles `isInForm`,
	 * `template`, `isCertain`, `stray` and `ended`.
	 */
	#element(tag: Tag, placed: Placed, marks: Mark[], ctx: Walking): Found {
		const site = this.#siteOf(tag);
		const id = this.#idOf(tag, marks);
		const attributes = new Map(
			[...this.#attributesOf(tag, marks)].map(([name, text]) => [
				name.toLowerCase(),
				// `&` may start a character reference, which this does not read.
				text?.includes("&") ? null : text,
			]),
		);
		if (id !== null)
			attributes.set("id", PARAM.test(id.value) ? null : asRead(id.value));
		for (const { name } of tag.attrs)
			if (!this.#isSure(name, tag, marks)) attributes.set(name, null);
		return {
			tag: placed.tag,
			isHtml: placed.ns === "html",
			attributes,
			mayHaveMore: this.#mayHaveMore(marks),
			isInForm: true,
			template: undefined,
			isCertain: ctx.maybe.length === 0 && ctx.forks.length === 0,
			isRaw: ctx.raw,
			stray: null,
			ended: null,
			...this.#writtenAt(site, ctx.hole),
		};
	}
}
