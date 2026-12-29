// Which elements the browser does not leave where a template writes them: beside Chromium, for each
// tag in each other, and what starbindpage reports of them.

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type OpenElements, start } from "../src/html.ts";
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
	"cite",
	"code",
	"data",
	"datalist",
	"del",
	"details",
	"dfn",
	"dialog",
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
 * a table that the parser adds are left out. An `<input>` is of this `type`.
 */
const chromiumMakes = (chains: string[][], type: string) =>
	page.evaluate(
		([chains, VOID, type]) => {
			const parser = new DOMParser();
			const all = (root: ParentNode): Element[] =>
				[...root.querySelectorAll("*")].flatMap((e) => [
					e,
					...(e instanceof HTMLTemplateElement ? all(e.content) : []),
				]);
			return chains.map((chain) => {
				const html = chain.map(
					(tag, i) =>
						`<${tag} id=${i}${tag === "input" ? ` type=${type}` : ""}>`,
				);
				const ends = chain
					.filter((tag) => !VOID.includes(tag))
					.map((tag) => `</${tag}>`);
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
					isInOne: made.some(({ id }) => id === `${chain.length - 2}`),
				};
			});
		},
		[chains, VOID, type] as const,
	);

/** Those of the chains of which `strays` says otherwise than Chromium does of the last tag. */
async function unlike(chains: string[][], type = "text"): Promise<string[]> {
	const made = await chromiumMakes(chains, type);
	return chains.flatMap((chain, n) => {
		const attrs = new Map([["type", type]]);
		let open: OpenElements = [];
		let stray: ReturnType<typeof strays> = null;
		let isInStray = false;
		for (const [at, written] of chain.entries()) {
			const tag = written.toLowerCase();
			isInStray ||= stray !== null;
			stray = strays(open, tag, attrs);
			open = start(open, tag, attrs, false, {
				at,
				...(stray && {
					stray: { how: stray.how, leaves: stray.from?.at },
				}),
			}).open;
		}
		const real = made[n];
		const [parent, before] = [chain.at(-2) as string, chain.at(-3)];
		// The browser ends a <form> in a table at once: what is written in it is in the table.
		const isFree = parent === "form" && IN_TABLE.includes(before as string);
		const isLeft =
			isFree || (real?.isInOne && real.around[0] === `${chain.length - 2}`);
		const isTrue =
			stray === null
				? // In one not where it is written, which is reported, it may be missed.
					isInStray || isLeft || real?.isInOne === false
				: real == null
					? true
					: stray.how !== "drops" && !real.around.includes(`${stray.from?.at}`);
		return isTrue ? [] : [`${chain.join(" > ")}: ${stray?.how ?? "left"}`];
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
			expect(await unlike(chains, type)).toEqual([]);
		},
	);

	test("each of a few in each other, three deep", async () => {
		const chains = HOLDING.flatMap((a) =>
			HOLDING.flatMap((b) => [...HOLDING, "hr", "input"].map((c) => [a, b, c])),
		);
		expect(await unlike(chains)).toEqual([]);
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
		// It is no element others name.
		[
			`<div><tr id="a"></tr></div><button popovertarget="a">x</button>`,
			[
				"1: the browser makes no <tr> outside a <table>. Put it in one.",
				'warning 1: popovertarget on <button> names "a", an id that no element of the page has.',
			],
		],
		// Those it is in, or may be.
		["<table><tr><td><div></div></td></tr></table>", []],
		["<table><form></form><script></script></table>", []],
		["<template><tr><td></td></tr></template>", []],
		["<table><input type={Astro.props.type} /></table>", []],
		["<table><input {...Astro.props.rest} /></table>", []],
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
