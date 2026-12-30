// Where the elements a template binds are at run time: in what a component, a slot or a function
// renders, and in HTML, SVG or MathML.

import { describe, expect, onTestFinished, test } from "vitest";
import { adapter, project } from "./project.ts";
import { bound, dom, parse } from "./template.ts";

describe("what a component, a slot or a function renders", () => {
	test("a component's children are nullable: it renders them only through a <slot>", async () => {
		const parsed = await parse(`<div><Modal><button id="ok" /></Modal></div>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings).toMatchObject([
			{ propName: "ok", isNullable: true },
		]);
	});

	test("an element a function writes is nullable, also where the function ends the `{…}`: a component, or Astro, renders what a call of it gives", async () => {
		for (const source of [
			`<List>{(item) => <li id="item">{item}</li>}</List>`,
			`<List>{(item) => { return <li id="item">{item}</li>; }}</List>`,
			`{() => <li id="item"></li>}`,
			`{async () => <li id="item">{await a}</li>}`,
			`{a ? null : () => <li id="item"></li>}`,
			`{a ? await a : () => <li id="item"></li>}`,
			`{a && (await a) ? null : () => <li id="item"></li>}`,
		]) {
			const { bindings } = await parse(
				`<i id="before"></i>${source}<b id="after"></b>`,
			);
			expect(
				bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual([
				["before", false],
				["item", true],
				["after", true],
			]);
		}
		// One that writes no markup.
		for (const source of [
			`{() => "a"}`,
			`{a ? await a : () => "a"}`,
			`<p title={() => "a"}></p>`,
			`<C value={() => "a"} />`,
		]) {
			const { bindings } = await parse(`<i id="before"></i>${source}`);
			expect(
				bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual([["before", false]]);
		}
	});

	test("a slot's fallback content is nullable, set:html or not: Astro renders a slot's own", async () => {
		const parsed = await parse(
			`<div><slot><p id="fb" /></slot><slot set:html={h}><p id="kept" /></slot></div>`,
		);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings).toMatchObject([
			{ propName: "fb", isNullable: true },
			{ propName: "kept", isNullable: true },
		]);
	});

	test("whether a slot is passed is not known in the types", async () => {
		expect(
			await bound(
				`{Astro.slots.has("a") && <p id="x"></p>}{!Astro.slots.has("a") && <p id="y"></p>}<slot name="a" />`,
			),
		).toEqual([
			["x", true],
			["y", true],
		]);
	});

	test("an element a slot not known may be given replaces the ones before it, for an element a string names as well", async () => {
		const element = (children: string) =>
			bound(
				`<Tag>${children}</Tag>`,
				`const { b } = Astro.props;\nconst Tag = "div";`,
			);
		expect(
			await element(`<p id="y" slot="z"></p><i slot={b} id="x"></i>`),
		).toEqual([
			["x", false],
			["y", true],
		]);
		expect(
			await element(`<i slot={b} id="x"></i><p id="y" slot={"z"}></p>`),
		).toEqual([
			["y", false],
			["x", true],
		]);
	});

	test("markup in an array or an object in a component's props is nullable, but what a build-time constant leaves out", async () => {
		const parsed = await parse(
			`---
import Card from "./Card.astro";
import Tabs from "./Tabs.astro";
const { open } = Astro.props;
const SHOW = false;
---
<Tabs items={[{ label: "A", content: <p id="panel">{open}</p> }, { content: [<p id="second" />] }]} />
<Card opts={{ left: open && <nav id="left" />, right: SHOW && <nav id="right" />, map: new Map(), none: null }} />`,
			{ "Card.astro": "<slot />", "Tabs.astro": "<slot />" },
		);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["panel", true],
			["second", true],
			["left", true],
		]);
	});

	test("much data may be passed beside markup under conditions", async () => {
		const countries = Array.from({ length: 250 }, (_, i) => ({
			code: `c${i}`,
			name: `Country ${i}`,
			dial: `+${i}`,
			currency: `C${i}`,
		}));
		const ids = Array.from({ length: 8 }, (_, i) => `p${i}`);
		const parsed = await parse(
			`---
import Form from "./Form.astro";
import { COUNTRIES } from "./countries";
const { a } = Astro.props;
---
<Form countries={COUNTRIES} ${ids.map((id) => `${id}={a.${id} && <p id="${id}" />}`).join(" ")} />`,
			{
				"Form.astro": "<slot />",
				"countries.ts": `export const COUNTRIES = ${JSON.stringify(countries)} as const;`,
			},
		);
		expect(parsed.bindings.map((b) => b.propName).sort()).toEqual(ids);
	});

	test("data in a component's props may refer to itself", async () => {
		const parsed = await parse(
			`---
import { menu } from "menu";
import Tabs from "./Tabs.astro";
---
<Tabs items={[menu, <p id="panel" />]} />`,
			{
				"Tabs.astro": "<slot />",
				"node_modules/menu/package.json": `{ "name": "menu", "type": "module", "exports": "./index.js" }`,
				"node_modules/menu/index.js": `export const menu = { children: [] };
for (const label of ["a", "b", "c"]) menu.children.push({ label, parent: menu });
Object.freeze(menu);`,
			},
		);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["panel", true],
		]);
	});

	test("markup in a component's props is nullable: the component renders it where and if it chooses", async () => {
		const parsed = await parse(`<div>
	<Layout sidebar={<nav id="side-nav"><a id="home" /></nav>} footer={a ? <p id="foot" /> : null} {...{ extra: <i id="spread" /> }} />
	<Card set:html={h} header={<h2 id="header" />}><p id="dropped" /></Card>
	<svg><Icon label={<title id="label" />} /></svg>
</div>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			// A component's own HTML, not read, may leave markup unfinished, SVG or MathML open
			// (`<svg>` closed) included; `<p>`, `<i>` and `<h2>` close SVG and MathML.
			["sideNav", [dom("nav"), dom("nav", "svg"), dom("nav", "mathml")], true],
			["home", [dom("a"), dom("a", "svg"), dom("a", "mathml")], true],
			["foot", [dom("p")], true],
			["spread", [dom("i")], true],
			["header", [dom("h2")], true],
			[
				"label",
				[dom("title"), dom("title", "svg"), dom("title", "mathml")],
				true,
			],
		]);
	});

	test("markup in what a component's prop holds is nullable, whatever holds it", async () => {
		for (const content of [
			`<p id="x"></p>`,
			`new Set([<p id="x"></p>])`,
			`Promise.resolve(<p id="x"></p>)`,
			`f(<p id="x"></p>)`,
			`a ? <p id="x"></p> : null`,
		])
			expect(
				await bound(
					`<C content={${content}} />`,
					`import C from "./C.astro";\nconst { a, f } = Astro.props;`,
					{ "C.astro": "<slot />" },
				),
				content,
			).toEqual([["x", true]]);
	});
});

describe("HTML, SVG and MathML", () => {
	test("SVG and MathML elements are typed in their namespace", async () => {
		const parsed = await parse(`<div>
	<svg id="icon">
		<a id="svg-link"></a>
		<foreignObject><a id="html-link"></a></foreignObject>
	</svg>
	<math><mi id="symbol">x</mi></math>
	<a id="link"></a>
</div>`);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes[0]])).toEqual([
			["icon", dom("svg", "svg")],
			["svgLink", dom("a", "svg")],
			["htmlLink", dom("a")],
			["symbol", dom("mi", "mathml")],
			["link", dom("a")],
		]);
	});

	test("the content of an HTML integration point in SVG or MathML is HTML", async () => {
		const parsed = await parse(`<div>
	<svg>
		<desc><a id="in-desc"></a></desc>
		<title><a id="in-title"></a></title>
	</svg>
	<math>
		<mi><a id="in-mi"></a></mi>
		<mo><b id="in-mo"></b></mo>
		<mn><b id="in-mn"></b></mn>
		<ms><b id="in-ms"></b></ms>
		<mtext><span id="in-mtext"></span></mtext>
		<annotation-xml encoding="text/html"><b id="in-html-annotation"></b></annotation-xml>
		<annotation-xml encoding="Application/XHTML+XML"><b id="in-xhtml-annotation"></b></annotation-xml>
		<annotation-xml><mi id="in-annotation"></mi></annotation-xml>
		<annotation-xml encoding={e}><mi id="in-unknown-annotation"></mi></annotation-xml>
		<annotation-xml><svg id="svg-in-annotation"></svg></annotation-xml>
	</math>
</div>`);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes[0]])).toEqual([
			["inDesc", dom("a")],
			["inTitle", dom("a")],
			["inMi", dom("a")],
			["inMo", dom("b")],
			["inMn", dom("b")],
			["inMs", dom("b")],
			["inMtext", dom("span")],
			["inHtmlAnnotation", dom("b")],
			["inXhtmlAnnotation", dom("b")],
			["inAnnotation", dom("mi", "mathml")],
			["inUnknownAnnotation", dom("mi", "mathml")],
			["svgInAnnotation", dom("svg", "svg")],
		]);
	});

	test("an HTML tag in SVG or MathML ends it: that element and every one after it are HTML", async () => {
		const parsed = await parse(`<div>
	<svg><g><span id="breaks"></span></g><circle id="after"></circle></svg>
	<svg><circle id="before"></circle><font color="red" id="font-breaks"></font></svg>
	<svg><font face="serif" id="face-breaks"></font></svg>
	<svg><font size="2" id="size-breaks"></font></svg>
	<svg><font id="font-stays"></font><g color="red" id="colored-stays"></g></svg>
	<math><mi><span id="in-mi"></span></mi><mn id="mn"></mn></math>
</div>`);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes[0]])).toEqual([
			["breaks", dom("span")],
			["after", dom("circle")],
			["before", dom("circle", "svg")],
			["fontBreaks", dom("font")],
			["faceBreaks", dom("font")],
			["sizeBreaks", dom("font")],
			["fontStays", dom("font", "svg")],
			["coloredStays", dom("g", "svg")],
			["inMi", dom("span")],
			["mn", dom("mn", "mathml")],
		]);
	});

	test("an attribute set at run time leaves its element and the id after it as written, and is there for the browser's parser: `<font color>` ends SVG", async () => {
		const parsed = await parse(
			`<p class={c} id="after-class"></p><svg><font id="in-svg"></font></svg><svg><font color={c} id="ends-svg"></font></svg>`,
		);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["afterClass", [dom("p")], false],
			["inSvg", [dom("font", "svg")], false],
			["endsSvg", [dom("font")], false],
		]);
		// It is of its own element alone, not of one after it, finished in the same HTML or not.
		expect(
			(
				await parse(
					`<svg><Fragment set:html="<font " />><g color={c}></g><a id="in-svg"></a></svg>`,
				)
			).bindings.map((b) => b.domTypes),
		).toEqual([[dom("a", "svg")]]);
		const each = (write: (i: number) => string) =>
			Array.from({ length: 9 }, (_, i) => write(i)).join("");
		const { bindings } = await parse(
			`${each(() => "<p color={c}></p>")}<svg>${each((i) => `<font id={"in-" + ${i}}></font>`)}</svg>`,
		);
		expect(bindings.map((b) => b.domTypes)).toEqual(
			Array(9).fill([dom("font", "svg")]),
		);
	});

	test("only HTML elements hold their content as text or out of the document: in SVG, <textarea>, <title> and <template> are elements", async () => {
		const parsed = await parse(
			`<svg><textarea><g id="in-textarea"></g></textarea><title><g id="in-title"></g></title><template><g id="in-template"></g></template></svg>`,
		);
		expect(parsed.bindings.map((b) => b.propName)).toEqual([
			"inTextarea",
			"inTitle",
			"inTemplate",
		]);
	});

	test("an HTML tag closes every SVG and MathML element up to one whose content is HTML, and an end tag closes the nearest of its name", async () => {
		const parsed = await parse(`<div>
	<svg><svg><p></p></svg><circle id="nested"></circle></svg>
	<svg><foreignObject><svg><p></p></svg></foreignObject><circle id="closed-by-inner-end"></circle></svg>
	<math><annotation-xml><svg><p></p></svg></annotation-xml><mi id="in-annotation"></mi></math>
	<math><mi><svg><p></p></svg></mi><mi id="stays"></mi></math>
	<math><annotation-xml encoding="text/html"><svg><p></p></svg></annotation-xml><mi id="after-html-annotation"></mi></math>
	<svg><foreignObject><img /></foreignObject><circle id="after-void"></circle></svg>
</div>
<svg></svg><circle id="after-top-level-svg"></circle>`);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
			["nested", [dom("circle")]],
			["closedByInnerEnd", [dom("circle")]],
			["inAnnotation", [dom("mi")]],
			["stays", [dom("mi", "mathml")]],
			["afterHtmlAnnotation", [dom("mi", "mathml")]],
			["afterVoid", [dom("circle", "svg")]],
			["afterTopLevelSvg", [dom("circle")]],
		]);
	});

	test("<mglyph> and <malignmark> in <mi>…<mtext> are MathML; <math> in SVG is SVG, and <svg> in MathML is MathML", async () => {
		const parsed = await parse(`<div>
	<math><mi><mglyph id="glyph"></mglyph></mi><mtext><malignmark id="mark"></malignmark></mtext></math>
	<svg><math id="math-in-svg"></math></svg>
	<math><svg id="svg-in-math"></svg></math>
	<math><mrow><svg id="svg-in-mrow"></svg></mrow></math>
</div>`);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
			["glyph", [dom("mglyph", "mathml")]],
			["mark", [dom("malignmark", "mathml")]],
			["mathInSvg", [dom("math", "svg")]],
			["svgInMath", [dom("svg", "mathml")]],
			["svgInMrow", [dom("svg", "mathml")]],
		]);
	});

	test("SVG tag names get the case the browser gives them, <foreignObject> included; MathML tag names keep theirs", async () => {
		const parsed = await parse(
			`<svg><foreignobject><a id="html-link"></a></foreignobject><clippath id="clip"></clippath></svg><math><clippath id="math-clip"></clippath></math>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
			["htmlLink", [dom("a")]],
			["clip", [dom("clipPath", "svg")]],
			["mathClip", [dom("clippath", "mathml")]],
		]);
	});

	test("<image> is <img> in HTML, and SVG's own in SVG", async () => {
		const parsed = await parse(
			`<image id="html"></image><svg><image id="svg"></image></svg>`,
		);
		expect(
			parsed.bindings.map((b) => [b.propName, b.tagNames, b.domTypes]),
		).toEqual([
			["html", ["img"], [dom("img")]],
			["svg", ["image"], [dom("image", "svg")]],
		]);
	});

	test("</p> and </br> end SVG and MathML, up to an element whose content is HTML", async () => {
		for (const tag of ["</p>", "</br>"]) {
			const parsed =
				await parse(`<svg><g><Fragment set:html="${tag}" /><a id="after"></a></g></svg>
<svg><foreignObject><math><Fragment set:html="${tag}" /></math></foreignObject><a id="outside"></a></svg>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				tag,
			).toEqual([
				["after", [dom("a")], false],
				["outside", [dom("a", "svg")], false],
			]);
		}
	});

	test("so it does after HTML not known: what follows a <p> with a value in it is HTML, whatever the <p> is in", async () => {
		for (const [source, tag] of [
			[`<p>{title}</p><button id="x"></button>`, "button"],
			[`<section><p>{title}</p></section><button id="x"></button>`, "button"],
			[
				`<header><h1>{title}</h1><p>{text}</p></header><button id="x"></button>`,
				"button",
			],
			[`<label><p>{title}</p></label><input id="x" />`, "input"],
			[
				`<section><p>{title}</p><a href="/">x</a></section><button id="x"></button>`,
				"button",
			],
		] as const) {
			const parsed = await parse(source);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				source,
			).toEqual([["x", [dom(tag)], true]]);
		}
	});

	test("an element after an HTML tag that may or may not render in SVG is typed by both namespaces", async () => {
		const parsed = await parse(`<div>
	<svg>{c && <p></p>}<circle id="after-maybe"></circle></svg>
	<svg>{c ? <p></p> : <g></g>}<circle id="after-either"></circle></svg>
	<svg>{xs.map(() => <g id="repeated"><p></p></g>)}</svg>
	<svg>{c && <p></p>}<title><b id="in-title"></b></title></svg>
</div>`);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["afterMaybe", [dom("circle", "svg"), dom("circle")], false],
			["afterEither", [dom("circle"), dom("circle", "svg")], false],
			// `xs.map(…)` is not known: HTML not known may leave any namespace open before it.
			["repeated", [dom("g"), dom("g", "svg"), dom("g", "mathml")], true],
			// An HTML <title> holds text: the <b> is there only when the SVG is open.
			["inTitle", [dom("b")], true],
		]);
	});

	test("an HTML tag that never renders closes no SVG, and one that always does closes it", async () => {
		const parsed = await parse(`---
const OFF = false;
const ON = true;
---
<svg>{OFF && <p></p>}<circle id="kept"></circle></svg>
<svg>{ON && <p></p>}<circle id="closed"></circle></svg>`);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["kept", [dom("circle", "svg")], false],
			["closed", [dom("circle")], false],
		]);
	});
});

describe("what a component is passed, and what follows it", () => {
	const any = (tag: string) => [
		dom(tag),
		dom(tag, "svg"),
		dom(tag, "mathml"),
		null,
	];
	/**
	 * The types of each binding, `null` last where it is nullable, of a template that imports each of
	 * `files` by its name.
	 */
	const typesOf = async (source: string, files: Record<string, string>) => {
		const imports = Object.keys(files)
			.filter((file) => file.endsWith(".astro"))
			.map((file) => `import ${file.replace(".astro", "")} from "./${file}";`);
		const { bindings, diagnostics } = await parse(
			`---\n${imports.join("\n")}\nconst { a, f, items } = Astro.props;\n---\n${source}`,
			files,
		);
		expect(diagnostics, source).toEqual([]);
		return Object.fromEntries(
			bindings.map((b) => [
				b.propName,
				[...b.domTypes, ...(b.isNullable ? [null] : [])],
			]),
		);
	};
	const X = `<script id="x" type="application/json">{}</script>`;
	/** The types of a `<script>` alone in a layout, which is passed a `title` not known. */
	const inLayout = async (layout: string, files: Record<string, string> = {}) =>
		(await typesOf(`<L title={a}>${X}</L>`, { ...files, "L.astro": layout })).x;
	const HTML = [dom("script")];
	const SVG = [dom("script", "svg")];

	test("an element passed to a component is typed where the component's <slot> is", async () => {
		expect(await inLayout(`<main><slot /></main>`)).toEqual(HTML);
		expect(await inLayout(`<svg><slot /></svg>`)).toEqual(SVG);
		expect(await inLayout(`<math><slot /></math>`)).toEqual([
			dom("script", "mathml"),
		]);
		expect(
			await inLayout(
				`<svg><foreignObject><div><slot /></div></foreignObject></svg>`,
			),
		).toEqual(HTML);
	});

	test("in a layout it is required, but where a title not known may leave a comment open; <body> ends the SVG it may leave", async () => {
		const layout = (title: string) => `---
const { title } = Astro.props;
---
<!doctype html>
<html><head><title>${title}</title></head><body><slot /></body></html>
<script>console.log("layout");</script>`;
		expect(
			await typesOf(`<L title="Home">${X}</L>`, {
				"L.astro": layout("{title}"),
			}),
		).toEqual({ x: HTML });
		expect(await inLayout(layout("{String(title)}"))).toEqual(HTML);
		expect(await inLayout(layout("{title}"))).toEqual([...HTML, null]);
	});

	test("it is nullable where the component may not render it, or the browser may make none of it there", async () => {
		expect(await inLayout(`{Astro.props.title && <p><slot /></p>}`)).toEqual([
			...HTML,
			null,
		]);
		expect(
			await inLayout(`{Astro.props.title.map(() => <p><slot /></p>)}`),
		).toEqual([...HTML, null]);
		expect(await inLayout(`<template><slot /></template>`)).toEqual([
			...HTML,
			null,
		]);
		// Its frontmatter may return: it then renders nothing.
		expect(
			await inLayout(
				`---\nif (!Astro.props.title) return;\n---\n<p><slot /></p>`,
			),
		).toEqual([...HTML, null]);
		expect(
			await typesOf(`<L />${X}`, {
				"L.astro": `---\nif (!Astro.props.title) return;\n---\n<p></p>`,
			}),
		).toEqual({ x: HTML });
		const form = `<L><form id="x"></form></L>`;
		expect(await typesOf(form, { "L.astro": `<main><slot /></main>` })).toEqual(
			{ x: [dom("form")] },
		);
		expect(await typesOf(form, { "L.astro": `<form><slot /></form>` })).toEqual(
			{ x: [dom("form"), null] },
		);
		const row = `<L><tr id="x"></tr></L>`;
		expect(
			await typesOf(row, { "L.astro": `<table><slot /></table>` }),
		).toEqual({ x: [dom("tr")] });
		expect(await typesOf(row, { "L.astro": `<main><slot /></main>` })).toEqual({
			x: [dom("tr"), null],
		});
		// What the template itself has around it is as anywhere.
		expect(
			await typesOf(`{a && <L>${X}</L>}`, {
				"L.astro": `<main><slot /></main>`,
			}),
		).toEqual({ x: [...HTML, null] });
		expect(
			await typesOf(`<template><L>${X}</L></template>`, {
				"L.astro": `<main><slot /></main>`,
			}),
		).toEqual({});
	});

	test("an id that repeats after a component, or in one, is for the check with what it renders to report; an element on which the browser makes none is a diagnostic", async () => {
		const files = { "C.astro": `<i></i><slot />` };
		const own = async (source: string) =>
			(await parse(`---\nimport C from "./C.astro";\n---\n${source}`, files))
				.diagnostics;
		expect(await own(`<C /><p id="d"></p><p id="d"></p>`)).toEqual([]);
		expect(await own(`<C><p id="d"></p><p id="d"></p></C>`)).toEqual([]);
		expect(await own(`<form><C /><form id="x"></form></form>`)).toEqual([
			{
				line: 4,
				message:
					'`id="x"` on <form> is on no element: the browser makes none of a <form> in a <form>. Move it out.',
			},
		]);
	});

	test("so is one in each place the component may render it, each way its tests go", async () => {
		expect(await inLayout(`<slot /><svg><slot /></svg>`)).toEqual([
			...HTML,
			...SVG,
		]);
		expect(
			await inLayout(
				`{Astro.props.title ? <svg><slot /></svg> : <p><slot /></p>}`,
			),
		).toEqual([...SVG, ...HTML]);
		expect(
			await typesOf(`<L svg>${X}</L>`, {
				"L.astro": `{Astro.props.svg ? <svg><slot /></svg> : <p><slot /></p>}`,
			}),
		).toEqual({ x: SVG });
		// An id made of values not known, as a prop, is not known.
		expect(
			await typesOf(`<L id={\`row-\${a}\`}>${X}</L>`, {
				"L.astro": `{Astro.props.id === "row-1" ? <svg><slot /></svg> : <p><slot /></p>}`,
			}),
		).toEqual({ x: [...SVG, ...HTML] });
	});

	test("through the components the component renders, and named slots", async () => {
		const files = {
			"Base.astro": `<svg><slot name="icon" /></svg><slot />`,
			"L.astro": `---
import Base from "./Base.astro";
---
<i id="own"></i><Base><slot name="mark" slot="icon" /><main><slot /></main></Base>`,
		};
		expect(
			await typesOf(`<L><a id="mark" slot="mark"></a>${X}</L>`, files),
		).toEqual({ mark: [dom("a", "svg")], x: HTML });
		expect(
			await typesOf(`<L><L><L>${X}</L></L></L>`, {
				"L.astro": `<main><slot /></main>`,
			}),
		).toEqual({ x: HTML });
	});

	test("an element after a component is typed by what the component leaves open, and by what is around it", async () => {
		const Card = `<article><h2>Card</h2><svg><path /></svg></article>`;
		expect(
			await typesOf(
				`<L><Card /><main></main>${X}</L><a id="after"></a><svg><Icon /><a id="in-svg"></a></svg><a id="after-svg"></a>`,
				{
					"L.astro": `<main><slot /></main>`,
					"Card.astro": Card,
					"Icon.astro": `<g><path /></g>`,
				},
			),
		).toEqual({
			x: HTML,
			after: [dom("a")],
			inSvg: [dom("a", "svg")],
			afterSvg: [dom("a")],
		});
		expect(
			await typesOf(`<Open /><a id="x"></a>`, {
				"Open.astro": `<Fragment set:html="<svg>" />`,
			}),
		).toEqual({ x: [dom("a", "svg")] });
		// In a component's frame, and after what it is passed.
		expect(
			await typesOf(`<L><p slot="a"></p>${X}</L>`, {
				"L.astro": `<svg><slot name="a" /><slot /></svg>`,
			}),
		).toEqual({ x: HTML });
	});

	test("in any namespace where the component's HTML before it is not known, or leaves markup unfinished", async () => {
		for (const layout of [
			`{Astro.props.title}<main><slot /></main>`,
			`<slot name="other" /><Fragment set:html={f()} /><slot />`,
			`<Fragment set:html="<!--" /><slot />`,
			`<title><slot /></title>`,
		])
			expect(await inLayout(layout), layout).toEqual(any("script"));
		expect(
			await typesOf(`<L title={a} />${X}`, {
				"L.astro": `<p></p>{Astro.props.title}`,
			}),
		).toEqual({ x: any("script") });
		expect(
			await typesOf(`<L />${X}`, { "L.astro": `<Fragment set:html="<!--" />` }),
		).toEqual({ x: any("script") });
		// So where the template leaves it unfinished before the component.
		expect(
			await typesOf(`<Fragment set:html="<!--" /><L>${X}</L>`, {
				"L.astro": `<slot />`,
			}),
		).toEqual({ x: any("script") });
	});

	test("in any where the component does not render it by a <slot> that is read", async () => {
		for (const layout of [
			// It renders none of it.
			`<main></main>`,
			`{false && <slot />}`,
			// What renders it may put it anywhere.
			`<slot />{f(<slot />)}`,
			`---\nconst html = await Astro.slots.render("default");\n---\n<slot /><svg set:html={html.trim()} />`,
			`---\nconst { slots } = Astro;\n---\n<slot /><svg set:html={slots.render("default")} />`,
			`<slot /><svg set:html={f(Astro)} />`,
			`<slot /><svg><slot name={Astro.props.title} /></svg>`,
			`---\nimport Side from "./Side.astro";\n---\n<slot /><Side side={<slot />} />`,
		])
			expect(
				await inLayout(layout, { "Side.astro": `{f(Astro.props.side)}` }),
				layout,
			).toEqual(any("script"));
		// Whether a slot is passed puts it nowhere.
		expect(
			await inLayout(`{Astro.slots.has("default") && <p><slot /></p>}`),
		).toEqual(HTML);
		// One in a text and in an element is the element's.
		expect(
			await inLayout(`<title><slot /></title><main><slot /></main>`),
		).toEqual(HTML);
	});

	test("in any where the component is not read: a function, one not known, itself, a server island, or a slot named at run time", async () => {
		const served = await project({ adapter });
		onTestFinished(() => served.close());
		const files = {
			"L.astro": `<main><slot /></main>`,
			"made.ts": `import { createComponent, render } from "astro/compiler-runtime";
export const Made = createComponent(() => render\`<i></i>\`);`,
		};
		for (const source of [
			`<Astro.self>${X}</Astro.self>`,
			`<Unknown>${X}</Unknown>`,
			`<Made>${X}</Made>`,
			`<L server:defer>${X}</L>`,
			`<L><script id="x" slot={a}></script></L>`,
		]) {
			const { bindings } = await served.parse(
				`---\nimport L from "./L.astro";\nimport { Made } from "./made";\nconst { a, Unknown } = Astro.props;\n---\n${source}`,
				files,
			);
			expect(
				bindings.map((b) => [b.propName, [...b.domTypes, null], b.isNullable]),
				source,
			).toEqual([["x", any("script"), true]]);
		}
	});

	test("markup in a component's props is in any, also where the component renders it", async () => {
		expect(
			await typesOf(`<L side={<a id="side"></a>}>${X}</L>`, {
				"L.astro": `<aside>{Astro.props.side}</aside><slot />`,
			}),
		).toEqual({ side: any("a"), x: HTML });
	});
});

describe("SVG and MathML after HTML not known", () => {
	test("after HTML not known, the end tag of <svg>, <math> or an element in them whose content is HTML may close one that HTML opened: an element after it may be in any namespace", async () => {
		const parsed = await parse(`<svg>{icon}</svg><a id="after-svg"></a>
<math set:html={formula}></math><a id="after-math"></a>
<svg><g>{icon}</g></svg><p></p><a id="after-breakout"></a>
<svg><foreignObject><h3>{title}</h3><p></p></foreignObject><path id="after-content"></path></svg>
<p></p><a id="after-drawing"></a>
<math><mtext><Fragment set:html={text} /><b></b></mtext><mo id="after-text"></mo></math>
<svg>{icon}<p></p></svg><a id="after-breakout-in-svg"></a>`);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["afterSvg", [dom("a"), dom("a", "svg"), dom("a", "mathml")], true],
			["afterMath", [dom("a"), dom("a", "svg"), dom("a", "mathml")], true],
			// An HTML tag closes all of them, up to one whose content is HTML.
			["afterBreakout", [dom("a")], true],
			[
				"afterContent",
				[dom("path"), dom("path", "svg"), dom("path", "mathml")],
				true,
			],
			["afterDrawing", [dom("a")], true],
			["afterText", [dom("mo"), dom("mo", "svg"), dom("mo", "mathml")], true],
			[
				"afterBreakoutInSvg",
				[dom("a"), dom("a", "svg"), dom("a", "mathml")],
				true,
			],
		]);
	});

	test("so may such an end tag wherever the HTML not known is: before the element it closes too, in a loop, in the markup a component is passed", async () => {
		const any = [dom("path"), dom("path", "svg"), dom("path", "mathml")];
		const label = `<foreignObject>{label}<p></p></foreignObject><path id="after"></path>`;
		for (const source of [
			`<svg>{icon}${label}</svg>`,
			`<svg><title>{title}</title>${label}</svg>`,
			`<svg>{labels.map((label) => <g>${label}</g>)}</svg>`,
			`<svg>{label ? <g>${label}</g> : <g></g>}</svg>`,
			`<Chart>${label}</Chart>`,
		]) {
			const parsed = await parse(
				`---\nimport Chart from "./Chart.astro";\nconst { icon, title, label, labels } = Astro.props;\n---\n${source}`,
				{ "Chart.astro": `<svg><slot /></svg>` },
			);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				source,
			).toEqual([["after", any, true]]);
		}
	});

	test("so may one that closes no element the template opened; in an HTML element the browser ignores it", async () => {
		const parsed = await parse(
			`{icon}<Fragment set:html={"<svg></math>"} /><a id="after-math"></a>`,
		);
		expect(parsed.bindings.map((b) => b.domTypes)).toEqual([
			[dom("a"), dom("a", "svg"), dom("a", "mathml")],
		]);
		const inHtml = await parse(
			`<svg>{icon}<Fragment set:html={"<div>"} /></svg><a id="in-div"></a>`,
		);
		expect(inHtml.bindings.map((b) => b.domTypes)).toEqual([[dom("a")]]);
	});

	test("one that closes an element opened since the HTML not known, or with none before it, leaves what follows in the namespace around that element", async () => {
		const parsed = await parse(`<svg><g><p></p></g></svg><a id="known"></a>
<h1>{title}</h1><p></p><svg><path></path></svg><button id="since"></button>`);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["known", [dom("a")], false],
			["since", [dom("button")], true],
		]);
	});

	test("a drawing with many of them after HTML not known, beside shapes that close themselves, is read in time in proportion to its length", async () => {
		const shapes = "<rect/>".repeat(10);
		const label = `<foreignObject><div>label</div></foreignObject>`;
		for (const drawing of [
			`<Fragment set:html={"${`${shapes}${label}`.repeat(300)}"} />`,
			`<Fragment set:html={"${shapes}"} />${label}`.repeat(300),
		]) {
			const parsed = await parse(
				`<h2>{title}</h2><svg>${drawing}</svg><button id="zoom"></button>`,
			);
			expect(parsed.bindings.map((b) => b.domTypes)).toEqual([
				[dom("button"), dom("button", "svg"), dom("button", "mathml")],
			]);
		}
	});

	test("the end tag of another element around HTML not known is taken to close none of them: what follows is HTML once an HTML tag closed them", async () => {
		const parsed = await parse(
			`---
import Card from "./Card.astro";
---
<Card><main><h1>{title}</h1><section>{text}<p></p></section><button id="after-section"></button></main></Card>
<svg><desc>{text}</desc></svg><p></p>
<section>{text}<p></p></section><button id="after-svg"></button>
<svg><a href="/"><path></path></a></svg>
<a>{text}<span></span></a><button id="after-link"></button>
<svg><g>{text}<p></p></g><a id="after-group"></a></svg>`,
			{ "Card.astro": `<slot />` },
		);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
			["afterSection", [dom("button")]],
			["afterSvg", [dom("button")]],
			["afterLink", [dom("button")]],
			["afterGroup", [dom("a")]],
		]);
	});

	test("markup begun in one part and finished in another may be such an end tag", async () => {
		const parsed = await parse(
			`<svg>{icon}<p></p><Fragment set:html={"</svg"} /><Fragment set:html={">"} /><a id="after"></a></svg>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
			["after", [dom("a"), dom("a", "svg"), dom("a", "mathml")]],
		]);
	});
});
