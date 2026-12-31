// What a template writes for the scripts of the page: what starbind hands to starbinddata.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { WrittenData } from "../src/check.ts";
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

/** The data a template writes in `<script>`s, `of` of each. */
const dataOf = async <K extends keyof WrittenData>(source: string, of: K[]) =>
	(await astro.written(source)).data.map((data) =>
		Object.fromEntries(of.map((key) => [key, data[key]])),
	);

describe("the JSON of a `<script set:html>`", () => {
	test("is where its `JSON.stringify(` starts, on its expression's line", async () => {
		const source = `---
const { prices } = Astro.props;
---
<h1>日本語</h1>
<script id="prices" type="application/json"
	set:html={JSON.stringify(prices)} />`;
		const { file, ...written } = await astro.written(source);
		expect(file).toMatch(/\/T\.astro$/);
		expect(written).toEqual({
			module: "starbind:T",
			name: "T.astro",
			data: [
				{
					names: ["prices"],
					line: 6,
					call: at(source, "JSON.stringify("),
					breaks: true,
				},
			],
			attributes: [],
			vars: [],
		});
	});

	test("has the names its element is found by, none without an id", async () => {
		const source = `---
const { wide, rows } = Astro.props;
---
<h1 id="title">日本語</h1>
<script type="application/json" set:html={JSON.stringify(1)} />
{wide
	? <script type="application/json" id="note" set:html={JSON.stringify(2)} />
	: <script type="application/json" id="note" set:html={JSON.stringify(3)} />}
{rows.map((row) => <script type="application/json" id={\`row-\${row}\`} set:html={JSON.stringify(row)} />)}`;
		expect(await dataOf(source, ["names", "line"])).toEqual([
			{ names: [], line: 5 },
			{ names: ["note"], line: 7 },
			{ names: ["note"], line: 8 },
			{ names: ["row"], line: 9 },
		]);
	});

	test("may be made by a `const` of the frontmatter", async () => {
		const source = `---
const text = JSON.stringify(Astro.props.prices);
---
<script type="application/json" set:html={text} />`;
		expect(await dataOf(source, ["line", "call"])).toEqual([
			{ line: 4, call: at(source, "JSON.stringify(") },
		]);
	});

	test("may be made by `scriptJson`, by the name it is imported as: it ends no script", async () => {
		const source = `---
import { scriptJson as write } from "starbind/json";
const { a, args } = Astro.props;
const text = write(a);
---
<script type="application/json" set:html={text} />
<script type="application/json" set:html={write("</script>")} />
<script type="application/json" set:html={write(...args)} />
<p data-a={write(a)}></p>`;
		expect(await dataOf(source, ["line", "call", "breaks"])).toEqual([
			{ line: 6, call: at(source, "write(a);"), breaks: false },
			{ line: 7, call: at(source, 'write("'), breaks: false },
			{ line: 8, call: null, breaks: false },
		]);
		expect((await astro.written(source)).attributes).toEqual([
			{ attribute: "data-a", line: 9 },
		]);
	});

	test("is not one a function around it declares, by the name of a `const` or as `JSON`", async () => {
		expect(
			await dataOf(
				`---
const { items } = Astro.props;
const json = JSON.stringify(1);
---
{items.map((json: string) => <script type="application/json" set:html={json} />)}
{items.map((JSON: any) => <script type="application/json" set:html={JSON.stringify(1)} />)}`,
				["line"],
			),
		).toEqual([]);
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
			await dataOf(
				`<script type="application/json" set:html={${expression}} />`,
				["breaks"],
			),
		).toEqual([{ breaks }]);
	});

	test("has no call to compare with a second argument, or with a spread", async () => {
		expect(
			await dataOf(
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

	test("is nothing where it never renders, where it is other than JSON, nor in another element", async () => {
		expect(
			await dataOf(
				`---
const { a } = Astro.props;
const write = (value: unknown) => JSON.stringify(value);
---
{false && <script type="application/json" set:html={JSON.stringify(a)} />}
<script type="application/json" set:html={write(a)} />
<div set:html="<b></b>" />
<pre set:html={JSON.stringify(a)} />`,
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
<script data-of-script={JSON.stringify(points)}></script>
<Card data-points={JSON.stringify(points)} />
<p data-id={points.id} data-n={3} data-s="a" title={JSON.stringify(points)} DATA-Points={text}></p>
<x-chart title={JSON.stringify(points)} x-data-points={JSON.stringify(points)}></x-chart>
<x-chart data-points={text}></x-chart>`;
		const { data, attributes } = await astro.written(source, {
			"Card.astro": "<slot />",
		});
		expect(data).toEqual([]);
		expect(attributes).toEqual([
			{ attribute: "data-points", line: 6 },
			{ attribute: "data-of-script", line: 7 },
			{ attribute: "DATA-Points", line: 9 },
			{ attribute: "data-points", line: 11 },
		]);
	});

	test("is each once, in the markup a component's slot is given too", async () => {
		const { attributes } = await astro.written(
			`---
import Card from "./Card.astro";
const { rows } = Astro.props;
---
<Card>{rows.map((row) => <li data-row={JSON.stringify(row)}></li>)}</Card>`,
			{ "Card.astro": "<slot />" },
		);
		expect(attributes).toEqual([{ attribute: "data-row", line: 5 }]);
	});
});

test("the JSON of a component the template renders is not the template's", async () => {
	const { data, attributes } = await astro.written(
		`---
import Data from "./Data.astro";
---
<Data a={1} />`,
		{
			"Data.astro": `<script type="application/json" set:html={JSON.stringify(Astro.props.a)} />
<div data-a={JSON.stringify(Astro.props.a)}></div>`,
		},
	);
	expect(data).toEqual([]);
	expect(attributes).toEqual([]);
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
