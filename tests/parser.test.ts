// What templates bind and every diagnostic, each template run and rendered by Astro in a dev
// server (tests/project.ts).

import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	type Namespace,
	resolveDomType,
	toCamelCaseIdentifier,
} from "../src/dom-types.ts";
import type { ElementBinding, ParsedAstroBindings } from "../src/parser.ts";
import { ending, type Project, project, unhandled } from "./project.ts";

/** The version of Astro the tests run, which `Astro.generator` names. */
const ASTRO_VERSION: string = JSON.parse(
	await readFile(
		new URL("../node_modules/astro/package.json", import.meta.url),
		"utf8",
	),
).version;

let astro: Project;
beforeAll(async () => {
	astro = await project();
}, 60_000);
afterAll(() => astro.close());

/** A template, rendered on its own and read; `files` are written beside it. */
const parse = (source: string, files?: Record<string, string>) =>
	astro.parse(source, files);

const dom = (tag: string, namespace: Namespace = "html") =>
	resolveDomType(tag, namespace);

const errors = async (source: string) =>
	(await parse(source)).diagnostics.map((d) => d.message);

/** A binding's id as text, with `{name}` for each value its function is passed. */
const idOf = (b: ElementBinding) =>
	b.parts
		.map((part, i) => (i === 0 ? part : `{${b.params[i - 1]}}${part}`))
		.join("");
const ids = (parsed: ParsedAstroBindings) =>
	parsed.bindings.map((b) => [b.propName, idOf(b)]);

describe("parseAstroBindings", () => {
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
			},
			{
				propName: "planType",
				parts: ["plan-type"],
				params: [],
				tagNames: ["select"],
				domTypes: [dom("select")],
				isNullable: false,
			},
			{
				propName: "photoCards",
				parts: ["photo-cards"],
				params: [],
				tagNames: ["ul"],
				domTypes: [dom("ul")],
				isNullable: false,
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
			},
			{
				propName: "literalInBraces",
				parts: ["literal-in-braces"],
				params: [],
				tagNames: ["input"],
				domTypes: [dom("input"), dom("input", "svg"), dom("input", "mathml")],
				isNullable: true,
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

	test("an id built at build time from strings, with `( )`, template literals and `+`, is bound", async () => {
		const parsed = await parse(`<p id={("in-parens")}></p>
<p id={\`template\`}></p>
<p id={\`template-\${"with"}-\${("strings")}\`}></p>
<p id={"plus-" + "sign"}></p>
<p id={("all-" + \`of-\${"them" + \`-\${"nested"}\`}\`)}></p>
<p id={\`a&amp;b\`}></p>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(ids(parsed)).toEqual([
			["inParens", "in-parens"],
			["template", "template"],
			["templateWithStrings", "template-with-strings"],
			["plusSign", "plus-sign"],
			["allOfThemNested", "all-of-them-nested"],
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

		test("a spread whose properties are known gives them as if written, before the `id` after it", async () => {
			const parsed = await parse(
				`<p {...{ title: "t" }} id="kept"></p><p {...{ id: "first" }} id="second"></p>`,
			);
			expect(parsed.bindings.map((b) => [idOf(b), b.isNullable])).toEqual([
				["kept", false],
				["first", false],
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
	});

	describe("constants", () => {
		test("an id may use the frontmatter's top-level `const`s: strings, and objects of them made readonly with `as const`", async () => {
			const parsed = await parse(`---
const PREFIX = "order";
const PLAN = \`\${PREFIX}-plan\`;
const shorthand = "short";
const IDS = {
	nested: { count: PREFIX + "-count" },
	"quoted-key": "quoted",
	1: "numbered",
	shorthand,
	method() {},
} as const satisfies object;
const TYPED = "typed" as string;
const ASSERTED = IDS!.shorthand;
export const EXPORTED = "exported";
---
<p id={PLAN}></p>
<p id={IDS.nested.count}></p>
<p id={IDS["quoted-key"]}></p>
<p id={IDS["1"]}></p>
<p id={IDS[\`short\${"hand"}\`]}></p>
<p id={TYPED}></p>
<p id={ASSERTED + "-asserted"}></p>
<p id={EXPORTED}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["orderPlan", "order-plan"],
				["orderCount", "order-count"],
				["quoted", "quoted"],
				["numbered", "numbered"],
				["short", "short"],
				["typed", "typed"],
				["shortAsserted", "short-asserted"],
				["exported", "exported"],
			]);
		});

		test("a name that is not a constant string or readonly object, or a value not found in one, is left to run time", async () => {
			const parsed = await parse(`---
const { fromProps } = Astro.props;
let mutable = "mutable";
const NUMBER = 1;
const OBJECT = { a: "a" };
const GETTER = { get a() { return "a"; } } as const;
const SPREAD = { ...OBJECT } as const;
const COMPUTED = { [fromProps]: "a", b: "b" } as const;
const OTHER_TYPE = { a: "a" } as Record<string, string>;
const SELF = SELF + "self";
const CALLED = make();
const IDS = { a: "a", f() {} } as const;
const DUPLICATE = { a: "a", a: make() } as const;
const CUSTOM = { toString() { return "custom"; } } as const;
const PROTO = { __proto__: { a: "a" } as const, b: "b" } as const;
const PROTO_KEY = { "__proto__": "p" } as const;
const __proto__ = "own";
const OWN = { __proto__ } as const;
---
<p id={fromProps}></p>
<p id={mutable}></p>
<p id={NUMBER}></p>
<p id={OBJECT.a}></p>
<p id={GETTER.a}></p>
<p id={SPREAD.a}></p>
<p id={COMPUTED.b}></p>
<p id={OTHER_TYPE.a}></p>
<p id={SELF}></p>
<p id={CALLED}></p>
<p id={IDS}></p>
<p id={IDS.f}></p>
<p id={IDS.missing}></p>
<p id={IDS?.a}></p>
<p id={IDS[fromProps]}></p>
<p id={IDS.a.at}></p>
<p id={undeclared}></p>
<p id={globalThis.undeclared}></p>
<p id={String("undeclared" in globalThis)}></p>
<p id={globalThis.String(2)}></p>
<p id={DUPLICATE.a}></p>
<p id={CUSTOM}></p>
<p id={PROTO.__proto__}></p>
<p id={PROTO.a}></p>
<p id={PROTO.b}></p>
<p id={PROTO_KEY.__proto__}></p>
<p id={OWN.__proto__}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["fromProps", "{fromProps}"],
				["mutable", "{mutable}"],
				["_1", "1"],
				["OBJECTA", "{OBJECTA}"],
				["GETTERA", "{GETTERA}"],
				["SPREADA", "{SPREADA}"],
				["COMPUTEDB", "{COMPUTEDB}"],
				["OTHERTYPEA", "{OTHERTYPEA}"],
				["SELF", "{SELF}"],
				["CALLED", "{CALLED}"],
				// `IDS` itself is a constant object, which renders "[object Object]".
				["objectObject", "[object Object]"],
				["IDSF", "{IDSF}"],
				// A property a readonly object has not is `undefined`, which renders no id; `?.` reads
				// one it has.
				["a", "a"],
				["IDS", "{IDS}"],
				// A method is called, not rendered.
				["IDSAAt", "{IDSAAt}"],
				["undeclared", "{undeclared}"],
				// A property of the global object the build does not define, as a name, is the
				// server's; one it defines is the build's.
				["globalThisUndeclared", "{globalThisUndeclared}"],
				["String", "{String}"],
				["_2", "2"],
				// The last of two keys is the one an object keeps.
				["DUPLICATEA", "{DUPLICATEA}"],
				// An object of its own `toString` or `valueOf` may render anything.
				["CUSTOM", "{CUSTOM}"],
				// `__proto__:` sets the prototype, whose properties are not the object's own.
				["PROTOProto", "{PROTOProto}"],
				["PROTOA", "{PROTOA}"],
				["b", "b"],
				["PROTOKEYProto", "{PROTOKEYProto}"],
				// A shorthand `__proto__` is a property.
				["own", "own"],
			]);
		});

		test("an id may use a class's `static readonly` properties, fixed as the class is defined, unless a decorator or a `static` block may change them, or its definition reads what is not known", async () => {
			const parsed = await parse(`---
const { make, computed, mark } = Astro.props;
class Ids {
	static readonly toast = "toast";
	static readonly nested = { dialog: "dialog" } as const;
	static readonly "quoted-key" = "quoted";
	static readonly mutableObject = { a: "a" };
	static plain = "plain";
	readonly instance = "instance";
	static readonly #hidden = "hidden";
	declare static readonly declared: string;
	static method() {}
}
class Unknown { static readonly a = "a"; static readonly unknown = make(); }
class Computed { static readonly a = "a"; static readonly [computed] = "computed"; }
class Marked { static readonly a = "a"; @mark static readonly decorated = "decorated"; }
const Expressed = class { static readonly expressed = "expressed"; };
const FROZEN = { Inner: class { static readonly o = { a: "a" }; } } as const;
@mark class Decorated { static readonly a = "decorated-class"; }
class Blocked { static readonly a = "blocked"; static {} }
class Self {
	static readonly prefix = "self";
	static mutable = "m";
	static readonly secret = "public";
	static readonly #secret = "private";
	static readonly toast = \`\${Self.prefix}-toast\`;
	static readonly viaThis = this.prefix + "-this";
	static readonly fromMutable = Self.mutable + "-from";
	static readonly early = Self.after;
	static readonly after = "after";
	static readonly hidden = this.#secret;
}
---
<p id={Ids.toast}></p>
<p id={Ids.nested.dialog}></p>
<p id={Ids["quoted-key"]}></p>
<p id={Ids.mutableObject.a}></p>
<p id={Ids.plain}></p>
<p id={Ids.instance}></p>
<p id={Ids.hidden}></p>
<p id={Ids.declared}></p>
<p id={Ids.method}></p>
<p id={Ids}></p>
<p id={Unknown.a}></p>
<p id={Computed.a}></p>
<p id={Marked.a}></p>
<p id={Expressed.expressed}></p>
<p id={FROZEN.Inner.o.a}></p>
<p id={Decorated.a}></p>
<p id={Blocked.a}></p>
<p id={Self.toast}></p>
<p id={Self.viaThis}></p>
<p id={Self.fromMutable}></p>
<p id={Self.early}></p>
<p id={Self.hidden}></p>
<p id={this.prefix}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["toast", "toast"],
				["dialog", "dialog"],
				["quoted", "quoted"],
				// An object without `as const` may be changed, in a readonly property as well.
				["IdsMutableObjectA", "{IdsMutableObjectA}"],
				["IdsPlain", "{IdsPlain}"],
				["IdsInstance", "{IdsInstance}"],
				["IdsHidden", "{IdsHidden}"],
				["IdsDeclared", "{IdsDeclared}"],
				["IdsMethod", "{IdsMethod}"],
				// A class renders its code.
				["Ids", "{Ids}"],
				// A class whose definition reads what is not known is not known.
				["UnknownA", "{UnknownA}"],
				["ComputedA", "{ComputedA}"],
				["MarkedA", "{MarkedA}"],
				["expressed", "expressed"],
				// A class in an object written `as const` is not itself made readonly.
				["FROZENInnerOA", "{FROZENInnerOA}"],
				["DecoratedA", "{DecoratedA}"],
				["BlockedA", "{BlockedA}"],
				// In a static initializer, the class's name and `this` have the static properties
				// defined before, readonly or not, with the values they were defined with: a
				// property not defined yet is `undefined`, which renders no id; `#secret` is the
				// private one.
				["selfToast", "self-toast"],
				["selfThis", "self-this"],
				["mFrom", "m-from"],
				["private", "private"],
				// A template's `this` is `undefined`: reading a property of it throws.
				["prefix", "{prefix}"],
			]);
		});

		test("`??`, `||` and `&&` are evaluated: `??` takes its right side for `null` or `undefined`, `||` for a falsy value, `&&` for a truthy one", async () => {
			const parsed = await parse(`---
const NONE = undefined;
---
<p id={NONE ?? "nullish"}></p>
<p id={null ?? "null-right"}></p>
<p id={"kept" ?? "x"}></p>
<p id={"" || "empty"}></p>
<p id={0 || "zero"}></p>
<p id={false || "from-false"}></p>
<p id={0n || "bigint"}></p>
<p id={null || "or-null"}></p>
<p id={"truthy" || "x"}></p>
<p id={/r/ || "x"}></p>
<p id={"a" && "and"}></p>
<p id={true && "and-true"}></p>
<p id={0 && "x"}></p>
<p id={make() ?? "x"}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["nullish", "nullish"],
				["nullRight", "null-right"],
				["kept", "kept"],
				["empty", "empty"],
				["zero", "zero"],
				["fromFalse", "from-false"],
				["bigint", "bigint"],
				["orNull", "or-null"],
				["truthy", "truthy"],
				["r", "/r/"],
				["and", "and"],
				["andTrue", "and-true"],
				["_0", "0"],
				// A left side not known leaves the whole to run time.
				["value", "{value}"],
			]);
		});

		test("an id may use the names a `const` destructures from a readonly object; a property `undefined` takes its default", async () => {
			const parsed = await parse(`---
const { make, key } = Astro.props;
const IDS = { a: "a", b: "b", kept: "kept", u: undefined, v: undefined, nested: { deep: "deep" } } as const;
const { a, b: renamed, kept = "unused", u = "fallback", v, missing = "missing-default", nested: { deep }, ...rest } = IDS;
// What reads what is not known is not known.
const { n } = { n: make() } as const;
const { [key]: computed } = IDS;
const { x } = make();
const [first] = ["first"] as const;
---
<p id={a}></p>
<p id={renamed}></p>
<p id={kept}></p>
<p id={u}></p>
<p id={v}></p>
<p id={missing}></p>
<p id={n}></p>
<p id={deep}></p>
<p id={computed}></p>
<p id={rest}></p>
<p id={x}></p>
<p id={first}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["a", "a"],
				["b", "b"],
				["kept", "kept"],
				["fallback", "fallback"],
				// `v` is `undefined`, which renders no id; so is a property a readonly object has not,
				// which takes its default.
				["missingDefault", "missing-default"],
				["n", "{n}"],
				["deep", "deep"],
				["computed", "{computed}"],
				["rest", "{rest}"],
				["x", "{x}"],
				// An array destructures by index.
				["first", "first"],
			]);
		});

		test("a declaration, a property or a default not known leaves the other names its `const` declares known, wherever it is; an initializer not known does not, nor does a key not known the names after it", async () => {
			const parsed = await parse(`---
const { make } = Astro.props;
const IDS = { a: "a", b: "b", c: undefined, nested: { deep: "deep" } } as const;
const LIST = ["first", "second", "third"] as const;
const A = "A", B = make(), C = A + "C", D = "D";
const { none = make(), a, "b": b, c = a + "-c", nested: { no = make(), deep }, [make()]: key, ...rest } = IDS;
const [first, , third, fourth = make(), fifth = "fifth", { sixth } = make(), ...others] = LIST;
const { e, f } = { e: "e", f: make() };
---
<p id={\`declared-\${A}-\${C}-\${D}\`}></p>
<p id={B}></p>
<p id={\`object-\${a}-\${b}-\${c}-\${deep}\`}></p>
<p id={none}></p>
<p id={key}></p>
<p id={no}></p>
<p id={typeof rest}></p>
<p id={\`array-\${first}-\${third}-\${fifth}-\${typeof others}\`}></p>
<p id={fourth}></p>
<p id={sixth}></p>
<p id={e}></p>
<p id={f}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["declaredAACD", "declared-A-AC-D"],
				["B", "{B}"],
				["objectABACDeep", "object-a-b-a-c-deep"],
				["none", "{none}"],
				["key", "{key}"],
				["no", "{no}"],
				["value", "{value}"],
				["arrayFirstThirdFifthObject", "array-first-third-fifth-object"],
				["fourth", "{fourth}"],
				["sixth", "{sixth}"],
				["e", "{e}"],
				["f", "{f}"],
			]);
		});

		test("a `const` takes its value from what it awaits, or destructures it, alone or in an expression", async () => {
			const parsed = await parse(
				`---
const { a } = await Promise.resolve({ a: "a" });
const { default: b } = await import("./b.ts");
const { c } = (await Promise.resolve(false)) ? { c: "no" } : { c: "c" };
const { d } = (await Promise.resolve(null)) ?? { d: "d" };
const e = \`\${await Promise.resolve("e")}-text\`;
---
<p id={a}></p>
<p id={b}></p>
<p id={c}></p>
<p id={d}></p>
<p id={e}></p>`,
				{ "b.ts": `export default "b";` },
			);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["a", "a"],
				["b", "b"],
				["c", "c"],
				["d", "d"],
				["eText", "e-text"],
			]);
		});

		test("a default is waited for only where its own code awaits: one with `await` in a string, or in a function in it, gives the promise it makes", async () => {
			const parsed = await parse(`---
const { text = Promise.resolve("await"), inner = Promise.resolve([async () => await 1]), isPromise = inner instanceof Promise, own = await Promise.resolve("own") } = {};
---
<p id={\`text-\${typeof text}\`}></p>
<p id={\`inner-\${isPromise}\`}></p>
<p id={\`own-\${typeof own}\`}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["textObject", "text-object"],
				["innerTrue", "inner-true"],
				["ownString", "own-string"],
			]);
		});

		test("an import not known is not known to what a `const` with other names takes from it: no `undefined`, and no default", async () => {
			const parsed = await parse(
				`---
import { PREFIX } from "./labels.ts";
const prefix = PREFIX, id = \`\${prefix}-a\`;
const { own = "main", tag } = { own: PREFIX, tag: "tag" };
const [item] = [PREFIX];
const { a, ...rest } = Astro.props, after = "after";
---
<p id={id}></p>
<p id={prefix}></p>
<p id={own}></p>
<p id={tag}></p>
<p id={item}></p>
<p id={after}></p>`,
				{
					"labels.ts": `export const YEAR = new Date().getFullYear();\nexport const PREFIX = "p" + YEAR;`,
				},
			);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["id", "{id}"],
				["prefix", "{prefix}"],
				["own", "{own}"],
				["tag", "{tag}"],
				["item", "{item}"],
				["after", "after"],
			]);
		});

		test("what is not known may change the objects the names of its `const` have so far: what is read of them after it is not known; what a pattern takes after it is", async () => {
			const parsed = await parse(`---
const { make } = Astro.props;
const list = ["b", "a"], sorted = list.sort().join("-"), unknown = make(list), after = list.join("-"), made = ["c"], fresh = made[0];
const { p, q = make(), r } = { p: "p", r: "r" };
const [i = make(), j] = [undefined, "j"];
const { k = make(), l: { m, ...n }, o } = { l: { m: "m", n: "n" }, o: ["o"] } as const;
const { s = make(), u } = { get t() { return "t"; }, u: "u" } as const;
---
<p id={\`known-\${sorted}-\${fresh}-\${p}\`}></p>
<p id={\`readonly-\${m}-\${n.n}-\${o[0]}\`}></p>
<p id={after}></p>
<p id={r}></p>
<p id={j}></p>
<p id={u}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["knownABCP", "known-a-b-c-p"],
				["readonlyMNO", "readonly-m-n-o"],
				["after", "{after}"],
				["r", "r"],
				["j", "j"],
				["u", "u"],
			]);
		});

		test("each part of a `const` runs once, in order, and gives what JavaScript gives: an iterator taken from twice, or closed; a function named for its name; a promise", async () => {
			const parsed = await parse(`---
const { make } = Astro.props;
const letters = ["a", "b", "c", "d"].values(), [a] = letters, [, c, d = make()] = letters, [end = "end"] = letters;
const taken = ["e", "f"].values().take(2), [e] = taken, [closed = "closed"] = taken;
const { fn = () => {}, Class = class {}, names = \`\${fn.name}-\${Class.name}\`, unnamed: { name } = () => {} } = {};
const { promise = Promise.resolve("p"), isPromise = promise instanceof Promise, awaited = await promise } = {};
const { length, [length - 1]: last, ...characters } = "xyz", count = Object.keys(characters).length;
const { data: { first, ...others } } = { data: { first: 1, second: 2 } }, left = Object.keys(others).join();
---
<p id={\`letters-\${a}-\${c}-\${d}-\${end}\`}></p>
<p id={\`taken-\${e}-\${closed}\`}></p>
<p id={\`names-\${names}-\${name}\`}></p>
<p id={\`promise-\${isPromise}-\${awaited}\`}></p>
<p id={\`string-\${length}-\${last}-\${count}\`}></p>
<p id={\`rest-\${first}-\${left}\`}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["lettersACDEnd", "letters-a-c-d-end"],
				["takenEClosed", "taken-e-closed"],
				["namesFnClass", "names-fn-Class-"],
				["promiseTrueP", "promise-true-p"],
				["string3Z2", "string-3-z-2"],
				["rest1Second", "rest-1-second"],
			]);
		});

		test("the standard library's functions that return the same for the same arguments are called; any other function, method or value not known is not", async () => {
			const parsed = await parse(`---
const NUMS = [3, 1, 2] as const;
const NONE = null;
function f() { return "f"; }
class K {}
class P { static #x() { return "x"; } static readonly y = P.#x(); }
const IDS = { a: "a" } as const;
---
<p id={"Ab".toUpperCase()}></p>
<p id={"a".localeCompare("b")}></p>
<p id={NUMS.toSorted().join("-")}></p>
<p id={[NONE, "j", undefined].join()}></p>
<p id={[f(), "a"].join("-")}></p>
<p id={"a-b".split(/-/).at(-1)}></p>
<p id={JSON.stringify({ a: "j" })}></p>
<p id={JSON.stringify(Astro)}></p>
<p id={String(Math.max(...NUMS))}></p>
<p id={Math.PI.toFixed(2)}></p>
<p id={Math.nothing}></p>
<p id={Math()}></p>
<p id={f()}></p>
<p id={IDS.toString()}></p>
<p id={NONE?.()}></p>
<p id={NONE?.toUpperCase()}></p>
<p id={"a".nothing?.()}></p>
<p id={"z"["toUpperCase"]()}></p>
<p id={[[{ a: "deep" }]].flat()[0].a}></p>
<p id={[[{ a: "deep" }]].flat()[0][0].a}></p>
<p id={[..."ab"].join("+")}></p>
<p id={[...1]}></p>
<p id={Object.freeze({ a: "fz" }).a}></p>
<p id={Object.freeze(["fa"])[0]}></p>
<p id={Object.freeze("fs")}></p>
<p id={Object.freeze(IDS).a}></p>
<p id={"ab".matchAll(/a/g)}></p>
<p id={Math}></p>
<p id={IDS[K]}></p>
<p id={String.raw\`r\\n\${"x"}\`}></p>
<p id={f\`t\`}></p>
<p id={P.y}></p>
<p id={NUMS.foo}></p>
<p id={NONE.a}></p>
<p id={[f()]}></p>
<p id={Object.keys({ k: 1, l: 2 })}></p>
<p id={\`v-\${IDS.valueOf()}\`}></p>
<p id={/re/.toString()}></p>
<p id={String.nothing}></p>
<p id={Math.random()}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["AB", "AB"],
				// Its result depends on the locale.
				["localeCompare", "{localeCompare}"],
				["_123", "1-2-3"],
				// `null` and `undefined` join as nothing.
				["j", ",j,"],
				// An array with an item not known, joined, is not.
				["join", "{join}"],
				["b", "b"],
				["aJ", '{"a":"j"}'],
				// An object with properties not known.
				["JSONStringify", "{JSONStringify}"],
				["_3", "3"],
				["_314", "3.14"],
				// `Math()` throws, which fails the render.
				["Math", "{Math}"],
				// A function of the template's own.
				["f", "{f}"],
				// An object's `toString` renders its text; `?.` on `null` or `undefined` is
				// `undefined`, which renders no id, as `Math.nothing` and `String.nothing` are.
				["objectObject", "[object Object]"],
				["Z", "Z"],
				["deep", "deep"],
				// The object has no `0`: reading `a` of `undefined` throws.
				["flatA", "{flatA}"],
				["aB", "a+b"],
				// A number has no items, nor `[f()]` text known.
				["value", "{value}"],
				["fz", "fz"],
				["fa", "fa"],
				["fs", "fs"],
				["a", "a"],
				// An iterator renders its text, as JavaScript gives it.
				["objectRegExpStringIterator", "[object RegExp String Iterator]"],
				["objectMath", "[object Math]"],
				// A class's text is its code.
				["IDS", "{IDS}"],
				["rNx", "r\\nx"],
				// `#x` is no property by its name.
				["PY", "{PY}"],
				// `null` has no properties: reading one throws.
				["NONEA", "{NONEA}"],
				["kL", "k,l"],
				["vObjectObject", "v-[object Object]"],
				["re", "/re/"],
				// Left out: it returns another number each time.
				["MathRandom", "{MathRandom}"],
			]);
		});

		test("operators, `in`, `this`, sequences, objects and arrays evaluate as JavaScript evaluates them", async () => {
			const parsed = await parse(`---
const { make } = Astro.props;
const IDS = { a: "a" } as const;
const ARR = ["x"] as const;
class K {}
const S = { ..."ab" } as const;
const A2 = { ...["c"] } as const;
const PR = { ...1, n: "n" } as const;
const H = { a: "kept", [make()]: "x" } as const;
const KC = { [K]: "x", b: "b" } as const;
const NP = { __proto__: null, a: "np" } as const;
---
<p id={\`o-\${~1}-\${5 - 2}-\${7 % 4}-\${2 ** 3}-\${1 != 2}-\${1 !== 1}-\${1 <= 1}-\${2 >= 3}-\${1 << 2}-\${-8 >> 1}-\${-1 >>> 28}-\${6 & 3}-\${6 | 3}-\${6 ^ 3}\`}></p>
<p id={\`in-\${"a" in IDS}-\${"0" in ARR}-\${"5" in ARR}-\${"toString" in IDS}-\${"b" in IDS}\`}></p>
<p id={"a" in Astro}></p>
<p id={"a" in "str"}></p>
<p id={IDS instanceof Object}></p>
<p id={delete IDS.a}></p>
<p id={\`delete-\${delete { a: 1 }.a}\`}></p>
<p id={\`this-\${this}\`}></p>
<p id={(0, "seq")}></p>
<p id={\`g-\${NaN}-\${Infinity}\`}></p>
<p id={\`s-\${S[0]}\${S[1]}-\${A2[0]}-\${PR.n}\`}></p>
<p id={H.a}></p>
<p id={KC.b}></p>
<p id={KC.c}></p>
<p id={NP.a}></p>
<p id={NP}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				[
					"o2338TrueFalseTrueFalse4415275",
					"o--2-3-3-8-true-false-true-false-4--4-15-2-7-5",
				],
				// An object written has the properties it lists, and those every object has.
				["inTrueTrueFalseTrueFalse", "in-true-true-false-true-false"],
				// `Astro` may have any property; `in` a string throws; so does `delete` of a
				// readonly property.
				["value", "{value}"],
				["true", "true"],
				["deleteTrue", "delete-true"],
				// As at the top of any module.
				["thisUndefined", "this-undefined"],
				["seq", "seq"],
				["gNaNInfinity", "g-NaN-Infinity"],
				// A string spreads its characters, an array its items, a number nothing.
				["sAbCN", "s-ab-c-n"],
				// An object with a key not known is not known: a class's key is its code.
				["HA", "{HA}"],
				["KCB", "{KCB}"],
				["KCC", "{KCC}"],
				// `__proto__: null` leaves the object no `toString`: rendering it throws.
				["np", "np"],
				["NP", "{NP}"],
			]);
		});

		test("`this` is `undefined`, also in a function around the element: a property of it is set at run time", async () => {
			const parsed =
				await parse(`{[1].map(() => <p id={\`arrow-\${typeof this}\`}></p>)}
{[1].map(function () { return <p id={this.slug}></p>; }, { slug: "x" })}
{[1].map(function () { return <p id={\`row-\${this.id}\`}>{this.label}</p>; }, { id: "x" })}`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
			).toEqual([
				["arrowUndefined", "arrow-undefined", true],
				["slug", "{slug}", true],
				["row", "row-{id}", true],
			]);
			// The build decides a class's own properties, set as it is defined or made.
			const members =
				await parse(`{(class { static e = <p id={\`static-\${typeof this}\`}></p>; }).e}
{new (class { e = <p id={\`field-\${typeof this}\`}></p>; })().e}
{[1].map(function () { return <p id={new (class { a = "in-function"; b = this.a; })().b}></p>; })}`);
			expect(
				members.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
			).toEqual([
				["staticFunction", "static-function", false],
				["fieldObject", "field-object", false],
				["inFunction", "in-function", true],
			]);
		});

		test("a class makes an object of itself in its own static initializers, by its name or by `this`", async () => {
			const parsed = await parse(`---
class Card {
	id = "card";
	static readonly own = "own";
	static readonly byName = \`\${new Card().id}-by-name\`;
	static readonly byThis = \`\${new this().id}-by-this\`;
}
---
<p id={Card.own}></p><p id={Card.byName}></p><p id={Card.byThis}></p>
{(class { static Kind = class { id = "kind"; }; static e = <p id={new this.Kind().id}></p>; }).e}`);
			expect(
				parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
			).toEqual([
				["own", "own", false],
				["cardByName", "card-by-name", false],
				["cardByThis", "card-by-this", false],
				["kind", "kind", false],
			]);
		});

		test("what the server makes, not the template (a `URL`, a copy of `structuredClone`, an error), is an instance of the standard library's classes; the namespace of an import is of none", async () => {
			const parsed = await parse(`---
import * as path from "node:path";
try { new URL("no url"); } catch (err) { if (!(err instanceof TypeError)) return; }
---
<p id={\`namespace-\${path instanceof Object}\`}></p>
<p id={\`url-\${new URL("https://a.example") instanceof URL}-\${new URL("https://a.example") instanceof Object}\`}></p>
<p id={\`copy-\${structuredClone(["a"]) instanceof Array}-\${structuredClone(["a"]) instanceof Map}\`}></p>
<p id={\`own-\${[] instanceof Array}-\${[] instanceof Map}-\${"a" instanceof String}-\${URL instanceof Function}\`}></p>
{structuredClone(["a"]) instanceof Array ? <ul id="list"></ul> : <p id="text"></p>}`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
			).toEqual([
				["namespaceFalse", "namespace-false", false],
				["urlTrueTrue", "url-true-true", false],
				["copyTrueFalse", "copy-true-false", false],
				["ownTrueFalseFalseTrue", "own-true-false-false-true", false],
				["list", "list", false],
			]);
		});

		test("a constant is not used where a function or class around the element declares its name: that name is a value set at run time", async () => {
			const parsed = await parse(`---
const ARROW = "arrow", OBJECT = "object", ARRAY = "array", REST = "rest", REST_PROP = "rest-prop";
const FUNCTION = "function", VARIABLE = "variable", CAUGHT = "caught", CLASS = "class", PARAMETER_PROPERTY = "parameter-property";
const DEFAULT = "default", OUTSIDE = "outside", INSIDE = "inside";
const NESTED = "nested", HOISTED = "hoisted", CLASS_DECLARATION = "class-declaration", NAMED_EXPRESSION = "named-expression", CURRIED = "curried";
---
{items.map((item) => <p id={NESTED}>{item.tags.map((NESTED) => <i>{NESTED}</i>)}</p>)}
{(() => { function HOISTED() {} return <p id={HOISTED}></p>; })()}
{(() => { class CLASS_DECLARATION {} return <p id={CLASS_DECLARATION}></p>; })()}
{(() => { const f = function NAMED_EXPRESSION() {}; return <p id={NAMED_EXPRESSION}></p>; })()}
{items.map((ARROW) => <p id={ARROW}></p>)}
{items.map(({ a: OBJECT }) => <p id={OBJECT}></p>)}
{items.map(([, ARRAY]) => <p id={ARRAY}></p>)}
{items.map((...REST) => <p id={REST}></p>)}
{items.map(({ ...REST_PROP }) => <p id={REST_PROP}></p>)}
{(function FUNCTION() { return <p id={FUNCTION}></p>; })()}
{(() => { const VARIABLE = "inner"; return <p id={VARIABLE}></p>; })()}
{items.map(((a) => (b) => { const CURRIED = b.id; return <p id={CURRIED}></p>; })(1))}
{(() => { try {} catch (CAUGHT) { return <p id={CAUGHT}></p>; } })()}
{(() => { try {} catch { return <p id={OUTSIDE}></p>; } })()}
{(class CLASS { m() { return <p id={CLASS}></p>; } })}
{(class { constructor(private PARAMETER_PROPERTY: string) { this.e = <p id={PARAMETER_PROPERTY}></p>; } })}
{items.map((item = DEFAULT) => <p id={DEFAULT}></p>)}
{items.map((item) => <p id={INSIDE}></p>)}
<p id={OUTSIDE}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
			).toEqual([
				// A name declared in a function inside, not around, the element does not hide it.
				["nested", "nested", true],
				// A function or class declaration's name is declared in the function around it.
				["HOISTED", "{HOISTED}", true],
				["CLASSDECLARATION", "{CLASSDECLARATION}", true],
				// A function expression's name is declared only inside it.
				["namedExpression", "named-expression", true],
				["ARROW", "{ARROW}", true],
				["OBJECT", "{OBJECT}", true],
				["ARRAY", "{ARRAY}", true],
				["REST", "{REST}", true],
				["RESTPROP", "{RESTPROP}", true],
				["FUNCTION", "{FUNCTION}", true],
				["VARIABLE", "{VARIABLE}", true],
				// Of a function that is the whole body of another.
				["CURRIED", "{CURRIED}", true],
				["CAUGHT", "{CAUGHT}", true],
				// After HTML not known, which the values of the `{…}` before it may be.
				["outside", "outside", true],
				["CLASS", "{CLASS}", true],
				["PARAMETERPROPERTY", "{PARAMETERPROPERTY}", true],
				// The default value is not a name the function declares.
				["default", "default", true],
				["inside", "inside", true],
			]);
		});

		test("declarations: enums declared again, `declare`d ones, patterns with holes and rests, and functions", async () => {
			const parsed = await parse(`---
const { make } = Astro.props;
enum E { A = "a" }
enum E { B = E.A + "b" }
enum F { A = "a" }
enum F { C = make(), D }
declare enum DE { A }
declare function df(): string;
declare class DC {}
function f() {}
class Empty { static readonly none; }
const [, second, ...others] = ["a", "b", "c", "d"] as const;
const { a, ...restOf } = { a: "a", r: "r" } as const;
const SPREAD = { ...{ s: "s" } } as const;
const UNKNOWN_SPREAD = { ...make(), t: "t" } as const;
const ARR = [, "hole"] as const;
---
<p id={\`e-\${E.A}-\${E.B}\`}></p>
<p id={F.A}></p>
<p id={F.C}></p>
<p id={F.D}></p>
<p id={DE.A}></p>
<p id={df()}></p>
<p id={DC}></p>
<p id={typeof f}></p>
<p id={f.toString()}></p>
<p id={SPREAD.hasOwnProperty("s")}></p>
<p id={Empty.none}></p>
<p id={\`r-\${second}-\${others.join("")}\`}></p>
<p id={restOf.r}></p>
<p id={SPREAD.s}></p>
<p id={UNKNOWN_SPREAD.t}></p>
<p id={\`h-\${ARR[0]}-\${ARR[1]}\`}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				// An enum declared again adds to the one before.
				["eAAb", "e-a-ab"],
				// One that reads what is not known makes the enum not known.
				["FA", "{FA}"],
				["FC", "{FC}"],
				["FD", "{FD}"],
				// What is `declare`d is defined elsewhere.
				["DEA", "{DEA}"],
				["df", "{df}"],
				["DC", "{DC}"],
				["function", "function"],
				// A function's code is not known.
				["fToString", "{fToString}"],
				["true", "true"],
				// `Empty.none` is `undefined`, which renders no id. What a `const` destructures
				// from a value written `as const` is readonly.
				["rBCd", "r-b-cd"],
				["r", "r"],
				["s", "s"],
				// An object that spreads what is not known is not known.
				["UNKNOWNSPREADT", "{UNKNOWNSPREADT}"],
				["hUndefinedHole", "h-undefined-hole"],
			]);
		});

		test("a value bound to a name and bound again is the same value: an object or a function known as itself, a class with its `static readonly` properties", async () => {
			const parsed = await parse(
				`---
import def, { f } from "./m.ts";
const A = {}, B = A;
const C = A;
class K { static readonly k = "kk"; }
const L = K;
---
<p id={\`b-\${A === B}\`}></p>
<p id={\`c-\${A === C}\`}></p>
<p id={\`f-\${def === f}\`}></p>
<p id={L.k}></p>`,
				{ "m.ts": "export function f() {}\nexport default f;\n" },
			);
			expect(ids(parsed)).toEqual([
				["bTrue", "b-true"],
				["cTrue", "c-true"],
				["fTrue", "f-true"],
				["kk", "kk"],
			]);
		});

		test("a module's default export is its value: a class with its `static readonly` properties, an object `as const`; a static property that may change is not known", async () => {
			const parsed = await parse(
				`---
import K from "./k.ts";
import O from "./o.ts";
---
<p id={K.fixed}></p>
<p id={K.loose}></p>
<p id={O.id}></p>`,
				{
					"k.ts": `export default class { static readonly fixed = "fixed"; static loose = "loose"; }`,
					"o.ts": `export default { id: "from-object" } as const;`,
				},
			);
			expect(ids(parsed)).toEqual([
				["fixed", "fixed"],
				["KLoose", "{KLoose}"],
				["fromObject", "from-object"],
			]);
		});

		test("in a module, an object or array written `<const>`, which TypeScript reads as `as const`, is known as written", async () => {
			const parsed = await parse(
				`---
import D, { O, L } from "./angle.ts";
---
<p id={O.id}></p>
<p id={L[0]}></p>
<p id={D.id}></p>`,
				{
					"angle.ts": `export const O = <const>{ id: "angle-object" };
export const L = <const>["angle-array"];
export default <const>{ id: "angle-default" };
`,
				},
			);
			expect(ids(parsed)).toEqual([
				["angleObject", "angle-object"],
				["angleArray", "angle-array"],
				["angleDefault", "angle-default"],
			]);
		});

		test("a module a Vite plugin gives by an id with no extension is run by Vite: what it exports is a value, what it imports is the module's, and one not readonly not known", async () => {
			const modules: Record<string, string> = {
				"\0virtual:ids": `import { B } from "virtual:base"; export const V = "virtual"; export const W = B; export const O = { id: "o" };`,
				"\0virtual:base": `export const B = "base";`,
			};
			const virtual = await project({
				vite: {
					plugins: [
						{
							name: "virtual",
							resolveId: (id) => (`\0${id}` in modules ? `\0${id}` : null),
							load: (id) => modules[id] ?? null,
						},
					],
				},
			});
			try {
				const parsed = await virtual.parse(
					`---\nimport { V, W, O } from "virtual:ids";\n---\n<p id={V}></p><p id={W}></p><p id={O.id}></p>`,
				);
				expect(ids(parsed)).toEqual([
					["virtual", "virtual"],
					["base", "base"],
					["OId", "{OId}"],
				]);
			} finally {
				await virtual.close();
			}
		});

		test("a Vite plugin that puts an import before those Astro's compile wrote, as Starlight's does, changes nothing", async () => {
			const importing = await project({
				vite: {
					plugins: [
						{
							name: "import-first",
							enforce: "pre",
							transform: (code, id) =>
								id.endsWith(".astro")
									? { code: `import "node:path";\n${code}`, map: null }
									: null,
						},
					],
				},
			});
			try {
				expect(ids(await importing.parse(`<p id="a"></p>`))).toEqual([
					["a", "a"],
				]);
			} finally {
				await importing.close();
			}
		});

		test("a Vite plugin that changes, after Astro's compile, the markup a template writes stops the check: what runs is no longer what the source writes", async () => {
			const rewriting = await project({
				vite: {
					plugins: [
						{
							name: "rewrite",
							enforce: "post",
							transform: (code, id) =>
								id.endsWith(".astro")
									? { code: code.replace('id="a"', 'id="b"'), map: null }
									: null,
						},
					],
				},
			});
			try {
				await expect(rewriting.parse(`<p id="a"></p>`)).rejects.toThrow(
					"a Vite plugin after Astro's compile changed the markup its templates write.",
				);
			} finally {
				await rewriting.close();
			}
		});

		test("what reads a value the build does not decide is not known, even where a built-in catches what reading it throws", async () => {
			const parsed = await parse(`---
const S = (await Promise.allSettled([Astro]))[0].status;
const K = (await Promise.allSettled(["k"]))[0].status;
---
<p id={S}></p>
<p id={K}></p>`);
			expect(ids(parsed)).toEqual([
				["S", "{S}"],
				["fulfilled", "fulfilled"],
			]);
		});

		test("a promise that what is not known rejects, awaited in a later statement or never, is not an error of the process", async () => {
			const promises = [
				`Promise.resolve("a").then((x) => x)`,
				`Promise.resolve("a").finally(() => {})`,
				`Promise.reject(new Error("no"))`,
				`new Promise((resolve) => setTimeout(resolve, 1))`,
				`Promise.all([Promise.resolve("a").then((x) => x)])`,
				`import("./load.ts").then((m) => m.load())`,
				`import("./load.ts").then(async (m) => await m.load())`,
				`(async () => "a")()`,
				`(async function () { await null; })()`,
				`(async ({ id }) => id)()`,
				`["a", "b"].map(async (x) => await x)`,
				`({ async load() { return await "a"; } }).load()`,
				`(class { static async load() { return await "a"; } }).load()`,
				`(async function* () { yield await "a"; })().next()`,
				`({ async *load() { yield await "a"; } }).load().next()`,
				`Array.fromAsync(["a"], async (x) => await x)`,
				`new (class extends Promise { static get [Symbol.species]() { return Promise; } })((_, reject) => reject("a"))`,
				`WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))`,
			];
			const rejected = await unhandled(async () => {
				const parsed = await parse(
					`---
import C from "./C.astro";
${promises.map((p, i) => `const p${i} = ${p};\n${p};`).join("\n")}
const s = new AsyncDisposableStack(), a = s.defer(() => "a"), b = s.disposeAsync();
const t = new AsyncDisposableStack(), c = t.defer(() => "a"), d = t[Symbol.asyncDispose]();
const { load } = await import("./load.ts");
---
<p id="before"></p>
${promises.map((p) => `{${p}}<C value={${p}} />`).join("\n")}`,
					{
						"C.astro": `<i></i>`,
						"load.ts": `export const load = async () => "a";`,
					},
				);
				expect(ids(parsed)).toEqual([["before", "before"]]);
			});
			expect(rejected).toEqual([]);
		});

		test("a promise has the class it is made of and no property of its own, and making one calls no code of its class the source does not call", async () => {
			const parsed =
				await parse(`<p id={\`of-\${Promise.resolve("a").constructor === Promise}\`}></p>
<p id={\`has-\${Object.getOwnPropertyNames(Promise.resolve("a")).length}\`}></p>
<p id={\`is-\${new (class extends Promise { static get [Symbol.species]() { return Promise; } })(Object) instanceof Promise}\`}></p>`);
			expect(ids(parsed)).toEqual([
				["ofTrue", "of-true"],
				["has0", "has-0"],
				["isTrue", "is-true"],
			]);
		});

		test("a promise a Vite plugin makes and leaves rejected, as it transforms a module a template imports, is an error of the process, as in any other module", async () => {
			const rejecting = await project({
				vite: {
					plugins: [
						{
							name: "reject",
							transform: (_, id) => {
								if (id.endsWith("/load.ts")) Promise.reject(new Error("no"));
								return null;
							},
						},
					],
				},
			});
			try {
				const rejected = await unhandled(async () => {
					await rejecting.parse(
						`---\nimport { A } from "./load.ts";\n---\n<p id={A}></p>`,
						{ "load.ts": `export const A = "a";` },
					);
				});
				expect(rejected).toEqual([new Error("no")]);
			} finally {
				await rejecting.close();
			}
		});

		test("a promise a module makes once the check has ended, which an import not awaited still loads, is not an error of the process", async () => {
			const asked = Promise.withResolvers<void>();
			const ended = Promise.withResolvers<void>();
			const slow = await project({
				vite: {
					plugins: [
						{
							name: "slow",
							transform: async (_, id) => {
								if (id.endsWith("/slow.ts")) {
									asked.resolve();
									await ended.promise;
								}
								// The template goes on once `late.ts` waits for `slow.ts`.
								if (id.endsWith("/other.ts")) await asked.promise;
								return null;
							},
						},
					],
				},
			});
			try {
				const rejected = await unhandled(async () => {
					const parsed = await slow.parse(
						`---
const late = import("./late.ts");
const { A } = await import("./other.ts");
---
<p id={A}></p>`,
						{
							"late.ts": `try { await import("./slow.ts"); } catch {}
export const promise = (async () => "a")();`,
							"slow.ts": "",
							"other.ts": `export const A = "a";`,
						},
					);
					expect(ids(parsed)).toEqual([["a", "a"]]);
				});
				expect(rejected).toEqual([]);
			} finally {
				ended.resolve();
				await slow.close();
			}
		});

		describe("a promise that nothing settles, where the process would end", {
			timeout: 60_000,
		}, () => {
			/** What `parse` finds, each id as text, with `?` after a text whose element may not render. */
			const found = async (source: string, files?: Record<string, string>) =>
				(await ending(() => parse(source, files))).bindings.map(
					(b) => idOf(b) + (b.isNullable && b.params.length === 0 ? "?" : ""),
				);
			/** A promise the code settles by its `resolve`, in any module that imports it. */
			const GATE = {
				"gate.ts": `export const gate = Object.freeze(Promise.withResolvers<string>());`,
			};

			test("is not known, wherever the template waits for it: what is beside it is", async () => {
				const listeners = process.listenerCount("beforeExit");
				expect(
					await found(
						`---
import C from "./C.astro";
import { M, N } from "./module.ts";
import { P } from "./package.ts";
const A = await Promise.race([]);
const B = "b";
---
<p id={A}></p><p id={B}></p><p id={M}></p><p id={N}></p><p id={P}></p>
<C p={Promise.race([])}><i id="slotted">{Promise.race([])}</i></C>
<p id="html" set:html={Promise.race([])}></p>
{Promise.race([])}{import("./module.ts")}
<p id="last"></p>`,
						{
							"C.astro": "<b></b>",
							"module.ts": `export const M = await Promise.race([]);\nexport const N = "n";`,
							"package.ts": `const all = await import("data:text/javascript,await new Promise(() => {})");\nexport const P = "p";`,
						},
					),
				).toEqual(["{A}", "b", "{M}", "n", "p", "slotted?", "html?", "last?"]);
				expect(process.listenerCount("beforeExit")).toBe(listeners);
			});

			test("is not known in a default, which leaves the names after it known, and is text in a `const` that can only hold text", async () => {
				expect(
					await found(`---
const { a = await Promise.race([]), b } = { b: "b" };
const full = \`\${await Promise.race([])} | Site\`;
---
<p id={a}></p><p id={b}></p>{full}<p id="last"></p>`),
				).toEqual(["{a}", "b", "last"]);
			});

			test("in a module is given up before what imports the module, whichever of several began to load first", async () => {
				for (const names of ["waits, settles", "settles, waits"])
					expect(
						await found(
							`---
const [${names}] = await Promise.all([${names.replace(/\w+/g, (n) => `import("./${n}.ts")`)}]);
const { V } = await import("./waits.ts");
---
<p id={V}></p>`,
							{
								...GATE,
								"waits.ts": `import { gate } from "./gate.ts";\nexport const V = await gate.promise;`,
								"settles.ts": `import { gate } from "./gate.ts";\nimport { K } from "./z.ts";\ngate.resolve(K);`,
								"z.ts": `const never = await Promise.race([]);\nexport const K = "k";`,
							},
						),
					).toEqual(["k"]);
			});

			test("may be an export named `then`, for which Vite waits: the component is bound, and what imports a module with one does not know it", async () => {
				const then = "export const then = Object.freeze(Object.bind(null));";
				expect(
					await found(
						`---
import { K, V } from "./imports.ts";
${then}
---
<p id={K}></p><p id={V}></p>`,
						{
							"imports.ts": `import { T } from "./then.ts";\nexport const V = T;\nexport const K = "k";`,
							"then.ts": `${then}\nexport const T = "t";`,
						},
					),
				).toEqual(["k", "{V}"]);
			});

			test("may be settled by the code after it: what waited for it changes nothing that is known, and rejects nothing", async () => {
				const statements = [
					`IDS.a = await gate.promise;`,
					`{ const ids = IDS; try { await gate.promise; } catch { ids.a = "changed"; } }`,
					`{ const ids = IDS; for await (const id of [gate.promise]) ids.a = id; }`,
					`await gate.promise.then(Array.prototype.map.bind(["no"], Promise.reject, Promise));`,
				];
				for (const statement of statements) {
					const rejected = await unhandled(async () => {
						expect(
							await found(
								`---
import { gate } from "./gate.ts";
import { IDS } from "./ids.ts";
${statement}
gate.resolve("changed");
const { LATER } = await import("./later.ts");
---
<p id={IDS.a}></p><p id={LATER}></p>`,
								{
									...GATE,
									"ids.ts": `export enum IDS { a = "a" }`,
									"later.ts": `export const LATER = "later";`,
								},
							),
						).toEqual(["a", "later"]);
					});
					expect(rejected).toEqual([]);
				}
			});

			test("may be a Vite plugin's, which does not end the transform of a component: it is Astro's to wait for", async () => {
				// The server waits for it as it closes.
				const closing = Promise.withResolvers<null>();
				const begun = Promise.withResolvers<void>();
				const stuck = await project({
					vite: {
						plugins: [
							{
								name: "stuck",
								transform(_, id) {
									if (!id.endsWith("/T.astro")) return null;
									begun.resolve();
									return closing.promise;
								},
							},
						],
					},
				});
				try {
					const parsed = stuck.parse(`<p id="a"></p>`);
					await begun.promise;
					// Node says so though the server's answer has not come: nothing goes on that brings it.
					process.emit("beforeExit", 0);
					expect(await parsed).toEqual({
						bindings: [],
						diagnostics: [],
						counted: new Map(),
						elements: new Map(),
					});
				} finally {
					closing.resolve(null);
					await stuck.close();
				}
			});
		});

		test("an assignment to `Astro` is the value assigned, and what `Astro` does not define is not known: what it has of its own is", async () => {
			const parsed = await parse(`---
const E = (Astro.extra = "e");
const R = Astro.extra;
---
<p id={E}></p>
<p id={R}></p>
<p id={\`site-\${"site" in Astro}\`}></p>
<p id={\`props-\${"props" in Astro}\`}></p>
<p id={\`nope-\${"nope" in Astro}\`}></p>`);
			expect(ids(parsed)).toEqual([
				["e", "e"],
				["R", "{R}"],
				["siteTrue", "site-true"],
				["propsTrue", "props-true"],
				["nope", "nope-{value}"],
			]);
		});

		test("a template Astro cannot build is Astro's to report: a `const` with no value, a TypeScript namespace or markup in the frontmatter", async () => {
			for (const frontmatter of [
				"const NOINIT;",
				'namespace Ids { export const card = "card"; }',
				// Astro's compiler compiles only the template's markup.
				'const card = <section id="card"></section>;',
			])
				expect(
					await parse(`---\n${frontmatter}\n---\n<p id="ok"></p>`),
				).toEqual({
					bindings: [],
					diagnostics: [],
					counted: new Map(),
					elements: new Map(),
				});
		});

		test("so is one with an invalid regular expression, wherever it is: JavaScript does not run its module", async () => {
			const INVALID = '"a".replace(/(/g, "")';
			for (const source of [
				`<p id="ok" set:html={${INVALID}} />`,
				`<p id="ok">{${INVALID}}</p>`,
				`---\nconst text = ${INVALID};\n---\n<p id="ok"></p>`,
				`---\nconst uncalled = () => ${INVALID};\n---\n<p id="ok"></p>`,
			])
				expect(await parse(source), source).toEqual({
					bindings: [],
					diagnostics: [],
					counted: new Map(),
					elements: new Map(),
				});
		});

		describe("imported from modules", () => {
			const MODULES: Record<string, string> = {
				"ids.ts": `
import { PREFIX } from "./prefix";
import type { Type } from "./prefix";
import { type Type2 } from "./prefix";
export const IDS = { plan: \`\${PREFIX}-plan\` } as const;
export const VIA_NAMESPACE = "via-namespace";
export class CLASS_IDS { static readonly fromClass = "from-class"; }
const LOCAL = "local";
const OTHER_LOCAL = "other-local";
export { LOCAL, OTHER_LOCAL as "re-named" };
export type { Type };
export { type Type2 };
export { FROM_OTHER, SECOND as RENAMED_SECOND } from "./other";
export * from "./star";
export type * from "./type-star";
export * as NS from "./other";
export default "default-id";
export function fn() {}
export let mutable = "mutable";
declare const DECLARED: string;
export { DECLARED };
`,
				"prefix.ts": `export const PREFIX = "order"; export type Type = string; export type Type2 = string;`,
				"other.ts": `export const FROM_OTHER = "from-other"; export const SECOND = "second"; export const THIRD = "third";`,
				"star.ts": `export const STAR = "star"; export const LOCAL = "not-local"; export default "star-default";`,
				"type-star.ts": `export const TYPE_STAR = "type-star";`,
				"star-only.ts": `export * from "./star";`,
				"type-only.ts": `export const TYPE_ONLY = "type-only";`,
				"cycle-a.ts": `import { B } from "./cycle-b"; export const A = B; export * from "./cycle-b";`,
				"cycle-b.ts": `import { A } from "./cycle-a"; export const B = A; export * from "./cycle-a";`,
				"broken.ts": `export const BROKEN = ;`,
			};

			test("an id may use the constants a template imports: named, default and namespace imports, through exports and re-exports", async () => {
				const parsed = await parse(
					`---
import DEFAULT_ID, { IDS, LOCAL, "re-named" as RENAMED, FROM_OTHER, RENAMED_SECOND, STAR, NS, CLASS_IDS } from "./ids";
import * as ALL from "./ids";
---
<p id={IDS.plan}></p>
<p id={CLASS_IDS.fromClass}></p>
<p id={LOCAL}></p>
<p id={RENAMED}></p>
<p id={FROM_OTHER}></p>
<p id={RENAMED_SECOND}></p>
<p id={STAR}></p>
<p id={NS.THIRD}></p>
<p id={DEFAULT_ID}></p>
<p id={ALL.VIA_NAMESPACE}></p>`,
					MODULES,
				);
				expect(parsed.diagnostics).toEqual([]);
				expect(ids(parsed)).toEqual([
					["orderPlan", "order-plan"],
					["fromClass", "from-class"],
					["local", "local"],
					["otherLocal", "other-local"],
					["fromOther", "from-other"],
					["second", "second"],
					["star", "star"],
					["third", "third"],
					["defaultId", "default-id"],
					["viaNamespace", "via-namespace"],
				]);
			});

			test("type-only imports and anything not a constant are left to run time; what Vite's module runner gives no value renders no id", async () => {
				const parsed = await parse(
					`---
import { fn, mutable, DECLARED, TYPE_STAR, missing } from "./ids";
import STAR_DEFAULT from "./star-only";
import type { TYPE_ONLY } from "./type-only";
import { type TYPE_ONLY as TYPE_ONLY_2 } from "./type-only";
import { A } from "./cycle-a";
---
<p id={fn}></p>
<p id={mutable}></p>
<p id={DECLARED}></p>
<p id={TYPE_STAR}></p>
<p id={missing}></p>
<p id={STAR_DEFAULT}></p>
<p id={TYPE_ONLY}></p>
<p id={TYPE_ONLY_2}></p>
<p id={A}></p>`,
					MODULES,
				);
				expect(parsed.diagnostics).toEqual([]);
				expect(ids(parsed)).toEqual([
					["fn", "{fn}"],
					["mutable", "{mutable}"],
					// `DECLARED`, which is `declare`d, and `TYPE_STAR` are exported as types only,
					// `missing` not at all, a default not through `export *`, and `A` of the cycle is
					// read before it is set: `undefined`.
					["TYPEONLY", "{TYPEONLY}"],
					["TYPEONLY2", "{TYPEONLY2}"],
				]);
			});

			test("after a line end not every tool counts as one (CR alone, U+2028, U+2029), a module's declarations and a frontmatter's are read as written", async () => {
				const parsed = await parse(
					`---
// a\r// b\u2028// c\u2029
import { late, LATE_OBJECT, LATE, NS, K, R } from "./breaks";
import { lateJs, LATE_JS_OBJECT, LATE_JS } from "./plain.js";
let local = "local";
const LOCAL_OBJECT = { id: "local-object" };
const LOCAL = "local-const";
---
<p id={late}></p>
<p id={LATE_OBJECT.id}></p>
<p id={LATE}></p>
<p id={NS.n}></p>
<p id={K.k}></p>
<p id={R}></p>
<p id={lateJs}></p>
<p id={LATE_JS_OBJECT.id}></p>
<p id={LATE_JS}></p>
<p id={local}></p>
<p id={LOCAL_OBJECT.id}></p>
<p id={LOCAL}></p>`,
					{
						"breaks.ts": `// a\r// b\u2028// c\u2029
export let late = "late";
export const LATE_OBJECT = { id: "late-object" };
export const LATE = "late-const";
export namespace NS { export const n = "in-namespace"; }
export class K { static readonly k = "in-class"; }
export const R = (() => "run")();
`,
						"plain.js": `// a\r// b\u2028// c\u2029
export let lateJs = "late-js";
export const LATE_JS_OBJECT = { id: "late-js-object" };
export const LATE_JS = "late-js-const";
`,
					},
				);
				expect(ids(parsed)).toEqual([
					["late", "{late}"],
					["LATEOBJECTId", "{LATEOBJECTId}"],
					["lateConst", "late-const"],
					["inNamespace", "in-namespace"],
					["inClass", "in-class"],
					["R", "{R}"],
					["lateJs", "{lateJs}"],
					["LATEJSOBJECTId", "{LATEJSOBJECTId}"],
					["lateJsConst", "late-js-const"],
					["local", "{local}"],
					["LOCALOBJECTId", "{LOCALOBJECTId}"],
					["localConst", "local-const"],
				]);
			});

			test("after one in a string, which the code Vite gives keeps, a module's declarations are read as written too", async () => {
				const parsed = await parse(
					`---
import { late, LATE_OBJECT, LATE } from "./kept";
---
<p id={late}></p>
<p id={LATE_OBJECT.id}></p>
<p id={LATE}></p>`,
					{
						"kept.ts": `export const KEPT = \`\u2028\u2029\`;
export let late = "late";
export const LATE_OBJECT = { id: "late-object" };
export const LATE = "late-const";
`,
					},
				);
				expect(ids(parsed)).toEqual([
					["late", "{late}"],
					["LATEOBJECTId", "{LATEOBJECTId}"],
					["lateConst", "late-const"],
				]);
			});

			test("after U+2028 or U+2029 in a string of the frontmatter, its declarations are read as written, and an element is where its source writes it", async () => {
				for (const kept of [
					"`\u2028`",
					"`\u2028\u2029`",
					`"\u2028"`,
					"`\u2028\u2028\u2028\u2028\u2028\u2028`",
				]) {
					const parsed = await parse(`---
export const EXPORTED = ${kept};
const KEPT = ${kept};
let local = "local";
const LOCAL = "local-const";
type OBJECT = string;
const OBJECT = { id: "object" };
const { a, b: [c] } = { a: "in-a", b: ["in-c"] } as const;
const AS_CONST = { id: "as-const" } as const;
class K { static readonly k = "in-class"; static l = "not-readonly"; }
enum E { A = "in-enum", B = (() => "called")() }
enum F { A = "in-first" }
enum F { B = "in-second" }
let set;
set = (() => "set")();
const CALLED = (() => "called")();
---
<p id={local}></p>
<p id={LOCAL}></p>
<p id={OBJECT.id}></p>
<p id={a}></p>
<p id={c}></p>
<p id={AS_CONST.id}></p>
<p id={K.k}></p>
<p id={K.l}></p>
<p id={E.A}></p>
<p id={F.A}></p>
<p id={F.B}></p>
<p id={set}></p>
<p id={CALLED}></p>
<p id="twice"></p>
<p id="twice"></p>`);
					expect(ids(parsed)).toEqual([
						["local", "{local}"],
						["localConst", "local-const"],
						["OBJECTId", "{OBJECTId}"],
						["inA", "in-a"],
						["inC", "in-c"],
						["asConst", "as-const"],
						["inClass", "in-class"],
						["KL", "{KL}"],
						// A call of a function it writes makes the enum not known.
						["EA", "{EA}"],
						["inFirst", "in-first"],
						["inSecond", "in-second"],
						["set", "{set}"],
						["CALLED", "{CALLED}"],
						["twice", "twice"],
					]);
					expect(parsed.diagnostics.map((d) => d.line)).toEqual([32]);
				}
			});

			test("TypeScript namespaces a module declares: their exports, merged with one declared again, through a dotted name; a `declare`d one is defined elsewhere", async () => {
				const parsed = await parse(
					`---
import { Ids, A, M, Made } from "./namespaces";
declare namespace D { export const d: string; }
---
<p id={Ids.card}></p>
<p id={Ids.list}></p>
<p id={Ids.hidden}></p>
<p id={A.B.deep}></p>
<p id={D.d}></p>
<p id={M.m}></p>
<p id={Made.made}></p>`,
					{
						"namespaces.ts": `
export namespace Ids { export const card = "card"; const hidden = "h"; }
export namespace Ids { export const list = "list"; }
export namespace A.B { export const deep = "deep"; }
export module M { export const m = "m"; }
declare module "elsewhere" { export const e: string; }
export namespace Made { export const made = (function () { return "made"; })(); }
`,
					},
				);
				expect(ids(parsed)).toEqual([
					["card", "card"],
					// What it does not export is no property, so `undefined`, which renders no id.
					["list", "list"],
					["deep", "deep"],
					["DD", "{DD}"],
					["m", "m"],
					// A call of a function it writes is left to run time.
					["MadeMade", "{MadeMade}"],
				]);
			});

			test("an `.astro` file imported with `?raw`, which Astro does not compile, is its text", async () => {
				const parsed = await parse(
					`---
import card from "./Card.astro?raw";
---
<p id={card.slice(4, 9)}></p>`,
					{ "Card.astro": `---\nconst ID = "x";\n---\n<h2 id={ID}></h2>` },
				);
				expect(ids(parsed)).toEqual([["const", "const"]]);
			});

			test("a namespace has the enums and namespaces it declares, and may be merged with a class or a function", async () => {
				const parsed = await parse(
					`---
import { N, K, make } from "./nested";
import Default from "./nested";
---
<p id={N.E.A}></p>
<p id={N.E.B}></p>
<p id={N.M.m}></p>
<p id={N.P.Q.q}></p>
<p id={K.k}></p>
<p id={make.m}></p>
<p id={Default.d}></p>`,
					{
						"nested.ts": `
export namespace N {
	export enum E { A = "in-enum" }
	export enum E { B = "again" }
	export namespace M { export const m = "in-namespace"; }
	export namespace P.Q { export const q = "dotted"; }
}
export class K { static readonly k = "in-class"; }
export namespace K { export const other = "other"; }
export function make() {}
export namespace make { export const m = "on-function"; }
export default class Named { static readonly d = "in-default"; }
`,
					},
				);
				expect(ids(parsed)).toEqual([
					["inEnum", "in-enum"],
					["again", "again"],
					["inNamespace", "in-namespace"],
					["dotted", "dotted"],
					// One merged with what is not an object is not known.
					["KK", "{KK}"],
					["makeM", "{makeM}"],
					["inDefault", "in-default"],
				]);
			});

			test("a class after a namespace of its name that has only types is the class", async () => {
				const parsed = await parse(
					`---
import { Ids } from "./merged";
---
<p id={Ids.card}></p>
<p id={Ids.row}></p>`,
					{
						"merged.ts": `
export namespace Ids { export type Id = string; }
export class Ids { static card = "card"; static readonly row = "row"; }
`,
					},
				);
				expect(ids(parsed)).toEqual([
					["IdsCard", "{IdsCard}"],
					["row", "row"],
				]);
			});

			test("a statement that uses an enum or a namespace is not one that declares it", async () => {
				const statements = `
E && Object.freeze(E);
E || (function () {})();
String(false && E === undefined);
(function (_: unknown) {})(false && E === undefined);
(() => 1)();
let all: unknown;
String((all = E || 1));
`;
				const parsed = await parse(
					`---
import { M, x } from "./uses";
enum E { A = "a" }
${statements}
---
<p id={E.A}></p>
<p id={M.A}></p>
<p id={x}></p>`,
					{
						"uses.ts": `
enum E { A = "in-module" }
namespace N { export const n = "n"; }
${statements}
N || String("q");
export const M = E;
export const x = "x";
`,
					},
				);
				expect(ids(parsed)).toEqual([
					["a", "a"],
					["inModule", "in-module"],
					["x", "x"],
				]);
			});

			test("in a namespace declared again, the exports of the one before are no names, as Vite's transform writes them: the namespace is not known", async () => {
				const parsed = await parse(
					`---
import { Ids } from "./namespaces";
---
<p id={Ids.card}></p>
<p id={Ids.again}></p>`,
					{
						"namespaces.ts": `
export namespace Ids { export const card = "card"; }
export namespace Ids { export const again = card; }
`,
					},
				);
				expect(ids(parsed)).toEqual([
					["IdsCard", "{IdsCard}"],
					["IdsAgain", "{IdsAgain}"],
				]);
			});

			test("a template that imports a module Vite cannot find or parse, or with an invalid regular expression, or that Astro cannot build, is Astro's to report", async () => {
				const modules = {
					...MODULES,
					"regex.ts": "export const REGEX = /(/;",
					"bad.json": `{`,
					"C.astro": `---\nexport const MARKUP = <i></i>;\n---\n<p></p>`,
				};
				for (const [name, from] of [
					["NOPE", "./nowhere"],
					["BROKEN", "./broken"],
					["bad", "./bad.json"],
					["REGEX", "./regex"],
					["MARKUP", "./C.astro"],
				])
					expect(
						await parse(
							`---\nimport { ${name} } from "${from}";\n---\n<p id="a"></p><p id={${name}}></p>`,
							modules,
						),
					).toEqual({
						bindings: [],
						diagnostics: [],
						counted: new Map(),
						elements: new Map(),
					});
			});

			test("a module's default export may be a named class or function; a namespace imported twice is one object; an export of a name not declared is not known", async () => {
				const modules: Record<string, string> = {
					"class.ts": `export default class Named { static readonly id = "named-class"; }`,
					"function.ts": `export default function named() {}`,
					"missing.ts": `export { NOWHERE };`,
				};
				const parsed = await parse(
					`---
import Named from "./class";
import named from "./function";
import { NOWHERE } from "./missing";
import * as ONE from "./class";
import * as TWO from "./class";
---
<p id={Named.id}></p>
<p id={typeof named}></p>
<p id={NOWHERE}></p>
<p id={\`same-\${ONE === TWO}\`}></p>`,
					modules,
				);
				expect(ids(parsed)).toEqual([
					["namedClass", "named-class"],
					["function", "function"],
					["NOWHERE", "{NOWHERE}"],
					["sameTrue", "same-true"],
				]);
			});

			test("JSON modules give the whole as `default` and each top-level key that is a name, but a reserved word, by its name; an `.astro` module exports what its frontmatter exports", async () => {
				const modules: Record<string, string> = {
					"ids.json": `{ "card": "card", "let": "reserved", "globalThis": "global", "a-b": "dashed", "café": "named", "nested": { "a": "n" } }`,
					"list.json": `["l"]`,
					"C.astro": `---\nexport const FROM_ASTRO = "from-astro";\nconst local = "x";\n---\n<p></p>`,
				};
				const parsed = await parse(
					`---
import { card, "let" as reserved, "globalThis" as global, "a-b" as dashed, café, nested } from "./ids.json";
import list, { length } from "./list.json";
import C, { FROM_ASTRO, local } from "./C.astro";
---
<p id={card}></p>
<p id={reserved}></p>
<p id={global}></p>
<p id={dashed}></p>
<p id={café}></p>
<p id={nested.a}></p>
<p id={list}></p>
<p id={length}></p>
<p id={FROM_ASTRO}></p>
<p id={local}></p>
<p id={typeof C}></p>`,
					modules,
				);
				expect(ids(parsed)).toEqual([
					// A key that is a reserved word or no name, an array's `length`, and what an
					// `.astro` module does not export are no export: `undefined`, which renders no id.
					["card", "card"],
					["named", "named"],
					// An object or an array a module gives may be changed by any module importing it.
					["nestedA", "{nestedA}"],
					["list", "{list}"],
					["fromAstro", "from-astro"],
					["function", "function"],
				]);
				// Without named exports, Vite gives a JSON module's keys by no name.
				const off = await project({ vite: { json: { namedExports: false } } });
				try {
					const parsed = await off.parse(
						`---\nimport ids, { card } from "./ids.json";\n---\n<p id={card}></p><p id={ids.card}></p>`,
						modules,
					);
					expect(ids(parsed)).toEqual([["idsCard", "{idsCard}"]]);
				} finally {
					await off.close();
				}
			});
		});

		test("the standard library computes as JavaScript computes: an object keeps its identity, a match its index and groups, constructors make their values, and destructuring reads what is never bound", async () => {
			const parsed = await parse(`---
const A = { a: 1 } as const;
const L = [A] as const;
const { plan } = { plan: "plan" };
const [first] = ["first", "b"];
const [, second] = "one-two".split("-");
const NP = { __proto__: null } as const;
const IDS = { a: "a" } as const;
function f() {}
const { ...fromNull } = null;
---
{L.includes(A) && <p id="includes"></p>}
<p id={\`index-\${L.indexOf(A)}\`}></p>
<p id={\`i\${"abc".match(/b/).index}\`}></p>
<p id={"a1".match(/(?<n>\\d)/).groups.n}></p>
<p id={"abc".match(/c/).input}></p>
<p id={new Map([["k", "map"]]).get("k")}></p>
<p id={new URL("https://example.com/path").pathname.slice(1)}></p>
<p id={encodeURIComponent("a b")}></p>
<p id={Number.parseInt("12px").toString()}></p>
<p id={new Date()}></p>
<p id={plan}></p>
<p id={first}></p>
<p id={second}></p>
<p id={Object.create(Object.create(null))}></p>
<p id={NP + ""}></p>
<p id={Array.from(f).length}></p>
<p id={[1].map(Math.random).join()}></p>
<p id={String(Reflect.ownKeys(Array.prototype).at(-1))}></p>
<p id={typeof Reflect.get(Math, "max")}></p>
<p id={\`re-\${RegExp("r.").source}-\${/x/gi.flags}-\${/x/y.sticky}-\${/x/.lastIndex}-\${/x/.nothing}-\${/x/.constructor}\`}></p>
<p id={Math.hasOwnProperty}></p>
<p id={"abc".match(/b/).input()}></p>
<p id={IDS.a()}></p>
<p id={\`own-\${IDS.hasOwnProperty("a")}\`}></p>
<p id={\`t-\${/a/.test("a")}-\${/a/g.test("a")}-\${/a/g.toString()}\`}></p>
<p id={new f()}></p>
<p id={[...new Set(["s", "s"])].join()}></p>
<p id={[...new Set(...[["n"]])].join()}></p>
<p id={String(new URL("https://example.com/u"))}></p>
<p id={fromNull}></p>`);
			expect(ids(parsed)).toEqual([
				["includes", "includes"],
				["index0", "index-0"],
				["i1", "i1"],
				["_1", "1"],
				["abc", "abc"],
				["map", "map"],
				["path", "path"],
				["a20b", "a%20b"],
				["_12", "12"],
				// Not a standard library's that returns the same for the same arguments.
				["value", "{value}"],
				["plan", "plan"],
				["first", "first"],
				["two", "two"],
				// An object with no `toString` renders no text, nor turns into a primitive.
				["ObjectCreate", "{ObjectCreate}"],
				["NP", "{NP}"],
				// A function of the template's is no iterable the standard library may read, nor
				// one that returns another number each time a function it may call.
				["ArrayFromLength", "{ArrayFromLength}"],
				["mapJoin", "{mapJoin}"],
				["SymbolSymbolUnscopables", "Symbol(Symbol.unscopables)"],
				["function", "function"],
				// A literal is a new expression each time it is evaluated; a function's code is
				// not known.
				["reRGiTrue0Undefined", "re-r.-gi-true-0-undefined-{constructor}"],
				// What an object of the standard library inherits may be anything.
				["MathHasOwnProperty", "{MathHasOwnProperty}"],
				// An object's own property, called, is not known.
				["matchInput", "{matchInput}"],
				["IDSA", "{IDSA}"],
				["ownTrue", "own-true"],
				// Only the standard library's constructors are run (`new f()` is `{value}`, as
				// `new Date()` is).
				["tTrueTrueAG", "t-true-true-/a/g"],
				["s", "s"],
				["n", "n"],
				["httpsExampleComU", "https://example.com/u"],
				// The rest of `null` throws.
				["fromNull", "{fromNull}"],
			]);
		});

		test("what `Temporal.Now`, `Date` and `Intl` give is left to run time: it reads the clock, the time zone or the locale", async () => {
			const parsed = await parse(`---
const YEAR = Temporal.Now.plainDateISO().year;
const FORMAT = new Intl.NumberFormat().format(1);
---
<p id={\`now-\${Temporal.Now.instant().epochMilliseconds}\`}></p>
<p id={\`date-\${Date.now()}\`}></p>
<p id={\`year-\${YEAR}\`}></p>
<p id={\`format-\${FORMAT}\`}></p>`);
			expect(ids(parsed)).toEqual([
				["now", "now-{TemporalNowInstantEpochMilliseconds}"],
				["date", "date-{DateNow}"],
				["year", "year-{YEAR}"],
				["format", "format-{FORMAT}"],
			]);
		});

		test("a function of the standard library left to run time is read as the function it is: only a call of it is not known", async () => {
			const parsed =
				await parse(`<p id={\`random-\${Math.random.name}-\${Math.random.length}\`}></p>
<p id={\`upper-\${"".toLocaleUpperCase.name}-\${"".localeCompare.length}\`}></p>
<p id={\`own-\${Object.getOwnPropertyNames(Math.random).join("-")}\`}></p>
<p id={\`one-\${Array.prototype.toLocaleString === Object.prototype.toLocaleString}\`}></p>
<p id={\`call-\${Math.random()}\`}></p>
<p id={\`called-\${"a".toLocaleUpperCase()}\`}></p>`);
			expect(parsed.bindings.map(idOf)).toEqual([
				"random-random-0",
				"upper-toLocaleUpperCase-1",
				"own-length-name",
				"one-false",
				"call-{MathRandom}",
				"called-{toLocaleUpperCase}",
			]);
		});

		// Node has `Temporal` from 26.
		describe.runIf("Temporal" in globalThis)("Temporal", () => {
			test("gives what its arguments decide: dates, times, durations, and instants in a time zone that is named", async () => {
				const parsed = await parse(`---
const YEAR = Temporal.PlainDate.from("2026-12-24").year;
const DAY = Object.freeze(Temporal.PlainDate.from("2026-12-24"));
---
<p id={\`year-\${YEAR}\`}></p>
<p id={\`day-\${DAY.dayOfWeek}\`}></p>
<p id={\`add-\${Temporal.PlainDate.from("2026-12-24").add({ days: 8 }).toString()}\`}></p>
<p id={\`total-\${Temporal.Duration.from("PT2H").total("minutes")}\`}></p>
<p id={\`instant-\${Temporal.Instant.from("2026-01-01T00:00Z").epochMilliseconds}\`}></p>
<p id={\`compare-\${Temporal.PlainDate.compare("2026-12-24", "2027-01-01")}\`}></p>
<p id={\`utc-\${Temporal.ZonedDateTime.from("2026-01-01T00:00[UTC]").epochMilliseconds}\`}></p>
<p id={\`tokyo-\${Temporal.ZonedDateTime.from("2026-07-01T00:00[Asia/Tokyo]").epochMilliseconds}\`}></p>
<p id={\`new-york-\${Temporal.Instant.from("2026-07-01T00:00Z").toZonedDateTimeISO("America/New_York").offset}\`}></p>
<p id={\`japanese-\${Temporal.PlainDate.from("2026-12-24[u-ca=japanese]").eraYear}\`}></p>
<p id={\`json-\${JSON.stringify([Temporal.PlainTime.from("10:00")])}\`}></p>`);
				expect(parsed.bindings.map(idOf)).toEqual([
					"year-2026",
					"day-4",
					"add-2027-01-01",
					"total-120",
					"instant-1767225600000",
					"compare--1",
					"utc-1767225600000",
					// Nine hours before 2026-07-01T00:00Z, 1782864000000.
					"tokyo-1782831600000",
					"new-york--04:00",
					"japanese-8",
					'json-["10:00:00"]',
				]);
			});

			test("is of the classes the template's code names, and one property of the global object", async () => {
				const parsed = await parse(`<p id={\`typeof-\${typeof Temporal}\`}></p>
<p id={\`instance-\${Temporal.PlainDate.from("2026-12-24") instanceof Temporal.PlainDate}\`}></p>
<p id={\`object-\${Object.getPrototypeOf(Temporal) === Object.prototype}\`}></p>
<p id={\`list-\${Object.keys(Temporal.Duration.from({ hours: 1 })).constructor === Array}\`}></p>
<p id={\`function-\${Temporal.PlainDate.constructor === Function}\`}></p>
<p id={\`global-\${Object.getOwnPropertyDescriptor(globalThis, "Temporal").value === Temporal}\`}></p>`);
				expect(parsed.bindings.map(idOf)).toEqual([
					"typeof-object",
					"instance-true",
					"object-true",
					"list-true",
					"function-true",
					"global-true",
				]);
			});

			test("takes what a package makes of it, which the server runs, for an instance of the class of the same name", async () => {
				const parsed = await parse(
					`---
import { HOLIDAY } from "holidays";
---
<p id={\`day-\${HOLIDAY.date instanceof Temporal.PlainDate}-\${HOLIDAY.date instanceof Temporal.PlainTime}\`}></p>
<p id={\`next-\${HOLIDAY.date.add({ days: 1 }) instanceof Temporal.PlainDate}\`}></p>
{HOLIDAY.date instanceof Temporal.PlainDate ? <time id="date"></time> : <p id="text"></p>}`,
					{
						"node_modules/holidays/package.json":
							'{ "name": "holidays", "type": "module", "exports": "./index.js" }',
						"node_modules/holidays/index.js":
							'export const HOLIDAY = Object.freeze({ date: Temporal.PlainDate.from("2026-12-24") });',
					},
				);
				expect(parsed.bindings.map((b) => [idOf(b), b.isNullable])).toEqual([
					["day-true-false", false],
					["next-true", false],
					["date", false],
				]);
			});

			test("reads the clock and the machine's time zone in `Temporal.Now`, and the locale in `toLocaleString`: these are the functions they are, and only a call of them is not known", async () => {
				const parsed =
					await parse(`<p id={\`now-\${Temporal.Now.instant()}\`}></p>
<p id={\`zone-\${Temporal.Now.timeZoneId()}\`}></p>
<p id={\`now-utc-\${Temporal.Now.plainDateISO("UTC").year}\`}></p>
<p id={\`date-\${Temporal.PlainDate.from("2026-12-24").toLocaleString("en-US")}\`}></p>
<p id={\`duration-\${Temporal.Duration.from("PT2H").toLocaleString()}\`}></p>
<p id={\`names-\${typeof Temporal.Now.instant}-\${Temporal.Now.instant.name}-\${Temporal.Now.plainDateISO.length}\`}></p>
<p id={\`locale-\${Temporal.PlainDate.prototype.toLocaleString.name}-\${Object.keys(Temporal.PlainDate.prototype).length}\`}></p>
<p id={\`flags-\${Object.values(Object.getOwnPropertyDescriptor(Temporal.Now, "timeZoneId")).slice(1).join("-")}\`}></p>`);
				expect(parsed.bindings.map(idOf)).toEqual([
					"now-{TemporalNowInstant}",
					"zone-{TemporalNowTimeZoneId}",
					"now-utc-{TemporalNowPlainDateISOYear}",
					"date-{TemporalPlainDateFromToLocaleString}",
					"duration-{TemporalDurationFromToLocaleString}",
					"names-function-instant-0",
					"locale-toLocaleString-0",
					"flags-true-false-true",
				]);
			});
		});

		test("what changes what it is passed, or reads where a regular expression last matched, computes on a value made where it is called, and not on one bound to a name", async () => {
			const parsed = await parse(`---
const ARR = [1];
const FROZEN = [1] as const;
const OBJ = { a: 1 };
const RE = /a/g;
---
<p id={\`push-\${[1, 2].push(3)}\`}></p>
<p id={\`sort-\${[2, 1].sort().join()}\`}></p>
<p id={\`assign-\${JSON.stringify(Object.assign({ a: 1 }, { b: 2 }))}\`}></p>
<p id={\`set-\${Reflect.set({}, "a", 1)}\`}></p>
<p id={\`exec-\${/a/y.exec("a").index}\`}></p>
<p id={\`last-\${/a/g.lastIndex}\`}></p>
<p id={\`arr-\${ARR.push(2)}\`}></p>
<p id={\`frozen-\${FROZEN.push(2)}\`}></p>
<p id={\`obj-\${Object.assign(OBJ, { b: 2 }).b}\`}></p>
<p id={\`re-\${RE.test("a")}\`}></p>
<p id={\`re-last-\${RE.lastIndex}\`}></p>`);
			expect(ids(parsed)).toEqual([
				["push3", "push-3"],
				["sort12", "sort-1,2"],
				["assignA1B2", 'assign-{"a":1,"b":2}'],
				["setTrue", "set-true"],
				["exec0", "exec-0"],
				["last0", "last-0"],
				// An object bound to a name is known only as an object; one written `as const` is
				// frozen, and changing it throws.
				["arr", "arr-{ARRPush}"],
				["frozen", "frozen-{FROZENPush}"],
				["obj", "obj-{ObjectAssignB}"],
				["re", "re-{RETest}"],
				["reLast", "re-last-{RELastIndex}"],
			]);
		});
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

	test("what `set:html` renders is read as the browser reads it: it binds nothing, but a `<textarea>` or a comment it leaves open makes what follows it text", async () => {
		const textarea = await parse(
			`<Fragment set:html={"<textarea>"} /><p id="in-textarea"></p><i id="d"></i><i id="d"></i>`,
		);
		expect(textarea.bindings).toEqual([]);
		expect(textarea.diagnostics).toEqual([]);
		expect(
			(await parse(`<div set:html="<!--"></div><p id="in-comment"></p>`))
				.bindings,
		).toEqual([]);
		// What it closes leaves what follows as it is.
		expect(
			ids(
				await parse(
					`<Fragment set:html={"<textarea></textarea><b id='inside'></b>"} /><p id="after"></p>`,
				),
			),
		).toEqual([["after", "after"]]);
	});

	test("markup `set:html` leaves unfinished, a comment or a tag, is finished by what follows it, as the browser reads it", async () => {
		const parsed = await parse(
			`<Fragment set:html={"<!--"} /><p id="hidden"></p><Fragment set:html={"-->"} /><p id="shown"></p>
<Fragment set:html={"<textarea title='"} /><b id="in-title"></b><Fragment set:html={"'>"} /><i id="in-textarea"></i><Fragment set:html={"</textarea>"} /><u id="after"></u>
<Fragment set:html={"<div title='"} /><b id="in-div-title"></b><Fragment set:html={"'>"} /><i id="in-div"></i><Fragment set:html={"</div>"} />`,
		);
		expect(
			parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
		).toEqual([
			["shown", "shown", false],
			["after", "after", false],
			["inDiv", "in-div", false],
		]);
		// An end tag, of an element whose content is text or not, begun in one and finished in
		// those after it; one begun that does not become one is text.
		const ended = await parse(
			`<Fragment set:html={"<textarea>"} /><i id="text"></i><Fragment set:html={"</text"} /><Fragment set:html={"area"} /><Fragment set:html={">"} /><b id="closed"></b>
<Fragment set:html={"<textarea></text"} /><Fragment set:html={"x>"} /><b id="open"></b><Fragment set:html={"</textarea>"} />
<svg><Fragment set:html={"</svg"} /><Fragment set:html={">"} /><a id="html-a"></a></svg>`,
		);
		expect(
			ended.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["closed", [dom("b")], false],
			["htmlA", [dom("a")], false],
		]);
		// What may render any number of times, left unfinished across itself, is read as the
		// number of times it renders, which the build does not decide, reads it: what follows
		// may render.
		const looped = await parse(`---
const { items } = Astro.props;
---
{items.map(() => <Fragment set:html={"<!--"} />)}<Fragment set:html={"-->"} /><p id="d"></p><p id="d"></p>`);
		expect(looped.diagnostics).toEqual([]);
		expect(
			looped.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
		).toEqual([["d", "d", true]]);
		// What leaves other elements open each time it renders leaves the browser, after it renders
		// any number of times, where the build does not decide.
		const growing = await parse(`---
const f = (x) => x;
---
<div>{f(<Fragment set:html={"</div><span><div>"} />) && <b></b>}</div><output id="after"></output><i id="d"></i><i id="d"></i>`);
		expect(growing.diagnostics).toEqual([]);
		expect(
			growing.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			[
				"after",
				[dom("output"), dom("output", "svg"), dom("output", "mathml")],
				true,
			],
			["d", [dom("i")], true],
		]);
	});

	test("HTML the build does not decide may leave markup unfinished: what follows it is nullable, typed in each namespace the browser may make it in, and renders no id twice for certain", async () => {
		const sources = [
			`<Fragment set:html={html} />`,
			`<div set:html={html}></div>`,
			`<script define:vars={{ label }}></script>`,
			`{content}`,
			`{f()}`,
			`{label || "none"}`,
			`<slot />`,
			`<Card />`,
		];
		for (const source of sources) {
			const parsed = await parse(
				`---
import Card from "./Card.astro";
const { html, content, label } = Astro.props;
---
<p id="before"></p>${source}<button id="after"></button><i id="d"></i><i id="d"></i>`,
				{ "Card.astro": `<b></b>` },
			);
			expect(parsed.diagnostics, source).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				source,
			).toEqual([
				["before", [dom("p")], false],
				[
					"after",
					[dom("button"), dom("button", "svg"), dom("button", "mathml")],
					true,
				],
				// `<i>` ends SVG and MathML.
				["d", [dom("i")], true],
			]);
		}
		// A falsy value `&&` renders, a custom element or a Fragment whose attributes are not
		// known, which Astro escapes, are not HTML not known.
		const decided = await parse(`---
const { show, kind } = Astro.props;
---
{show && <i></i>}<my-el id="custom" data-kind={kind}></my-el><Fragment data-kind={kind}><b id="in-fragment"></b></Fragment><p id="d"></p><p id="d"></p>`);
		expect(decided.diagnostics).toEqual([
			{
				line: 4,
				message:
					'`id="d"` on <p> repeats the id of <p> on line 4: both always render, and an id must be unique.',
			},
		]);
		expect(
			decided.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["custom", [dom("my-el")], false],
			["inFragment", [dom("b")], false],
			["d", [dom("p")], false],
		]);
	});

	describe("JSON `set:html` renders of a value not known", () => {
		/** The element after it, as `[name, types, nullable]`, by the frontmatter and the source. */
		const following = async (frontmatter: string, source: string) => {
			const parsed = await parse(
				`---
const d = await (await fetch("x")).json();
const { esc, items } = Astro.props;
${frontmatter}
---
${source}<button id="after"></button>`,
				{ "json.ts": "export default { stringify: (d) => d };" },
			);
			expect(parsed.diagnostics, source).toEqual([]);
			return parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]);
		};
		const script = (json: string) =>
			`<script type="application/json" set:html={${json}} />`;
		const REQUIRED = [["after", [dom("button")], false]];
		const NULLABLE = [
			[
				"after",
				[dom("button"), dom("button", "svg"), dom("button", "mathml")],
				true,
			],
		];
		const SAFE = String.raw`JSON.stringify(d).replaceAll("<", "\\u003c")`;

		test("is text where no `<` is left in it: what follows it stays required, typed in its own namespace", async () => {
			for (const json of [
				SAFE,
				String.raw`JSON.stringify(d).replace(/</g, "\\u003c")`,
				'JSON.stringify(d).replace(/[<>&]/g, "")',
				String.raw`(JSON.stringify(d as T) as string).replaceAll("<", "\\u003c")`,
				String.raw`JSON.stringify(await esc(d)).replaceAll("<", "\\u003c")`,
			]) {
				expect(await following("", script(json)), json).toEqual(REQUIRED);
				expect(
					await following(`const json = ${json};`, script("json")),
					`const ${json}`,
				).toEqual(REQUIRED);
			}
			for (const source of [
				`<div set:html={${SAFE}} />`,
				`<Fragment set:html={${SAFE}} />`,
			])
				expect(await following("", source), source).toEqual(REQUIRED);
		});

		test("is unknown HTML where one may be", async () => {
			for (const json of [
				"JSON.stringify(d)",
				String.raw`JSON.stringify(d).replace("<", "\\u003c")`,
				'JSON.stringify(d).replace(/</gy, "")',
				String.raw`JSON.stringify(d).replaceAll("</", "<\\/")`,
				'JSON.stringify(d).replaceAll("<", "$`")',
				`${SAFE}.replaceAll("u", "<")`,
				'JSON.stringify(d).replaceAll("<", esc)',
				"esc(d)",
				"String(d)",
			])
				expect(await following("", script(json)), json).toEqual(NULLABLE);
		});

		test("is found by the names JavaScript finds: a `const` of the frontmatter, where no function around declares it", async () => {
			const json = `const json = ${SAFE};`;
			for (const [frontmatter, source] of [
				[json, `{items.map((json) => ${script("json")})}`],
				["", `{items.map((JSON) => ${script(SAFE)})}`],
				[`let json = ${SAFE};`, script("json")],
				[`const { json } = { json: ${SAFE} };`, script("json")],
				["const JSON = esc;", script(SAFE)],
				[`import JSON from "./json.ts";`, script(SAFE)],
				["function JSON() {}", script(SAFE)],
				["const a = b;\nconst b = a;", script("a")],
			] as const)
				expect(
					await following(frontmatter, source),
					`${frontmatter} ${source}`,
				).toEqual(NULLABLE);
			// What a `const` of the frontmatter is written as names what the frontmatter declares. What
			// a function is passed may render: the `<button>` after the JSON in it is of HTML alone.
			const parsed = await parse(`---
const { d, items } = Astro.props;
const raw = JSON.stringify(d);
export const json = raw.replaceAll("<", "");
---
{items.map((raw, JSON) => <li>${script("json")}<button id="after"></button></li>)}`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
			).toEqual([["after", [dom("button")], true]]);
		});

		test("is text a comment left unfinished before it may end in: what follows is nullable", async () => {
			expect(
				await following("", `<Fragment set:html="<!--" />${script(SAFE)}`),
			).toEqual(NULLABLE);
		});

		test("is not known where a test reads it: each way the test goes may render", async () => {
			for (const json of ["JSON.stringify(d)", SAFE])
				for (const test of [`${json}.length > 2`, `${json}.includes("x")`]) {
					const parsed = await parse(`---
const d = await (await fetch("x")).json();
---
{${test} ? <p id="some"></p> : <p id="none"></p>}`);
					expect(
						parsed.bindings.map((b) => [b.propName, b.isNullable]),
						test,
					).toEqual([
						["some", true],
						["none", true],
					]);
				}
		});
	});

	test("a value that can only be a primitive renders text, whatever it is: what follows it stays required, typed in its own namespace, and renders its ids for certain", async () => {
		const sources = [
			`<title>{String(label)}</title>`,
			`{\`\${label} items\`}`,
			`<p set:text={\`\${label}\`}></p>`,
			`{(label + 1)}`,
			`{label > 1}`,
			`{!label}`,
			`{typeof label}`,
			`{label++}`,
			`{[label + 1, String(label)]}`,
			`{[label, label.name].join()}`,
			`{[label].map((x) => x.name).filter(Boolean).join(", ")}`,
			`{label ? label + 1 : String(label)}`,
			`{label && String(label)}`,
			// What \`||\` and \`??\` render of it is the text.
			`{label + 1 || "none"}`,
			`{String(label) ?? 1}`,
			// Markup in it is not rendered: its text is, "[object Object]".
			`{String(label && <b id="in-text"></b>)}`,
		];
		for (const source of sources) {
			const parsed = await parse(`---
let { label } = Astro.props;
---
${source}<button id="after"></button><i id="d"></i><i id="d"></i>`);
			expect(
				parsed.diagnostics.map((d) => d.message),
				source,
			).toEqual([
				'`id="d"` on <i> repeats the id of <i> on line 4: both always render, and an id must be unique.',
			]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				source,
			).toEqual([
				["after", [dom("button")], false],
				["d", [dom("i")], false],
			]);
		}
	});

	test("markup a test in a `<Fragment>` is passed is known, what Astro's runtime renders of the request included", async () => {
		// Each is rendered by a function of the runtime that is passed the request.
		for (const markup of [
			`<b></b>`,
			`<Tag></Tag>`,
			`<script>const a = 1;</script>`,
			`<b transition:name="a"></b>`,
			`<template></template>`,
		]) {
			const parsed = await parse(`---
const { f } = Astro.props;
const Tag = "section";
---
<Fragment>{f(${markup}) && <i></i>}</Fragment><a id="after"></a>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				markup,
			).toEqual([["after", [dom("a")], false]]);
		}
	});

	test("a primitive not known is text only where it is rendered: code that reads it is not known", async () => {
		const parsed = await parse(`---
const { index } = Astro.props;
---
{[<i id="zero"></i>, <b id="one"></b>][\`\${index}\` || 1]}`);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["zero", true],
			["one", true],
		]);
	});

	test("a `String` the template declares is not JavaScript's: what it returns may be HTML", async () => {
		const own = "const String = (x) => x;";
		for (const [frontmatter, source] of [
			[own, `{String(<b id="b"></b>)}`],
			["", `{[1].map((String) => <u>{String(<b id="b"></b>)}</u>)}`],
		]) {
			const parsed = await parse(
				`---\n${frontmatter}\n---\n${source}<i id="after"></i>`,
			);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual([
				["b", true],
				["after", true],
			]);
		}
		for (const frontmatter of [own, `export ${own}`]) {
			const parsed = await parse(
				`---\n${frontmatter}\n---\n{String(Astro.props.label)}<i id="after"></i>`,
			);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				frontmatter,
			).toEqual([["after", true]]);
		}
	});

	test("a primitive not known is text where the `{…}` writes it, and where it writes the name of a `const` bound to it", async () => {
		const parsed = await parse(`---
const full = \`\${Astro.props.title} | Site\`;
---
<title>{String(full)}</title><i id="text"></i>
<title>{full}</title><b id="after"></b>`);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["text", false],
			["after", false],
		]);
	});

	describe("the name of a `const`", () => {
		const files = {
			"consts.ts": `export const SITE = "Site";
export const CONFIG = { site: "Site" } as const;
export const html = globalThis.process?.env.NOT_SET ?? {};`,
		};
		const bindingsOf = async (frontmatter: string, source: string) => {
			const parsed = await parse(
				`---
import { SITE, CONFIG, html } from "./consts.ts";
const { label, f } = Astro.props;
${frontmatter}
---
${source}`,
				files,
			);
			return parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]);
		};
		const HTML = [dom("button")];
		const ANY = [dom("button"), dom("button", "svg"), dom("button", "mathml")];

		test("is text where each value its code may give is a primitive: what follows stays required, typed in its own namespace", async () => {
			for (const frontmatter of [
				'const full = label + " | Site";',
				"const full = label + 1;",
				'const full = label + 1, other = "other";',
				"const full = String(label);",
				"let i = label;\nconst full = i++;",
				`const full = label ? \`\${label} | Site\` : "Site";`,
				`const name = \`\${label}\`;\nconst full = name;`,
				`const full = label ? \`\${label} | \${SITE}\` : SITE;`,
				`const full = label ? \`\${label}\` : CONFIG.site;`,
				`const full = label ? \`\${label}\` : undefined;`,
				`const full = label && \`\${label} | Site\`;`,
				`const full = \`\${label}\` || "none";`,
				`const full = \`\${await label} | Site\`;`,
				'const full = "Site " + (await f(label));',
				`const full = [label, "Site"].filter(Boolean).join(" | ");`,
				// Code that waits runs once, where it is: its name has the value.
				`const name = await Promise.resolve("a");\nconst full = label ? \`\${label}\` : name;`,
			])
				expect(
					await bindingsOf(frontmatter, `{full}<button id="after"></button>`),
					frontmatter,
				).toEqual([["after", HTML, false]]);
			for (const source of [
				"{(full)}",
				"{[full, 1]}",
				"{label ? full : 1}",
				'{full || "none"}',
				"<p set:text={full}></p>",
			])
				expect(
					await bindingsOf(
						`const full = label ? \`\${label} | \${SITE}\` : SITE;`,
						`${source}<button id="after"></button>`,
					),
					source,
				).toEqual([["after", HTML, false]]);
		});

		test("may have been given its value by code that changes the objects its `const` has so far", async () => {
			const parsed = await parse(`---
const words = "a b c".split(" "), full = Astro.props.on ? words.shift() : "", rest = words.join("-");
---
<p id={rest}></p>`);
			expect(ids(parsed)).toEqual([["rest", "{rest}"]]);
		});

		test("in a block is read by its code alone: whether the code returns by it is not known", async () => {
			for (const frontmatter of [
				`for (const old of ["a"]) { const isOld = label === old; if (isOld) return Astro.redirect("/new"); }`,
				`try { const slug = String(label); if (!slug) return Astro.redirect("/404"); } catch {}`,
				`{ const n = Number(label) + 1; if (n === 2) return Astro.redirect("/2"); }`,
			])
				expect(
					await bindingsOf(frontmatter, `<button id="after"></button>`),
					frontmatter,
				).toEqual([["after", HTML, true]]);
		});

		test("is looked for in what its tests choose, not in each way the tests in a call, an array or an object go", async () => {
			const classes = Array.from(
				{ length: 30 },
				(_, i) => `f.c${i} && "c${i}"`,
			);
			for (const list of [
				`f("btn", ${classes})`,
				`[${classes}].filter(Boolean).join(" ")`,
				`label ? [${classes}] : { list: [${classes}] }`,
			])
				expect(
					await bindingsOf(
						`const full = ${list};`,
						`<button id="after" class={full}></button>`,
					),
					list,
				).toEqual([["after", HTML, false]]);
		});

		test("is not where a value may be HTML, or is not known", async () => {
			for (const frontmatter of [
				"const full = label;",
				'const full = label || "Untitled";',
				`const full = label ? \`\${label}\` : html;`,
				`const full = label ? \`\${label}\` : /a/;`,
				`const full = label ? \`\${label}\` : f.join();`,
				// Read before it is bound, which throws.
				`const full = label ? \`\${label}\` : full;`,
				`let full = \`\${label}\`;\nif (f) full = label;`,
			])
				for (const source of ["{full}", '{full || "none"}'])
					expect(
						await bindingsOf(
							frontmatter,
							`${source}<button id="after"></button>`,
						),
						`${frontmatter} ${source}`,
					).toEqual([["after", ANY, true]]);
		});

		test("is the one JavaScript finds: that of the innermost function or block around the `{…}`", async () => {
			const item = `<li>{full}<button id="after"></button></li>`;
			const text = `const full = \`\${label}\`;`;
			for (const [frontmatter, source, types] of [
				[text, `{[1].map(() => ${item})}`, HTML],
				// One a function in the `{…}` declares is not looked into.
				["", `{[1].map((n) => { ${text} return ${item}; })}`, ANY],
				// A property is no name.
				[
					`const full = label ? \`\${label}\` : CONFIG.site;`,
					`{[1].map((site) => ${item})}`,
					HTML,
				],
				[text, `{[1].map((full) => ${item})}`, ANY],
				[text, `{[1].map(({ full }) => ${item})}`, ANY],
				[text, `{[1].map(() => { let full = f; return ${item}; })}`, ANY],
				[
					text,
					`{[1].map(() => { if (f) { var full = f; } return ${item}; })}`,
					ANY,
				],
				[text, `{[1].map(() => { function full() {} return ${item}; })}`, ANY],
				[text, `{[1].map(() => { class full {} return ${item}; })}`, ANY],
				[text, `{[1].map(function full() { return ${item}; })}`, ANY],
				[
					text,
					`{[1].map(() => { try { f(); } catch (full) { return ${item}; } })}`,
					ANY,
				],
				[
					text,
					`{[1].map(() => { for (const full of f) return ${item}; })}`,
					ANY,
				],
				// What it is bound to reads a name that is another's where the `{…}` is.
				[
					`const { name } = CONFIG;\nconst full = label ? \`\${label}\` : name;`,
					`{[1].map((name) => ${item})}`,
					HTML,
				],
			] as const)
				expect(await bindingsOf(frontmatter, source), source).toEqual([
					["after", types, true],
				]);
		});
	});

	test("text not known may finish a tag left unfinished before it, whichever way a test goes, or not: what follows is nullable; it finishes no element whose content is text", async () => {
		const text = "{String(Astro.props.label)}";
		for (const [source, isNullable] of [
			[`<Fragment set:html="<i title=" />${text}">`, true],
			[`{Astro.props.a ? <Fragment set:html="<" /> : null}${text}>`, true],
			[
				`<Fragment set:html="<textarea>" />${text}<Fragment set:html="</textarea>" />`,
				false,
			],
		] as const) {
			const parsed = await parse(`${source}<b id="after"></b>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual([["after", isNullable]]);
		}
	});

	test("a frontmatter `return` ends the component before its template, which Astro then does not render: where it returns for certain, nothing is bound; where it may, every element is nullable", async () => {
		const template = (frontmatter: string) =>
			parse(`---\n${frontmatter}\n---\n<p id="a"></p><p id="a"></p>`);
		// For certain, whatever it returns, which a `finally` does not stop.
		for (const frontmatter of [
			`return Astro.redirect("/");`,
			`const LOGGED_IN = false;\nif (!LOGGED_IN) return Astro.redirect("/login");`,
			`try { return Astro.redirect("/"); } finally {}`,
			`try { return "x"; } catch {}`,
		])
			expect(await template(frontmatter)).toEqual({
				bindings: [],
				diagnostics: [],
				counted: new Map(),
				elements: new Map(),
			});
		// Maybe: by a test not known, or with a value a `catch` may catch.
		for (const frontmatter of [
			`const { user } = Astro.props;\nif (!user) return Astro.redirect("/login");`,
			`const { input } = Astro.props;\ntry { return JSON.parse(input); } catch {}`,
		]) {
			const parsed = await template(frontmatter);
			expect(parsed.diagnostics).toEqual([]);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["a", true],
			]);
		}
		// Never: the `return` of a function it declares, a test that is false, a value the
		// `catch` catches.
		for (const frontmatter of [
			`function f() { return 1; }\nconst g = () => { return 2; };`,
			`if (false) return Astro.redirect("/");`,
			`try { return JSON.parse("{"); } catch {}`,
		]) {
			const parsed = await parse(`---\n${frontmatter}\n---\n<p id="a"></p>`);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["a", false],
			]);
		}
	});

	test("a spread before an id may set the id at run time: the browser keeps the first one", async () => {
		const parsed = await parse(
			`<p {...rest} id="after-spread"></p><p id="before-spread" {...rest}></p>`,
		);
		expect(parsed.bindings.map((b) => b.propName)).toEqual(["beforeSpread"]);
	});

	test("attribute names are not case-sensitive, and the first of a name is the one the browser keeps", async () => {
		const parsed = await parse(
			`<p ID="upper"></p><p id="first" ID="second"></p>`,
		);
		expect(parsed.bindings.map((b) => b.propName)).toEqual(["upper", "first"]);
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

	test("reads ids inside fragments", async () => {
		const parsed = await parse(
			`<><p id="a" /></><Fragment><p id="b" /></Fragment>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["a", false],
			["b", false],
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

	describe("diagnostics", () => {
		test("an id must have a letter or digit", async () => {
			expect(await errors(`<p id="--"></p><p id=""></p>`)).toEqual([
				'`id="--"` on <p> has no letter or digit to name it by.',
				'`id=""` on <p> has no letter or digit to name it by.',
			]);
		});

		test("an id known at build time that the template always renders more than once is a diagnostic: an id is unique", async () => {
			const parsed = await parse(`<p id="twice"></p>
<b id="twice"></b>
<p id={"tw" + "ice"}></p>
<p id="either"></p>
{a ? <b id="either"></b> : b ? <i id="either"></i> : <s id="either"></s>}
{a ? <b id="both"></b> : <i id="both"></i>}
{b ? <b id="both"></b> : <i id="both"></i>}
<div is:raw><p id="raw"></p><b id="raw"></b></div>`);
			expect(parsed.diagnostics).toEqual([
				{
					message:
						'`id="twice"` on <b> repeats the id of <p> on line 1: both always render, and an id must be unique.',
					line: 2,
				},
				{
					message:
						'`id={"tw" + "ice"}` on <p> repeats the id of <p> on line 1: both always render, and an id must be unique.',
					line: 3,
				},
				// A ternary each of whose branches renders the id always renders it once.
				{
					message:
						'`id="either"` on <b> repeats the id of <p> on line 4: both always render, and an id must be unique.',
					line: 5,
				},
				{
					message:
						'`id="both"` on <b> repeats the id of <b> on line 6: both always render, and an id must be unique.',
					line: 7,
				},
				{
					message:
						'`id="raw"` on <b> repeats the id of <p> on line 8: both always render, and an id must be unique.',
					line: 8,
				},
			]);
		});

		test("parts of a table in a `<table>` the template opens, and `<select>`s in an element it opens that a `<select>` the page opens does not reach, render wherever the component is placed: an id on two is a diagnostic", async () => {
			const parsed =
				await parse(`<table><tr id="row"></tr><tr id="row"></tr></table>
<table><caption id="caption"></caption><tbody><tr><td id="cell"></td><th id="cell"></th></tr></tbody></table><p id="caption"></p>
<object><select id="in-object"></select><select id="in-object"></select></object>
<table><tr><td><select id="in-table"></select><select id="in-table"></select></td></tr></table>
<svg><foreignObject><select id="in-svg"></select><select id="in-svg"></select></foreignObject></svg>
<math><mi><select id="in-math"></select><select id="in-math"></select></mi></math>`);
			const twice = (id: string, tag: string, first: string, line: number) => ({
				message: `\`id="${id}"\` on <${tag}> repeats the id of <${first}> on line ${line}: both always render, and an id must be unique.`,
				line,
			});
			expect(parsed.diagnostics).toEqual([
				twice("row", "tr", "tr", 1),
				twice("cell", "th", "td", 2),
				twice("caption", "p", "caption", 2),
				twice("in-object", "select", "select", 3),
				twice("in-table", "select", "select", 4),
				twice("in-svg", "select", "select", 5),
				twice("in-math", "select", "select", 6),
			]);
		});

		test("an id rendered twice only by one branch of a ternary, or by elements the browser may drop or merge as the component's place decides, is not a diagnostic", async () => {
			const parsed =
				await parse(`{a ? <i id="branch"></i> : <><i id="branch"></i><s id="branch"></s></>}
<form id="form"></form><form id="form"></form>
<select id="select"></select><select id="select"></select>
<tr id="row"></tr><tr id="row"></tr>
<td id="cell"></td><th id="cell"></th>
<caption id="caption"></caption><p id="caption"></p>
<body id="body"></body><body id="body"></body>
<div><frameset id="frameset"></frameset></div><p id="frameset"></p>
<table><form id="table-form"></form><form id="table-form"></form></table>
<td><select id="cell-select"></select><select id="cell-select"></select></td>
{a ? <Fragment set:html={"<table>"} /> : null}<tr id="maybe-table"></tr><tr id="maybe-table"></tr>`);
			expect(parsed.diagnostics).toEqual([]);
		});

		test("each element the browser may make none of, as the component's place decides, is known to render only in one that keeps it", async () => {
			const twice = (tag: string) =>
				`<${tag} id="x"></${tag}><${tag} id="x"></${tag}>`;
			for (const tag of [
				"body",
				"caption",
				"col",
				"colgroup",
				"form",
				"frame",
				"frameset",
				"head",
				"html",
				"select",
				"tbody",
				"td",
				"tfoot",
				"th",
				"thead",
				"tr",
			])
				expect(await errors(twice(tag)), tag).toEqual([]);
			// The table that keeps it may be around the component, outside the <div>.
			expect(await errors(`<div>${twice("td")}</div>`)).toEqual([]);
			// In SVG, it is an element as any other.
			expect(await errors(`<svg>${twice("td")}</svg>`)).toEqual([
				'`id="x"` on <td> repeats the id of <td> on line 1: both always render, and an id must be unique.',
			]);
			for (const [before, after] of [
				["<applet>", "</applet>"],
				["<marquee>", "</marquee>"],
				["<object>", "</object>"],
				["<table>", "</table>"],
				["<svg><desc>", "</desc></svg>"],
				["<svg><title>", "</title></svg>"],
				["<math><mi>", "</mi></math>"],
				["<math><mn>", "</mn></math>"],
				["<math><mo>", "</mo></math>"],
				["<math><ms>", "</ms></math>"],
				["<math><mtext>", "</mtext></math>"],
				[
					'<math><annotation-xml encoding="text/html">',
					"</annotation-xml></math>",
				],
			])
				expect(
					await errors(`${before}${twice("select")}${after}`),
					before,
				).toEqual([
					'`id="x"` on <select> repeats the id of <select> on line 1: both always render, and an id must be unique.',
				]);
		});

		test("an id that may render more than once only at run time is not a diagnostic: in a ternary's two branches, where it may be absent, in `.map`, or set at run time", async () => {
			const parsed =
				await parse(`{a ? <p id="either"></p> : <b id="either"></b>}
<p id="maybe"></p>
{open && <b id="maybe"></b>}
<ul>{items.map((item) => <li id="each"></li>)}</ul>
<p id="row-head"></p>
{items.map((item) => <li id={\`row-\${item.id}\`}></li>)}
<p id={slug}></p>
<i id="after"></i>`);
			expect(parsed.diagnostics).toEqual([]);
		});

		describe("an id on a tag the browser makes no element of, wherever the component is placed", () => {
			const none = (id: string, tag: string, within: string) =>
				`\`id=${id}\` on <${tag}> is on no element: the browser makes none of a <${tag}> in a <${within}>. Move it out.`;

			test("is a diagnostic: a `<form>` in a `<form>`, a `<select>` in a `<select>`, a `<head>` in any element but `<html>`, a `<frame>` in any but `<frameset>`, a `<frameset>` in one that lets the page have none", async () => {
				const parsed = await parse(`<form id="a">
	<div><form id="b"></form></div>
</form>
<select id="c">
	<div><select id="d"></select></div></select>
<div><head id="e"></head></div>
<svg><head id="f"></head></svg>
<div><frame id="g" /></div>
<ul><li><div><frameset id="h"></frameset></div></li></ul>
<frameset><head id="i"></head></frameset>`);
				expect(parsed.diagnostics).toEqual([
					{ message: none('"b"', "form", "form"), line: 2 },
					{ message: none('"d"', "select", "select"), line: 5 },
					{ message: none('"e"', "head", "div"), line: 6 },
					{ message: none('"f"', "head", "svg"), line: 7 },
					{ message: none('"g"', "frame", "div"), line: 8 },
					{ message: none('"h"', "frameset", "li"), line: 9 },
					{ message: none('"i"', "head", "frameset"), line: 10 },
				]);
				// Its type is that of the element there is once it is moved.
				expect(
					parsed.bindings.find(({ propName }) => propName === "b"),
				).toMatchObject({ domTypes: [dom("form")], isNullable: false });
			});

			test("is one where it may not render, and for an id set at run time", async () => {
				expect(
					await errors(
						`<form>{open && <div><form id="a"></form></div>}</form><form><form id={name}></form></form>`,
					),
				).toEqual([
					none('"a"', "form", "form"),
					none("{name}", "form", "form"),
				]);
			});

			test("is none without an id, nor what is in it, nor where an element between, or one before that ends the outer one, has the browser make it", async () => {
				expect(
					await errors(`<html><head id="head"></head><body></body></html>
<form><form><input id="input"></form><form id="after-form"></form></form>
<select><select><option id="option"></option></select><select id="after-select"></select></select>
<form></form><form id="next"></form>
<svg><form><foreignObject><form id="in-svg"></form></foreignObject></form></svg>
<select><table><tr><td><select id="in-table"></select></td></tr></table></select>
<table><select><td><select id="in-cell"></select></td></select></table>
<table><select><tr><select id="in-row"></select></tr></select></table>
<select><caption><select id="in-caption"></select></caption></select>
<select><div><input></div><select id="after-input"></select></select>
<table><tr><td><select><td></td><select id="after-cell"></select></select></td></tr></table>
<select><object><select id="in-object"></select></object></select>
<select><svg><foreignObject><select id="in-foreign"></select></foreignObject></svg></select>
<form><template><form id="in-template"></form></template></form>
<tr id="row"></tr>
<frame id="frame" />
<frameset><frame id="in-frameset" /></frameset>
<div><frameset id="frameset"></frameset></div>`),
				).toEqual([]);
			});

			test("a `<form>` or `<select>` in a `<template>` ends none around it", async () => {
				expect(
					await errors(
						`<form><template><form></form></template><form id="a"></form></form>
<select><template><select></select></template><select id="b"></select></select>`,
					),
				).toEqual([
					none('"a"', "form", "form"),
					none('"b"', "select", "select"),
				]);
			});

			test("nor does an end tag of one in an element that keeps it from the one around it", async () => {
				expect(
					await errors(
						`<form><template><Fragment set:html="</form>" /></template><form id="a"></form></form>
<select><object><Fragment set:html="</select>" /></object><select id="b"></select></select>`,
					),
				).toEqual([
					none('"a"', "form", "form"),
					none('"b"', "select", "select"),
				]);
			});

			test("is none where the outer one may not render, or HTML not known may have ended it", async () => {
				expect(
					await errors(
						`{open && <Fragment set:html="<form>" />}<form id="a"></form>`,
					),
				).toEqual([]);
				expect(
					await errors(`<form>{content}<form id="b"></form></form>`),
				).toEqual([]);
			});

			test("the end tag of a `<form>` closes it alone: SVG around it stays open", async () => {
				const parsed = await parse(
					`<form><svg><foreignObject><form></form></foreignObject><a id="a"></a></svg></form><a id="b"></a>`,
				);
				expect(parsed.bindings.map((b) => [idOf(b), b.domTypes])).toEqual([
					["a", [dom("a", "svg")]],
					["b", [dom("a")]],
				]);
			});
		});

		test("two ids cannot become one identifier", async () => {
			expect(
				await errors(`<p id="plan-type"></p><p id="plan_type"></p>`),
			).toEqual(['ids "plan-type" and "plan_type" collide on "planType".']);
			// Nor can an id written as text and one set at run time, or two set at run time.
			expect(
				await errors(
					`<p id="row"></p>{items.map((i) => <li id={\`row-\${i}\`}></li>)}<i id={\`\${i}-row\`}></i>`,
				),
			).toEqual([
				`ids "row" and {\`row-\${i}\`} collide on "row".`,
				`ids "row" and {\`\${i}-row\`} collide on "row".`,
			]);
		});

		test("an id written in HTML has no `&`, which may start a character reference", async () => {
			expect(
				await errors(
					`<b id="a&amp;b" /><i id=c&#x41;d /><div is:raw><u id='e&f'></u></div><s id={"g&h"} />`,
				),
			).toEqual([
				'`id="a&amp;b"` on <b> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
				'`id="c&#x41;d"` on <i> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
				'`id="e&f"` on <u> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
			]);
		});

		test("content a test known at build time renders counts as if written alone", async () => {
			expect(
				await errors(
					`---\nconst ON = true;\n---\n{ON && <p id="dup"></p>}<b id="dup"></b>{!ON && <i id="dup"></i>}`,
				),
			).toEqual([
				'`id="dup"` on <b> repeats the id of <p> on line 4: both always render, and an id must be unique.',
			]);
		});

		test("an id rendered more than once is reported once", async () => {
			expect(
				await errors(`<svg>{xs.map(() => <g><p id="--"></p></g>)}</svg>`),
			).toEqual(['`id="--"` on <p> has no letter or digit to name it by.']);
		});

		test("an id that each branch of a ternary renders twice is a diagnostic; one that a branch renders once is none", async () => {
			expect(
				await errors(
					`{a ? <><i id="x" /><s id="x" /></> : <><b id="x" /><u id="x" /></>}`,
				),
			).toEqual([
				'`id="x"` on <s> repeats the id of <i> on line 1: both always render, and an id must be unique.',
			]);
			expect(
				await errors(`{a ? <><i id="x" /><s id="x" /></> : <b id="x" />}`),
			).toEqual([]);
		});

		test("a diagnostic of an id is at the line its source writes the id on, whatever is before it in its tag", async () => {
			const lineOf = async (tag: string) =>
				(await parse(`<p id="x"></p>\n${tag}`)).diagnostics.map((d) => d.line);
			expect(await lineOf(`<b title={"1\\n2\\n3"} id="x"></b>`)).toEqual([2]);
			expect(await lineOf(`<x-b title={"1\\n2"} id="x"></x-b>`)).toEqual([2]);
			for (const id of [`"x"`, `{"x"}`])
				expect(await lineOf(`<x-b\n\ttitle="1"\n\tid=${id}></x-b>`)).toEqual([
					4,
				]);
			expect(await lineOf(`<b title="1\n2" id="x"></b>`)).toEqual([3]);
			expect(await lineOf(`<b\n\ttitle="1"\n\tid="x"\n></b>`)).toEqual([4]);
			expect(await lineOf(`<b\r\n\ttitle="1"\r\tID={"x"}></b>`)).toEqual([4]);
			expect(await lineOf(`<b {...{ title: "1\\n2", id: "x" }}></b>`)).toEqual([
				2,
			]);
			expect(
				await lineOf(`<i is:raw><b title="1\n2"\nid="x"></b></i>`),
			).toEqual([4]);
		});

		test("each diagnostic gives the line of the element it is about", async () => {
			const parsed = await parse(`<div>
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
		test("a component's children are nullable: it renders them only through a <slot>", async () => {
			const parsed = await parse(
				`<div><Modal><button id="ok" /></Modal></div>`,
			);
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

		test("an element in every branch of a ternary is required, typed by the union of the branches", async () => {
			const parsed = await parse(`<div>
	{a ? <input id="field" /> : <textarea id="field" />}
	{a ? (<b id="mark" />) : b ? <i id="mark" /> : <u id="mark" />}
	{a ? <p id="only-one" /> : null}
	{a ? <><p id="nested" /></> : <div><p id="nested" /></div>}
	{a ? <p id="in-call" /> : (b ?? <p id="in-call" />)}
	{f(<p id="in-test" />) ? <i /> : null}
</div>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.tagNames, b.isNullable]),
			).toEqual([
				["field", ["input", "textarea"], false],
				["mark", ["b", "i", "u"], false],
				["onlyOne", ["p"], true],
				["nested", ["p"], false],
				// `b`, not known, renders where it is not `null` or `undefined`: HTML not known.
				["inCall", ["p"], true],
				// The test of a ternary is not rendered: a call in it may render the element.
				["inTest", ["p"], true],
			]);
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
				[
					"sideNav",
					[dom("nav"), dom("nav", "svg"), dom("nav", "mathml")],
					true,
				],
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

	describe("conditions", () => {
		test("content a test known at build time renders, or not, as if written alone; a test of the props, as content that may not render", async () => {
			const parsed = await parse(`---
const { show, label } = Astro.props;
const ON = true; const OFF = 0; const NONE = null;
---
{show && <p id="shown"></p>}
{show ? <i id="yes"></i> : <s id="no"></s>}
{show && (label && <u id="both"></u>)}
{unknown && <em id="unknown"></em>}
{ON && <p id="on"></p>}
{OFF && <p id="off"></p>}
{NONE ?? <p id="none"></p>}
{OFF ? <p id="t"></p> : <p id="f"></p>}
{OFF || <p id="or-on"></p>}
{ON || <p id="or-off"></p>}
{ON ?? <p id="nn-off"></p>}
{a && (show && <p id="deep"></p>)}
{ON ? <p id="t2"></p> : <p id="f2"></p>}
{label || <span id="no-label"></span>}
{label ?? <b id="no-label-b"></b>}
<svg><Box>{show && <p id="breakout"></p>}</Box></svg>`);
			expect(parsed.diagnostics).toEqual([]);
			// Content that never renders is not bound; content that always does is required. A
			// falsy value `&&` renders is not HTML; `label`, which `||` and `??` may render, may be.
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["shown", true],
				["yes", true],
				["no", true],
				["both", true],
				["unknown", true],
				["on", false],
				["none", false],
				["f", false],
				["orOn", false],
				["deep", true],
				["t2", false],
				["noLabel", true],
				["noLabelB", true],
				["breakout", true],
			]);
		});

		test("a test that each way of another reaches renders, each way, what it renders: an id both of its ways render is required", async () => {
			const parsed = await parse(
				`{(a ? "1" : "2") && (b ? <p id="z"></p> : <i id="z"></i>)}{(a ? "1" : "") && (b ? <p id="w"></p> : <i id="w"></i>)}`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["z", false],
				["w", true],
			]);
		});

		test("`&&`, `||` and `??` whose left side is not known are not known where more is read of them than that side decides", async () => {
			const parsed = await parse(`---
const { open, status, size } = Astro.props;
const ON = true;
---
{(open ?? true) && <p id="open"></p>}
{(ON, open ?? true) && <p id="last"></p>}
{(size ? open ?? true : true) && <p id="side"></p>}
{Object.values({ on: open ?? true })[0] && <p id="valued"></p>}
{[size ?? "md"].includes("lg") && <p id="listed"></p>}
{(status ?? "draft") === "published" && <a id="published"></a>}
{(size || "md") === "lg" ? <p id="large"></p> : <p id="small"></p>}
{["lg", "xl"].includes(size ?? "md") && <i id="wide"></i>}
{typeof (size ?? "md") === "string" ? <s id="text"></s> : <u id="other"></u>}
{!(open ?? false) ? <i id="closed"></i> : <b id="opened"></b>}
{(open && null) ?? <b id="absent"></b>}
{((open, status) ?? "draft") === "draft" ? <i id="draft"></i> : null}
<p id="small"></p>`);
			// \`open\` may be \`false\`, \`status\` "published", \`size\` "lg".
			expect(parsed.diagnostics).toEqual([]);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["open", true],
				["last", true],
				["side", true],
				["valued", true],
				["listed", true],
				["published", true],
				["large", true],
				["small", true],
				["wide", true],
				["text", true],
				["other", true],
				["closed", true],
				["opened", true],
				["absent", true],
				["draft", true],
			]);
		});

		test("`&&`, `||` and `??` render, each way their left side goes, a side of theirs, wherever outside a test they are", async () => {
			const parsed = await parse(`---
const { a, b } = Astro.props;
const ON = true;
---
{[a && <p id="item"></p>, <i id="beside"></i>]}
{[a && <p id="kept"></p>, <i id="always"></i>].filter(Boolean)}
{[a && "New", b && "Sale"].filter(Boolean).join(", ")}
<p set:html={a && "<i>known</i>"}></p>
{(ON, b && <p id="last"></p>)}
{((a && b) || (b && a)) && ((a && <p id="either"></p>) || <i id="either"></i>)}
<b id="after"></b>`);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["item", true],
				["beside", false],
				["kept", true],
				["always", false],
				["last", true],
				["either", true],
				["after", false],
			]);
		});

		test("an item of an array a `{…}` writes renders as a `{…}` of its own: one not known leaves those before it known", async () => {
			const parsed = await parse(`---
const { a, f } = Astro.props;
---
{[<p id="before"></p>, , a ? <i id="each"></i> : <b id="each"></b>, f(<s id="passed"></s>), <u id="after"></u>]}`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.tagNames, b.isNullable]),
			).toEqual([
				["before", ["p"], false],
				["each", ["i", "b"], false],
				["passed", ["s"], true],
				["after", ["u"], true],
			]);
			const others = await parse(`---
const { a, f } = Astro.props;
---
{[...(a ? [<p id="spread"></p>] : []), ...[<i id="known"></i>]]}<b id="b"></b>
{(f(), [a && <s id="unreached"></s>])}`);
			expect(others.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["spread", true],
				["known", false],
				["b", false],
				["unreached", true],
			]);
		});

		test("many tests in one `{…}` are read in time in proportion to them, each way each goes: in an array, one filtered, joined or mapped, and in a call not known", async () => {
			const each = (write: (i: number) => string) =>
				Array.from({ length: 40 }, (_, i) => write(i)).join(", ");
			const texts = each((i) => `f.c${i} && "c${i}"`);
			const items = each((i) => `f.c${i} && <p id="p${i}"></p>`);
			const spreads = each((i) => `...(f.c${i} ? [<p id="p${i}"></p>] : [])`);
			const all = Array.from({ length: 40 }, (_, i) => [`p${i}`, true]);
			for (const [source, bound, after] of [
				[`{[${items}]}`, all, false],
				[`{[${items}].filter(Boolean)}`, all, false],
				[`{[${spreads}]}`, all, false],
				[`{[${texts}].filter(Boolean).join(" ")}`, [], false],
				[`{f("btn", ${texts})}`, [], true],
				[`{cx("btn", ${texts})}`, [], true],
				[`{imported(${texts})}`, [], true],
				[`{lib.imported([${texts}])}`, [], true],
				[`{[${texts}].filter(Boolean).map(cx)}`, [], true],
				[
					`{[${texts}].filter(Boolean).map((c) => <i id="mapped">{c}</i>)}`,
					[["mapped", true]],
					true,
				],
				[`{cx(${items})}`, all, true],
				...[texts, `...(a ? [] : []), ${texts}`].map(
					(some) =>
						[
							`{[${some}].map(f).length > 0 && <p id="x"></p>}`,
							[["x", true]],
							false,
						] as const,
				),
			] as const) {
				const parsed = await parse(
					`---
import { imported } from "./lib";
import * as lib from "./lib";
const { a, f } = Astro.props;
const cx = (...names) => names.join(" ");
---
${source}<b id="after"></b>`,
					{ "lib.ts": "export const imported = (...names) => names.join();" },
				);
				expect(
					parsed.bindings.map((b) => [b.propName, b.isNullable]),
					source,
				).toEqual([...bound, ["after", after]]);
			}
		});

		test("a call of the standard library is known each way the tests in it go; one in an optional chain as JavaScript runs it", async () => {
			const parsed = await parse(`---
const { a } = Astro.props;
const NONE = null;
const order = () => 0;
---
{Object.values({ on: a ? <p id="side"></p> : <i id="side"></i> })}
{Array.of(a ? <p id="of"></p> : <i id="of"></i>)}
{[a ? <p id="alone"></p> : <i id="alone"></i>].sort((x, y) => 0)}
{[a ? <p id="named"></p> : <i id="named"></i>].sort(order)}
{[...(a ? [1] : [])].sort(order)}
{[a && 0].filter(Boolean).map((x) => <u id="never">{x}</u>)}
{[, ...(a ? [] : [])].map((x) => <u id="no-item">{x}</u>)}
{NONE?.pick(a ? 1 : 2).name}
{[].concat([].map((x) => x), true ? <u id="known"></u> : null)}
<b id="after"></b>`);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["side", false],
				["of", false],
				// `sort` calls no function for one item, nor `map` for none.
				["alone", false],
				["named", false],
				["known", false],
				["after", false],
			]);
		});

		test("what a test in a `{…}` changes is read by what follows it, each way the test goes", async () => {
			const each = Array.from({ length: 3 }, (_, i) => `f.c${i} && "c${i}"`);
			for (const [source, bound] of [
				// Which value it has is that of the way the item before went.
				[
					`[(globalThis.n = a ? 1 : 2, ""), globalThis.n === 2 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[(globalThis.n = a ? 1 : 2, ""), globalThis.n === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[[(globalThis.n = a ? 1 : 2, "")], [globalThis.n === 1 && <p id="x"></p>]]`,
					[["x", true]],
				],
				[
					`[a && void (globalThis.k = 1), globalThis.k === 1 && <p id="x"></p>].filter(Boolean)`,
					[["x", true]],
				],
				[
					`[a && Object.assign(globalThis, { o: 1 }), globalThis.o === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[a && [1].forEach((x) => Object.assign(globalThis, { e: x })), globalThis.e === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[a && [globalThis].map((g) => g.Object.assign(g, { l: 1 })), globalThis.l === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[a && [globalThis].concat([]).forEach(b ? f : f), <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[a && [[globalThis]].at(0).forEach((g) => Object.assign(g, { r: 1 })), globalThis.r === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[a && (b ? [1] : [1]).slice().forEach((x) => Object.assign(globalThis, { z: x })), globalThis.z === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[...(a ? [(globalThis.s = 1, "")] : [(globalThis.s = 2, "")]),globalThis.s === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[a && void delete globalThis.d.k, globalThis.d.k === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				// In a call that is not known.
				[
					`(f(a && (globalThis.c = 1)) && false, globalThis.c === 1 && <p id="x"></p>)`,
					[["x", true]],
				],
				// In an array of its own.
				[
					`[[a && (globalThis.m = 1)].filter(Boolean).map(f), globalThis.m === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				// In what is not known, though it is text.
				[
					`[a && void [2].forEach((x) => { globalThis.t = x; }), globalThis.t === 2 && <p id="x"></p>].filter(Boolean)`,
					[["x", true]],
				],
				[
					`[a && void [2].forEach((x) => Object.assign(globalThis, { v: x })), globalThis.v === 2 && <p id="x"></p>].filter(Boolean)`,
					[["x", true]],
				],
				[
					`[[a && (globalThis.w = 1)].join(), globalThis.w === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[[a && Object.assign(globalThis, { y: 1 })].join(), globalThis.y === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				// What an object made may change.
				[
					`[a && new Set([1]).forEach((x) => Object.assign(globalThis, { i: x })), globalThis.i === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				[
					`[a && new Set([1]).forEach((x) => { globalThis.j = x; }), globalThis.j === 1 && <p id="x"></p>]`,
					[["x", true]],
				],
				// What a function, or a method, it is passed or called on changes.
				...[
					`[1, 2].sort(hit)`,
					`"a b".split(" ").sort(hit)`,
					`[1].forEach(hit)`,
					`[1].forEach(b ? hit : hit)`,
					`[COUNTER].at(0).hit()`,
					`((counter) => counter.hit())(COUNTER)`,
				].map(
					(call) =>
						[
							`[a && ${call}, globalThis.hits === 1 && <p id="x"></p>]`,
							[["x", true]],
						] as const,
				),
				// What it is after such an array is as it was before it.
				[
					`[(globalThis.n = a ? 1 : 2, ""), [f].join(), a ? <p id="x"></p> : <i id="x"></i>]`,
					[["x", false]],
				],
				[
					`[(globalThis.n = a ? 1 : 2, ""), [(globalThis.n = a ? 3 : 4, ""), "t"].filter(Boolean), String(f), a ? <p id="x"></p> : <i id="x"></i>]`,
					[["x", false]],
				],
				// What changes nothing leaves the items apart.
				[
					`[a && [${each}].filter(Boolean).join(" ").trim(), f && Math.max(1, 2), f(a), a ? <p id="x"></p> : <p id="x"></p>]`,
					[["x", true]],
				],
			] as const) {
				const parsed = await parse(`---
const { a, b, f } = Astro.props;
const hit = () => ((globalThis.hits = 1), 0);
const COUNTER = Object.freeze({ hit });
globalThis.d = { k: 1 };
---
{${source}}`);
				expect(
					parsed.bindings.map((b) => [b.propName, b.isNullable]),
					source,
				).toEqual(bound);
			}
		});

		test("many tests in an array are read in time in proportion to them where its items call what changes nothing", async () => {
			for (const call of [
				`f.name.trim()`,
				`Object.keys({ k: 1 }).map((k) => <i>{k}</i>)`,
				`["b"].concat("c").toSorted().join("-").toUpperCase()`,
				`\`t\`.split("").map(String)`,
				`"text".slice(1).trim()`,
				`f(1)`,
			]) {
				const items = Array.from(
					{ length: 40 },
					(_, i) => `f.c${i} && (${call})`,
				);
				const parsed = await parse(`---
const { f } = Astro.props;
---
{[<p id="x"></p>, ${items}]}`);
				expect(
					parsed.bindings.map((b) => [b.propName, b.isNullable]),
					call,
				).toEqual([["x", false]]);
			}
		});

		test("an object an item makes, of a class known to change nothing or not known, leaves the items apart; one of another does not", async () => {
			for (const [item, isNullable] of [
				[`new Date(f).getFullYear()`, false],
				[`new URL("http://a/").host`, false],
				[`new Set([1]).size`, false],
				[`new f(1).name`, false],
				[`new f.C(1).name`, false],
				[`new Array(1).length`, true],
				[`new (pick(1))().name`, true],
			] as const) {
				const parsed = await parse(`---
const { a, f } = Astro.props;
const pick = () => Array;
---
{[<p id="x"></p>, a && ${item}, f(1)]}`);
				expect(
					parsed.bindings.map((b) => [b.propName, b.isNullable]),
					item,
				).toEqual([["x", isNullable]]);
			}
		});

		test("an array it writes, joined, is text whatever its items call", async () => {
			for (const joined of [
				`[new Date(f).getFullYear(), f].join(" ")`,
				`[a && new Date(f).getFullYear(), f].join(" ")`,
				`[new Counter(), f].join(" ")`,
				`[count(), f].filter(Boolean).join(" ")`,
			]) {
				const parsed = await parse(`---
const { a, f } = Astro.props;
const count = () => (globalThis.count = 1);
class Counter { constructor() { count(); } }
---
{${joined}}<b id="after"></b>`);
				expect(
					parsed.bindings.map((b) => [b.propName, b.isNullable]),
					joined,
				).toEqual([["after", false]]);
			}
		});

		test("what a comma gives is its last expression, read as it is on its own", async () => {
			for (const [source, bound] of [
				[`(1, 2, \`\${f}\`)`, [["after", false]]],
				[
					`(1, 2, [a ? <p id="x"></p> : <i id="x"></i>, f(1)])`,
					[
						["x", false],
						["after", true],
					],
				],
			] as const) {
				const parsed = await parse(`---
const { a, f } = Astro.props;
---
{${source}}<b id="after"></b>`);
				expect(
					parsed.bindings.map((b) => [b.propName, b.isNullable]),
					source,
				).toEqual(bound);
			}
		});

		test("an array filtered by `Boolean` has no item that is `0`, which Astro renders", async () => {
			const parsed = await parse(`---
const { a } = Astro.props;
const ZERO = 0;
---
<Fragment set:html="<!-- -" />{[ZERO, a ? 0 : "", ...[0]].filter(Boolean)}<Fragment set:html="->" /><p id="p"></p>
{[].filter(Boolean)}<b id="b"></b>`);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["p", false],
				["b", false],
			]);
		});

		test("a `Boolean` the template declares is not JavaScript's: what an array filtered by it gives is not known", async () => {
			for (const own of ["!x", "true"]) {
				const parsed = await parse(`---
const { a } = Astro.props;
const Boolean = (x) => ${own};
---
{[a && <p id="p"></p>, <i id="i"></i>].filter(Boolean)}<b id="after"></b>`);
				expect(
					parsed.bindings.map((b) => [b.propName, b.isNullable]),
					own,
				).toEqual([
					["p", true],
					["i", true],
					["after", true],
				]);
			}
		});

		test("a value a `{…}` awaits is the request's: what it may render, and what follows it, is nullable", async () => {
			const parsed = await parse(
				`<p>{await Promise.resolve(<i id="awaited"></i>)}</p><b id="after"></b>`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["awaited", true],
				["after", true],
			]);
			// A primitive it makes of the value as well.
			for (const source of [
				`{\`\${await a}\`}`,
				`{String(await a)}`,
				`{(await a) + 1}`,
				`{!(await a)}`,
				`{(await a) && b + 1}`,
				`<p set:text={\`\${await a}\`}></p>`,
			]) {
				const { bindings } = await parse(
					`<i id="before"></i>${source}<b id="after"></b>`,
				);
				expect(
					bindings.map((b) => [b.propName, b.isNullable]),
					source,
				).toEqual([
					["before", false],
					["after", true],
				]);
			}
			const nested =
				await parse(`{a && <p id="greeting">{\`Hello \${await b}\`}</p>}
{items.map(async (i) => <li id="item">{(await i) + 1}</li>)}`);
			expect(nested.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["greeting", true],
				["item", true],
			]);
		});

		test("a value awaited in an attribute, a spread, an `id`, or a component's prop, spread or slot's name is as any other not known: only that value is not", async () => {
			const cases: [source: string, bound: [string, string, boolean][]][] = [
				...[
					`<img id="x" src={await user.avatar()} />`,
					`<p id="x" class:list={["a", await a]}></p>`,
					`<p id="x" title={\`of \${String(await a)}\`}></p>`,
					`<p id="x" title={f(<i title={await a}></i>)}></p>`,
					`<p id="x" {...await a}></p>`,
					`<Tag id="x" title={await a} />`,
					`<Tag {...await a} title="t"><i id="x"></i></Tag>`,
				].map((source): [string, [string, string, boolean][]] => [
					source,
					[
						["x", "x", false],
						["after", "after", false],
					],
				]),
				// In a `{…}`, whose own value awaits nothing.
				[
					`{b && <p id="x" title={await a}></p>}`,
					[
						["x", "x", true],
						["after", "after", false],
					],
				],
				[
					`{b ? <p id="x" title={await a}></p> : <i id="x" {...await a}></i>}`,
					[
						["x", "x", false],
						["after", "after", false],
					],
				],
				...[
					`{items.map(async (i) => <p id="x" title={await i.title}></p>)}`,
					// What a function awaits in a test, which is not known on its own either.
					`{items.map(async (i) => (await i.on) && <p id="x"></p>)}`,
					`{items.map(async (i) => (await i.on) ? <p id="x"></p> : null)}`,
					`{items.map(async (i) => { const t = (await i.t) ?? "t"; return <p id="x">{t}</p>; })}`,
					`{b && <i>{await a}{items.map(async (i) => (await i.off) || <p id="x"></p>)}</i>}`,
					`{[...(function* () { (yield 1) && (yield <p id="x" title={yield 2}></p>); })()]}`,
					`<C value={await a} {...await a}><p id="x" slot={await a}></p></C>`,
				].map((source): [string, [string, string, boolean][]] => [
					source,
					[
						["x", "x", true],
						["after", "after", true],
					],
				]),
				[
					`<p id={await getId(a)}></p>`,
					[
						["getId", "{getId}", true],
						["after", "after", false],
					],
				],
				[
					`<p id={\`row-\${await a.id}\`}></p>`,
					[
						["row", "row-{aId}", true],
						["after", "after", false],
					],
				],
				[
					`<Tag id={"row-" + (await a)} />`,
					[
						["row", "row-{a}", true],
						["after", "after", false],
					],
				],
			];
			for (const [source, bound] of cases) {
				const parsed = await parse(
					`---\nconst Tag = "h2";\n---\n<i id="before"></i>${source}<b id="after"></b>`,
				);
				expect(parsed.diagnostics, source).toEqual([]);
				expect(
					parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
					source,
				).toEqual([["before", "before", false], ...bound]);
			}
		});

		test("operators evaluate as JavaScript evaluates them, and a test of any value picks its side", async () => {
			const parsed = await parse(`---
const N = -2;
const ITEMS = ["a", "b"] as const;
enum Kind { A, B = "bee", C = A + 5 }
const enum Flag { On = 1 }
const OPT = { a: { b: "ab" } } as const;
---
<p id={\`n\${N * 3 + 1}\`}></p>
<p id={\`i-\${ITEMS[1]}-\${ITEMS.length}\`}></p>
<p id={\`k-\${Kind.A}-\${Kind.B}-\${Kind.C}-\${Kind[0]}\`}></p>
<p id={\`f\${Flag.On}\`}></p>
<p id={OPT?.a?.b}></p>
<p id={OPT.x?.b}></p>
<p id={\`t-\${typeof N}-\${-N}-\${+"3"}-\${!N}-\${void 0}\`}></p>
<p id={\`c-\${1 == "1"}-\${1 === "1"}-\${null == undefined}-\${N < 0}\`}></p>
<p id={\`x-\${0 / 0}-\${1 / 0}-\${-0}\`}></p>
<p id={N > 0 ? "pos" : "neg"}></p>
{N < 0 && <i id="negative"></i>}
{ITEMS.includes("c") && <i id="never"></i>}
{Kind.B === "bee" ? <i id="bee"></i> : <i id="not-bee"></i>}`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
			).toEqual([
				["n5", "n-5", false],
				["iB2", "i-b-2", false],
				["k0Bee5A", "k-0-bee-5-A", false],
				["f1", "f1", false],
				["ab", "ab", false],
				["tNumber23FalseUndefined", "t-number-2-3-false-undefined", false],
				["cTrueFalseTrueTrue", "c-true-false-true-true", false],
				["xNaNInfinity0", "x-NaN-Infinity-0", false],
				["neg", "neg", false],
				["negative", "negative", false],
				["bee", "bee", false],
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

		test("a test in an attribute value, a prop default or a slot name is evaluated where it is", async () => {
			const parsed = await parse(`---
const ON = true;
const { show = ON } = Astro.props;
---
<p id={ON ? "on" : "off"}></p>
{show && <i id="by-default"></i>}
<math><annotation-xml encoding={ON ? "text/html" : "x"}><div id="html"></div></annotation-xml></math>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
			).toEqual([
				["on", [dom("p")], false],
				// The default is a prop's value only where nothing is passed.
				["byDefault", [dom("i")], true],
				["html", [dom("div")], false],
			]);
		});

		test("import.meta.resolve gives what Node resolves", async () => {
			const parsed = await parse(`---
const url = import.meta.resolve("astro/package.json");
---
<p id={url.startsWith("file:") ? "file" : "other"}></p>`);
			expect(ids(parsed)).toEqual([["file", "file"]]);
		});

		test("import.meta.env and Astro.site and Astro.generator are what the build sets", async () => {
			const built = await project(
				{ site: "https://example.com/docs/" },
				{ PUBLIC_ID: "pub" },
			);
			try {
				const parsed =
					await built.parse(`{import.meta.env.DEV && <p id="dev"></p>}
{import.meta.env.PROD && <p id="prod"></p>}
{import.meta.env.SSR && <p id={import.meta.env.MODE}></p>}
<p id={import.meta.env.PUBLIC_ID}></p>
<p id={import.meta.env.PUBLIC_MISSING}></p>
<p id={Astro.site.hostname}></p><p id={Astro.site?.pathname}></p><p id={Astro.generator}></p>`);
				expect(
					parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
				).toEqual([
					["dev", "dev", false],
					// The variables of the process, among them the `MODE` Vitest sets.
					["test", "test", false],
					["pub", "pub", false],
					["exampleCom", "example.com", false],
					["docs", "/docs/", false],
					[
						toCamelCaseIdentifier(`Astro v${ASTRO_VERSION}`),
						`Astro v${ASTRO_VERSION}`,
						false,
					],
				]);
			} finally {
				await built.close();
			}
		});

		test("a template may import the modules of Astro that read the app's manifest", async () => {
			for (const [name, module] of [
				["actions", "astro:actions"],
				["site", "astro:config/server"],
				["experimental_AstroContainer", "astro/container"],
			]) {
				const parsed = await parse(`---
import { ${name} } from "${module}";
---
<p id="x" title={typeof ${name}}></p>`);
				expect(
					parsed.bindings.map((b) => [idOf(b), b.isNullable]),
					module,
				).toEqual([["x", false]]);
			}
		});

		test("the properties `Astro` has of its own are those it has in a page", async () => {
			const parsed = await parse(
				`<p id={Object.keys(Astro).join("-")}></p><p id={\`url-\${Object.hasOwn(Astro, "url")}\`}></p>`,
			);
			expect(ids(parsed)).toEqual([
				["propsSelf", "props-self"],
				["urlFalse", "url-false"],
			]);
		});

		test("an `id` a test not known decides is set at run time, also on an element a string names", async () => {
			const parsed = await parse(`---
const Tag = "div";
---
<div id={a ? "x" : "y"}></div>
<Tag id={a ? "x" : "y"}></Tag>
<Tag id="written" title={a && "t"} {...(a ? { hidden: true } : {})}></Tag>
<Tag id="spread" {...(a && { hidden: true })}></Tag>
<Tag id="own" {...(a && { id: "other" })}></Tag>
<Tag id="beside" data-x={a && <i></i>}></Tag>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.params, b.isNullable]),
			).toEqual([
				["value", ["value"], false],
				["written", [], false],
				["spread", [], false],
				["own", [], true],
				["other", [], true],
				["beside", [], false],
			]);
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
	});

	describe("is:raw", () => {
		test("Astro renders the markup as written, and the browser reads it as HTML", async () => {
			const parsed = await parse(`<div is:raw>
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

		test("an element left open closes as the browser closes it", async () => {
			const parsed = await parse(
				`<div is:raw><svg><g></div><circle id="after"></circle><div is:raw />`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
				["after", [dom("circle")]],
			]);
		});

		test("in a `<Fragment is:raw>`, after text, a line end of any kind, or a character the compiler escapes, an element is where its source writes it", async () => {
			const parsed = await parse(
				'<Fragment is:raw>`text` <p id="a"></p>\n<i id="a"></i></Fragment>\r\n<div is:raw>\r\n<b id="b"></b>\r<s id="b"></s></div>',
			);
			expect(parsed.diagnostics).toEqual([
				{
					message:
						'`id="a"` on <i> repeats the id of <p> on line 1: both always render, and an id must be unique.',
					line: 2,
				},
				{
					message:
						'`id="b"` on <s> repeats the id of <b> on line 4: both always render, and an id must be unique.',
					line: 5,
				},
			]);
		});

		test("void elements, and SVG and MathML elements written self-closing, close as they open", async () => {
			const parsed = await parse(
				`<div is:raw><svg><foreignObject><img></foreignObject><circle id="after-void"></circle></svg><svg/><circle id="after-svg"></circle><svg><foreignObject/><circle id="after-foreign-object"></circle></svg></div>`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
				["afterVoid", [dom("circle", "svg")]],
				["afterSvg", [dom("circle")]],
				["afterForeignObject", [dom("circle", "svg")]],
			]);
		});

		test("an end tag with no HTML element of its name open after the nearest HTML element is ignored", async () => {
			const parsed = await parse(
				`<div is:raw><svg><g><foreignObject><p></g><a id="after-g"></a></p></foreignObject></g></svg><svg><a><foreignObject><p></a><circle id="after-a"></circle></p></foreignObject></a></svg></div>`,
			);
			expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
				["afterG", [dom("a")]],
				["afterA", [dom("circle")]],
			]);
		});

		test("a CDATA section is skipped in SVG and MathML; in HTML, `<![CDATA[` starts a comment up to `>`", async () => {
			const parsed = await parse(
				`<div is:raw><p><svg><![CDATA[a>b<i id="in-cdata"></i>]]></svg></p><![CDATA[a>b<i id="after-comment"></i>]]></div>`,
			);
			expect(parsed.bindings.map((b) => b.propName)).toEqual(["afterComment"]);
		});

		test("ids in markup read in more than one way are in the order of the template", async () => {
			const parsed = await parse(
				`<svg>{c ? <p></p> : <g></g>}<g is:raw><textarea><b id="in-textarea"></b></textarea><b id="after-textarea"></b></g></svg>`,
			);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
			).toEqual([
				["inTextarea", [dom("b")], true],
				["afterTextarea", [dom("b")], false],
			]);
		});

		test("markup in conditional content, or that the browser reads only when SVG is open, is nullable", async () => {
			const parsed = await parse(`<div>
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

		test("markup that leaves an element open each time it renders ends", async () => {
			const parsed = await parse(
				`{xs.map(() => <div is:raw><div></div>)}<p id="after"></p>`,
			);
			// After the value of `xs.map(…)`, not known.
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["after", true],
			]);
		});
	});

	describe("a `<template>`, whose content is not in the document", () => {
		/** What a template binds: each name, its types, and whether it is nullable. */
		const read = async (source: string) =>
			(await parse(source)).bindings.map((b) => [
				b.propName,
				b.domTypes,
				b.isNullable,
			]);
		const any = (tag: string) => [
			dom(tag),
			dom(tag, "svg"),
			dom(tag, "mathml"),
		];

		test("leaves what follows it as if it were not there, whatever known it holds", async () => {
			const sources = [
				`<template></template>`,
				`<template><template><a id="in"></a></template><a id="in"></a></template>`,
				`<template>{String(label)}</template>`,
				`<template set:html={"<a id='in'></a>"} />`,
				`<template is:raw>{a}<a id="in"></a></template>`,
				`{label && <template></template>}`,
				`{label ? <template></template> : <template><a id="in"></a></template>}`,
				`{label(<template><a id="in"></a></template>) && <template></template>}`,
				`<Tag><template></template></Tag>`,
				`<Template><a id="in"></a></Template>`,
				`<svg><foreignObject><template><a id="in"></a></template></foreignObject></svg>`,
			];
			for (const source of sources) {
				const parsed = await parse(`---
const { label } = Astro.props;
const Tag = "section";
const Template = "template";
---
${source}<a id="after"></a><i id="d"></i><i id="d"></i>`);
				expect(parsed.diagnostics, source).toEqual([
					{
						line: 6,
						message:
							'`id="d"` on <i> repeats the id of <i> on line 6: both always render, and an id must be unique.',
					},
				]);
				expect(
					parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
					source,
				).toEqual([
					["after", [dom("a")], false],
					["d", [dom("i")], false],
				]);
			}
		});

		test("in SVG is an element like any other", async () => {
			expect(
				await read(
					`<svg><template id="t"><a id="in"></a></template><a id="after"></a></svg><a id="outside"></a>`,
				),
			).toEqual([
				["t", [dom("template", "svg")], false],
				["in", [dom("a", "svg")], false],
				["after", [dom("a", "svg")], false],
				["outside", [dom("a")], false],
			]);
		});

		test("with HTML not known in it, or in such HTML, leaves what follows it as that HTML does", async () => {
			const sources = [
				`<template>{html}</template>`,
				`<template set:html={html} />`,
				`<template><slot /></template>`,
				`{html.map(() => <template></template>)}`,
			];
			for (const source of sources) {
				const parsed = await parse(`---
const { html } = Astro.props;
---
${source}<a id="after"></a><i id="d"></i><i id="d"></i>`);
				expect(parsed.diagnostics, source).toEqual([]);
				expect(
					parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
					source,
				).toEqual([
					["after", any("a"), true],
					// `<i>` ends SVG and MathML.
					["d", [dom("i")], true],
				]);
			}
		});

		test("closes with all that opens in it", async () => {
			for (const open of [`<div><p>`, `<svg><g>`])
				expect(
					await read(
						`<template><Fragment set:html={${JSON.stringify(open)}} /></template><a id="after"></a>`,
					),
					open,
				).toEqual([["after", [dom("a")], false]]);
		});

		test("closed by known HTML in it leaves what follows where that HTML leaves the browser", async () => {
			for (const [html, ns] of [
				["</template>", "html"],
				["</template><template>", "html"],
				["</template><svg>", "svg"],
			] as const)
				expect(
					await read(
						`<template><Fragment set:html="${html}" /></template><a id="after"></a>`,
					),
					html,
				).toEqual([["after", [dom("a", ns)], false]]);
		});

		test("goes on after its end tag where that is text or in a comment", async () => {
			for (const [open, close] of [
				["<textarea>", "</textarea></template>"],
				["<!--", "--></template>"],
			])
				expect(
					await read(
						`<template><Fragment set:html={${JSON.stringify(open)}} /></template><a id="in"></a><Fragment set:html={${JSON.stringify(close)}} /><a id="after"></a>`,
					),
					open,
				).toEqual([["after", [dom("a")], false]]);
		});
	});

	/** The bindings of a template with these names of its props, each with whether it is nullable. */
	const bound = async (
		source: string,
		frontmatter = "const { a, b, c, items, f } = Astro.props;",
		files: Record<string, string> = {},
	) =>
		(await parse(`---\n${frontmatter}\n---\n${source}`, files)).bindings.map(
			(x) => [x.propName, x.isNullable],
		);

	describe("markup left unfinished, or closed, each time a loop renders", () => {
		const loop = (html: string) =>
			`{f(<Fragment set:html={${JSON.stringify(html)}} />) && <b></b>}`;

		test("leaves the browser where it is known, where each time leaves it so", async () => {
			for (const source of [
				`<div>${loop("<section>")}</div>`,
				`<div><div><div>${loop("</div>")}</div></div></div>`,
				`{a ? <Fragment set:html="<section>" /> : <Fragment set:html="<div>" />}${loop("<section>")}`,
				`{a ? <Fragment set:html="<div><div><div>" /> : <Fragment set:html="<section>" />}${loop("</div>")}`,
			]) {
				const { bindings } = await parse(
					`${source}<output id="after"></output>`,
				);
				expect(
					bindings.map((x) => [x.propName, x.domTypes, x.isNullable]),
					source,
				).toEqual([["after", [dom("output")], false]]);
			}
		});

		test("leaves what follows nullable, where it differs with the times it renders", async () => {
			expect(
				await bound(
					`${loop("--><section><!--")}<Fragment set:html={"-->"} /><output id="after"></output>`,
				),
			).toEqual([["after", true]]);
		});
	});

	test("an id in every branch of a ternary in a ternary is required", async () => {
		const { bindings } = await parse(
			`{a ? (b ? <p id="x" /> : <i id="x" />) : <b id="x" />}{a ? <div>{b ? <p id="y" /> : <i id="y" />}</div> : <b id="y" />}`,
		);
		const types = [dom("p"), dom("i"), dom("b")];
		expect(bindings.map((x) => [x.propName, x.domTypes, x.isNullable])).toEqual(
			[
				["x", types, false],
				["y", types, false],
			],
		);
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

	test("a spread after the id of a custom element may set another", async () => {
		expect(await bound(`<my-el id="x" {...b}></my-el>`)).toEqual([["x", true]]);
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

	test("an item of an array a `{…}` writes leaves those before it known, whatever a test in it chooses", async () => {
		for (const item of [
			`a && f.name.slice(1).trim()`,
			`a && f.name.split(" ").join("-")`,
			`a && "text".trim().toUpperCase()`,
			`a && cx(1)`,
			`a && (() => "t")()`,
			`a && (0, 0, String)(1)`,
			`a && !b`,
			`a && typeof b`,
			`a && [1, 2].find(Number)`,
			`a && [1, 2].findIndex(Number)`,
			`a && [1, 2].findLast(Number)`,
			`a && [1, 2].flat().length`,
			`a && [1, 2].indexOf(1)`,
			`a && [1, 2].lastIndexOf(1)`,
			`a && [1, 2].reduce(Math.max)`,
			`a && [1, 2].reduceRight(Math.max)`,
			`a && [1, 2].toReversed().length`,
			`a && [1, 2].at(0)`,
			`new URL("http://a/").host`,
			`[a && new URL("http://a/").host].filter(Boolean), String(b)`,
			`c && new URL("http://a/").host, [b && "t", b].join(" "), a ? "1" : "2"`,
		])
			expect(
				await bound(
					`{[<p id="x"></p>, ${item}, f(1)]}`,
					`const { a, b, c, f } = Astro.props;
const cx = (...names) => names.join(" ");`,
				),
				item,
			).toEqual([["x", false]]);
	});

	test("a call with a test in it goes each way of the test, and leaves one around it to go each way", async () => {
		for (const source of [
			`{f(b ? 1 : 2) ? <p id="x"></p> : <i id="x"></i>}`,
			`{Object.values({ on: a ? <p id="x">{new URL("http://a/").host}</p> : <i id="x"></i> })}`,
			`{[a ? <p id="x"></p> : <i id="x"></i>].at(0)}`,
			`{[...(a ? [] : [])].every(String) && <p id="x"></p>}`,
			`{[a ? 1 : 2].every(Number, String) && <p id="x"></p>}`,
			`{Object.keys(Object.assign({}, {}, {}, { k: 1 })).length === 1 && <p id="x"></p>}`,
		])
			expect(await bound(`${source}<b id="after"></b>`), source).toEqual([
				["x", false],
				["after", false],
			]);
		// A computed key names no slot, and is not known.
		expect(
			await bound(
				`{Object.keys({ [b]: () => 1 }).includes("k") ? <p id="x"></p> : null}`,
			),
		).toEqual([["x", true]]);
	});

	test("what is text for certain, and what may be HTML", async () => {
		for (const [source, isNullable] of [
			[`{items.map((i) => f(i)).join("")}`, true],
			[`{items.slice(1).join("")}`, true],
			[`{[a].at(0).join("")}`, true],
			[`{new String(b)}`, true],
			[`{(1, String(b))}`, false],
		] as const)
			expect(await bound(`${source}<b id="after"></b>`), source).toEqual([
				["after", isNullable],
			]);
		for (const [value, isNullable] of [
			["await Astro.props.load()", true],
			[`(await Astro.props.load()) || "none"`, true],
			[`\`\${await Astro.props.count()} items\``, false],
			[`\`\${Math.random()} items\``, false],
		] as const)
			expect(
				await bound(
					`{label}<b id="after"></b>`,
					`export const label = ${value};`,
				),
				value,
			).toEqual([["after", isNullable]]);
		// A tag left unfinished may end in it.
		expect(
			await bound(
				`<Fragment set:html="<i title=x" />{[a, b].join(" ")}<p id="x"></p>`,
			),
		).toEqual([["x", true]]);
	});

	test("an array not filtered renders its `0`", async () => {
		for (const item of ["ZERO", "...[0]"])
			expect(
				await bound(
					`<Fragment set:html="<!-- -" />{[${item}]}<Fragment set:html="->" /><p id="p"></p>`,
					"const ZERO = 0;",
				),
				item,
			).toEqual([]);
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

	test("a name a function in a function declares is not the outer one's", async () => {
		expect(
			await bound(
				`{items.map((x) => { const g = () => { const PLAN = 1; return PLAN; }; return <p id={PLAN}></p>; })}`,
				`const { items } = Astro.props;\nconst PLAN = "plan";`,
			),
		).toEqual([["plan", true]]);
	});

	describe("less usual code", () => {
		test("evaluates as JavaScript does", async () => {
			for (const [code, frontmatter = ""] of [
				[`atob("eA==")`],
				["card", `const { card } = class { static readonly card = "c"; };`],
				[`btoa("x")`],
				[`new URLSearchParams("a=x").get("a")`],
				["A.id", `const A = ({ id: "x" } as const);`],
				["A.id", `const A = ({ id: "x" } as const)!;`],
				["A.id", `const A = { id: "x" } as const satisfies object;`],
				["KIND", "const KIND = typeof later;\nfunction later() {}"],
				["b.c", `const A = { b: { c: "x" } } as const;\nconst { b } = A;`],
			] as const)
				expect(
					(await bound(`<p id={${code}}></p>`, frontmatter)).map(
						([, isNullable]) => isNullable,
					),
					`${frontmatter} ${code}`,
				).toEqual([false]);
		});

		test("that the build does not decide is not known", async () => {
			for (const [code, frontmatter, name] of [
				["platform()", `import { platform } from "node:os";`, "platform"],
				["first", `const { list: [first = "d"] } = Astro.props;`, "first"],
				["(b.key satisfies string)", "const { b } = Astro.props;", "bKey"],
				["b.key<string>", "const { b } = Astro.props;", "bKey"],
			] as const)
				expect(await bound(`<p id={${code}}></p>`, frontmatter), code).toEqual([
					[name, true],
				]);
			for (const code of [`eval("'c'")`, `Function("return 'c'")()`])
				expect(
					(await bound(`<p id={${code}}></p>`)).map(
						([, isNullable]) => isNullable,
					),
					code,
				).toEqual([true]);
			expect(
				await bound(`{typeof Date === "undefined" ? null : <p id="x"></p>}`),
			).toEqual([["x", true]]);
			// The name a pattern not known declares hides the global of that name.
			expect(
				await bound(
					`{Map ? <p id="x"></p> : <i id="y"></i>}`,
					"const { Map } = await Astro.props.components();",
				),
			).toEqual([
				["x", true],
				["y", true],
			]);
		});

		test("in a module: any extension of TypeScript, a default export, a decorator", async () => {
			for (const extension of ["ts", "mts", "tsx"])
				expect(
					await bound(
						`<p id={IDS.card}></p>`,
						`import { IDS } from "./ids.${extension}";`,
						{
							[`ids.${extension}`]: `export const IDS = { card: "x" } as const;`,
						},
					),
					extension,
				).toEqual([["x", false]]);
			for (const [value, expected] of [
				[`{ card: "c" }`, ["idsCard", true]],
				[`{ card: "c" } as const`, ["c", false]],
			] as const)
				expect(
					await bound(`<p id={ids.card}></p>`, `import ids from "./ids";`, {
						"ids.ts": `export default ${value};`,
					}),
					value,
				).toEqual([expected]);
			for (const source of [
				`const dec = (x) => x;
@dec class Ids { static readonly card = "c"; }`,
				`const dec = (x, y) => undefined;
class Ids { @dec static readonly card = "c"; }`,
			])
				expect(
					await bound(`<p id={Ids.card}></p>`, `import { Ids } from "./ids";`, {
						"ids.ts": `${source}\nexport { Ids };`,
					}),
					source,
				).toEqual([["IdsCard", true]]);
		});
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
