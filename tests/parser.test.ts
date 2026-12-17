import { describe, expect, test } from "vitest";
import { type Namespace, resolveDomType } from "../src/dom-types.ts";
import { parseAstroBindings } from "../src/parser.ts";

const dom = (tag: string, namespace: Namespace = "html") =>
	resolveDomType(tag, namespace);

const errors = (source: string) =>
	parseAstroBindings(source).diagnostics.map((d) => d.message);

describe("parseAstroBindings", () => {
	test("reads the required and conditional elements with an id", () => {
		const parsed = parseAstroBindings(`---
const { show, items } = Astro.props;
---
<form>
	{show && <div id="promo-banner" />}
	<select id="plan-type"></select>
	<ul id="photo-cards">{items.map((i) => <li>{i}</li>)}</ul>
	<my-el id='custom'></my-el>
	<input id={"literal-in-braces"} />
</form>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings).toEqual([
			{
				propName: "promoBanner",
				id: "promo-banner",
				tagNames: ["div"],
				domTypes: [dom("div")],
				isNullable: true,
			},
			{
				propName: "planType",
				id: "plan-type",
				tagNames: ["select"],
				domTypes: [dom("select")],
				isNullable: false,
			},
			{
				propName: "photoCards",
				id: "photo-cards",
				tagNames: ["ul"],
				domTypes: [dom("ul")],
				isNullable: false,
			},
			{
				propName: "custom",
				id: "custom",
				tagNames: ["my-el"],
				domTypes: [dom("my-el")],
				isNullable: false,
			},
			{
				propName: "literalInBraces",
				id: "literal-in-braces",
				tagNames: ["input"],
				domTypes: [dom("input")],
				isNullable: false,
			},
		]);
	});

	test("ignores the frontmatter, the content of scripts and styles, the styles Astro processes, and spread attributes", () => {
		const parsed = parseAstroBindings(`---
const html = '<p id="in-frontmatter"></p>';
---
<div {...Astro.props}></div>
<script>document.body.id = "x"; const s = '<p id="in-script">';</script>
<style id="processed">#in-style { color: red; }</style>
<style is:global id="global">p { color: red; }</style>`);
		expect(parsed.bindings).toEqual([]);
		expect(parsed.diagnostics).toEqual([]);
	});

	test("a <script> with an attribute other than src, and a <style is:inline>, are rendered as written: their ids are bound", () => {
		const parsed = parseAstroBindings(
			`<script id="data" type="application/json">[1]</script><script is:inline id="inline">const s = '<p id="in-script">';</script><style is:inline id="inline-style"></style>`,
		);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["data", [dom("script")], false],
			["inline", [dom("script")], false],
			["inlineStyle", [dom("style")], false],
		]);
	});

	test("an id that is not a static string, or is not on an element of this template, is not bound", () => {
		const parsed = parseAstroBindings(`<div>
	<p id={name}></p>
	<p id={\`t\`}></p>
	<p id></p>
	{items.map((i) => <li id={\`row-\${i}\`}>{i}</li>)}
	<Card id="card" />
	<Foo.Bar id="bar" />
	<Fragment id="f" />
	<slot id="s" />
	<div set:html={html}><p id="c" /></div>
	<div set:text={text}><p id="d" /></div>
	<Fragment set:html={html}><p id="e" /></Fragment>
	<Fragment set:text={text}><p id="f" /></Fragment>
	<Card set:html={html}><p id="g" /></Card>
	<Card set:text={text}><p id="h" slot="named" /></Card>
</div>`);
		expect(parsed.bindings).toEqual([]);
		expect(parsed.diagnostics).toEqual([]);
	});

	test("a spread before an id may set the id at run time: the browser keeps the first one", () => {
		const parsed = parseAstroBindings(
			`<p {...rest} id="after-spread"></p><p id="before-spread" {...rest}></p>`,
		);
		expect(parsed.bindings.map((b) => b.propName)).toEqual(["beforeSpread"]);
	});

	test("attribute names are not case-sensitive, and the first of a name is the one the browser keeps", () => {
		const parsed = parseAstroBindings(
			`<p ID="upper"></p><p id="first" ID="second"></p>`,
		);
		expect(parsed.bindings.map((b) => b.propName)).toEqual(["upper", "first"]);
	});

	test("<slot is:inline> is an element, and its children always render", () => {
		const parsed = parseAstroBindings(
			`<slot is:inline id="s"><p id="in-slot"></p></slot>`,
		);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["s", [dom("slot")], false],
			["inSlot", [dom("p")], false],
		]);
	});

	test("an id inside an element whose content the browser never parses as elements is not bound", () => {
		const inert = [
			"template",
			"noscript",
			"textarea",
			"title",
			"iframe",
			"xmp",
			"noembed",
			"noframes",
			"plaintext",
		];
		for (const tag of inert)
			expect(
				parseAstroBindings(`<div><${tag}><p id="x"></p></${tag}></div>`)
					.bindings,
				tag,
			).toEqual([]);
	});

	test("an id is named as the browser reads it: Astro escapes an expression's string", () => {
		const parsed = parseAstroBindings(
			`<p id='c\r\nd\re'></p><p id={"e&amp;f\\rg\\0"}></p><p id="h\fi"></p><p id={"a&b"}></p>`,
		);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings.map((b) => [b.propName, b.id])).toEqual([
			// A CR is read as LF, and NUL as U+FFFD.
			["cDE", "c\nd\ne"],
			["eAmpFG", "e&amp;f\ng\uFFFD"],
			["hI", "h\fi"],
			["aB", "a&b"],
		]);
	});

	test("reads ids inside fragments", () => {
		const parsed = parseAstroBindings(
			`<><p id="a" /></><Fragment><p id="b" /></Fragment>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["a", false],
			["b", false],
		]);
	});

	test("one static element among conditional ones is required", () => {
		const parsed = parseAstroBindings(
			`{a && <p id="x" />}<span id="x"></span>{b && <p id="x" />}`,
		);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings).toMatchObject([
			{
				propName: "x",
				tagNames: ["p", "span"],
				domTypes: [dom("p"), dom("span")],
				isNullable: false,
			},
		]);
	});

	test("an element that is the whole expression always renders", () => {
		const parsed = parseAstroBindings(
			`<div>{<p id="a" />}{(<><i id="b" /></>)}</div>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["a", false],
			["b", false],
		]);
	});

	test("elements only in expressions are nullable", () => {
		const parsed = parseAstroBindings(
			`{a && <p id="x" />}{b || <div id="x" />}`,
		);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings).toMatchObject([
			{ tagNames: ["p", "div"], isNullable: true },
		]);
	});

	test("an id used more than once is typed by all its elements: bind finds the first", () => {
		const parsed = parseAstroBindings(`<div>
	<p id="twice"></p>
	<span id="twice"></span>
	{items.map(() => <li id="row"></li>)}
	{(() => { if (a) return <p id="either"/>; return <i id="either"/>; })()}
</div>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, b.tagNames, b.isNullable]),
		).toEqual([
			["twice", ["p", "span"], false],
			["row", ["li"], true],
			["either", ["p", "i"], true],
		]);
	});

	test("a template the compiler cannot parse is left to Astro, which reports it", () => {
		expect(parseAstroBindings(`<p></p>\n<div id="a">{`).diagnostics).toEqual(
			[],
		);
	});

	describe("diagnostics", () => {
		test("an id must have a letter or digit", () => {
			expect(errors(`<p id="--"></p><p id=""></p>`)).toEqual([
				'`id="--"` on <p> has no letter or digit to name it by.',
				'`id=""` on <p> has no letter or digit to name it by.',
			]);
		});

		test("two ids cannot become one identifier", () => {
			expect(errors(`<p id="plan-type"></p><p id="plan_type"></p>`)).toEqual([
				'ids "plan-type" and "plan_type" collide on "planType".',
			]);
		});

		test("an id written in HTML has no `&`, which may start a character reference", () => {
			expect(
				errors(
					`<b id="a&amp;b" /><i id=c&#x41;d /><div is:raw><u id='e&f'></u></div><s id={"g&h"} />`,
				),
			).toEqual([
				'`id="a&amp;b"` on <b> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
				'`id="c&#x41;d"` on <i> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
				'`id="e&f"` on <u> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
			]);
		});

		test("an id rendered more than once is reported once", () => {
			expect(
				errors(`<svg>{xs.map(() => <g><p id="--"></p></g>)}</svg>`),
			).toEqual(['`id="--"` on <p> has no letter or digit to name it by.']);
		});

		test("each diagnostic gives the line of the element it is about", () => {
			const parsed = parseAstroBindings(`<div>
	<p id="--"></p>
	<p id="d-e"></p>
	<p id="d_e"></p>
</div>`);
			expect(parsed.diagnostics).toEqual([
				{
					message: '`id="--"` on <p> has no letter or digit to name it by.',
					line: 2,
				},
				{ message: 'ids "d-e" and "d_e" collide on "dE".', line: 4 },
			]);
		});
	});

	describe("where elements are at run time", () => {
		test("a component's children are nullable: it renders them only through a <slot>", () => {
			const parsed = parseAstroBindings(
				`<div><Modal><button id="ok" /></Modal></div>`,
			);
			expect(parsed.diagnostics).toEqual([]);
			expect(parsed.bindings).toMatchObject([
				{ propName: "ok", isNullable: true },
			]);
		});

		test("an element in every branch of a ternary is required, typed by the union of the branches", () => {
			const parsed = parseAstroBindings(`<div>
	{a ? <input id="field" /> : <textarea id="field" />}
	{a ? (<b id="mark" />) : b ? <i id="mark" /> : <u id="mark" />}
	{a ? <p id="only-one" /> : null}
	{a ? <p id="in-call" /> : (b ?? <p id="in-call" />)}
	{a ? <><p id="nested" /></> : <div><p id="nested" /></div>}
	{f(<p id="in-test" />) ? <i /> : null}
</div>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.tagNames, b.isNullable]),
			).toEqual([
				["field", ["input", "textarea"], false],
				["mark", ["b", "i", "u"], false],
				["onlyOne", ["p"], true],
				["inCall", ["p"], true],
				["nested", ["p"], false],
				// The test of a ternary is not rendered: a call in it may render the element.
				["inTest", ["p"], true],
			]);
		});

		test("a slot's fallback content is nullable, set:html or not: Astro renders a slot's own", () => {
			const parsed = parseAstroBindings(
				`<div><slot><p id="fb" /></slot><slot set:html={h}><p id="kept" /></slot></div>`,
			);
			expect(parsed.diagnostics).toEqual([]);
			expect(parsed.bindings).toMatchObject([
				{ propName: "fb", isNullable: true },
				{ propName: "kept", isNullable: true },
			]);
		});

		test("markup in a component's props is nullable: the component renders it where and if it chooses", () => {
			const parsed = parseAstroBindings(`<div>
	<Layout sidebar={<nav id="side-nav"><a id="home" /></nav>} footer={a ? <p id="foot" /> : null} {...{ extra: <i id="spread" /> }} />
	<Card set:html={h} header={<h2 id="header" />}><p id="dropped" /></Card>
	<svg><Icon label={<title id="label" />} /></svg>
</div>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
			).toEqual([
				["sideNav", [dom("nav")], true],
				["home", [dom("a")], true],
				["foot", [dom("p")], true],
				["spread", [dom("i")], true],
				["header", [dom("h2")], true],
				["label", [dom("title", "svg")], true],
			]);
		});

		test("SVG and MathML elements are typed in their namespace", () => {
			const parsed = parseAstroBindings(`<div>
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

		test("the content of an HTML integration point in SVG or MathML is HTML", () => {
			const parsed = parseAstroBindings(`<div>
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

		test("an HTML tag in SVG or MathML ends it: that element and every one after it are HTML", () => {
			const parsed = parseAstroBindings(`<div>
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

		test("only HTML elements hold their content as text or out of the document: in SVG, <textarea>, <title> and <template> are elements", () => {
			const parsed = parseAstroBindings(
				`<svg><textarea><g id="in-textarea"></g></textarea><title><g id="in-title"></g></title><template><g id="in-template"></g></template></svg>`,
			);
			expect(parsed.bindings.map((b) => b.propName)).toEqual([
				"inTextarea",
				"inTitle",
				"inTemplate",
			]);
		});

		test("an HTML tag closes every SVG and MathML element up to one whose content is HTML, and an end tag closes the nearest of its name", () => {
			const parsed = parseAstroBindings(`<div>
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

		test("<mglyph> and <malignmark> in <mi>…<mtext> are MathML; <math> in SVG is SVG, and <svg> in MathML is MathML", () => {
			const parsed = parseAstroBindings(`<div>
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

		test("SVG tag names get the case the browser gives them, <foreignObject> included; MathML tag names keep theirs", () => {
			const parsed = parseAstroBindings(
				`<svg><foreignobject><a id="html-link"></a></foreignobject><clippath id="clip"></clippath></svg><math><clippath id="math-clip"></clippath></math>`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
				["htmlLink", [dom("a")]],
				["clip", [dom("clipPath", "svg")]],
				["mathClip", [dom("clippath", "mathml")]],
			]);
		});

		test("an element after an HTML tag that may or may not render in SVG is typed by both namespaces", () => {
			const parsed = parseAstroBindings(`<div>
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
				["repeated", [dom("g", "svg"), dom("g")], true],
				// An HTML <title> holds text: the <b> is there only when the SVG is open.
				["inTitle", [dom("b")], true],
			]);
		});
	});

	describe("is:raw", () => {
		test("Astro renders the markup as written, and the browser reads it as HTML", () => {
			const parsed = parseAstroBindings(`<div is:raw>
	<p id="raw-p">{a && <i id="raw-i"></i>}</p>
	<Card id="raw-card"></Card>
	<svg><circle id=raw-circle /><p id='raw-out'></p></svg>
	<textarea><b id="in-text"></b></textarea>
	<template><b id="in-template"></b></template>
	<template><svg><p id="breaks-out"></p></svg><b id="after-breakout"></b></template>
	<b id="raw-b" ID="ignored"></b><b id></b><b class="c" id="after-class"></b><b id=it's></b>
	<p id="--"></p>
	<script id="raw-script">var a = "<b id='in-script'>";</script><style id=raw-style><b id='in-style'></b></style>
</div>`);
			expect(parsed.diagnostics).toEqual([
				{
					message: '`id="--"` on <p> has no letter or digit to name it by.',
					line: 9,
				},
			]);
			expect(
				parsed.bindings.map((b) => [
					b.propName,
					b.tagNames,
					b.domTypes,
					b.isNullable,
				]),
			).toEqual([
				["rawP", ["p"], [dom("p")], false],
				["rawI", ["i"], [dom("i")], false],
				["rawCard", ["card"], [dom("card")], false],
				["rawCircle", ["circle"], [dom("circle", "svg")], false],
				["rawOut", ["p"], [dom("p")], false],
				["rawB", ["b"], [dom("b")], false],
				["afterClass", ["b"], [dom("b")], false],
				["itS", ["b"], [dom("b")], false],
				["rawScript", ["script"], [dom("script")], false],
				["rawStyle", ["style"], [dom("style")], false],
			]);
		});

		test("an element left open closes as the browser closes it", () => {
			const parsed = parseAstroBindings(
				`<div is:raw><svg><g></div><circle id="after"></circle><div is:raw />`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
				["after", [dom("circle")]],
			]);
		});

		test("void elements, and SVG and MathML elements written self-closing, close as they open", () => {
			const parsed = parseAstroBindings(
				`<div is:raw><svg><foreignObject><img></foreignObject><circle id="after-void"></circle></svg><svg/><circle id="after-svg"></circle><svg><foreignObject/><circle id="after-foreign-object"></circle></svg></div>`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
				["afterVoid", [dom("circle", "svg")]],
				["afterSvg", [dom("circle")]],
				["afterForeignObject", [dom("circle", "svg")]],
			]);
		});

		test("an end tag with no HTML element of its name open after the nearest HTML element is ignored", () => {
			const parsed = parseAstroBindings(
				`<div is:raw><svg><g><foreignObject><p></g><a id="after-g"></a></p></foreignObject></g></svg><svg><a><foreignObject><p></a><circle id="after-a"></circle></p></foreignObject></a></svg></div>`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
				["afterG", [dom("a")]],
				["afterA", [dom("circle")]],
			]);
		});

		test("a CDATA section is skipped in SVG and MathML; in HTML, `<![CDATA[` starts a comment up to `>`", () => {
			const parsed = parseAstroBindings(
				`<div is:raw><p><svg><![CDATA[a>b<i id="in-cdata"></i>]]></svg></p><![CDATA[a>b<i id="after-comment"></i>]]></div>`,
			);
			expect(parsed.bindings.map((b) => b.propName)).toEqual(["afterComment"]);
		});

		test("ids in markup read in more than one way are in the order of the template", () => {
			const parsed = parseAstroBindings(
				`<svg>{c ? <p></p> : <g></g>}<g is:raw><textarea><b id="in-textarea"></b></textarea><b id="after-textarea"></b></g></svg>`,
			);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
			).toEqual([
				["inTextarea", [dom("b")], true],
				["afterTextarea", [dom("b")], false],
			]);
		});

		test("markup in conditional content, or that the browser reads only when SVG is open, is nullable", () => {
			const parsed = parseAstroBindings(`<div>
	{c && <div is:raw><p id="conditional"></p></div>}
	<svg>{c && <p></p>}<g is:raw><textarea><b id="breaks-out"></b></textarea></g></svg>
</div>
<Card is:raw><p id="slotted"></p></Card>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
			).toEqual([
				["conditional", [dom("p")], true],
				["breaksOut", [dom("b")], true],
				["slotted", [dom("p")], true],
			]);
		});

		test("markup that leaves an element open each time it renders ends", () => {
			const parsed = parseAstroBindings(
				`{xs.map(() => <div is:raw><div></div>)}<p id="after"></p>`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["after", false],
			]);
		});
	});
});
