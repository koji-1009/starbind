// Build-time constants in a template's own code: which of its values the build decides, evaluated as
// JavaScript evaluates them. Those of the standard library and of modules have files of their own.

import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { toCamelCaseIdentifier } from "../src/dom-types.ts";
import { project } from "./project.ts";
import { bound, idOf, ids, parse } from "./template.ts";

/** The version of Astro the tests run, which `Astro.generator` names. */
const ASTRO_VERSION: string = JSON.parse(
	await readFile(
		new URL("../node_modules/astro/package.json", import.meta.url),
		"utf8",
	),
).version;

describe("what the frontmatter declares", () => {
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

	test("what a pattern takes of a value not known is not known, each name of it; a class, a rest or text written `as const` as well", async () => {
		const parsed = await parse(`---
const { client: [one, two] } = Astro;
const { it: { params: { ...params } } } = { it: Astro } as const;
class Derived extends Astro.props.Base {}
const { text } = { text: Astro.props.text } as const, label = \`\${Astro.props.label}-text\` as const;
class Indexed { static readonly [key: string]: string; static readonly in = "indexed"; }
const Named = class { static readonly own = this.name; }, last = "last";
---
<p id={\`one-\${one}\`}></p>
<p id={\`two-\${two}\`}></p>
<p id={\`params-\${params.x}\`}></p>
{Derived ? <p id="derived"></p> : <p id="none"></p>}
<p id={Indexed.in}></p>
<p id={Named.own}></p>
{label}<p id={last}></p>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings.map((b) => [idOf(b), b.isNullable])).toEqual([
			// One of a value set at run time is looked for: there may be none.
			["one-{one}", true],
			["two-{two}", true],
			["params-{paramsX}", true],
			["derived", true],
			["none", true],
			["indexed", false],
			["Named", false],
			["last", false],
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
const early = hoisted;
function hoisted() {}
---
<p id={\`early-\${early === hoisted}\`}></p>
<p id={\`b-\${A === B}\`}></p>
<p id={\`c-\${A === C}\`}></p>
<p id={\`f-\${def === f}\`}></p>
<p id={L.k}></p>`,
			{ "m.ts": "export function f() {}\nexport default f;\n" },
		);
		expect(ids(parsed)).toEqual([
			["earlyTrue", "early-true"],
			["bTrue", "b-true"],
			["cTrue", "c-true"],
			["fTrue", "f-true"],
			["kk", "kk"],
		]);
	});
});

describe("the names a function or a class around the element declares", () => {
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

	test("a name a function in a function declares is not the outer one's", async () => {
		expect(
			await bound(
				`{items.map((x) => { const g = () => { const PLAN = 1; return PLAN; }; return <p id={PLAN}></p>; })}`,
				`const { items } = Astro.props;\nconst PLAN = "plan";`,
			),
		).toEqual([["plan", true]]);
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
});

describe("operators", () => {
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
});

describe("what the build and Astro give", () => {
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
});

describe("a template Astro cannot build", () => {
	test("a template Astro cannot build is Astro's to report: a `const` with no value, a TypeScript namespace or markup in the frontmatter", async () => {
		for (const frontmatter of [
			"const NOINIT;",
			'namespace Ids { export const card = "card"; }',
			// Astro's compiler compiles only the template's markup.
			'const card = <section id="card"></section>;',
		])
			expect(await parse(`---\n${frontmatter}\n---\n<p id="ok"></p>`)).toEqual({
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
		// As written, or as TypeScript's own, which Vite's transform calls.
		for (const source of [
			`const dec = (x) => x;
@dec class Ids { static readonly card = "c"; }`,
			`const dec = (x, y) => undefined;
class Ids { @dec static readonly card = "c"; }`,
		])
			for (const experimentalDecorators of [false, true])
				expect(
					await bound(`<p id={Ids.card}></p>`, `import { Ids } from "./ids";`, {
						"ids.ts": `${source}\nexport { Ids };`,
						"tsconfig.json": JSON.stringify({
							compilerOptions: { experimentalDecorators },
						}),
					}),
					source,
				).toEqual([["IdsCard", true]]);
	});
});
