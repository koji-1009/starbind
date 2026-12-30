// Where the browser's parser may be at a point of a template's HTML.

import type { OpenElement, OpenElements } from "./html.ts";

/**
 * Where the browser's parser is at a point of the template: the elements open, the element
 * whose content is text it is in, and the parts of the HTML that markup not finished yet spans
 * (what `set:html` renders may leave a comment or a tag unfinished).
 */
export interface State {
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
export const UNKNOWN: State[] = [
	[],
	[{ tag: "", ns: "svg" as const, takes: null }],
	[{ tag: "", ns: "mathml" as const, takes: null }],
].map((open) => ({ open, text: null, tail: [], lost: true }));

/** Whether an open element stands for any, as in `UNKNOWN`. */
export const isAny = (e: OpenElement | undefined) => e?.tag === "";

/** The open elements with one that stands for those that HTML not known may leave open in them. */
export function withAny(open: OpenElements): OpenElements {
	const last = open.at(-1);
	if (isAny(last)) return open;
	const { ns, takes } = last ?? { ns: "html" as const, takes: null };
	return [...open, { tag: "", ns, takes }];
}

export function distinct(states: State[]): State[] {
	return [
		...new Map(states.map((state) => [JSON.stringify(state), state])).values(),
	];
}

/** Whether markup is not finished in one of some states. */
export const isUnfinished = (states: State[]) =>
	states.some((s) => s.tail.length > 0);

/**
 * The states where what another template writes starts or ends: of the elements open, those of SVG
 * and MathML, which decide the namespace of what follows. No HTML element, which is the other
 * template's, or may be. What follows may not render, as after HTML not known.
 */
export const across = (states: State[]): State[] =>
	isUnfinished(states) || states.some((s) => s.text !== null)
		? UNKNOWN
		: distinct(
				states.map(({ open }) => ({
					open: open.filter((e) => e.ns !== "html"),
					text: null,
					tail: [],
					lost: true,
				})),
			);

/** Whether a state is another, or another with more elements open after the same ones. */
export function opensMore(state: State, other: State): boolean {
	const rest = (s: State) => JSON.stringify([s.text, s.tail, s.lost]);
	return (
		rest(state) === rest(other) &&
		JSON.stringify(state.open.slice(0, other.open.length)) ===
			JSON.stringify(other.open)
	);
}
