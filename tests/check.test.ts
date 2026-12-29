// What a template writes for the scripts of the page: what starbind hands to starbindcheck.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { WrittenJson } from "../src/check.ts";
import { type Project, project } from "./project.ts";

let astro: Project;
beforeAll(async () => {
	astro = await project();
});
afterAll(() => astro.close());

/** Where the only `text` in a source starts. */
function at(source: string, text: string) {
	expect(source.split(text)).toHaveLength(2);
	return source.indexOf(text);
}

/** The JSON a template writes, `of` of each. */
const jsonOf = async <K extends keyof WrittenJson>(
	source: string,
	of: K[],
	files?: Record<string, string>,
) =>
	(await astro.written(source, files)).json.map((json) =>
		Object.fromEntries(of.map((key) => [key, json[key]])),
	);

describe("the elements of each name", () => {
	test("are where their tags start in the source, each of a name's", async () => {
		const source = `---
const { wide, rows } = Astro.props;
---
<h1 id="title">日本語</h1>
{wide ? <p id="note" class="a"></p> : <div id="note"></div>}
{rows.map((row) => <li id={\`row-\${row}\`}></li>)}`;
		const { elements } = await astro.written(source);
		expect(elements).toEqual(
			new Map([
				["title", [at(source, "<h1")]],
				["note", [at(source, "<p"), at(source, "<div")]],
				["row", [at(source, "<li")]],
			]),
		);
	});
});

describe("the JSON of `set:html`", () => {
	test("is where its element and its `JSON.stringify(` start, on its expression's line", async () => {
		const source = `---
const { prices } = Astro.props;
---
<h1>日本語</h1>
<script id="prices" type="application/json"
	set:html={JSON.stringify(prices)} />`;
		const { module, file, name, elements, json, vars } =
			await astro.written(source);
		expect(module).toBe("starbind:T");
		expect(file).toMatch(/\/T\.astro$/);
		expect(name).toBe("T.astro");
		expect(elements).toEqual(new Map([["prices", [at(source, "<script")]]]));
		expect(json).toEqual([
			{
				element: at(source, "<script"),
				tag: "script",
				attribute: "set:html",
				line: 6,
				call: at(source, "JSON.stringify("),
				breaks: true,
			},
		]);
		expect(vars).toEqual([]);
	});

	test("may be made by a `const` of the frontmatter", async () => {
		const source = `---
const text = JSON.stringify(Astro.props.prices);
---
<script type="application/json" set:html={text} />`;
		expect(await jsonOf(source, ["line", "call"])).toEqual([
			{ line: 4, call: at(source, "JSON.stringify(") },
		]);
	});

	test.each([
		["not known, with a `<` in it", "JSON.stringify(Astro.props.a)", true],
		[
			"not known, with each `<` escaped",
			'JSON.stringify(Astro.props.a).replaceAll("<", "\\\\u003c")',
			false,
		],
		["known, ending the script", 'JSON.stringify("</script>")', true],
		["known, with nothing that does", 'JSON.stringify("<b>")', false],
		[
			"maybe one that ends it",
			'JSON.stringify(Astro.props.a ? "</script>" : "")',
			true,
		],
	])("may end its script: %s", async (_, expression, breaks) => {
		expect(
			await jsonOf(
				`<script type="application/json" set:html={${expression}} />`,
				["breaks"],
			),
		).toEqual([{ breaks }]);
	});

	test("has no call to compare with a second argument, or with a spread", async () => {
		expect(
			await jsonOf(
				`---
const { a, args } = Astro.props;
---
<script type="application/json" set:html={JSON.stringify(a, null, 2)} />
<script type="application/json" set:html={JSON.stringify(...args)} />`,
				["line", "call"],
			),
		).toEqual([
			{ line: 4, call: null },
			{ line: 5, call: null },
		]);
	});

	test("is nothing where it never renders, nor where it is other than JSON", async () => {
		expect(
			await jsonOf(
				`---
const { a } = Astro.props;
const write = (value: unknown) => JSON.stringify(value);
---
{false && <script type="application/json" set:html={JSON.stringify(a)} />}
<script type="application/json" set:html={write(a)} />
<div set:html="<b></b>" />`,
				["line"],
			),
		).toEqual([]);
	});
});

describe("the JSON of `data-…`", () => {
	test("is that of HTML elements, custom elements among them, not a component's props", async () => {
		const source = `---
import Card from "./Card.astro";
const { points } = Astro.props;
const text = JSON.stringify(points);
---
<div data-points={JSON.stringify(points)}></div>
<x-chart data-points={text}></x-chart>
<Card data-points={JSON.stringify(points)} />
<p data-id={points.id} data-n={3} data-s="a" title={JSON.stringify(points)}></p>`;
		expect(
			await jsonOf(source, ["element", "tag", "attribute", "line", "breaks"], {
				"Card.astro": "<slot />",
			}),
		).toEqual([
			{
				element: at(source, "<div"),
				tag: "div",
				attribute: "data-points",
				line: 6,
				breaks: false,
			},
			{
				element: at(source, "<x-chart"),
				tag: "x-chart",
				attribute: "data-points",
				line: 7,
				breaks: false,
			},
		]);
	});

	test("is each once, in the markup a component's slot is given too", async () => {
		expect(
			await jsonOf(
				`---
import Card from "./Card.astro";
const { rows } = Astro.props;
---
<Card>{rows.map((row) => <li data-row={JSON.stringify(row)}></li>)}</Card>`,
				["tag", "line"],
				{ "Card.astro": "<slot />" },
			),
		).toEqual([{ tag: "li", line: 5 }]);
	});
});

test("the JSON of a component the template renders is not the template's", async () => {
	expect(
		await jsonOf(
			`---
import Data from "./Data.astro";
---
<Data a={1} />`,
			["line"],
			{
				"Data.astro": `<script type="application/json" set:html={JSON.stringify(Astro.props.a)} />
<div data-a={JSON.stringify(Astro.props.a)}></div>`,
			},
		),
	).toEqual([]);
});

test("`define:vars` is that of each `<script>`, not of a `<style>`", async () => {
	const { vars } = await astro.written(`---
const { a } = Astro.props;
---
<script define:vars={{ a }}>console.log(a);</script>
<style define:vars={{ a }}>p { color: var(--a); }</style>
<script>console.log("bundled");</script>
<script {...a}
	define:vars={{ a }}></script>`);
	expect(vars).toEqual([4, 8]);
});
