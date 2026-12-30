// Which elements the browser does not leave where a template writes them: beside Chromium, for each
// tag in each other, and what starbindpage reports of them.

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	end,
	ended,
	type OpenElement,
	type OpenElements,
	start,
} from "../src/html.ts";
import { strays } from "../src/nesting.ts";
import { project } from "./project.ts";

const astro = await project();
let browser: Browser;
let page: Page;
beforeAll(async () => {
	browser = await chromium.launch();
	page = await browser.newPage();
});
afterAll(async () => {
	await browser.close();
	await astro.close();
});

const VOID = [
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"source",
	"track",
	"wbr",
];
const TEXT = ["iframe", "script", "style", "textarea"];
/** Those that hold elements, of which each kind the parser treats alike has a few. */
const HOLDING = [
	"a",
	"address",
	"article",
	"b",
	"button",
	"caption",
	"colgroup",
	"dd",
	"div",
	"dl",
	"dt",
	"foreignObject",
	"form",
	"h1",
	"h2",
	"li",
	"math",
	"object",
	"optgroup",
	"option",
	"p",
	"select",
	"span",
	"svg",
	"table",
	"tbody",
	"td",
	"template",
	"tfoot",
	"th",
	"thead",
	"tr",
	"ul",
	"x-custom",
];
const TAGS = [
	...HOLDING,
	...VOID,
	...TEXT,
	"abbr",
	"aside",
	"audio",
	"blockquote",
	"canvas",
	"center",
	"cite",
	"code",
	"data",
	"datalist",
	"del",
	"details",
	"dfn",
	"dialog",
	"dir",
	"em",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"h3",
	"h4",
	"h5",
	"h6",
	"header",
	"hgroup",
	"i",
	"ins",
	"kbd",
	"label",
	"legend",
	"main",
	"map",
	"mark",
	"menu",
	"meter",
	"nav",
	"ol",
	"output",
	"picture",
	"pre",
	"progress",
	"q",
	"ruby",
	"s",
	"samp",
	"search",
	"section",
	"slot",
	"small",
	"strong",
	"sub",
	"summary",
	"sup",
	"time",
	"u",
	"var",
	"video",
];
const IN_TABLE = ["table", "tbody", "tfoot", "thead", "tr"];

/**
 * What Chromium makes of the last tag of each chain, each in the one before it: the one it is in,
 * all it is in, by their places in the chain, and whether it makes the one before it. The parts of
 * a table that the parser adds are left out. An `<input>` is of this `type`. `isBeside`: the last
 * tag comes after the end of the one before it, and not in it.
 */
const chromiumMakes = (chains: string[][], type: string, isBeside: boolean) =>
	page.evaluate(
		([chains, VOID, type, isBeside]) => {
			const parser = new DOMParser();
			const all = (root: ParentNode): Element[] =>
				[...root.querySelectorAll("*")].flatMap((e) => [
					e,
					...(e instanceof HTMLTemplateElement ? all(e.content) : []),
				]);
			return chains.map((chain) => {
				const endOf = (tag: string) => (VOID.includes(tag) ? "" : `</${tag}>`);
				const isClosed = (i: number) => isBeside && i === chain.length - 2;
				const html = chain.map(
					(tag, i) =>
						`<${tag} id=${i}${tag === "input" ? ` type=${type}` : ""}>${isClosed(i) ? endOf(tag) : ""}`,
				);
				const ends = chain.map((tag, i) => (isClosed(i) ? "" : endOf(tag)));
				const made = all(
					parser.parseFromString(
						`<!DOCTYPE html><body>${html.join("")}${ends.reverse().join("")}`,
						"text/html",
					),
				);
				const last = made.find((e) => e.id === `${chain.length - 1}`);
				if (last === undefined) return null;
				const around: string[] = [];
				let e: Node | null = last.parentNode;
				while (e !== null) {
					const fragment = e;
					if (e instanceof Element) {
						if (e.id !== "") around.push(e.id);
						else if (!["tbody", "tr", "colgroup"].includes(e.localName))
							around.push("");
						e = e.parentNode;
					} else
						e =
							made.find(
								(t) =>
									t instanceof HTMLTemplateElement && t.content === fragment,
							) ?? null;
				}
				return {
					around,
					isInOne: made.some(
						({ id }) => id === `${chain.length - (isBeside ? 3 : 2)}`,
					),
				};
			});
		},
		[chains, VOID, type, isBeside] as const,
	);

/**
 * Those of the chains of which `strays` says otherwise than Chromium does of the last tag, or where
 * `start` finds it refused otherwise than without starbindpage.
 */
async function unlike(
	chains: string[][],
	{ type = "text", isBeside = false } = {},
): Promise<string[]> {
	const made = await chromiumMakes(chains, type, isBeside);
	return chains.flatMap((chain, n) => {
		const attrs = new Map([["type", type]]);
		let open: OpenElements = [];
		let stray: ReturnType<typeof strays> = null;
		let isInStray = false;
		let plain: OpenElements = [];
		let isSame = true;
		for (const [at, written] of chain.entries()) {
			const tag = written.toLowerCase();
			isInStray ||= stray !== null;
			stray = strays(open, tag, type);
			if (stray?.how === "ends")
				open = ended(open, open.indexOf(stray.from as OpenElement));
			const placed = start(open, tag, attrs, false, { at, stray: stray?.how });
			const alone = start(plain, tag, attrs, false);
			isSame = placed.refusedIn === alone.refusedIn;
			const isClosed =
				isBeside && at === chain.length - 2 && !VOID.includes(tag);
			open = isClosed ? end(placed.open, tag) : placed.open;
			plain = isClosed ? end(alone.open, tag) : alone.open;
		}
		const real = made[n];
		const within = chain.length - (isBeside ? 3 : 2);
		const [parent, before] = [chain[within] as string, chain[within - 1]];
		// The browser ends a <form> in a table at once: what is written in it is in the table.
		const isFree = parent === "form" && IN_TABLE.includes(before as string);
		const isLeft = isFree || (real?.isInOne && real.around[0] === `${within}`);
		const isTrue =
			stray === null
				? // In one not where it is written, which is reported, it may be missed.
					isInStray || isLeft || real?.isInOne === false
				: real == null
					? true
					: stray.how !== "drops" && !real.around.includes(`${stray.from?.at}`);
		return isTrue && isSame
			? []
			: [`${chain.join(" > ")}: ${stray?.how ?? "left"}`];
	});
}

describe("an element is where it is written, or not, as Chromium has it", () => {
	const HOMES = [[], ["table"], ["table", "tbody"], ["select"]];
	test.each(["text", "hidden"])(
		"each tag in each other, an <input> of type %s",
		async (type) => {
			const chains = HOMES.flatMap((home) =>
				TAGS.filter(
					(tag) => !VOID.includes(tag) && !TEXT.includes(tag),
				).flatMap((outer) => TAGS.map((inner) => [...home, outer, inner])),
			);
			expect(await unlike(chains, { type })).toEqual([]);
		},
	);

	test("each of a few in each other, three deep", async () => {
		const chains = HOLDING.flatMap((a) =>
			HOLDING.flatMap((b) => [...HOLDING, "hr", "input"].map((c) => [a, b, c])),
		);
		expect(await unlike(chains)).toEqual([]);
	});

	test("an item in each tag in an item", async () => {
		const between = [
			...TAGS.filter((tag) => !VOID.includes(tag) && !TEXT.includes(tag)),
			"listing",
		];
		const chains = [
			["li", "li"],
			["dd", "dt"],
			["dt", "dd"],
		].flatMap(([outer, inner]) => [
			...between.map((tag) => [outer, tag, inner]),
			[outer, "svg", "foreignObject", inner],
			[outer, "math", "mi", inner],
		]) as string[][];
		// By the standard, one in a <search> ends none around it; in Chromium it does: not certain.
		expect(await unlike(chains)).toEqual([
			"li > search > li: left",
			"dd > search > dt: left",
			"dt > search > dd: left",
		]);
	});

	test("each of a few after each other, in one", async () => {
		const chains = [[], ["table"], ["table", "tr"], ["select"]].flatMap(
			(home) =>
				// In SVG and MathML, `<input>` is no void element.
				HOLDING.flatMap((a) =>
					[...HOLDING, "hr", ...(/svg|math/.test(a) ? [] : ["input"])].flatMap(
						(b) => [...HOLDING, "hr", "input"].map((c) => [...home, a, b, c]),
					),
				),
		);
		const wrong = await unlike(chains, { isBeside: true });
		// Of a part of a table it may be missed: once a `<template>` has another element, it has none.
		expect(wrong.filter((w) => !/template > \S+ > \S+: left$/.test(w))).toEqual(
			[],
		);
	});

	test("each in a part of a table that ends the <select> it is written in", async () => {
		const chains = ["caption", "colgroup", "tbody", "td", "tr"].flatMap(
			(part) =>
				HOLDING.flatMap((tag) => [
					["table", "select", part, tag],
					["select", part, tag],
				]),
		);
		expect(await unlike(chains)).toEqual([]);
	});
});

/** What is reported of a page alone, `line: message`, the page's path as `page.astro`. */
const reported = (source: string) => astro.references({ "page.astro": source });

const ENDS = (tag: string, from: string, at = "page.astro:1") =>
	`<${tag}> is not in the <${from}> at ${at}: the browser ends the <${from}> before it. Move it out.`;
const MOVES = (tag: string, from: string, at: string) =>
	`<${tag}> is not in the <${from}> at ${at}: the browser moves it before the table. Move it out, or into a <td>.`;
const at = (line: number) => `page.astro:${line}`;

describe("what is reported", () => {
	test.each<[html: string, problems: string[]]>([
		["<p><div></div></p>", [`1: ${ENDS("div", "p")}`]],
		["<p>\n<b>\n<ul></ul></b></p>", [`3: ${ENDS("ul", "p")}`]],
		["<svg><p></p></svg>", [`1: ${ENDS("p", "svg")}`]],
		[
			"<table>\n<tr>\n<div></div></tr></table>",
			[
				"3: <div> is not in the <tr> at page.astro:2: the browser moves it before the table. Move it out, or into a <td>.",
			],
		],
		[
			"<form>\n<form></form></form>",
			[
				"2: the browser makes no <form> in the <form> at page.astro:1. Move it out.",
			],
		],
		[
			"<select>\n<select></select></select>",
			[
				"2: the browser makes no <select> in the <select> at page.astro:1. Move it out.",
			],
		],
		// Once, for the row, not for each of its cells.
		[
			"<div>\n<tr><td><p></p></td><td></td></tr></div>",
			["2: the browser makes no <tr> outside a <table>. Put it in one."],
		],
		[
			"<tr><td></td></tr>",
			["1: the browser makes no <tr> outside a <table>. Put it in one."],
		],
		[
			"<div>\n<tr><b></b></tr></div>",
			["2: the browser makes no <tr> outside a <table>. Put it in one."],
		],
		// In a <template> in a cell, it is in no table.
		[
			"<table><tr><td><template><div>\n<tr></tr></div></template></td></tr></table>",
			["2: the browser makes no <tr> outside a <table>. Put it in one."],
		],
		// That cell is one of SVG.
		[
			"<svg><td><foreignObject><div>\n<tr></tr></div></foreignObject></td></svg>",
			["2: the browser makes no <tr> outside a <table>. Put it in one."],
		],
		// The one that is ended, of a table and its parts: the outermost.
		[
			"<table>\n<tr>\n<tr></tr></tr></table>",
			[`3: ${ENDS("tr", "tr", at(2))}`],
		],
		[
			"<table>\n<colgroup>\n<tr></tr></colgroup></table>",
			[`3: ${ENDS("tr", "colgroup", at(2))}`],
		],
		[
			"<table>\n<tbody>\n<tr>\n<caption></caption></tr></tbody></table>",
			[`4: ${ENDS("caption", "tbody", at(2))}`],
		],
		[
			"<table>\n<tr>\n<table></table></tr></table>",
			[`3: ${ENDS("table", "table", at(1))}`],
		],
		[
			"<template>\n<tr>\n<table></table></tr></template>",
			[`3: ${ENDS("table", "tr", at(2))}`],
		],
		// Of all that it ends.
		[
			"<ul>\n<li>\n<p>\n<li></li></p></li></ul>",
			[`4: ${ENDS("li", "li", at(2))}`],
		],
		// In one moved before a table, the parser may read a part of a table, or a table, as in it.
		...["<tr><td></td></tr>", "<table></table>"].map(
			(html): [string, string[]] => [
				`<table>\n<p>\n${html}</p></table>`,
				[`2: ${MOVES("p", "table", at(1))}`],
			],
		),
		[
			"<table>\n<p>\n<div></div></p></table>",
			[`2: ${MOVES("p", "table", at(1))}`, `3: ${ENDS("div", "p", at(2))}`],
		],
		// But not in a cell of a table in that.
		...["td", "th"].map((cell): [string, string[]] => [
			`<table>\n<div><table><tr>\n<${cell}>\n<tr></tr></${cell}></tr></table></div></table>`,
			[`2: ${MOVES("div", "table", at(1))}`, `4: ${ENDS("tr", cell, at(3))}`],
		]),
		[
			"<table>\n<div><table>\n<caption>\n<tr></tr></caption></table></div></table>",
			[
				`2: ${MOVES("div", "table", at(1))}`,
				`4: ${ENDS("tr", "caption", at(3))}`,
			],
		],
		[
			"<table>\n<div><table>\n<tbody>\n<caption></caption></tbody></table></div></table>",
			[
				`2: ${MOVES("div", "table", at(1))}`,
				`4: ${ENDS("caption", "tbody", at(3))}`,
			],
		],
		[
			"<table>\n<div><template><div>\n<tr></tr></div></template></div></table>",
			[
				`2: ${MOVES("div", "table", at(1))}`,
				"3: the browser makes no <tr> outside a <table>. Put it in one.",
			],
		],
		// In a cell of a part that ends the one it is written in, the table's parts are again in a cell.
		...["td", "th"].map((cell): [string, string[]] => [
			`<table>\n<tr>\n<tr>\n<${cell}>\n<tr></tr></${cell}></tr></tr></table>`,
			[`3: ${ENDS("tr", "tr", at(2))}`, `5: ${ENDS("tr", cell, at(4))}`],
		]),
		[
			"<table>\n<tbody>\n<tbody>\n<caption>\n<tr></tr></caption></tbody></tbody></table>",
			[
				`3: ${ENDS("tbody", "tbody", at(2))}`,
				`5: ${ENDS("tr", "caption", at(4))}`,
			],
		],
		// Once, for the cell, not for what is in it.
		...["caption", "td", "th"].map((cell): [string, string[]] => [
			`<div>\n<${cell}>\n<tr></tr></${cell}></div>`,
			[`2: the browser makes no <${cell}> outside a <table>. Put it in one.`],
		]),
		// Only what the docs say it makes none of.
		["<div><frame /></div>", []],
		// It is no element others name.
		[
			`<div><tr id="a"></tr></div><button popovertarget="a">x</button>`,
			[
				"1: the browser makes no <tr> outside a <table>. Put it in one.",
				'warning 1: popovertarget on <button> names "a", an id that no element of the page has.',
			],
		],
		// Nor does it name any.
		[
			`<div><tr aria-labelledby="none"></tr></div>`,
			["1: the browser makes no <tr> outside a <table>. Put it in one."],
		],
		// Those it is in, or may be.
		["<table><tr><td><div></div></td></tr></table>", []],
		["<table><form></form><script></script></table>", []],
		["<template><tr><td></td></tr></template>", []],
		["<table><input type={Astro.props.type} /></table>", []],
		["<table><input {...Astro.props.rest} /></table>", []],
		[`<table><input {...Astro.props.rest} type="text" /></table>`, []],
		[
			`---\nconst Tag = "input";\n---\n<table><Tag type="text" {...Astro.props.rest} /></table>`,
			[],
		],
		// The browser keeps the `type` before the spread.
		[
			`<table><input type="text" {...Astro.props.rest} /></table>`,
			[
				"1: <input> is not in the <table> at page.astro:1: the browser moves it before the table. Move it out, or into a <td>.",
			],
		],
		["{Astro.props.a ? <p></p> : <div></div>}", []],
		[`<Fragment set:html={"<p><div></div></p>"} />`, []],
		// The tag of the one it is in is of no one place.
		[`<Fragment set:html={"<p"} />><div></div>`, []],
		// What is in one the browser makes none of.
		[
			"<form>\n<form><form></form></form></form>",
			[
				"2: the browser makes no <form> in the <form> at page.astro:1. Move it out.",
			],
		],
	])("%s", async (html, problems) => {
		expect(await reported(html)).toEqual(problems);
	});

	test.each<[html: string, problems: string[]]>([
		// What HTML not known, or a component not known, may have around it.
		["<T><tr><td></td></tr></T>", []],
		["<div><T><tr><td></td></tr></T></div>", []],
		["<table><tr><T><div></div></T></tr></table>", []],
		["<p><T><div></div></T></p>", []],
		["<form><T><form></form></T></form>", []],
		["<template><div><T><tr></tr></T></div></template>", []],
		["<p>{Astro.props.wrap(<div></div>)}</p>", []],
		["<div>{Astro.props.wrap(<tr></tr>)}</div>", []],
		["<Fragment set:html={Astro.props.html} /><tr><td></td></tr>", []],
		["<div><Fragment set:html={Astro.props.html} /><tr></tr></div>", []],
		[
			"<div><Fragment set:html={Astro.props.html} /><Fragment set:html={Astro.props.html} /><tr></tr></div>",
			[],
		],
		["<svg><Fragment set:html={Astro.props.html} /><p></p></svg>", []],
		// Only in the way that renders it.
		...[
			"{Astro.props.a ? <tr></tr> : <Fragment set:html={Astro.props.html} />}",
			"{Astro.props.a ? <Fragment set:html={Astro.props.html} /> : <tr></tr>}",
		].map((html): [string, string[]] => [
			`<div>${html}</div>`,
			["4: the browser makes no <tr> outside a <table>. Put it in one."],
		]),
		// What is around it in that, or once the element that has it has ended.
		["<T><p><div></div></p></T>", [`4: ${ENDS("div", "p", "page.astro:4")}`]],
		["<p><T /><div></div></p>", [`4: ${ENDS("div", "p", "page.astro:4")}`]],
		[
			"<div><Fragment set:html={Astro.props.html} /></div><tr></tr>",
			["4: the browser makes no <tr> outside a <table>. Put it in one."],
		],
		[
			"<T><template><div><tr></tr></div></template></T>",
			["4: the browser makes no <tr> outside a <table>. Put it in one."],
		],
	])("beside a component not known: %s", async (html, problems) => {
		expect(
			await reported(`---
const { T } = Astro.props;
---
${html}`),
		).toEqual(problems);
	});

	test.each<[html: string, problems: string[]]>([
		// One that ends it is reported, not each after that.
		[
			"<p><div></div><section></section><ul></ul></p>",
			[`1: ${ENDS("div", "p")}`],
		],
		[
			"<ul>{Astro.props.a.map(() => <li><p>x<b><div></div></b><div></div></p></li>)}</ul>",
			[`1: ${ENDS("div", "p")}`],
		],
		[
			"<p>{Astro.props.a}{Astro.props.b && <div></div>}<ul></ul></p>",
			["div", "ul"].map((tag) => `1: ${ENDS(tag, "p")}`),
		],
		[
			`<select><input><select id="a"></select></select><label for="a">x</label>`,
			[`1: ${ENDS("input", "select")}`],
		],
		[
			"<table><tr><table></table><div></div><td></td></tr></table>",
			[`1: ${ENDS("table", "table")}`],
		],
		// In whichever way it renders, and in whichever order these are written.
		...["<div></div> : <b></b>", "<b></b> : <div></div>"].map(
			(ways): [string, string[]] => [
				`<p>{Astro.props.a ? ${ways}}<ul></ul></p>`,
				["div", "ul"].map((tag) => `1: ${ENDS(tag, "p")}`),
			],
		),
		// In one of the ways, it is in a <button> that HTML leaves open in the <p>, which it does not end.
		[
			`<p>{Astro.props.a ? <div></div> : Astro.props.b ? <Fragment set:html={"<button>"} /> : <b></b>}<ul></ul></p>`,
			[`1: ${ENDS("div", "p")}`],
		],
		// The outer one is ended in one of the ways it may render.
		[
			"<select>{Astro.props.a && <input>}<select></select></select>",
			[`1: ${ENDS("input", "select")}`],
		],
		// In two of the ways it is in the one ended before it, and in the other it ends it.
		[
			`<p>{Astro.props.a ? <div></div> : Astro.props.b ? <i></i> : <><section></section><Fragment set:html={"<b>"} /></>}<ul></ul></p>`,
			["div", "section", "ul"].map((tag) => `1: ${ENDS(tag, "p")}`),
		],
		// Where the one before it does not end it, both are.
		[
			"<table>\n<tr>\n<div></div>\n<div></div></tr></table>",
			[3, 4].map(
				(line) =>
					`${line}: <div> is not in the <tr> at page.astro:2: the browser moves it before the table. Move it out, or into a <td>.`,
			),
		],
	])(
		"after one that is not where it is written: %s",
		async (html, problems) => {
			expect(await reported(html)).toEqual(problems);
		},
	);

	test("not of one that ends an element `set:html` leaves open, as HTML may leave out its end tag", async () => {
		expect(
			await reported(`<Fragment set:html={"<p>a"} /><div></div>
<ul><Fragment set:html={"<li>a"} /><li></li></ul>`),
		).toEqual([]);
		expect(
			await reported(`<Fragment set:html={"<form>"} /><form></form>`),
		).toEqual([
			"1: the browser makes no <form> in the <form> at page.astro:1. Move it out.",
		]);
		expect(
			await reported(`<p>{"text"}</p>
<Fragment set:html={"<form>"} />
<form></form>`),
		).toEqual([
			"3: the browser makes no <form> in the <form> at page.astro:2. Move it out.",
		]);
	});

	test("of a component's part of a table only in a page, as a page's table may be around it", async () => {
		const ROW = `<form method="post"><tr><td></td></tr></form>`;
		const of = (page: string) =>
			astro.references({
				"Row.astro": ROW,
				"page.astro": `---\nimport Row from "./Row.astro";\n---\n${page}`,
			});
		expect(await of("<table><tbody><Row /></tbody></table>")).toEqual([]);
		expect(await of("<Row />")).toEqual([
			"Row.astro:1: the browser makes no <tr> outside a <table>. Put it in one. (in page.astro)",
		]);
	});

	test.each([
		["caption", "<table><Cell /></table>"],
		["td", "<table><tr><Cell /></tr></table>"],
		["th", "<table><tr><Cell /></tr></table>"],
	])(
		"not of what a component has in its own <%s>, which a page's table keeps, as ending what is around that",
		async (cell, page) => {
			for (const [outer, inner] of [
				["a", "a"],
				["li", "li"],
				["dt", "dd"],
				["p", "div"],
			])
				expect(
					(
						await astro.references({
							"Cell.astro": `<${outer}><${cell}><${inner}></${inner}></${cell}></${outer}>`,
							"page.astro": `---\nimport Cell from "./Cell.astro";\n---\n${page}`,
						})
					).filter((report) => report.includes(" ends ")),
				).toEqual([]);
		},
	);

	test("of a page that is a partial, as of a component: a script puts it in another", async () => {
		const partial = (value: string) =>
			reported(`---
export const partial = ${value};
---
<tr><td><label for="none">x</label></td></tr>
<p><div></div></p>`);
		const IN_P = `5: ${ENDS("div", "p", "page.astro:5")}`;
		expect(await partial("true")).toEqual([IN_P]);
		expect(await partial("import.meta.glob('./*.none') && f()")).toEqual([
			IN_P,
		]);
		expect(await partial("false")).toEqual([
			"4: the browser makes no <tr> outside a <table>. Put it in one.",
			'warning 4: for on <label> names "none", an id that no element of the page has.',
			IN_P,
		]);
	});

	test("of a component is in it where it alone decides, else with the page it is placed in", async () => {
		expect(
			await astro.references({
				"Card.astro": "<div><slot /></div>",
				"Row.astro": "<tr><td><slot /></td></tr>",
				"Text.astro": "<slot />\n<p><Fragment><hr></Fragment></p>",
				"page.astro": `---
import Card from "./Card.astro";
import Row from "./Row.astro";
import Text from "./Text.astro";
---
<table><Row><Card>x</Card></Row></table>
<p><Card>x</Card></p>
<p>
<Card>x</Card></p>
<Row>x</Row>
<Text />`,
			}),
		).toEqual([
			`Text.astro:2: ${ENDS("hr", "p", "Text.astro:2")}`,
			`Card.astro:1: ${ENDS("div", "p", "page.astro:7")} (in page.astro)`,
			`Card.astro:1: ${ENDS("div", "p", "page.astro:8")} (in page.astro)`,
			"Row.astro:1: the browser makes no <tr> outside a <table>. Put it in one. (in page.astro)",
		]);
	});
});
