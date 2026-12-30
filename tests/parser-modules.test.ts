// What a template imports: the constants of modules, those a Vite plugin gives or changes, and the
// promises a template or a module makes, also where nothing settles one.

import { describe, expect, test } from "vitest";
import { ending, project, unhandled } from "./project.ts";
import { idOf, ids, parse } from "./template.ts";

describe("constants imported from modules", () => {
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

	test("a module's default export is its value: a class with its `static readonly` properties, an object `as const`; a static property that may change is not known", async () => {
		const parsed = await parse(
			`---
import K from "./k.ts";
import O from "./o.ts";
import { InParens } from "./parens.ts";
---
<p id={K.fixed}></p>
<p id={K.loose}></p>
<p id={O.id}></p>
<p id={InParens.id}></p>`,
			{
				"k.ts": `export default class { static readonly fixed = "fixed"; static loose = "loose"; }`,
				"parens.ts": `export const InParens = (class { static readonly id = "in-parens"; });`,
				"o.ts": `export default { id: "from-object" } as const;`,
			},
		);
		expect(ids(parsed)).toEqual([
			["fixed", "fixed"],
			["KLoose", "{KLoose}"],
			["fromObject", "from-object"],
			["inParens", "in-parens"],
		]);
	});

	test("a function a module exports by the name of one of Astro's runtime is the module's", async () => {
		const parsed = await parse(
			`---
import { render } from "./lib";
---
<p id="x"></p>{render\`text\`}`,
			{ "lib.ts": `export const render = ([text]) => text;` },
		);
		expect(ids(parsed)).toEqual([["x", "x"]]);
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
import * as path from "node:path";
import * as again from "node:path";
---
<p id={Named.id}></p>
<p id={typeof named}></p>
<p id={NOWHERE}></p>
<p id={\`same-\${ONE === TWO}\`}></p>
<p id={\`path-\${path === again}\`}></p>`,
			modules,
		);
		expect(ids(parsed)).toEqual([
			["namedClass", "named-class"],
			["function", "function"],
			["NOWHERE", "{NOWHERE}"],
			["sameTrue", "same-true"],
			["pathTrue", "path-true"],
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
});

describe("Vite plugins", () => {
	test("a module a Vite plugin gives by an id with no extension is run by Vite: what it exports is a value, what it imports is the module's, and one not readonly not known", async () => {
		const modules: Record<string, string> = {
			"\0virtual:ids": `import { B } from "virtual:base"; export const V = "virtual"; export const W = B; export const O = { id: "o" }; export const P = await Promise.resolve({ id: "p" }); let none, some = "some"; none = "set"; var later = "later"; later = "set"; export { none, some, later };`,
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
				`---\nimport { V, W, O, P, none, some, later } from "virtual:ids";\n---\n<p id={V}></p><p id={W}></p><p id={O.id}></p><p id={P.id}></p><p id={none}></p><p id={some}></p><p id={later}></p>`,
			);
			expect(ids(parsed)).toEqual([
				["virtual", "virtual"],
				["base", "base"],
				["OId", "{OId}"],
				["PId", "{PId}"],
				["none", "{none}"],
				["some", "{some}"],
				["later", "{later}"],
			]);
		} finally {
			await virtual.close();
		}
	});

	test("a module a Vite plugin gives, with its map, by the name of an `.astro` file with a query is not read as a template", async () => {
		const code = `export const IDS = { a: "a" }; export const B = "b";`;
		const queried = await project({
			vite: {
				plugins: [
					{
						name: "queried",
						enforce: "pre",
						resolveId: (id) => (id.endsWith("?raw&ids") ? id : null),
						load: (id) =>
							id.endsWith("?raw&ids")
								? {
										code,
										map: {
											version: 3,
											names: [],
											sources: ["ids.js"],
											sourcesContent: [code],
											mappings: "AAAA",
										},
									}
								: null,
					},
				],
			},
		});
		try {
			expect(
				ids(
					await queried.parse(
						`---\nimport { IDS, B } from "/src/Ids.astro?raw&ids";\n---\n<p id={IDS.a}></p><p id={B}></p>`,
					),
				),
			).toEqual([
				["IDSA", "{IDSA}"],
				["b", "b"],
			]);
		} finally {
			await queried.close();
		}
	});

	test("a module a Vite plugin makes, with its map, of a file not JavaScript is as one with none: an object it exports is not known", async () => {
		const converting = await project({
			vite: {
				plugins: [
					{
						name: "json5",
						transform: (source, id) =>
							id.endsWith(".json5")
								? {
										code: `export const IDS = ${source}; export const B = "b";`,
										map: {
											version: 3,
											names: [],
											sources: ["ids.json5"],
											sourcesContent: [source],
											mappings: "AAAA",
										},
									}
								: null,
					},
				],
			},
		});
		try {
			expect(
				ids(
					await converting.parse(
						`---\nimport { IDS, B } from "./ids.json5";\n---\n<p id={IDS.a}></p><p id={B}></p>`,
						{ "ids.json5": `{ a: "a" }` },
					),
				),
			).toEqual([
				["IDSA", "{IDSA}"],
				["b", "b"],
			]);
		} finally {
			await converting.close();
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
});

describe("promises", () => {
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
						// The wait of `V` begins before that of `never`, whichever module Vite gives first.
						"begun.ts": `export const begun = Object.freeze(Promise.withResolvers<void>());`,
						"waits.ts": `import { gate } from "./gate.ts";\nimport { begun } from "./begun.ts";\nexport const V = await (begun.resolve(), gate.promise);`,
						"settles.ts": `import { gate } from "./gate.ts";\nimport { K } from "./z.ts";\ngate.resolve(K);`,
						"z.ts": `import { begun } from "./begun.ts";\nawait begun.promise;\nconst never = await Promise.race([]);\nexport const K = "k";`,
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
