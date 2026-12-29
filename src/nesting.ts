// Whether the browser's HTML parser leaves an element where a template writes it: in the element
// around it.

import {
	BREAKOUT_TAGS,
	type OpenElement,
	type OpenElements,
	refusing,
	SCOPE_ENDS,
	TABLE_PARTS,
	takesHtml,
} from "./html.ts";

/** Why an element is not in the one it is written in. */
export interface Stray {
	/** What the browser does: `ends` that one, `moves` it before the table, or makes none of it. */
	how: "ends" | "moves" | "drops";
	/** The element it is not in; null for a part of a table with nothing around it. */
	from: OpenElement | null;
}

/** Elements whose start tag ends a `<p>`. */
const ENDS_P: ReadonlySet<string> = new Set([
	"address",
	"article",
	"aside",
	"blockquote",
	"center",
	"dd",
	"details",
	"dialog",
	"dir",
	"div",
	"dl",
	"dt",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"form",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"header",
	"hgroup",
	"hr",
	"li",
	"main",
	"menu",
	"nav",
	"ol",
	"p",
	"pre",
	"search",
	"section",
	"summary",
	"table",
	"ul",
]);

/** Elements around which no `<li>`, `<dt>` or `<dd>` is ended by one in them. */
const HOLDS_ITEMS: ReadonlySet<string> = new Set([
	"applet",
	"article",
	"aside",
	"blockquote",
	"button",
	"caption",
	"center",
	"dd",
	"details",
	"dir",
	"dl",
	"dt",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"form",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"header",
	"hgroup",
	"li",
	"main",
	"marquee",
	"menu",
	"nav",
	"object",
	"ol",
	"pre",
	"search",
	"section",
	"select",
	"summary",
	"table",
	"td",
	"template",
	"th",
	"ul",
]);

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
/** What a `<select>` holds side by side: each ends the one before it, and what that leaves open. */
const CHOICES = ["option", "optgroup", "hr"];

/** The parts of a table that may be in each element of one; the browser makes those left out. */
const IN_TABLE: Readonly<Record<string, readonly string[]>> = {
	table: TABLE_PARTS,
	thead: ["tr", "td", "th"],
	tbody: ["tr", "td", "th"],
	tfoot: ["tr", "td", "th"],
	tr: ["td", "th"],
};

const isHtml = (e: OpenElement, ...tags: string[]) =>
	e.ns === "html" && tags.includes(e.tag);

/** Whether the browser looks for no element to end past this one. */
const endsScope = (e: OpenElement) =>
	SCOPE_ENDS[e.ns].has(e.tag) || isHtml(e, "caption", "td", "th", "select");

/**
 * The elements a next one is in as the browser has them, of those open as the templates write them:
 * without those one of them is not in, those it makes none of, and a `<form>` in a table, which it
 * makes, and ends at once.
 */
function around(open: OpenElements): OpenElement[] {
	const inside: OpenElement[] = [];
	/** Where the tag of the element starts up to which the last one ends those around it. */
	let leaves: number | undefined;
	for (const e of open.toReversed()) {
		if (leaves !== undefined && (e.at as number) >= leaves) continue;
		if (e.stray?.how === "drops") continue;
		inside.unshift(e);
		// The table stays open around one moved before it.
		if (e.stray?.how === "ends") leaves = e.stray.leaves;
	}
	return inside.filter(
		(e, i) =>
			!(
				isHtml(e, "form") &&
				isHtml(inside[i - 1] ?? e, ...Object.keys(IN_TABLE))
			),
	);
}

/**
 * Why the browser does not leave an element where it is written; null where it does, or may. `attrs`
 * as for `start`.
 */
export function strays(
	open: OpenElements,
	tag: string,
	attrs: ReadonlyMap<string, string | null>,
): Stray | null {
	const inside = around(open);
	const current = inside.at(-1);
	const ends = (at: number): Stray => ({
		how: "ends",
		from: inside[at] as OpenElement,
	});
	/** Where the last element of these tags is, unless one after it is an `until`; -1 for none. */
	const last = (tags: string[], until: (e: OpenElement) => boolean) => {
		const at = inside.findLastIndex((e) => isHtml(e, ...tags) || until(e));
		return at !== -1 && isHtml(inside[at] as OpenElement, ...tags) ? at : -1;
	};

	if (!takesHtml(current, tag))
		return BREAKOUT_TAGS.has(tag)
			? ends(
					inside.findLastIndex(
						(e) => e.ns === "html" || e.takes === "html" || e.takes === "text",
					) + 1,
				)
			: null;
	const isPart = TABLE_PARTS.includes(tag);
	// In one that is not where it is written either, the parser may read these as in a table still.
	if (
		(isPart || ["form", "input", "select", "table"].includes(tag)) &&
		open.findLastIndex((e) => e.stray !== undefined) >
			open.findLastIndex(
				(e) =>
					e.stray === undefined &&
					isHtml(e, "caption", "table", "td", "template", "th"),
			)
	)
		return null;
	const refused = refusing(open, tag);
	if (
		refused !== -1 &&
		(tag === "select" ||
			// In a `<template>`, the browser makes a form in a form.
			(tag === "form" && !inside.some((e) => isHtml(e, "template"))))
	)
		return { how: "drops", from: open[refused] as OpenElement };

	const parts = current?.ns === "html" ? IN_TABLE[current.tag] : undefined;
	if (current !== undefined && parts !== undefined) {
		if (parts.includes(tag)) return null;
		if (["script", "style", "template", "form"].includes(tag)) return null;
		const type = attrs.get("type");
		if (tag === "input" && (type === null || type?.toLowerCase() === "hidden"))
			return null;
		if (!isPart && tag !== "table") return { how: "moves", from: current };
		if (tag === "tr") return ends(inside.length - 1);
		// A table ends the one it is in, and another part the part of it that is outermost.
		const table = inside.findLastIndex((e) => isHtml(e, "table", "template"));
		const isTable =
			table !== -1 && isHtml(inside[table] as OpenElement, "table");
		return ends(tag === "table" && isTable ? table : table + 1);
	}
	if (current !== undefined && isHtml(current, "colgroup"))
		return tag === "col" || tag === "template" ? null : ends(inside.length - 1);
	if (isPart) {
		if (current === undefined) return { how: "drops", from: null };
		if (isHtml(current, "template")) return null;
		const cell = last(["caption", "td", "th"], (e) =>
			isHtml(e, "table", "template"),
		);
		return cell === -1 ? { how: "drops", from: current } : ends(cell);
	}

	/** The elements that the tag ends, by where they are. */
	const ended = [
		ENDS_P.has(tag)
			? last(["p"], (e) => endsScope(e) || isHtml(e, "button"))
			: -1,
	];
	const holdsItems = (e: OpenElement) =>
		e.ns !== "html" || HOLDS_ITEMS.has(e.tag);
	if (tag === "a" || tag === "button") ended.push(last([tag], endsScope));
	else if (tag === "li") ended.push(last(["li"], holdsItems));
	else if (tag === "dt" || tag === "dd")
		ended.push(last(["dt", "dd"], holdsItems));
	else if (tag === "input") ended.push(last(["select"], endsScope));
	else if (HEADINGS.includes(tag)) ended.push(last(HEADINGS, () => true));
	else if (CHOICES.includes(tag)) {
		if (last(["select"], endsScope) !== -1)
			ended.push(afterChoices(inside, tag));
		else if (tag !== "hr") ended.push(last(["option"], () => true));
	}
	const found = ended.filter((at) => at !== -1);
	return found.length === 0 ? null : ends(Math.min(...found));
}

/** Where the first is of the innermost elements that one of the `CHOICES` ends; -1 for none. */
function afterChoices(inside: OpenElement[], tag: string): number {
	const at =
		inside.findLastIndex(
			(e) =>
				!isHtml(e, "dd", "dt", "li", "option", "p") &&
				(tag === "option" || !isHtml(e, "optgroup")),
		) + 1;
	return at === inside.length ? -1 : at;
}
