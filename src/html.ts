// How the browser's HTML parser reads markup: the tags of a text, and the element each
// start tag makes, in the namespace the open elements give it.

import type { Namespace } from "./dom-types.ts";

/** The parts of a table, which the parser ignores outside one. */
const TABLE_PARTS = [
	"caption",
	"col",
	"colgroup",
	"tbody",
	"thead",
	"tfoot",
	"tr",
	"td",
	"th",
];

/**
 * HTML elements whose start tag the browser's parser may make no element of, by the elements
 * open around it (the HTML standard's "in body" insertion mode), which include those of the page
 * a component is placed in: an id on one renders twice for certain only where the elements the
 * template opens around it keep it (`keeps`).
 */
const DROPPABLE: ReadonlySet<string> = new Set([
	...TABLE_PARTS,
	// Ignored in the body.
	"head",
	"frame",
	// Ignored once the body has content.
	"frameset",
	// A second one makes no element: it gives the first the attributes it lacks.
	"html",
	"body",
	// Ignored while a form is open: one the page opens may be, around anything the template opens.
	"form",
	// Closes the select it is in, and makes no element.
	"select",
]);

/**
 * Elements that end the scope the parser looks for a `<select>` in, as Chromium does (the HTML
 * standard's "has an element in scope"), but those in a table and those whose content is not in
 * the document (`<html>`, `<template>`): a `<select>` the page opens is not found past one.
 */
const SCOPE_ENDS: Readonly<Record<Namespace, ReadonlySet<string>>> = {
	html: new Set(["applet", "marquee", "object", "table"]),
	mathml: new Set(["mi", "mo", "mn", "ms", "mtext", "annotation-xml"]),
	svg: new Set(["foreignObject", "desc", "title"]),
};

/**
 * Whether the elements the template opens around a droppable element keep it wherever the
 * component is placed: a part of a table, a `<table>` (which the parser always makes); a
 * `<select>`, an element nearer than any `<select>` that ends the scope it is looked for in.
 */
function keeps(around: OpenElements, tag: string): boolean {
	if (tag === "select") {
		const nearest = around.findLast(
			(e) =>
				SCOPE_ENDS[e.ns].has(e.tag) || (e.ns === "html" && e.tag === "select"),
		);
		return nearest !== undefined && nearest.tag !== "select";
	}
	return (
		TABLE_PARTS.includes(tag) &&
		around.some((e) => e.ns === "html" && e.tag === "table")
	);
}

/** The browser's input stream reads CR and CRLF as LF, and NUL in an attribute as U+FFFD. */
export function asRead(text: string): string {
	return text.replace(/\r\n?/g, "\n").replaceAll("\0", "\uFFFD");
}

/** An element the parser has open. */
interface OpenElement {
	/** The tag name the element has: `div`, `foreignObject`. */
	tag: string;
	ns: Namespace;
	/**
	 * How a start tag in it is parsed, for SVG and MathML elements that take HTML:
	 * `html`, as HTML (`<foreignObject>`); `text`, as HTML but `<mglyph>` and `<malignmark>`
	 * (`<mi>`); `annotation`, as MathML but `<svg>` (`<annotation-xml>`).
	 */
	takes: "html" | "text" | "annotation" | null;
}

/** The open elements, outermost first. Below them is the HTML element the template is in. */
export type OpenElements = readonly OpenElement[];

/**
 * What a start tag makes: the element's tag name and namespace, the open elements after it, and
 * whether the parser may make no element of it, as the page it is placed in decides.
 */
export interface Placed {
	tag: string;
	ns: Namespace;
	open: OpenElements;
	droppable: boolean;
}

/** SVG tag names the parser gives their case, by their lower case. */
const SVG_TAG_NAMES = new Map(
	"altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform clipPath feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef linearGradient radialGradient textPath"
		.split(" ")
		.map((tag) => [tag.toLowerCase(), tag]),
);

/** HTML tags that end SVG and MathML (`<font>` with these attributes). */
const BREAKOUT_TAGS = new Set(
	"b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var".split(
		" ",
	),
);
const FONT_BREAKOUT_ATTRS = ["color", "face", "size"];

/** Whether an HTML start tag ends SVG and MathML, which so never hold an element made by one. */
export function isBreakout(
	tag: string,
	attrs: ReadonlyMap<string, string | null>,
): boolean {
	return (
		BREAKOUT_TAGS.has(tag) ||
		(tag === "font" && FONT_BREAKOUT_ATTRS.some((a) => attrs.has(a)))
	);
}

/**
 * The open elements once a tag has ended the SVG and MathML elements up to one whose content is
 * HTML. MathML that HTML not known left open (an element with no name) may be such an element:
 * `<mi>`.
 */
function leave(open: OpenElements): OpenElements {
	const kept = open.findLastIndex(
		(e) => e.ns === "html" || e.takes === "html" || e.takes === "text",
	);
	return [
		...open.slice(0, kept + 1),
		...open
			.slice(kept + 1)
			.filter((e) => e.tag === "" && e.ns === "mathml")
			.map((e) => ({ ...e, takes: "text" as const })),
	];
}

/** HTML elements the parser closes as it makes them. */
const VOID_ELEMENTS = new Set(
	"area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr".split(
		" ",
	),
);

/** HTML elements whose content is text: up to their end tag, or to the end for `<plaintext>`. */
const TEXT_CONTENT = new Set([
	"script",
	"style",
	"textarea",
	"title",
	"iframe",
	"xmp",
	"noembed",
	"noframes",
	"noscript",
	"plaintext",
]);

/** Whether the element's content is text. */
export function holdsText(element: Placed): boolean {
	return element.ns === "html" && TEXT_CONTENT.has(element.tag);
}

/** Whether the element is a `<template>`, whose content is not in the document. */
export function isTemplate(element: Placed | OpenElement): boolean {
	return element.ns === "html" && element.tag === "template";
}

function takes(
	tag: string,
	ns: Namespace,
	attrs: ReadonlyMap<string, string | null>,
): OpenElement["takes"] {
	if (ns === "svg")
		return tag === "foreignObject" || tag === "desc" || tag === "title"
			? "html"
			: null;
	if (["mi", "mo", "mn", "ms", "mtext"].includes(tag)) return "text";
	if (tag !== "annotation-xml") return null;
	const encoding = attrs.get("encoding")?.toLowerCase();
	return encoding === "text/html" || encoding === "application/xhtml+xml"
		? "html"
		: "annotation";
}

/** Whether a start tag in this element is parsed as HTML. */
function takesHtml(element: OpenElement | undefined, tag: string): boolean {
	if (element === undefined || element.ns === "html") return true;
	switch (element.takes) {
		case "html":
			return true;
		case "text":
			return tag !== "mglyph" && tag !== "malignmark";
		case "annotation":
			return tag === "svg";
		default:
			return false;
	}
}

/**
 * The element a start tag makes. `tag` is in lower case, and `attrs` maps the names of its
 * attributes, in lower case, to their values as written (null when set at run time).
 */
export function start(
	open: OpenElements,
	tag: string,
	attrs: ReadonlyMap<string, string | null>,
	selfClosing: boolean,
): Placed {
	let rest = open;
	const current = open.at(-1);
	if (!takesHtml(current, tag)) {
		const { ns } = current as OpenElement;
		if (!isBreakout(tag, attrs)) {
			const name = ns === "svg" ? (SVG_TAG_NAMES.get(tag) ?? tag) : tag;
			const element = { tag: name, ns, takes: takes(name, ns, attrs) };
			return {
				tag: name,
				ns,
				open: selfClosing ? open : [...open, element],
				droppable: false,
			};
		}
		rest = leave(open);
	}
	const ns: Namespace =
		tag === "svg" ? "svg" : tag === "math" ? "mathml" : "html";
	const droppable = DROPPABLE.has(tag) && !keeps(rest, tag);
	const around = ns === "html" ? closeSame(rest, tag) : rest;
	// A form or a select is made but in another of its name; the rest of these is not in a body.
	const isMade =
		!droppable || (/^(form|select)$/.test(tag) && !isOpen(rest, tag));
	const closed =
		ns === "html" ? VOID_ELEMENTS.has(tag) || !isMade : selfClosing;
	const element = { tag, ns, takes: null };
	return {
		tag,
		ns,
		open: closed ? around : [...around, element],
		droppable,
	};
}

/** Whether an HTML element of this name is open, in the `<template>` the parser is in. */
function isOpen(open: OpenElements, tag: string): boolean {
	const i = open.findLastIndex(
		(e) => isTemplate(e) || (e.ns === "html" && e.tag === tag),
	);
	return open[i]?.tag === tag;
}

/** HTML elements that do not nest: the start tag of one closes another it is in. */
const NOT_NESTED = new Set(["a", "button", "option", "select"]);

/** The open elements once an HTML start tag has closed the element of its name it does not nest in. */
function closeSame(open: OpenElements, tag: string): OpenElements {
	if (!NOT_NESTED.has(tag)) return open;
	const i = open.findLastIndex(
		(e) =>
			SCOPE_ENDS[e.ns].has(e.tag) ||
			isTemplate(e) ||
			(e.ns === "html" && e.tag === tag),
	);
	if (open[i]?.tag === tag) return open.slice(0, i);
	if (tag !== "a") return open;
	// An `<a>` out of that scope is closed too, and those opened in it stay open.
	const a = open.findLastIndex(
		(e) => e.ns === "html" && (e.tag === "a" || KEEPS_A.has(e.tag)),
	);
	return open[a]?.tag === "a" ? open.toSpliced(a, 1) : open;
}

/** HTML elements in which an `<a>` closes none around them. */
const KEEPS_A = new Set(
	"applet marquee object template caption td th".split(" "),
);

/**
 * The open elements after an end tag, `tag` in lower case. Among SVG and MathML elements it
 * closes the nearest of that name, and `</p>` and `</br>` end them as an HTML start tag does; in
 * HTML, the nearest HTML element of that name, as in markup whose end tags match its start
 * tags, but none around the `<template>` it is in.
 */
export function end(before: OpenElements, tag: string): OpenElements {
	const open = tag === "p" || tag === "br" ? leave(before) : before;
	for (let i = open.length - 1; i >= 0; i--) {
		const element = open[i] as OpenElement;
		if (element.ns === "html") break;
		if (element.tag.toLowerCase() === tag) return open.slice(0, i);
	}
	const i = open.findLastIndex(
		(e) => isTemplate(e) || (e.ns === "html" && e.tag === tag),
	);
	return open[i]?.tag === tag ? open.slice(0, i) : open;
}

/**
 * Whether an end tag, `tag` in lower case, is of an element whose content is in another
 * namespace than what is around it: `<svg>`, `<math>`, and those in them whose content is HTML.
 */
export function isBoundary(tag: string): boolean {
	return (
		tag === "svg" ||
		tag === "math" ||
		SCOPE_ENDS.svg.has(SVG_TAG_NAMES.get(tag) ?? tag) ||
		SCOPE_ENDS.mathml.has(tag)
	);
}

/** An attribute of a tag. */
interface TagAttribute {
	/** In lower case. */
	name: string;
	/** The value as written, quotes included; null when there is none. */
	text: string | null;
	/** Where the value, or else the name, starts. */
	start: number;
}

export interface Tag {
	/** Where the tag starts, at its `<`. */
	start: number;
	/** In lower case. */
	name: string;
	isEnd: boolean;
	/** The first attribute of each name, as the parser keeps it. */
	attrs: TagAttribute[];
	selfClosing: boolean;
	/** Where the text after the tag starts. */
	next: number;
}

function isSpace(c: string | undefined): boolean {
	return c === " " || c === "\n" || c === "\t" || c === "\f" || c === "\r";
}

const COMMENT_END = /--!?>/g;

/**
 * Where the text after `<!…` starts: a comment, a CDATA section, or up to `>`; null when the
 * text ends in it.
 */
function skipDeclaration(
	text: string,
	at: number,
	cdata: boolean,
): number | null {
	if (text.startsWith("<!--", at)) {
		// `<!-->` and `<!--->` are whole comments.
		const abrupt = /^-?>/.exec(text.slice(at + 4, at + 6));
		if (abrupt !== null) return at + 4 + abrupt[0].length;
		COMMENT_END.lastIndex = at + 4;
		const close = COMMENT_END.exec(text);
		return close === null ? null : close.index + close[0].length;
	}
	if (cdata && text.startsWith("<![CDATA[", at)) {
		const close = text.indexOf("]]>", at + 9);
		return close < 0 ? null : close + 3;
	}
	return skipPast(text, at);
}

/** Where the text after the next `>` starts; null when there is none. */
function skipPast(text: string, at: number): number | null {
	const i = text.indexOf(">", at);
	return i < 0 ? null : i + 1;
}

/** The tag whose name starts at `nameAt`; null when the text ends in it. */
function readTag(text: string, nameAt: number, isEnd: boolean): Tag | null {
	let j = nameAt;
	while (
		j < text.length &&
		!isSpace(text[j]) &&
		!"/>".includes(text[j] as string)
	)
		j++;
	const name = text.slice(nameAt, j).toLowerCase();
	const attrs: TagAttribute[] = [];
	let selfClosing = false;
	for (;;) {
		while (isSpace(text[j])) j++;
		const c = text[j];
		if (c === undefined) return null;
		if (c === ">")
			return {
				start: nameAt - (isEnd ? 2 : 1),
				name,
				isEnd,
				attrs,
				selfClosing,
				next: j + 1,
			};
		if (c === "/") {
			j++;
			selfClosing = text[j] === ">";
			continue;
		}
		// The first character of a name may be `=`.
		const nameStart = j++;
		while (
			j < text.length &&
			!isSpace(text[j]) &&
			!"/>=".includes(text[j] as string)
		)
			j++;
		const attrName = text.slice(nameStart, j).toLowerCase();
		while (isSpace(text[j])) j++;
		let value: string | null = null;
		let valueStart = nameStart;
		if (text[j] === "=") {
			j++;
			while (isSpace(text[j])) j++;
			valueStart = j;
			const quote = text[j];
			if (quote === '"' || quote === "'") {
				const close = text.indexOf(quote, j + 1);
				if (close < 0) return null;
				j = close + 1;
			} else
				while (j < text.length && !isSpace(text[j]) && text[j] !== ">") j++;
			value = text.slice(valueStart, j);
		}
		if (!attrs.some((a) => a.name === attrName))
			attrs.push({ name: attrName, text: value, start: valueStart });
	}
}

/**
 * The markup at `at`, a `<`, read as the browser reads markup outside an element whose
 * content is text: a tag; else where the text after it starts, past a comment, a doctype, a
 * CDATA section with `cdata` (in SVG and MathML), or the `<` when it is text; null when the
 * text ends in it, as text that follows it may finish it.
 */
export function markupAt(
	text: string,
	at: number,
	cdata: boolean,
): Tag | number | null {
	const next = text[at + 1];
	if (next === undefined) return null;
	if (next === "!") return skipDeclaration(text, at, cdata);
	if (next === "?") return skipPast(text, at);
	const isEnd = next === "/";
	const nameAt = isEnd ? at + 2 : at + 1;
	if (/[A-Za-z]/.test(text.slice(nameAt, nameAt + 1)))
		return readTag(text, nameAt, isEnd);
	// `</>` is dropped, and `</` before anything but a letter starts a comment up to `>`;
	// `<` before anything but a letter is text.
	return isEnd ? skipPast(text, nameAt) : nameAt;
}

/**
 * The next tag in `text` from `from` ([markupAt]); where markup the text ends in starts; null
 * when there is neither.
 */
export function nextTag(
	text: string,
	from: number,
	cdata: boolean,
): Tag | number | null {
	let at = from;
	for (;;) {
		at = text.indexOf("<", at);
		if (at < 0) return null;
		const markup = markupAt(text, at, cdata);
		if (markup === null) return at;
		if (typeof markup !== "number") return markup;
		at = markup;
	}
}

/** Where the text content of an element ends: at its end tag, or at the end. */
export function textEnd(text: string, from: number, tag: string): number {
	if (tag === "plaintext") return text.length;
	const close = new RegExp(`</${tag}[\\t\\n\\f\\r />]`, "gi");
	close.lastIndex = from;
	return close.exec(text)?.index ?? text.length;
}

/**
 * Where an end tag of the element whose content the text from `from` is may start, at the
 * text's end, as text that follows it may finish it; null when there is none.
 */
export function endTagStart(
	text: string,
	from: number,
	tag: string,
): number | null {
	const at = text.lastIndexOf("<");
	if (tag === "plaintext" || at < from) return null;
	return `</${tag}`.startsWith(text.slice(at).toLowerCase()) ? at : null;
}
