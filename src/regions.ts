// Rendered HTML → without its marks, with the parts of it that they are around.

import { MARK } from "./marks.ts";

/** A mark in the rendered HTML, where it is once the marks are taken out. */
export interface Mark {
	kind: string;
	n: number;
	at: number;
}

/** A part of the HTML, without its marks. */
export interface Span {
	from: number;
	to: number;
}

/**
 * What renders around a part of the HTML: a `{…}`, the ways it may go, a component, a slot it is
 * passed. In the types a component has two: what it is passed, and its own HTML, with the places of
 * its slots.
 */
export interface Region {
	kind: string;
	/** For what may not render, a fork or a component: why what is in it may not (`ABSENCES`). */
	n: number;
	items: Item[];
	worlds: Item[][];
	/**
	 * For a fork: the ids every way it may go renders; for a component, those it renders. With each,
	 * whether the browser has its element for certain.
	 */
	renders?: Map<string, boolean>;
}

export type Item = Span | Region;

/** The HTML without its marks, the marks in it, and the regions they make. */
export function regions(html: string) {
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
		if ("hfmrckg".includes(kind)) {
			flush();
			const region: Region = { kind, n, items: [], worlds: [] };
			top.items.push(region);
			stack.push(region);
		} else if ("xtq".includes(kind)) {
			flush();
			top.items.push({ kind, n, items: [], worlds: [] });
		} else if (kind === "w") {
			flush();
			top.worlds.push(top.items);
			top.items = [];
		} else if ("HFMRCKG".includes(kind)) {
			flush();
			if (kind === "F" || kind === "K") top.worlds.push(top.items);
			stack.pop();
		} else inline.push({ kind, n, at: clean.length });
	}
	clean += html.slice(last);
	flush();
	return { clean, inline, root };
}
