import { describe, expect, test } from "vitest";
import { type Namespace, resolveDomType } from "../src/dom-types.ts";
import type { ModuleReader } from "../src/evaluate.ts";
import { type ElementBinding, parseAstroBindings } from "../src/parser.ts";

const dom = (tag: string, namespace: Namespace = "html") =>
	resolveDomType(tag, namespace);

const errors = (source: string) =>
	parseAstroBindings(source).diagnostics.map((d) => d.message);

/** A binding's id as text, with `{name}` for each value its function is passed. */
const idOf = (b: ElementBinding) =>
	b.parts
		.map((part, i) => (i === 0 ? part : `{${b.params[i - 1]}}${part}`))
		.join("");
const ids = (parsed: ReturnType<typeof parseAstroBindings>) =>
	parsed.bindings.map((b) => [b.propName, idOf(b)]);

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
			{
				propName: "custom",
				parts: ["custom"],
				params: [],
				tagNames: ["my-el"],
				domTypes: [dom("my-el")],
				isNullable: false,
			},
			{
				propName: "literalInBraces",
				parts: ["literal-in-braces"],
				params: [],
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

	test("an id built at build time from strings, with `( )`, template literals and `+`, is bound", () => {
		const parsed = parseAstroBindings(`<p id={("in-parens")}></p>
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

	test("numbers are constants too: an id renders a number as its text", () => {
		const parsed = parseAstroBindings(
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
		test("an id is a function of the values its expression leaves to run time, named for its text, else for them", () => {
			const parsed = parseAstroBindings(`---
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
<p id={item[key]}></p>
<p id={1 + count}></p>
<p id={\`m-\${count - 1}\`}></p>`);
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
				// A reserved word cannot name a parameter.
				["defaultValue", "{defaultValue}"],
				["item", "{item}"],
				// `+` between values that may be numbers adds them: one value.
				["value", "{value}"],
				["m", "m-{value}"],
			]);
			expect(parsed.bindings.every((b) => b.isNullable)).toBe(true);
		});

		test("Astro renders no id for nothing, `null` or `undefined`: those are not bound", () => {
			const parsed = parseAstroBindings(`<p id={}></p>
<p id={/* nothing */}></p>
<p id={undefined}></p>
<p id={null}></p>
<p {...rest} id={name}></p>`);
			expect(parsed.bindings).toEqual([]);
			expect(parsed.diagnostics).toEqual([]);
		});

		test("any other constant renders as its text, as Astro renders it: booleans, regular expressions, bigints, objects", () => {
			const parsed = parseAstroBindings(`---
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

		test("a function is typed by every element whose id the values passed may make: bind finds the first", () => {
			const parsed = parseAstroBindings(`<div id="photo-cards"></div>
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
			expect(parsed.bindings[1]?.domTypes).toEqual([
				dom("button"),
				dom("div"),
				dom("a"),
				dom("p"),
			]);
		});

		test("the same id in two places is one function, named for the values of the first", () => {
			const parsed = parseAstroBindings(
				`<li id={\`row-\${a}\`}></li><tr id={\`row-\${b}\`}></tr>`,
			);
			expect(ids(parsed)).toEqual([["row", "row-{a}"]]);
			expect(parsed.bindings[0]?.tagNames).toEqual(["li", "tr"]);
		});
	});

	describe("constants", () => {
		test("an id may use the frontmatter's top-level `const`s: strings, and objects of them made readonly with `as const`", () => {
			const parsed = parseAstroBindings(`---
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

		test("a name that is not a constant string or readonly object, or a value not found in one, is left to run time", () => {
			const parsed = parseAstroBindings(`---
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

		test("an id may use a class's `static readonly` properties, fixed as the class is defined, unless a decorator or a `static` block may change them", () => {
			const parsed = parseAstroBindings(`---
class Ids {
	static readonly toast = "toast";
	static readonly nested = { dialog: "dialog" } as const;
	static readonly "quoted-key" = "quoted";
	static readonly mutableObject = { a: "a" };
	static readonly unknown = make();
	static plain = "plain";
	readonly instance = "instance";
	static readonly [computed] = "computed";
	static readonly #hidden = "hidden";
	declare static readonly declared: string;
	@mark static readonly decorated = "decorated";
	static method() {}
}
const Expressed = class { static readonly expressed = "expressed"; };
const FROZEN = { Inner: class { static readonly o = { a: "a" }; } } as const;
@mark class Decorated { static readonly a = "decorated-class"; }
class Blocked { static readonly a = "blocked"; static {} }
class Self {
	static readonly prefix = "self";
	static mutable = "m";
	static readonly secret = "public";
	static readonly #secret = "private";
	@mark static readonly marked = "marked";
	static readonly toast = \`\${Self.prefix}-toast\`;
	static readonly viaThis = this.prefix + "-this";
	static readonly fromMutable = Self.mutable + "-from";
	static readonly early = Self.after;
	static readonly after = "after";
	static readonly hidden = this.#secret;
	static readonly fromMarked = Self.marked;
}
---
<p id={Ids.toast}></p>
<p id={Ids.nested.dialog}></p>
<p id={Ids["quoted-key"]}></p>
<p id={Ids.mutableObject.a}></p>
<p id={Ids.unknown}></p>
<p id={Ids.plain}></p>
<p id={Ids.instance}></p>
<p id={Ids.computed}></p>
<p id={Ids.hidden}></p>
<p id={Ids.declared}></p>
<p id={Ids.decorated}></p>
<p id={Ids.method}></p>
<p id={Ids}></p>
<p id={Expressed.expressed}></p>
<p id={FROZEN.Inner.o.a}></p>
<p id={Decorated.a}></p>
<p id={Blocked.a}></p>
<p id={Self.toast}></p>
<p id={Self.viaThis}></p>
<p id={Self.fromMutable}></p>
<p id={Self.early}></p>
<p id={Self.hidden}></p>
<p id={Self.fromMarked}></p>
<p id={this.prefix}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				["toast", "toast"],
				["dialog", "dialog"],
				["quoted", "quoted"],
				// An object without `as const` may be changed, in a readonly property as well.
				["IdsMutableObjectA", "{IdsMutableObjectA}"],
				["IdsUnknown", "{IdsUnknown}"],
				["IdsPlain", "{IdsPlain}"],
				["IdsInstance", "{IdsInstance}"],
				["IdsComputed", "{IdsComputed}"],
				["IdsHidden", "{IdsHidden}"],
				["IdsDeclared", "{IdsDeclared}"],
				["IdsDecorated", "{IdsDecorated}"],
				["IdsMethod", "{IdsMethod}"],
				// A class renders its code.
				["Ids", "{Ids}"],
				["expressed", "expressed"],
				// A class in an object written `as const` is not itself made readonly.
				["FROZENInnerOA", "{FROZENInnerOA}"],
				["DecoratedA", "{DecoratedA}"],
				["BlockedA", "{BlockedA}"],
				// In a static initializer, the class's name and `this` have the static properties
				// defined before, readonly or not, with the values they were defined with.
				["selfToast", "self-toast"],
				["selfThis", "self-this"],
				["mFrom", "m-from"],
				["SelfEarly", "{SelfEarly}"],
				// `#secret` is not `secret`.
				["SelfHidden", "{SelfHidden}"],
				["SelfFromMarked", "{SelfFromMarked}"],
				// A template has no `this` known.
				["prefix", "{prefix}"],
			]);
		});

		test("`??`, `||` and `&&` are evaluated: `??` takes its right side for `null` or `undefined`, `||` for a falsy value, `&&` for a truthy one", () => {
			const parsed = parseAstroBindings(`---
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

		test("an id may use the names a `const` destructures from a readonly object; a property `undefined` takes its default", () => {
			const parsed = parseAstroBindings(`---
const IDS = { a: "a", b: "b", kept: "kept", u: undefined, v: undefined, n: make(), nested: { deep: "deep" } } as const;
const { a, b: renamed, kept = "unused", u = "fallback", v, missing = "missing-default", n, nested: { deep }, [key]: computed, ...rest } = IDS;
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

		test("the standard library's functions that return the same for the same arguments are called; any other function, method or value not known is not", () => {
			const parsed = parseAstroBindings(`---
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

		test("operators, `in`, sequences, objects and arrays evaluate as JavaScript evaluates them", () => {
			const parsed = parseAstroBindings(`---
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
				// `Astro` may have any property; `in` a string throws; `instanceof` and `delete`
				// are not evaluated.
				["value", "{value}"],
				["seq", "seq"],
				["gNaNInfinity", "g-NaN-Infinity"],
				// A string spreads its characters, an array its items, a number nothing.
				["sAbCN", "s-ab-c-n"],
				// A key not known may be any, `a` included.
				["HA", "{HA}"],
				["b", "b"],
				["KCC", "{KCC}"],
				// `__proto__: null` leaves the object no `toString`: rendering it throws.
				["np", "np"],
				["NP", "{NP}"],
			]);
		});

		test("a constant is not used where a function or class around the element declares its name: that name is a value set at run time", () => {
			const parsed = parseAstroBindings(`---
const ARROW = "arrow", OBJECT = "object", ARRAY = "array", REST = "rest", REST_PROP = "rest-prop";
const FUNCTION = "function", VARIABLE = "variable", CAUGHT = "caught", CLASS = "class", PARAMETER_PROPERTY = "parameter-property";
const DEFAULT = "default", OUTSIDE = "outside", INSIDE = "inside";
const NESTED = "nested", HOISTED = "hoisted", CLASS_DECLARATION = "class-declaration", NAMED_EXPRESSION = "named-expression";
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
				["CAUGHT", "{CAUGHT}", true],
				["outside", "outside", false],
				["CLASS", "{CLASS}", true],
				["PARAMETERPROPERTY", "{PARAMETERPROPERTY}", true],
				// The default value is not a name the function declares.
				["default", "default", true],
				["inside", "inside", true],
			]);
		});

		test("declarations: enums declared again, `declare`d ones, patterns with holes and rests, `const` without a value, functions and markup", () => {
			const parsed = parseAstroBindings(`---
enum E { A = "a" }
enum E { B = E.A + "b", C = make(), D }
const NOT_ENUM = 1;
enum NOT_ENUM { X }
declare enum DE { A }
declare function df(): string;
declare class DC {}
function f() {}
class Empty { static readonly none; }
const [, second, ...others] = ["a", "b", "c", "d"] as const;
const { a, ...restOf } = { a: "a", r: "r" } as const;
const NOINIT;
const markup = <i id="from-frontmatter"></i>;
const SPREAD = { ...make(), ...{ s: "s" } } as const;
const ARR = [, "hole"] as const;
---
<p id={\`e-\${E.A}-\${E.B}\`}></p>
<p id={E.C}></p>
<p id={E.D}></p>
<p id={NOT_ENUM.X}></p>
<p id={DE.A}></p>
<p id={df()}></p>
<p id={DC}></p>
<p id={typeof f}></p>
<p id={f.toString()}></p>
<p id={SPREAD.hasOwnProperty("s")}></p>
<p id={Empty.none}></p>
<p id={\`r-\${second}-\${others.join("")}\`}></p>
<p id={restOf.r}></p>
<p id={NOINIT}></p>
<div>{markup}</div>
<p id={SPREAD.s}></p>
<p id={\`h-\${ARR[0]}-\${ARR[1]}\`}></p>`);
			expect(parsed.diagnostics).toEqual([]);
			expect(ids(parsed)).toEqual([
				// An enum declared again adds to the one before.
				["eAAb", "e-a-ab"],
				// A member not a number nor a string, and one after it with no value, are not known.
				["EC", "{EC}"],
				["ED", "{ED}"],
				["NOTENUMX", "{NOTENUMX}"],
				// What is `declare`d is defined elsewhere.
				["DEA", "{DEA}"],
				["df", "{df}"],
				["DC", "{DC}"],
				["function", "function"],
				["fToString", "{fToString}"],
				// An object's methods but `toString` and `valueOf` are not called.
				["SPREADHasOwnProperty", "{SPREADHasOwnProperty}"],
				// `Empty.none` is `undefined`, which renders no id. The rest of an array, or of an
				// object other than the props, is a new one, which may change.
				["rB", "r-b-{othersJoin}"],
				["restOfR", "{restOfR}"],
				["NOINIT", "{NOINIT}"],
				// Markup in the frontmatter renders where the template renders it.
				["fromFrontmatter", "from-frontmatter"],
				["s", "s"],
				["hUndefinedHole", "h-undefined-hole"],
			]);
		});

		describe("imported from modules", () => {
			const MODULES: Record<string, string> = {
				"./ids": `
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
				"./prefix": `export const PREFIX = "order"; export type Type = string; export type Type2 = string;`,
				"./other": `export const FROM_OTHER = "from-other"; export const SECOND = "second"; export const THIRD = "third";`,
				"./star": `export const STAR = "star"; export const LOCAL = "not-local"; export default "star-default";`,
				"./type-star": `export const TYPE_STAR = "type-star";`,
				"./star-only": `export * from "./star";`,
				"./type-only": `export const TYPE_ONLY = "type-only";`,
				"./cycle-a": `import { B } from "./cycle-b"; export const A = B; export * from "./cycle-b";`,
				"./cycle-b": `import { A } from "./cycle-a"; export const B = A; export * from "./cycle-a";`,
				"./broken": `export const BROKEN = ;`,
			};
			/** Reads MODULES by specifier, and records each read with the module importing it. */
			function reader() {
				const reads: [string, string | null][] = [];
				const read: ModuleReader = (specifier, importer) => {
					reads.push([specifier, importer]);
					const source = MODULES[specifier];
					return source === undefined ? null : { id: specifier, source };
				};
				return { read, reads };
			}

			test("an id may use the constants a template imports: named, default and namespace imports, through exports and re-exports", () => {
				const { read, reads } = reader();
				const parsed = parseAstroBindings(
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
					read,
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
				// The template's imports are read from the template; a module's, from the module.
				expect(reads).toContainEqual(["./ids", null]);
				expect(reads).toContainEqual(["./prefix", "./ids"]);
			});

			test("type-only imports and exports, a cycle, a module that cannot be read or parsed, and anything not a constant are left to run time", () => {
				const { read } = reader();
				const parsed = parseAstroBindings(
					`---
import { fn, mutable, DECLARED, TYPE_STAR, missing } from "./ids";
import STAR_DEFAULT from "./star-only";
import type { TYPE_ONLY } from "./type-only";
import { type TYPE_ONLY as TYPE_ONLY_2 } from "./type-only";
import { A } from "./cycle-a";
import { BROKEN } from "./broken";
import { NOPE } from "./nowhere";
---
<p id={fn}></p>
<p id={mutable}></p>
<p id={DECLARED}></p>
<p id={TYPE_STAR}></p>
<p id={missing}></p>
<p id={STAR_DEFAULT}></p>
<p id={TYPE_ONLY}></p>
<p id={TYPE_ONLY_2}></p>
<p id={A}></p>
<p id={BROKEN}></p>
<p id={NOPE}></p>`,
					read,
				);
				expect(parsed.diagnostics).toEqual([]);
				expect(ids(parsed)).toEqual([
					["fn", "{fn}"],
					["mutable", "{mutable}"],
					["DECLARED", "{DECLARED}"],
					["TYPESTAR", "{TYPESTAR}"],
					["missing", "{missing}"],
					["STARDEFAULT", "{STARDEFAULT}"],
					["TYPEONLY", "{TYPEONLY}"],
					["TYPEONLY2", "{TYPEONLY2}"],
					["A", "{A}"],
					["BROKEN", "{BROKEN}"],
					["NOPE", "{NOPE}"],
				]);
			});

			test("without a reader, no module is read", () => {
				const parsed = parseAstroBindings(
					`---\nimport { IDS } from "./ids";\n---\n<p id={IDS.plan}></p>`,
				);
				expect(ids(parsed)).toEqual([["IDSPlan", "{IDSPlan}"]]);
			});

			test("a module's default export may be a named class or function; a namespace imported twice is one object; an export of a name not declared is not known", () => {
				const modules: Record<string, string> = {
					"./class": `export default class Named { static readonly id = "named-class"; }`,
					"./function": `export default function named() {}`,
					"./missing": `export { NOWHERE };`,
				};
				const read: ModuleReader = (specifier) => {
					const source = modules[specifier];
					return source === undefined ? null : { id: specifier, source };
				};
				const parsed = parseAstroBindings(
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
					read,
				);
				expect(ids(parsed)).toEqual([
					["namedClass", "named-class"],
					["function", "function"],
					["NOWHERE", "{NOWHERE}"],
					["sameTrue", "same-true"],
				]);
			});

			test("JSON modules give the whole as `default` and each top-level key that is a name, but a reserved word, by its name; an `.astro` module exports what its frontmatter exports", () => {
				const modules: Record<string, string> = {
					"./ids.json": `{ "card": "card", "let": "reserved", "globalThis": "global", "a-b": "dashed", "café": "named", "nested": { "a": "n" } }`,
					"./list.json": `["l"]`,
					"./bad.json": `{`,
					"./C.astro": `---\nexport const FROM_ASTRO = "from-astro";\nexport const MARKUP = <i></i>;\nconst local = "x";\n---\n<p></p>`,
				};
				const read: ModuleReader = (specifier) => {
					const source = modules[specifier];
					return source === undefined ? null : { id: specifier, source };
				};
				const parsed = parseAstroBindings(
					`---
import { card, "let" as reserved, "globalThis" as global, "a-b" as dashed, café, nested } from "./ids.json";
import list, { length } from "./list.json";
import bad from "./bad.json";
import C, { FROM_ASTRO, local, MARKUP } from "./C.astro";
---
<p id={MARKUP}></p>
<p id={card}></p>
<p id={reserved}></p>
<p id={global}></p>
<p id={dashed}></p>
<p id={café}></p>
<p id={nested.a}></p>
<p id={list}></p>
<p id={length}></p>
<p id={bad}></p>
<p id={FROM_ASTRO}></p>
<p id={local}></p>
<p id={typeof C}></p>`,
					read,
				);
				expect(ids(parsed)).toEqual([
					// Markup another module writes renders nothing this template binds.
					["MARKUP", "{MARKUP}"],
					["card", "card"],
					["reserved", "{reserved}"],
					["global", "{global}"],
					["dashed", "{dashed}"],
					["named", "named"],
					// An object or an array a module gives may be changed by any module importing it.
					["nestedA", "{nestedA}"],
					["list", "{list}"],
					["length", "{length}"],
					["bad", "{bad}"],
					["fromAstro", "from-astro"],
					["local", "{local}"],
					["function", "function"],
				]);
				const off = parseAstroBindings(
					`---\nimport { card } from "./ids.json";\n---\n<p id={card}></p>`,
					read,
					{
						env: {},
						site: undefined,
						generator: "Astro",
						jsonNamedExports: false,
					},
				);
				expect(ids(off)).toEqual([["card", "{card}"]]);
			});
		});

		test("TypeScript namespaces: their exports, merged with a namespace declared again, through a dotted name; a `declare`d one is defined elsewhere", () => {
			const parsed = parseAstroBindings(`---
namespace Ids { export const card = "card"; const hidden = "h"; }
namespace Ids { export const list = \`\${card}-list\`; }
namespace A.B { export const deep = "deep"; }
declare namespace D { export const d = "d"; }
module M { export const m = "m"; }
declare module "elsewhere" { export const e: string; }
const NOT_NS = 1;
namespace NOT_NS { export const x = "x"; }
---
<p id={NOT_NS.x}></p>
<p id={Ids.card}></p>
<p id={Ids.list}></p>
<p id={Ids.hidden}></p>
<p id={A.B.deep}></p>
<p id={D.d}></p>
<p id={M.m}></p>`);
			expect(ids(parsed)).toEqual([
				// A namespace merged with what is not an object is not known.
				["NOTNSX", "{NOTNSX}"],
				["card", "card"],
				// What it exports before is in scope; what it does not export is no property, so
				// `undefined`, which renders no id.
				["cardList", "card-list"],
				["deep", "deep"],
				["DD", "{DD}"],
				["m", "m"],
			]);
		});

		test("the standard library computes as JavaScript computes: an object keeps its identity, a match its index and groups, constructors make their values, and destructuring reads what is never bound", () => {
			const parsed = parseAstroBindings(`---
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
				// A symbol is no text an id renders.
				["String", "{String}"],
				["function", "function"],
				// Where it last matched changes as it matches; what it inherits from `Object` may
				// be anything.
				[
					"reRGiTrueUndefined",
					"re-r.-gi-true-{lastIndex}-undefined-{constructor}",
				],
				// What an object of the standard library inherits may be anything.
				["MathHasOwnProperty", "{MathHasOwnProperty}"],
				// An object's own property, called, is not known.
				["matchInput", "{matchInput}"],
				["IDSA", "{IDSA}"],
				["ownTrue", "own-true"],
				// A global or sticky expression reads where it last matched. Only the standard
				// library's constructors are run (`new f()` is `{value}`, as `new Date()` is).
				["tTrueAG", "t-true-{test}-/a/g"],
				["s", "s"],
				["n", "n"],
				["httpsExampleComU", "https://example.com/u"],
				// The rest of `null` throws.
				["fromNull", "{fromNull}"],
			]);
		});
	});

	test("an element a string names renders its props as attributes, the last of a name winning, and the browser keeps the first `id`: a spread whose properties are not known may set it", () => {
		const parsed = parseAstroBindings(`---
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
			// `null` renders no attribute: the next `id`, in any case, is the one kept.
			["upper", "upper", false],
			["spreads", "spreads", false],
		]);
	});

	test("markup the frontmatter writes renders where the template renders it, as written there; a name bound to it, any number of times", () => {
		const parsed = parseAstroBindings(`---
const ON = true;
const card = <section id="card"><i id="inner"></i></section>;
const maybe = ON ? <b id="maybe"></b> : null;
const later = <p id="later"></p>;
const W = Fragment;
const a = <i id="ra">{b}</i>;
const b = <b id="rb">{a}</b>;
---
<div>{card}</div>
{maybe}
{[1, 2].map(() => later)}
<W><em id="w"></em></W>
{Astro.props.on && <div>{card}</div>}
{[1].map(() => <div>{maybe}</div>)}
{a}
{Astro.props.render?.(Astro.props.list[later], { [Astro.props.k]: later, key: later })}`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
		).toEqual([
			["card", "card", false],
			["inner", "inner", false],
			["maybe", "maybe", false],
			["later", "later", true],
			["w", "w", false],
			// Markup that renders itself renders nothing more.
			["ra", "ra", false],
			["rb", "rb", false],
		]);
	});

	test("an id with no value, or not on an element of this template, is not bound", () => {
		const parsed = parseAstroBindings(`<div>
	<p id></p>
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
		expect(ids(parsed)).toEqual([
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

		test("an id known at build time that the template always renders more than once is a diagnostic: an id is unique", () => {
			const parsed = parseAstroBindings(`<p id="twice"></p>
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

		test("an id rendered twice only by one branch of a ternary, or by elements the browser may drop or merge as the component's place decides, is not a diagnostic", () => {
			const parsed =
				parseAstroBindings(`{a ? <i id="branch"></i> : <><i id="branch"></i><s id="branch"></s></>}
<form id="form"></form><form id="form"></form>
<select id="select"></select><select id="select"></select>
<tr id="row"></tr><tr id="row"></tr>
<td id="cell"></td><th id="cell"></th>
<caption id="caption"></caption><p id="caption"></p>
<body id="body"></body><body id="body"></body>
<div><frameset id="frameset"></frameset></div><p id="frameset"></p>`);
			expect(parsed.diagnostics).toEqual([]);
		});

		test("an id that may render more than once only at run time is not a diagnostic: in a ternary's two branches, where it may be absent, in `.map`, or set at run time", () => {
			const parsed =
				parseAstroBindings(`{a ? <p id="either"></p> : <b id="either"></b>}
<p id="maybe"></p>
{open && <b id="maybe"></b>}
<ul>{items.map((item) => <li id="each"></li>)}</ul>
<p id="row-head"></p>
{items.map((item) => <li id={\`row-\${item.id}\`}></li>)}
<p id={slug}></p>
<i id="after"></i>`);
			expect(parsed.diagnostics).toEqual([]);
		});

		test("two ids cannot become one identifier", () => {
			expect(errors(`<p id="plan-type"></p><p id="plan_type"></p>`)).toEqual([
				'ids "plan-type" and "plan_type" collide on "planType".',
			]);
			// Nor can an id written as text and one set at run time, or two set at run time.
			expect(
				errors(
					`<p id="row"></p>{items.map((i) => <li id={\`row-\${i}\`}></li>)}<i id={\`\${i}-row\`}></i>`,
				),
			).toEqual([
				`ids "row" and {\`row-\${i}\`} collide on "row".`,
				`ids "row" and {\`\${i}-row\`} collide on "row".`,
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

		test("content a test known at build time renders counts as if written alone", () => {
			expect(
				errors(
					`---\nconst ON = true;\n---\n{ON && <p id="dup"></p>}<b id="dup"></b>{!ON && <i id="dup"></i>}`,
				),
			).toEqual([
				'`id="dup"` on <b> repeats the id of <p> on line 4: both always render, and an id must be unique.',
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

	describe("conditions", () => {
		test("content a test known at build time renders, or not, as if written alone; a test of the props, as content that may not render", () => {
			const parsed = parseAstroBindings(`---
const { show, label } = Astro.props;
const ON = true; const OFF = 0; const NONE = null;
---
{show && <p id="shown"></p>}
{label || <span id="no-label"></span>}
{label ?? <b id="no-label-b"></b>}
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
<svg><Box>{show && <p id="breakout"></p>}</Box></svg>`);
			expect(parsed.diagnostics).toEqual([]);
			// Content that never renders is not bound; content that always does is required.
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["shown", true],
				["noLabel", true],
				["noLabelB", true],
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
				["breakout", true],
			]);
		});

		test("operators evaluate as JavaScript evaluates them, and a test of any value picks its side", () => {
			const parsed = parseAstroBindings(`---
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

		test("an HTML tag that never renders closes no SVG, and one that always does closes it", () => {
			const parsed = parseAstroBindings(`---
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

		test("a test in an attribute value, a prop default or a slot name is evaluated where it is", () => {
			const parsed = parseAstroBindings(`---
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

		test("import.meta.env is what the build defines; without it, not known", () => {
			const source = `{import.meta.env.DEV && <p id="dev"></p>}
{import.meta.env.PROD && <p id={import.meta.env.PUBLIC_ID}></p>}
{import.meta.env.SSR && <p id={import.meta.env.MODE}></p>}`;
			const parsed = parseAstroBindings(source, () => null, {
				env: {
					DEV: false,
					PROD: true,
					SSR: true,
					MODE: "production",
					PUBLIC_ID: "pub",
				},
				site: "https://example.com/docs/",
				generator: "Astro v7",
			});
			expect(
				parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
			).toEqual([
				["pub", "pub", false],
				["production", "production", false],
			]);
			expect(
				parseAstroBindings(source).bindings.map((b) => [
					b.propName,
					b.isNullable,
				]),
			).toEqual([
				["dev", true],
				["envPUBLICID", true],
				["envMODE", true],
			]);
		});

		test("Astro.site and Astro.generator are what the build sets", () => {
			const parsed = parseAstroBindings(
				`<p id={Astro.site.hostname}></p><p id={Astro.site?.pathname}></p><p id={Astro.generator}></p>`,
				() => null,
				{ env: {}, site: "https://example.com/docs/", generator: "Astro v7" },
			);
			expect(ids(parsed)).toEqual([
				["exampleCom", "example.com"],
				["docs", "/docs/"],
				["AstroV7", "Astro v7"],
			]);
		});

		test("a string a tag names renders an element of that name", () => {
			const parsed = parseAstroBindings(`---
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
