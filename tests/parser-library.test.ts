// Build-time constants of the standard library: what it computes in a template as JavaScript computes it,
// and what it reads of the clock, the locale or the machine, which is left to run time.

import { describe, expect, test } from "vitest";
import { idOf, ids, parse } from "./template.ts";

describe("the standard library", () => {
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

	test("what the server makes, not the template (a `URL`, a copy of `structuredClone`, an error), is an instance of the standard library's classes; the namespace of an import is of none", async () => {
		const parsed = await parse(`---
import * as path from "node:path";
try { new URL("no url"); } catch (err) { if (!(err instanceof TypeError)) return; }
---
<p id={\`namespace-\${path instanceof Object}\`}></p>
<p id={\`url-\${new URL("https://a.example") instanceof URL}-\${new URL("https://a.example") instanceof Object}\`}></p>
<p id={\`copy-\${structuredClone(["a"]) instanceof Array}-\${structuredClone(["a"]) instanceof Map}\`}></p>
<p id={\`derived-\${structuredClone(new Map()) instanceof (class extends Map {})}\`}></p>
<p id={\`own-\${[] instanceof Array}-\${[] instanceof Map}-\${"a" instanceof String}-\${URL instanceof Function}\`}></p>
{structuredClone(["a"]) instanceof Array ? <ul id="list"></ul> : <p id="text"></p>}`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
		).toEqual([
			["namespaceFalse", "namespace-false", false],
			["urlTrueTrue", "url-true-true", false],
			["copyTrueFalse", "copy-true-false", false],
			["derivedFalse", "derived-false", false],
			["ownTrueFalseFalseTrue", "own-true-false-false-true", false],
			["list", "list", false],
		]);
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
		const parsed = await parse(`<p id={\`now-\${Temporal.Now.instant()}\`}></p>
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
