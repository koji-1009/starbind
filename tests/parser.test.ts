// What a template binds: which of its elements, each with its id, name, type, and whether it is required.
// What the build decides of its code, the HTML around its elements, its conditions and its
// diagnostics are in the `parser-*.test.ts` files.

import { describe, expect, test } from "vitest";
import { bound, dom, idOf, ids, parse } from "./template.ts";

describe("the elements with an id", () => {
	test("reads the required and conditional elements with an id", async () => {
		const parsed = await parse(`---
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
				parts: ["promo-banner"],
				params: [],
				tagNames: ["div"],
				domTypes: [dom("div")],
				isNullable: true,
				reasons: ["expression"],
			},
			{
				propName: "planType",
				parts: ["plan-type"],
				params: [],
				tagNames: ["select"],
				domTypes: [dom("select")],
				isNullable: false,
				reasons: [],
			},
			{
				propName: "photoCards",
				parts: ["photo-cards"],
				params: [],
				tagNames: ["ul"],
				domTypes: [dom("ul")],
				isNullable: false,
				reasons: [],
			},
			// After the value of `items.map(…)`, not known, which may be HTML that leaves markup
			// unfinished: the browser may make an element in HTML, SVG or MathML, or none.
			{
				propName: "custom",
				parts: ["custom"],
				params: [],
				tagNames: ["my-el"],
				domTypes: [dom("my-el"), dom("my-el", "svg"), dom("my-el", "mathml")],
				isNullable: true,
				reasons: ["unknown"],
			},
			{
				propName: "literalInBraces",
				parts: ["literal-in-braces"],
				params: [],
				tagNames: ["input"],
				domTypes: [dom("input"), dom("input", "svg"), dom("input", "mathml")],
				isNullable: true,
				reasons: ["unknown"],
			},
		]);
	});

	test("ignores the frontmatter, the content of scripts and styles, the styles Astro processes, and spread attributes", async () => {
		const parsed = await parse(`---
const html = '<p id="in-frontmatter"></p>';
---
<div {...Astro.props}></div>
<script>document.body.id = "x"; const s = '<p id="in-script">';</script>
<style id="processed">#in-style { color: red; }</style>
<style is:global id="global">p { color: red; }</style>`);
		expect(parsed.bindings).toEqual([]);
		expect(parsed.diagnostics).toEqual([]);
	});

	test("a <script> with an attribute other than src, and a <style is:inline>, are rendered as written: their ids are bound", async () => {
		const parsed = await parse(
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

	test("an id with no value, or not on an element of this template, is not bound", async () => {
		const parsed = await parse(`<div>
	<p id></p>
	<Card id="card" />
	<Foo.Bar id="bar" />
	<Fragment id="f" />
	<slot id="s" />
	<div set:html={html}><p id="c" /></div>
	<div set:html={'<p id="in-html"></p>'}><p id="known-html" /></div>
	<div set:text={text}><p id="d" /></div>
	<Fragment set:html={html}><p id="e" /></Fragment>
	<Fragment set:text={text}><p id="f" /></Fragment>
	<Card set:html={html}><p id="g" /></Card>
	<Card set:text={text}><p id="h" slot="named" /></Card>
</div>`);
		expect(parsed.bindings).toEqual([]);
		expect(parsed.diagnostics).toEqual([]);
	});

	test("an id inside an element whose content the browser never parses as elements is not bound", async () => {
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
				(await parse(`<div><${tag}><p id="x"></p></${tag}></div>`)).bindings,
				tag,
			).toEqual([]);
	});

	test("<slot is:inline> is an element, and its children always render", async () => {
		const parsed = await parse(
			`<slot is:inline id="s"><p id="in-slot"></p></slot>`,
		);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["s", [dom("slot")], false],
			["inSlot", [dom("p")], false],
		]);
	});

	test("reads ids inside fragments", async () => {
		const parsed = await parse(
			`<><p id="a" /></><Fragment><p id="b" /></Fragment>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["a", false],
			["b", false],
		]);
	});

	test("a name bound to a component renders it", async () => {
		const parsed = await parse(`---
const W = Fragment;
---
<W><em id="w"></em></W>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
		).toEqual([["w", "w", false]]);
	});

	test("a string a tag names renders an element of that name", async () => {
		const parsed = await parse(`---
const Tag = "h1";
const Heading = { level: "h2" } as const;
---
<Tag id="title"></Tag>
<Heading.level id="sub"></Heading.level>
<Tag id="title"></Tag>`);
		expect(
			parsed.bindings.map((b) => [b.propName, b.tagNames, b.isNullable]),
		).toEqual([
			["title", ["h1"], false],
			["sub", ["h2"], false],
		]);
		expect(parsed.diagnostics.map((d) => d.message)).toEqual([
			'`id="title"` on <h1> repeats the id of <h1> on line 5: both always render, and an id must be unique.',
		]);
	});

	test("one static element among conditional ones is required", async () => {
		const parsed = await parse(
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

	test("an element that is the whole expression always renders", async () => {
		const parsed = await parse(
			`<div>{<p id="a" />}{(<><i id="b" /></>)}</div>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["a", false],
			["b", false],
		]);
	});

	test("an element in what a `{…}` is known to give is required", async () => {
		const parsed = await parse(
			`{[<p id="a"></p>, <b id="b"></b>]}{({ nav: <nav id="nav"></nav> }).nav}`,
		);
		expect(parsed.bindings.map((b) => [idOf(b), b.isNullable])).toEqual([
			["a", false],
			["b", false],
			["nav", false],
		]);
	});

	test("an element that starts a statement in a `{…}` is bound, nullable", async () => {
		for (const statements of [
			`<li id="x">{i}</li>`,
			`f(i); <li id="x">{i}</li>`,
			`if (i) <li id="x">{i}</li>`,
			`for await (const j of i) <li id="x">{j}</li>`,
		]) {
			const { bindings } = await parse(
				`{["a"].map(async (i) => { ${statements} })}`,
			);
			expect(
				bindings.map((b) => [b.propName, b.isNullable]),
				statements,
			).toEqual([["x", true]]);
		}
	});

	test("elements only in expressions are nullable", async () => {
		const parsed = await parse(`{a && <p id="x" />}{b || <div id="x" />}`);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings).toMatchObject([
			{ tagNames: ["p", "div"], isNullable: true },
		]);
	});

	test("an id used more than once is typed by all its elements: bind finds the first", async () => {
		const parsed = await parse(`<div>
	<p id="twice"></p>
	{show && <span id="twice"></span>}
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

	test("a template the compiler cannot parse is left to Astro, which reports it", async () => {
		expect(await parse(`<p></p>\n<div id="a">{`)).toEqual({
			bindings: [],
			diagnostics: [],
			counted: new Map(),
			elements: new Map(),
		});
	});
});

describe("why an element is nullable", () => {
	/** The reasons of each binding, of a template whose component `<L>` is `layout`. */
	const why = async (source: string, layout = "<main><slot /></main>") => {
		const { bindings, diagnostics } = await parse(
			`---\nimport L from "./L.astro";\nconst { a, items, Unread } = Astro.props;\n---\n${source}`,
			{ "L.astro": layout },
		);
		expect(diagnostics, source).toEqual([]);
		return Object.fromEntries(bindings.map((b) => [b.propName, b.reasons]));
	};

	test("what it is in may not render it: a `{…}`, a component it is passed to, the fallback of a <slot>", async () => {
		for (const source of [
			`{a && <p id="x"></p>}`,
			`{a ?? <p id="x"></p>}`,
			`{items.map(() => <p id="x"></p>)}`,
			`{a(<p id="x"></p>) && <i></i>}`,
			`{a && <L><p id="x"></p></L>}`,
			`{a && (a ? <p id="x"></p> : <i id="x"></i>)}`,
		])
			expect(await why(source), source).toEqual({ x: ["expression"] });
		for (const [source, layout] of [
			[`<Unread><p id="x"></p></Unread>`],
			[`<Astro.self><p id="x"></p></Astro.self>`],
			[`<L><p id="x" slot={a}></p></L>`],
			[`<L side={<p id="x"></p>} />`],
			[`<L><p id="x"></p></L>`, `<main></main>`],
			[`<L><p id="x"></p></L>`, `{Astro.props.a && <slot />}`],
			[`<L><p id="x"></p></L>`, `{Astro.props.a.map(() => <slot />)}`],
			[`<L a={a}><p id="x"></p></L>`, `{Astro.props.a && <slot />}`],
			[
				`<L a={a}><p id="x"></p></L>`,
				`---\nif (Astro.props.a) return;\n---\n<slot />`,
			],
		] as [string, string?][])
			expect(await why(source, layout), `${source} ${layout}`).toEqual({
				x: ["component"],
			});
		for (const source of [
			`<slot><p id="x"></p></slot>`,
			`<slot name={a}><p id="x"></p></slot>`,
			`<slot name={await a}><p id="x"></p></slot>`,
		])
			expect(await why(source), source).toEqual({ x: ["fallback"] });
		expect(await why(`{a && <Unread><p id="x"></p></Unread>}`)).toEqual({
			x: ["component", "expression"],
		});
	});

	test("the frontmatter may return, beside what else may not render it", async () => {
		const { bindings } = await parse(`---
const { a } = Astro.props;
if (a) return;
---
<p id="x"></p>{a && <p id="y"></p>}`);
		expect(bindings.map((b) => [b.propName, b.reasons])).toEqual([
			["x", ["return"]],
			["y", ["return", "expression"]],
		]);
	});

	test("the browser may not have it, though it renders: HTML before it, what a component has around it, or a spread", async () => {
		for (const source of [
			`{a}<p id="x"></p>`,
			`<slot /><p id="x"></p>`,
			// Each way the test goes renders one.
			`{items}{a ? <p id="x"></p> : <i id="x"></i>}`,
			`{a ? <p id="x"></p> : <>{items}<i id="x"></i></>}`,
			`{items}<L><p id="x"></p></L>`,
		])
			expect(await why(source), source).toEqual({ x: ["unknown"] });
		expect(
			await why(
				`<L a={a}><p id="x"></p></L>`,
				`<title>{Astro.props.a}</title><body><slot /></body>`,
			),
		).toEqual({ x: ["unknown"] });
		expect(
			await why(`{a && <Fragment set:html="<!--" />}<p id="x"></p>`),
		).toEqual({ x: ["unfinished"] });
		for (const layout of [
			`<template><slot /></template>`,
			`<form><slot /></form>`,
		])
			expect(await why(`<L><form id="x"></form></L>`, layout), layout).toEqual({
				x: ["around"],
			});
		expect(await why(`<L><tr id="x"></tr></L>`)).toEqual({ x: ["around"] });
		expect(await why(`<my-el id="x" {...a}></my-el>`)).toEqual({
			x: ["spread"],
		});
	});

	test("an id on many elements has the reasons of each, once; one required, or a function, has none", async () => {
		expect(
			await why(
				`{a && <p id="x"></p>}{a && <p id="x"></p>}<slot><p id="x"></p></slot>`,
			),
		).toEqual({ x: ["expression", "fallback"] });
		expect(await why(`{a && <p id="x"></p>}<p id="x"></p>`)).toEqual({
			x: [],
		});
		expect(await why(`{a && <p id={a}></p>}`)).toEqual({ a: [] });
	});
});

describe("ids known at build time", () => {
	test("an id built at build time from strings, with `( )`, template literals and `+`, is bound", async () => {
		const parsed = await parse(`<p id={("in-parens")}></p>
<p id={\`template\`}></p>
<p id={\`template-\${"with"}-\${("strings")}\`}></p>
<p id={"plus-" + "sign"}></p>
<p id={("all-" + \`of-\${"them" + \`-\${"nested"}\`}\`)}></p>
<p id={("left" || "right") + "-in-parens"}></p>
<p id={\`a&amp;b\`}></p>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(ids(parsed)).toEqual([
			["inParens", "in-parens"],
			["template", "template"],
			["templateWithStrings", "template-with-strings"],
			["plusSign", "plus-sign"],
			["allOfThemNested", "all-of-them-nested"],
			["leftInParens", "left-in-parens"],
			// Astro escapes it, as it does `{"…"}`: the browser reads it as written.
			["aAmpB", "a&amp;b"],
		]);
	});

	test("numbers are constants too: an id renders a number as its text", async () => {
		const parsed = await parse(
			`<p id={"d-" + 1}></p><p id={1}></p><p id={"n-" + 1 + 2}></p><p id={1 + 2}></p><p id={\`t-\${3}\`}></p>`,
		);
		expect(parsed.diagnostics).toEqual([]);
		expect(ids(parsed)).toEqual([
			["d1", "d-1"],
			["_1", "1"],
			["n12", "n-12"],
			["_3", "3"],
			["t3", "t-3"],
		]);
	});

	test("any other constant renders as its text, as Astro renders it: booleans, regular expressions, bigints, objects", async () => {
		const parsed = await parse(`---
const IDS = { a: "a" } as const;
---
<p id={true}></p>
<p id={\`x-\${false}\`}></p>
<p id={/re/g}></p>
<p id={\`r-\${/a\\/[/]/yig}\`}></p>
<p id={2n}></p>
<p id={IDS}></p>
<p id={"a-" + null}></p>
<p id={\`u-\${undefined}\`}></p>
<p id={"o-" + IDS}></p>
<p id={true + 2}></p>
<p id={2n + 1}></p>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(ids(parsed)).toEqual([
			["true", "true"],
			["xFalse", "x-false"],
			["reG", "/re/g"],
			// Its flags render in their own order.
			["rAGiy", "r-/a\\/[/]/giy"],
			["_2", "2"],
			["objectObject", "[object Object]"],
			["aNull", "a-null"],
			["uUndefined", "u-undefined"],
			["oObjectObject", "o-[object Object]"],
			// `+` adds as JavaScript does; what throws (`2n + 1`) fails the render.
			["_3", "3"],
			["value", "{value}"],
		]);
	});

	test("an id is named as the browser reads it: Astro escapes an expression's string", async () => {
		const parsed = await parse(
			`<p id='c\r\nd\re'></p><p id={"e&amp;f\\rg\\r\\0"}></p><p id="h\fi"></p><p id={"a&b"}></p>`,
		);
		expect(parsed.diagnostics).toEqual([]);
		expect(ids(parsed)).toEqual([
			// A CR is read as LF, and NUL as U+FFFD.
			["cDE", "c\nd\ne"],
			["eAmpFG", "e&amp;f\ng\n\uFFFD"],
			["hI", "h\fi"],
			["aB", "a&b"],
		]);
	});

	test("after a CR alone in an attribute's value, which Astro's compiler maps a line late, ids and diagnostics are where the source writes them", async () => {
		const parsed = await parse(`---
const { items } = Astro.props;
---
<p title="a\rb"></p>
<i id={"k-a"}></i><b id="k_a"></b>
<i id="d"></i>
<b id="d"></b>
<ul>{items.map((item) => <li id={\`row-\${item.id}\`}></li>)}</ul>`);
		// A CR alone ends a line, as the compiler and editors count lines.
		expect(parsed.diagnostics).toEqual([
			{ line: 6, message: `ids {"k-a"} and "k_a" collide on "kA".` },
			{
				line: 8,
				message:
					'`id="d"` on <b> repeats the id of <i> on line 7: both always render, and an id must be unique.',
			},
		]);
		expect(ids(parsed)).toEqual([
			["kA", "k-a"],
			["d", "d"],
			["row", "row-{itemId}"],
		]);
	});
});

describe("ids set at run time", () => {
	test("an id is a function of the values its expression leaves to run time, named for its text, else for them", async () => {
		const parsed = await parse(`---
const { name, item, items } = Astro.props;
const PREFIX = "row";
---
<ul>{items.map((item) => <li id={\`\${PREFIX}-\${item.id}\`}></li>)}</ul>
<p id={name}></p>
<p id={"a-" + name}></p>
<p id={name + "-b"}></p>
<p id={"cell-" + item.x + "-" + item.y}></p>
<p id={\`\${item["kind"]}-label\`}></p>
<p id={getId(item)}></p>
<p id={item?.code}></p>
<p id={(item as Item).ref!}></p>
<p id={\`pair-\${a}-\${a2}-\${a}\`}></p>
<p id={this.default}></p>
<p id={\`y-\${this.yield}-\${this.eval}\`}></p>
<p id={item[key]}></p>
<p id={1 + count}></p>
<p id={\`m-\${count - 1}\`}></p>
<p id={"sum-" + (count + 1)}></p>
<p id={((name)) + ("-" + (count)) + "-both"}></p>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(ids(parsed)).toEqual([
			["row", "row-{itemId}"],
			["name", "{name}"],
			["a", "a-{name}"],
			["b", "{name}-b"],
			["cell", "cell-{itemX}-{itemY}"],
			["label", "{itemKind}-label"],
			["getId", "{getId}"],
			["itemCode", "{itemCode}"],
			["itemRef", "{itemRef}"],
			// Each parameter has its own name.
			["pair", "pair-{a}-{a2}-{a3}"],
			// A reserved word cannot name a parameter, nor one reserved in a module, which is
			// strict, nor `eval` or `arguments`.
			["defaultValue", "{defaultValue}"],
			["y", "y-{yieldValue}-{evalValue}"],
			["item", "{item}"],
			// `+` between values that may be numbers adds them: one value.
			["value", "{value}"],
			["m", "m-{value}"],
			["sum", "sum-{value}"],
			["both", "{name}-{count}-both"],
		]);
		expect(parsed.bindings.every((b) => b.isNullable)).toBe(true);
	});

	test("Astro renders no id for nothing, `null` or `undefined`: those are not bound", async () => {
		const parsed = await parse(`<p id={}></p>
<p id={/* nothing */}></p>
<p id={undefined}></p>
<p id={null}></p>
<p {...rest} id={name}></p>`);
		expect(parsed.bindings).toEqual([]);
		expect(parsed.diagnostics).toEqual([]);
	});

	test("an empty id without a value or from an expression is not bound; one written is a diagnostic", async () => {
		const parsed = await parse(`<p id></p><p id={""}></p><p id=""></p>`);
		expect(parsed.bindings).toEqual([]);
		expect(parsed.diagnostics.map((d) => d.message)).toEqual([
			'`id=""` on <p> has no letter or digit to name it by.',
		]);
	});

	test("a function is typed by every element whose id the values passed may make: bind finds the first", async () => {
		const parsed = await parse(`<div id="photo-cards"></div>
{photos.map((photo) => <button id={\`photo-\${photo}\`}></button>)}
<span id="other"></span>
<i id={\`x\${a}y\`}></i>
<b id="xy"></b>
<a id={\`\${b}-end\`}></a>
<p id={slug}></p>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings.map((b) => [b.propName, b.tagNames])).toEqual([
			// An id written as text is typed by its own elements, as it was.
			["photoCards", ["div"]],
			["photo", ["button", "div", "a", "p"]],
			["other", ["span"]],
			["xY", ["i", "b", "p"]],
			["xy", ["b"]],
			["end", ["a", "button", "p"]],
			["slug", ["p", "div", "button", "span", "i", "b", "a"]],
		]);
		// `photos.map(…)` renders HTML not known, which may leave SVG or MathML open around
		// the elements it renders; `<span>` after it closes them.
		expect(parsed.bindings[1]?.domTypes).toEqual([
			dom("button"),
			dom("button", "svg"),
			dom("button", "mathml"),
			dom("div"),
			dom("a"),
			dom("p"),
		]);
	});

	test("the same id in two places is one function, named for the values of the first", async () => {
		const parsed = await parse(
			`<li id={\`row-\${a}\`}></li><tr id={\`row-\${b}\`}></tr>`,
		);
		expect(ids(parsed)).toEqual([["row", "row-{a}"]]);
		expect(parsed.bindings[0]?.tagNames).toEqual(["li", "tr"]);
	});

	test("an id of values alone is named for each of them, and a function is typed by every element whose id they may make", async () => {
		expect(await bound(`<p id={\`\${a}-\${b}\`} />`)).toEqual([["aB", true]]);
		const { bindings } = await parse(
			`<p id={\`a\${a}a\`} /><i id={\`\${b}a\`} />`,
		);
		expect(bindings.map((x) => [x.propName, x.domTypes])).toEqual([
			["aA", [dom("p"), dom("i")]],
			["a", [dom("i"), dom("p")]],
		]);
	});

	test("an id joined with `+` in `( )` is made of what is in them", async () => {
		expect(await bound(`<p id={("a-" + b) + "-c"}></p>`)).toEqual([
			["aC", true],
		]);
		expect(await bound(`<p id={"a-" + (b + "-c")}></p>`)).toEqual([
			["aC", true],
		]);
		for (const id of [`("a-") + b`, `"a-" + (b)`, `(("a-") + (b))`])
			expect(await bound(`<p id={${id}}></p>`), id).toEqual([["a", true]]);
	});

	test("an id a `const` that awaits text is bound to is named for it", async () => {
		expect(
			await bound(
				`<p id={label}></p>`,
				`const label = \`\${await Astro.props.count()} items\`;`,
			),
		).toEqual([["label", true]]);
	});

	test("an id on a tag whose value is a string is named for its own expression, whatever attributes are before it", async () => {
		for (const tag of ["Tag", "my-el"]) {
			const { bindings } = await parse(`---
const { a, b } = Astro.props;
const Tag = "div";
---
<${tag} title={a.title} class="c" id={\`row-\${b.key}\`}></${tag}>`);
			expect(
				bindings.map((x) => [x.propName, x.isNullable, x.params]),
				tag,
			).toEqual([["row", true, ["bKey"]]]);
		}
	});
});

describe("the attributes beside an id", () => {
	test("attribute names are not case-sensitive, and the first of a name is the one the browser keeps", async () => {
		const parsed = await parse(
			`<p ID="upper"></p><p id="first" ID="second"></p>`,
		);
		expect(parsed.bindings.map((b) => b.propName)).toEqual(["upper", "first"]);
	});

	test("a spread whose properties are known gives them as if written, before the `id` after it", async () => {
		const parsed = await parse(
			`<p {...{ title: "t" }} id="kept"></p><p {...{ id: "first" }} id="second"></p>`,
		);
		expect(parsed.bindings.map((b) => [idOf(b), b.isNullable])).toEqual([
			["kept", false],
			["first", false],
		]);
	});

	test("a spread before an id may set the id at run time: the browser keeps the first one", async () => {
		const parsed = await parse(
			`<p {...rest} id="after-spread"></p><p id="before-spread" {...rest}></p>`,
		);
		expect(parsed.bindings.map((b) => b.propName)).toEqual(["beforeSpread"]);
	});

	test("of two ids of a custom element, Astro renders the last", async () => {
		const parsed = await parse(
			`---
const { x, y } = Astro.props;
---
<my-el id={\`a-\${x}\`} id={\`b-\${y}\`}></my-el>`,
		);
		expect(parsed.bindings.map((b) => [b.parts, b.params])).toEqual([
			[["b-", ""], ["y"]],
		]);
	});

	test("a spread after the id of a custom element may set another", async () => {
		expect(await bound(`<my-el id="x" {...b}></my-el>`)).toEqual([["x", true]]);
	});

	test("an element a string names renders its props as attributes, the last of a name winning, and the browser keeps the first `id`: a spread whose properties are not known may set it", async () => {
		const parsed = await parse(`---
const Tag = "div";
const KNOWN = { id: "from-spread" } as const;
const NONE = { title: "t" } as const;
const T = "template";
---
<Tag {...rest} id="after"></Tag>
<Tag id="before" {...rest}></Tag>
<Tag id="first" id="last"></Tag>
<Tag id="written" {...KNOWN}></Tag>
<Tag {...NONE} id="known"></Tag>
<Tag id={null} {...rest}></Tag>
<Tag {...rest}></Tag>
<Tag id></Tag>
<Tag {...{ id: make() }}></Tag>
<Tag {...{ id: null, ID: "upper" }}></Tag>
<Tag {..."ab"} {...["c"]} {...null} id="spreads"></Tag>
<T><p id="in-template"></p></T>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
		).toEqual([
			["after", "after", true],
			["before", "before", true],
			["last", "last", false],
			["fromSpread", "from-spread", false],
			["known", "known", false],
			// An `id` with no value is passed `true`, which Astro renders as its text.
			["true", "true", false],
			// `null` renders no attribute: the next `id`, in any case, is the one kept.
			["upper", "upper", false],
			["spreads", "spreads", false],
		]);
	});

	test("an id is that of its own element: spreads and values of others change nothing of it", async () => {
		expect(await bound(`<p {...a} {...b}></p><i id="x"></i>`)).toEqual([
			["x", false],
		]);
		expect(await bound(`<p id="x" ID={"b"}></p>`)).toEqual([["x", false]]);
		const { bindings } = await parse(
			`<i color={b} face={b} size={b}></i><svg><font id={a}></font></svg>`,
		);
		expect(bindings.map((x) => [x.propName, x.domTypes])).toEqual([
			["a", [dom("font", "svg")]],
		]);
	});
});

test("the runtime Astro's compile imports exports the functions templates call, which starbind passes on, some through what records their arguments: a change of them is a change here", async () => {
	const runtime = await import("astro/compiler-runtime");
	expect(Object.keys(runtime).sort()).toEqual([
		"Fragment",
		"addAttribute",
		"createAstro",
		"createComponent",
		"createTransitionScope",
		"defineScriptVars",
		"defineStyleVars",
		"maybeRenderHead",
		"mergeSlots",
		"render",
		"renderComponent",
		"renderHead",
		"renderScript",
		"renderSlot",
		"renderTransition",
		"spreadAttributes",
		"templateEnter",
		"templateExit",
		"unescapeHTML",
	]);
});
