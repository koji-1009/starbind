// What starbinddata reports of the types of the data templates write and scripts read: templates
// and scripts in a project's folder, read by the TypeScript of this package.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { openTypes, type TypeScript, typescriptOf } from "../src/types.ts";
import { project, SCRIPT_JSON } from "./project.ts";

const astro = await project();
afterAll(() => astro.close());
const typescript = (await typescriptOf(astro.root)) as TypeScript;
const ALL = { scriptEnd: true, unsupported: true, any: true, mismatch: true };

/** What is reported of the files of a project, `file:line: message`, by file, as the check gives it. */
async function reports(files: Record<string, string>) {
	const { folder, written, declarations } = await astro.handed(files);
	await writeFile(path.join(folder, "starbind.d.ts"), declarations);
	const tsconfig = path.join(folder, "tsconfig.json");
	await writeFile(
		tsconfig,
		JSON.stringify({
			extends: "astro/tsconfigs/strict",
			include: ["."],
			compilerOptions: {
				types: ["astro/client"],
				paths: { "starbind/json": [SCRIPT_JSON] },
			},
			contentMappers: [
				{ package: "@astrojs/ts-content-mapper", extensions: [".astro"] },
			],
		}),
	);
	const types = openTypes(typescript, folder, tsconfig, ALL);
	try {
		return types
			.check(written)
			.map(({ name, line, message, isError }) => {
				expect(isError).toBe(true);
				return `${name}:${line}: ${message}`;
			})
			.sort();
	} finally {
		types.close();
	}
}

/** The messages for each template, which `names` name, in the order of the lines. */
async function messagesOf(templates: Record<string, string>) {
	const names = Object.keys(templates);
	const found = await reports(
		Object.fromEntries(
			names.map((name, i) => [`C${i}.astro`, templates[name] as string]),
		),
	);
	return Object.fromEntries(
		names.map((name, i) => [
			name,
			found
				.filter((report) => report.startsWith(`C${i}.astro:`))
				.map((report) => report.replace(/^[^:]*:\d+: /, "")),
		]),
	);
}

/** What each expression, or type, of `names` is to have reported. */
const each = (names: string[], messages: string[]) =>
	Object.fromEntries(names.map((name) => [name, messages]));

describe("JSON that may end the <script> it is written in", () => {
	const MAY_END =
		"the data may end the <script> it is written in: write it with scriptJson(…) of starbind/json.";
	const TYPES = `class Name { toJSON() { return "a" as string; } }
class Count { name = "a"; toJSON() { return 1; } }
enum Level { Low, High = "high" }`;
	/** Writes a value of a type, which the build does not know. */
	const ofType = (type: string) => `---
${TYPES}
const { data } = Astro.props as { data: ${type} };
---
<script type="application/json" id="data" set:html={JSON.stringify(data)} />`;
	const messagesOfTypes = (types: string[]) =>
		messagesOf(Object.fromEntries(types.map((t) => [t, ofType(t)])));

	test("is reported where its type may hold a string with a `<`", async () => {
		const types = [
			"string",
			"any",
			"unknown",
			'"<b>"',
			`\`a\${string}\``,
			`\`<\${number}\``,
			`\`\${number}\${string}\``,
			"Uppercase<string>",
			"{ toJSON: string }",
			"Record<string, number>",
			'{ "</script>": number }',
			"Name",
			"{ a: number; b: { c: readonly (string | null)[] } }",
			"[number, string]",
			"string & { brand: true }",
			"{ a: number } & { b: string }",
		];
		expect(await messagesOfTypes(types)).toEqual(each(types, [MAY_END]));
	});

	test("is not where it holds none", async () => {
		const types = [
			"number",
			"boolean | null",
			"Date",
			'"x" | "y"',
			`\`a\${number}\``,
			'Record<"a", 1>',
			"Record<number, number>",
			"Level",
			"Count",
			"{ at: Date; n: number[] }",
			"number & { brand: true }",
			'number[] & { "<b>": true }',
			// What the library's types declare is not told of.
			"DOMStringMap",
		];
		expect(await messagesOfTypes(types)).toEqual(each(types, []));
	});

	test("is not for JSON that cannot, nor that of a second argument or an own function, and is for any type of <script>", async () => {
		const write = (code: string, type = "application/json") =>
			`---
const { data } = Astro.props as { data: string };
const own = (d: unknown) => JSON.stringify(d);
---
<script type="${type}" set:html={${code}} />`;
		expect(
			await messagesOf({
				escaped: write(
					String.raw`JSON.stringify(data).replaceAll("<", "\\u003c")`,
				),
				indented: write("JSON.stringify(data, null, 2)"),
				own: write("own(data)"),
				linked: write("JSON.stringify(data)", "application/ld+json"),
				elsewhere: `<p set:html={JSON.stringify(Astro.props.data)} />`,
			}),
		).toEqual({
			escaped: [],
			indented: [],
			own: [],
			linked: [MAY_END],
			elsewhere: [],
		});
	});

	test("is only for a text that does where the build knows it", async () => {
		const write = (text: string) =>
			`---
const data: string = ${JSON.stringify(text)};
---
<script type="application/json" set:html={JSON.stringify(data)} />`;
		expect(
			await messagesOf({
				"<b>": write("<b>"),
				"<!-- a --> <script>": write("<!-- a --> <script>"),
				"<!-- <script>": write("<!-- <script>"),
				"</script>": write("</script>"),
			}),
		).toEqual({
			"<b>": [],
			"<!-- a --> <script>": [],
			"<!-- <script>": [MAY_END],
			"</script>": [MAY_END],
		});
	});

	test("names the file and the line of the expression", async () => {
		expect(
			await reports({
				"a/Form.astro": `---
const { data } = Astro.props as { data: string };
const json = JSON.stringify(data);
---
<p>日本語</p>
<script
	type="application/json"
	set:html={json}
/>`,
			}),
		).toEqual([`a/Form.astro:8: ${MAY_END}`]);
	});
});

/** A template whose data is of a type, and null as it renders. */
const writes = (type: string, declared = "", read = "") => `---
${declared}
const data = null as unknown as ${type};
---
<script type="application/json" id="data" set:html={JSON.stringify(data)} />
${read}`;

describe("values JSON loses", () => {
	const DECLARED = `class Tags { tags = new Map(); toJSON() { return [...this.tags]; } }
class Lost { toJSON() { return { tags: new Map<string, number>() }; } }
interface Tree { children: Tree[]; ids: Set<number> }
interface Deep<T> { next: Deep<T[]> }`;
	const messagesOfTypes = (types: string[]) =>
		messagesOf(Object.fromEntries(types.map((t) => [t, writes(t, DECLARED)])));

	test("are reported by where they are", async () => {
		expect(
			await messagesOfTypes([
				"{ id: number; tags: Map<string, number> }[]",
				"{ id: bigint }",
				"{ id: 1n | null }",
				"Record<string, Set<number>>",
				"{ a: { b: WeakMap<object, number> } }",
				"WeakSet<object>",
				"{ all: ReadonlyMap<string, number> }",
				"bigint",
				"Lost",
				"Tree",
				"[number, ReadonlySet<number>]",
				"{ match: RegExp }",
			]),
		).toEqual({
			"{ match: RegExp }": ['"match" is a RegExp, which JSON writes as {}.'],
			"{ id: number; tags: Map<string, number> }[]": [
				'"[].tags" is a Map, which JSON writes as {}.',
			],
			"{ id: bigint }": ['"id" is a bigint, which JSON.stringify throws on.'],
			"{ id: 1n | null }": [
				'"id" is a bigint, which JSON.stringify throws on.',
			],
			"Record<string, Set<number>>": [
				'"[]" is a Set, which JSON writes as {}.',
			],
			"{ a: { b: WeakMap<object, number> } }": [
				'"a.b" is a WeakMap, which JSON writes as {}.',
			],
			"WeakSet<object>": ["the data is a WeakSet, which JSON writes as {}."],
			"{ all: ReadonlyMap<string, number> }": [
				'"all" is a Map, which JSON writes as {}.',
			],
			bigint: ["the data is a bigint, which JSON.stringify throws on."],
			Lost: ['"tags" is a Map, which JSON writes as {}.'],
			Tree: ['"ids" is a Set, which JSON writes as {}.'],
			"[number, ReadonlySet<number>]": [
				'"[]" is a Set, which JSON writes as {}.',
			],
		});
	});

	test("are found ten deep, and not deeper", async () => {
		const nested = (depth: number): string =>
			depth === 0 ? "Map<string, number>" : `{ a: ${nested(depth - 1)} }`;
		expect(await messagesOfTypes([nested(10), nested(11)])).toEqual({
			[nested(10)]: [
				'"a.a.a.a.a.a.a.a.a.a" is a Map, which JSON writes as {}.',
			],
			[nested(11)]: [],
		});
	});

	test("are not a bigint where the project declares its toJSON, whose type stands for it", async () => {
		const template = (type: string) =>
			writes(
				"{ id: bigint; }",
				"",
				`<script>
import { bind } from "starbind:NAME";
const data: ${type} = JSON.parse(bind(document).data.text);
</script>`,
			);
		expect(
			await reports({
				"bigint.d.ts": "interface BigInt { toJSON(): string }",
				"A.astro": template("{ id: string; }").replace("NAME", "A"),
				"B.astro": template("{ id: number; }").replace("NAME", "B"),
			}),
		).toEqual([
			"B.astro:8: the template writes { id: bigint; }, not { id: number; }.",
		]);
	});

	test("are not where toJSON writes others, nor is a type that goes on without end", async () => {
		const types = [
			"Tags",
			"Date",
			"URL",
			"Deep<number>",
			"any",
			"string",
			// It may be a list, or what JSON writes as {}.
			"Iterable<Map<string, number>>",
		];
		expect(await messagesOfTypes(types)).toEqual(each(types, []));
	});
});

/** A template whose data its own script reads by `code`; `declared` is the script's. */
const reads = (code: string, declared = "") =>
	writes(
		"{ n: number }",
		"",
		`<script>
import { bind } from "starbind:NAME";
const ui = bind(document);
${declared}
${code}
</script>`,
	);
/** Those of `messagesOf`, whose scripts import the module of their own template. */
const named = (templates: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(templates).map(([name, source], i) => [
			name,
			source.replaceAll("starbind:NAME", `starbind:C${i}`),
		]),
	);

describe("data read as any", () => {
	const ANY =
		"the data is read as any, which no change is checked against: give it the type of what the template writes.";

	test("is reported where nothing gives it a type", async () => {
		const codes = [
			"const data = JSON.parse(ui.data.text);",
			"const { length } = JSON.parse(ui.data.textContent);",
			"const { length } = (JSON.parse(ui.data.text) ?? []);",
			"const first = JSON.parse(ui.data.text)[0];",
			"const data: any = JSON.parse(ui.data.text);",
			"console.log(JSON.parse(ui.data.text));",
			"const data = JSON.parse(ui.data.text) ?? {};",
		];
		expect(
			await messagesOf(
				named(Object.fromEntries(codes.map((c) => [c, reads(c)]))),
			),
		).toEqual(each(codes, [ANY]));
	});

	test("is not where a type is given, nor for what starbind has no part in", async () => {
		const codes = [
			"const data: unknown = JSON.parse(ui.data.text);",
			"const data = JSON.parse(ui.data.text) as unknown;",
			"const data: Missing = JSON.parse(ui.data.text);",
			"const data = JSON.parse(ui.data.text, (_, value) => value);",
			"const data = JSON.parse('{}');",
			"const data = JSON.parse(document.querySelector('script')!.text);",
			"const data = JSON.parse(ui.data.id);",
			"const data = JSON.parse(ui.data.text.trim());",
			"const data = JSON.parse(ui.data.text + '');",
			"const data = Date.parse(ui.data.text); // not of JSON",
			"const data = JSON.stringify(ui.data.text);",
			"{ const JSON = { parse: (text: string) => text }; const data = JSON.parse(ui.data.text); }",
			"const a: string = b; const b: string = a; const data = JSON.parse(a);",
			"let text = ui.data.text; const data = JSON.parse(text);",
			"let text: string; const data = JSON.parse(text!);",
			"const data = JSON.parse();",
			'const { ["data"]: named } = ui; const data = JSON.parse(named.text);',
		];
		expect(
			await messagesOf(
				named(Object.fromEntries(codes.map((c) => [c, reads(c)]))),
			),
		).toEqual(each(codes, []));
	});

	test("is not of a <script> that a function gives, or another module's Refs", async () => {
		expect(
			await reports({
				"C.astro": writes("{ n: number }"),
				"found.ts": `function script(): HTMLScriptElement { return document.querySelector("script")!; }
export const data = JSON.parse(script().text);`,
				"other.d.ts":
					'declare module "other" { export interface Refs { data: HTMLScriptElement } }',
				"read.ts": `import type { Refs } from "other";
export const read = (refs: Refs) => { const data = JSON.parse(refs.data.text); };`,
			}),
		).toEqual([]);
	});

	test("is not where the project declares that JSON.parse gives unknown", async () => {
		expect(
			await reports({
				// Global from a module, as the library of ES2026 declares it again.
				"json.d.ts":
					"export {};\ndeclare global { interface JSON { parse(text: string): unknown } }",
				"A.astro": reads("const data = JSON.parse(ui.data.text);").replace(
					"NAME",
					"A",
				),
				"B.astro": reads("const data: any = JSON.parse(ui.data.text);").replace(
					"NAME",
					"B",
				),
			}),
		).toEqual([`B.astro:10: ${ANY}`]);
	});

	test("is only of a <script>", async () => {
		expect(
			await messagesOf(
				named({
					paragraph: `<p id="data">{Astro.props.text}</p>
<script>
import { bind } from "starbind:NAME";
const data = JSON.parse(bind(document).data.textContent);
</script>`,
				}),
			),
		).toEqual({ paragraph: [] });
	});

	test("names the file and line of the JSON.parse, in a script of a template and in another file", async () => {
		expect(
			await reports({
				"a/Form.astro": reads("const data = JSON.parse(ui.data.text);").replace(
					"starbind:NAME",
					"starbind:a/Form",
				),
				"scripts/read.ts": `import type { Refs } from "starbind:a/Form";

export const read = (refs: Refs) => {
	const data = JSON.parse(refs.data.text);
	return data.n;
};`,
				"scripts/none.ts": "export const n = 1;",
			}),
		).toEqual([`a/Form.astro:10: ${ANY}`, `scripts/read.ts:4: ${ANY}`]);
	});
});

describe("types JSON.parse never gives back", () => {
	const given = (type: string) =>
		reads(`const data = JSON.parse(ui.data.text) as ${type};`);
	const back = (at: string, what: string) => [
		`${at} is a ${what} in the script's type, which JSON.parse never gives back: write what JSON has for it on the server.`,
	];

	test("are reported by where they are, and not the other type they are of", async () => {
		const expected = {
			"{ since: Date }[]": back('"[].since"', "Date"),
			"Date | null": back("the data", "Date"),
			"{ to: URL | undefined }": back('"to"', "URL"),
			"{ a: { b: RegExp } }": back('"a.b"', "RegExp"),
			"{ key: symbol }": back('"key"', "symbol"),
			"{ run: () => void }": back('"run"', "function"),
			"{ run(): void }": back('"run"', "function"),
			"Record<string, ReadonlyMap<string, number>>": back('"[]"', "Map"),
			"{ ids: Set<number> }": back('"ids"', "Set"),
			"{ n: bigint }": back('"n"', "bigint"),
			"Iterable<Date>": back('"[]"', "Date"),
		};
		expect(
			await messagesOf(
				named(
					Object.fromEntries(
						Object.keys(expected).map((type) => [type, given(type)]),
					),
				),
			),
		).toEqual(expected);
	});

	/** A template that writes a value of one type, which its script reads as one of another. */
	const pair = (written: string, type: string) =>
		writes(
			written,
			"",
			`<script>
import { bind } from "starbind:NAME";
interface Item { n: number; at?: Date }
const data = JSON.parse(bind(document).data.text) as ${type};
</script>`,
		);

	test("are not where a property that may be absent is not written", async () => {
		const pairs: [string, string][] = [
			["{ n: number }", "{ n: number; at?: Date }"],
			["{ n: number } | string", "{ n: number; length?: Date } | string"],
			["{ n: number }", "Partial<{ n: number; run(): void; at: Date }>"],
			["{ a: { n: number } }[]", "{ a: { n: number; at?: Date } }[]"],
			["{ a: { n: number } }", "Record<string, { n: number; at?: Date }>"],
			["Record<string, { n: number }>", "{ a: { n: number; at?: Date } }"],
			["{ n: number; run: () => void }", "{ n: number; run?: () => void }"],
			["{ n: number; at: undefined }", "{ n: number; at?: Date }"],
			["any", "{ at?: Date }"],
		];
		const names = pairs.map((p) => p.join(" → "));
		expect(
			await messagesOf(
				named(Object.fromEntries(pairs.map((p, i) => [names[i], pair(...p)]))),
			),
		).toEqual(each(names, []));
	});

	test("are where one that may be absent is written", async () => {
		const at = (path: string) => back(path, "Date");
		expect(
			await messagesOf(
				named({
					same: pair("{ at: Date }", "{ at?: Date }"),
					maybe: pair("{ at?: string }", "{ at?: Date }"),
					item: pair("{ at: Date }[]", "{ at?: Date }[]"),
					value: pair("{ a: { at: Date } }", "Record<string, { at?: Date }>"),
					record: pair("Record<string, Date>", "{ at?: Date }"),
					records: pair(
						"Record<string, { at: Date }>",
						"Record<string, { at?: Date }>",
					),
					second: pair(
						"{ a: { n: number }; b: { n: number; at: Date } }",
						"{ a: Item; b: Item }",
					),
				}),
			),
		).toEqual({
			same: at('"at"'),
			maybe: at('"at"'),
			item: at('"[].at"'),
			value: at('"[].at"'),
			record: at('"at"'),
			records: at('"[].at"'),
			second: at('"b.at"'),
		});
	});

	test("so is a promise's of itself", async () => {
		expect(
			await messagesOf(
				named({
					self: reads(
						"const data: Self = JSON.parse(ui.data.text);",
						"interface Self { then(use: (self: Self) => void): void }",
					),
				}),
			),
		).toEqual({ self: back('"then"', "function") });
	});

	test("a type in itself has none", async () => {
		expect(
			await messagesOf(
				named({
					tree: reads(
						"const data: Tree = JSON.parse(ui.data.text);",
						"interface Tree { n: number; children?: Tree[] }",
					),
					branded: reads(
						"const data: { n: number & { brand: true } } = JSON.parse(ui.data.text);",
					),
				}),
			),
		).toEqual({ tree: [], branded: [] });
	});
});

describe("data of another type than the script reads", () => {
	/** The template writes a value of one type, and its script reads it as one of another. */
	const pair = ([written, given]: [string, string]) =>
		writes(
			written,
			`interface ReadonlyTree { readonly name: string; readonly children: readonly ReadonlyTree[] }
interface Item { id: string & { brand: true }; at: Date }
interface Deep<T> { next: Deep<T[]>; at: Date }
interface List<T> { next: List<T[]>[]; at: Date }
interface Rec<T> { [k: string]: Rec<T[]> | Date }
interface Json<T> { toJSON(): Json<T[]> }
class Point { x = 1; at = new Date(); private y = 2; move() {} }
enum Level { Low = "low", High = "high" }`,
			`<script>
import { bind } from "starbind:NAME";
interface Tree { name: string; children: Tree[] }
interface Numbers { name: number; children: Numbers[] }
interface Deep<T> { next: Deep<T[]>; at: string }
interface List<T> { next: List<T[]>[]; at: string }
interface Rec<T> { [k: string]: Rec<T[]> | string }
interface One<T> { a: One<T[]> | string }
enum Level { Low = "low", High = "high" }
function read<T>() {
	const data: ${given} = JSON.parse(bind(document).data.text);
	return data;
}
</script>`,
		);
	const messagesOfPairs = (pairs: [string, string][]) =>
		messagesOf(
			named(Object.fromEntries(pairs.map((p) => [p.join(" → "), pair(p)]))),
		);
	const namesOf = (pairs: [string, string][]) =>
		pairs.map((p) => p.join(" → "));

	test("is not reported where JSON of the one may be of the other", async () => {
		const pairs: [string, string][] = [
			["{ list: readonly number[] }", "{ list: number[] }"],
			["{ note: string | undefined }", "{ note?: string }"],
			["{ note?: string }", "{ note?: string }"],
			["(string | undefined)[]", "(string | null)[]"],
			["{ at: Date }", "{ at: string }"],
			["Date[]", "string[]"],
			['readonly ["a", "b"]', "string[]"],
			["[Date, Date]", "[string, string]"],
			["Record<string, number>", "{ a: number }"],
			["Record<string, Date>", "{ a: string }"],
			["Record<string, Date>", "Record<string, string>"],
			["{ a: Date; b: Date }", "Record<string, string>"],
			["Record<number, Date>", "Record<number, string>"],
			["ReadonlyTree", "Tree"],
			["{ a: number }", "T"],
			["{ a: Date }", "T | { a: string }"],
			["{ a: Date }", "{ a: string } & T"],
			["{ a: Date } & { b: number }", "{ a: string; b: number }"],
			["{ at: Date; run: () => void }", "{ at: string }"],
			["{ at: Date; run: () => void }", "{ at: string; run?: string }"],
			["{ at: Date; run: () => void }", "Record<string, string>"],
			["(() => void)[]", "null[]"],
			["Point", "{ x: number; at: string }"],
			["Item", "{ id: string; at: string }"],
			["{ at: Date; id: string }", "{ at: string; id: string & { b: 1 } }"],
			["{ at: Date; level: Level }", "{ at: string; level: Level }"],
			['{ at: Date; level: "low" }', "{ at: string; level: Level }"],
			["Date[]", "{ length: number }"],
			["Date[]", "ArrayLike<string>"],
			["{ at: Date; e: Error }", "{ at: string; e: { a: 1 } }"],
			["Deep<number>", "Deep<number>"],
			["List<number>", "List<number>"],
			["Rec<number>", "Rec<number>"],
			["Rec<number>", "One<number>"],
			["Json<number>", "{ a: string }"],
			["{ a: Date }", "{ b: string } & T"],
			["{ a: 1 | Date }", "{ a: number | string }"],
			["Record<string, Date | undefined>", "{ a: string }"],
			["Record<string, number>", "{ [i: number]: string }"],
			["{ at: Date }", "{ at: string; note?: string }"],
			["{ at: Date; id: 1 }[]", "{ at: string; id: number; note?: string }[]"],
			["{ at: Date } | undefined", "{ at: string }"],
			["[number, Date]", "[number, string]"],
			["[number, Date][]", "[number, string][]"],
			["Date[]", "{ [n: number]: string; length: number; a?: string }"],
			["{ 0: Date; name: number }", "{ [i: number]: string }"],
			// Types of the library that JSON is not said to lose, whatever their names have in them.
			["{ q: URLSearchParams }", "{ q: URLSearchParams }"],
			["{ d: DOMStringMap }", "{ d: DOMStringMap }"],
			["{ d: MapIterator<number> }", "{ d: object }"],
			[
				'{ kind: "a" | "b"; at: Date }',
				'{ kind: "a"; at: string } | { kind: "b"; at: string } | null',
			],
			["any", "{ a: number }"],
			["{ a: unknown; at: Date }", "{ a: number; at: string }"],
			["{ a: object; at: Date }", "{ a: { b: 1 }; at: string }"],
			["Date[]", "Iterable<string>"],
			["[string, Date][]", "Iterable<readonly [string, string]> | null"],
			["string", '"a" | "b"'],
			["string", `\`a\${string}\``],
			[`\`a\${string}\``, '"ab"'],
			["Uppercase<string>", '"A"'],
			[`\`a\${string}\``, `\`\${string}b\``],
			["{ level: string }", "{ level: Level }"],
			["number", "1 | 2"],
			["{ on: boolean }", "{ on: true }"],
			// A list with properties of its own, which JSON has none of.
			["Date[] & { brand: true }", "string[]"],
			["readonly Date[] & { brand: true }", "readonly string[]"],
			["string[]", "string[] & { brand?: true }"],
			["Date[]", "string[] & { brand: true }"],
			["[Date, Date] & { brand: true }", "[string, string]"],
			[
				"{ s: String; n: Number; b: Boolean; at: Date }",
				"{ s: string; n: number; b: boolean; at: string }",
			],
			[
				"{ kind: string; at: Date }",
				'{ kind: "a"; at: string } | { kind: "b"; at: string }',
			],
		];
		expect(await messagesOfPairs(pairs)).toEqual(each(namesOf(pairs), []));
	});

	test("is reported where it is of none", async () => {
		const pairs: [string, string][] = [
			["{ n: number; }", "{ n: string; }"],
			["{ n: number; }", "{ s: string; }"],
			["{ note: string | undefined; }", "{ note: string; }"],
			["(string | undefined)[]", "string[]"],
			["{ at: Date; }", "{ at: number; }"],
			['readonly ["a", 1]', "string[]"],
			["[Date, number]", "[string, string]"],
			["Record<string, number>", "{ a: string; }"],
			["Record<number, number>", "{ a: number; }"],
			["Record<string, number>", "Record<string, string>"],
			["{ a: number; }", "Record<string, string>"],
			["Record<number, number>", "Record<number, string>"],
			[
				"Record<string, Record<string, string>>",
				"Record<string, Record<string, number>>",
			],
			["{ [k: string]: string; }", "Record<string, number>"],
			[
				"{ [k: string]: { [k: string]: string; }; }",
				"Record<string, Record<string, number>>",
			],
			["ReadonlyTree", "Numbers"],
			["{ a: number; }[]", "{ a: number; }"],
			["{ a: number; }", "{ a: number; }[]"],
			["{ a: number; } | null", "{ a: number; }"],
			["string", "number"],
			["{ a: number; }", "string"],
			["{ at: Date; run: () => void; }", "{ at: string; run: string; }"],
			["(() => void)[]", "string[]"],
			["{ at: Date; n: number; }", "{ at: string; n: string & { b: 1; }; }"],
			[
				'{ kind: "a" | "c"; at: Date; }',
				'{ kind: "a"; at: string; } | { kind: "b"; at: string; }',
			],
			["Date[]", "Iterable<number>"],
			["{ a: number; }", "Iterable<number>"],
			["string", "1 | 2"],
			['"c"', '"a" | "b"'],
			[`\`a\${string}\``, '"b"'],
			["{ length: number; }", "string"],
			["{ on: false; }", "{ on: true; }"],
			["number[] & { brand: true; }", "string[]"],
			["{ s: String; }", "{ s: number; }"],
			["boolean | null", "true"],
			["{ a: number; } | null", "{ a?: number | undefined; }"],
			["{ a: string; n: number; }", "Record<string, string>"],
			["Date[]", "{ length: number; a: string; }"],
			["{ [k: string]: any; }", "string[]"],
			["{ [k: string]: any; a: 1 | 2; }", "string"],
			// Its property is a symbol's, which a string index says nothing of.
			["{ [k: string]: any; }", "Iterable<number>"],
			["{ [k: string]: any; a: 1 | 2; }", "Iterable<number>"],
			["string", "{ length: 1; }"],
			[
				'[Date, "a" | "b"]',
				"{ length: 2; a: string; } | { length: 3; b: string; }",
			],
		];
		expect(await messagesOfPairs(pairs)).toEqual(
			Object.fromEntries(
				pairs.map(([written, given]) => [
					`${written} → ${given}`,
					[`the template writes ${written}, not ${given}.`],
				]),
			),
		);
	});

	test("is reported of what is nested ten deep, and not deeper", async () => {
		const nested = (depth: number, type: string): string =>
			depth === 0 ? type : `{ a: ${nested(depth - 1, type)}; }`;
		const found = await messagesOf(
			named({
				ten: pair([nested(10, "number"), nested(10, "string")]),
				eleven: pair([nested(11, "number"), nested(11, "string")]),
			}),
		);
		expect(found).toEqual({
			ten: [expect.stringMatching(/^the template writes /)],
			eleven: [],
		});
	});

	test("is not reported of a string where the project declares its toJSON, which JSON.stringify calls of no primitive but a bigint", async () => {
		expect(
			await reports({
				"string.d.ts": "interface String { toJSON(): number }",
				"A.astro": pair([
					"{ s: string; at: Date }",
					'{ s: "a"; at: string }',
				]).replace("NAME", "A"),
			}),
		).toEqual([]);
	});

	test("is not reported of what is written in an object or a list, read as just that", async () => {
		const template = (code: string, read: string) => `---
const at = null as unknown as Date;
const rows = [{ n: 1 }];
const map = new Map<string, Date>();
---
<script type="application/json" id="data" set:html={JSON.stringify(${code}).replaceAll("<", "\\\\u003c")} />
<script>
import { bind } from "starbind:NAME";
const { data } = bind(document);
${read}
</script>`;
		const as = (type: string) => `const read: ${type} = JSON.parse(data.text);`;
		const templates = {
			object: template(
				'{ kind: "bar", at }',
				as('{ kind: "bar" | "line"; at: string }'),
			),
			list: template('["a", "b"]', as('("a" | "b")[]')),
			flag: template("{ on: true }", as("{ on: true }")),
			mapped: template(
				'rows.map(({ n }) => ({ kind: "x", n }))',
				as('{ kind: "x"; n: number }[]'),
			),
			set: template("[at]", "new Set<string>(JSON.parse(data.text));"),
			map: template(
				"[...map]",
				"new Map<string, string>(JSON.parse(data.text));",
			),
		};
		expect(await messagesOf(named(templates))).toEqual(
			each(Object.keys(templates), []),
		);
	});

	test("is reported of what a generic function of the library returns", async () => {
		const template = (code: string, given: string) => `---
const rows = [{ key: "a", options: [{ id: "b", match: "c" }] }];
const data = ${code};
---
<script type="application/json" id="data" set:html={JSON.stringify(data).replaceAll("<", "\\\\u003c")} />
<script>
import { bind } from "starbind:NAME";
const data: ${given} = JSON.parse(bind(document).data.text);
</script>`;
		const inner = "Object.fromEntries(row.options.map((o) => [o.id, o.match]))";
		expect(
			await messagesOf(
				named({
					flat: template(
						"Object.fromEntries(rows.map((row) => [row.key, row.key]))",
						"Record<string, number>",
					),
					nested: template(
						`Object.fromEntries(rows.map((row) => [row.key, ${inner}]))`,
						"Record<string, Record<string, number>>",
					),
				}),
			),
		).toEqual({
			flat: [
				"the template writes { [k: string]: string; }, not Record<string, number>.",
			],
			nested: [
				"the template writes { [k: string]: { [k: string]: string; }; }, not Record<string, Record<string, number>>.",
			],
		});
	});

	test("is reported of what scriptJson writes, as of JSON.stringify", async () => {
		const template = (type: string, code: string) => `---
import { scriptJson, scriptJson as write } from "starbind/json";
const data = null as unknown as ${type};
const text = scriptJson(data);
---
<script type="application/json" id="data" set:html={${code}} />
<script>
import { bind } from "starbind:NAME";
const data: { s: string; } = JSON.parse(bind(document).data.text);
</script>`;
		const OTHER = "the template writes { n: number; }, not { s: string; }.";
		expect(
			await messagesOf(
				named({
					same: template("{ s: string }", "scriptJson(data)"),
					other: template("{ n: number }", "scriptJson(data)"),
					renamed: template("{ n: number }", "write(data)"),
					constant: template("{ n: number }", "text"),
					replaced: template(
						"{ n: number }",
						'scriptJson(data).replaceAll("&", "")',
					),
					lost: template("{ s: Set<string> }", "scriptJson(data)"),
				}),
			),
		).toEqual({
			same: [],
			other: [OTHER],
			renamed: [OTHER],
			constant: [OTHER],
			replaced: [OTHER],
			lost: ['"s" is a Set, which JSON writes as {}.'],
		});
	});

	test("says where each of two types of one name is from", async () => {
		expect(
			await reports({
				"Form.astro": `---
import type { Prices } from "./server";
const data = null as unknown as Prices;
---
<script type="application/json" id="data" set:html={JSON.stringify(data)} />
<script>
import { bind } from "starbind:Form";
import type { Prices } from "./client";
const data: Prices = JSON.parse(bind(document).data.text);
</script>`,
				"server.ts": "export interface Prices { a: number }",
				"client.ts": "export interface Prices { a: string }",
			}),
		).toEqual([
			'Form.astro:9: the template writes import("./server").Prices, not import("./client").Prices.',
		]);
	});

	test("is not reported where JSON loses a value of it, or JSON.parse never gives the type", async () => {
		expect(
			await messagesOf(
				named({
					lost: pair(["{ tags: Map<string, number> }", "{ tags: string }"]),
					never: pair(["{ at: number }", "{ at: Date }"]),
				}),
			),
		).toEqual({
			lost: ['"tags" is a Map, which JSON writes as {}.'],
			never: [
				'"at" is a Date in the script\'s type, which JSON.parse never gives back: write what JSON has for it on the server.',
			],
		});
	});

	test("compares each element of a name, and none whose data is no JSON expression", async () => {
		const element = (code: string) =>
			`<script type="application/json" id="data" set:html={${code}} />`;
		const template = (a: string, b: string) => `---
const own = (d: unknown) => JSON.stringify(d);
const text = null as unknown as { s: string; };
const number = null as unknown as { n: number; };
const flag = null as unknown as { b: boolean; };
---
{Astro.props.a ? ${element(a)} : ${element(b)}}
<script>
import { bind } from "starbind:NAME";
const data: { s: string; } = JSON.parse(bind(document).data.text);
</script>`;
		expect(
			await messagesOf(
				named({
					second: template("JSON.stringify(text)", "JSON.stringify(number)"),
					both: template("JSON.stringify(flag)", "JSON.stringify(number)"),
					same: template("JSON.stringify(number)", "JSON.stringify(number)"),
					own: template("own(number)", "JSON.stringify(number, null, 1)"),
				}),
			),
		).toEqual({
			second: ["the template writes { n: number; }, not { s: string; }."],
			both: [
				"the template writes { b: boolean; }, not { s: string; }.",
				"the template writes { n: number; }, not { s: string; }.",
			],
			same: ["the template writes { n: number; }, not { s: string; }."],
			own: [],
		});
	});
});

describe("ways to read the data of an element", () => {
	const OTHER = "the template writes { n: number; }, not Prices.";
	const read = (code: string) =>
		reads(
			code,
			"interface Prices { s: string }\ndeclare function use(prices: Prices): void;",
		);

	test("are followed to what the template writes", async () => {
		const codes = [
			"const { data } = bind(document); const read: Prices = JSON.parse(data.text);",
			"const { data: renamed } = bind(document); const read: Prices = JSON.parse(renamed.text);",
			"const { 'data': quoted } = ui; const read: Prices = JSON.parse(quoted.text);",
			"const text = ui.data.textContent; const read: Prices = JSON.parse(text);",
			"const element = ui.data; const read: Prices = JSON.parse(element.text);",
			"const element: HTMLElement = ui.data; const read: Prices = JSON.parse(element.textContent!);",
			"const read: Prices = JSON.parse(ui['data'].text);",
			"const read: Prices = JSON.parse((ui.data as HTMLScriptElement).text);",
			"const read: Prices = JSON.parse(ui.data?.textContent ?? 'null');",
			"const read: Prices = JSON.parse(ui.data!.textContent!);",
			"const read = JSON.parse(ui.data.text) as Prices;",
			"const read = JSON.parse(ui.data.text) satisfies Prices;",
			"const read = JSON.parse(ui.data.text) as unknown as Prices;",
			"const read = (JSON.parse(ui.data.text))! as Prices;",
			"const read = (JSON.parse(ui.data.text)) as unknown as Prices;",
			"const read: object = JSON.parse(ui.data.text) as Prices;",
			"use(JSON.parse(ui.data.text));",
			"let read: Prices; read = JSON.parse(ui.data.text);",
			"const read = (): Prices => JSON.parse(ui.data.text);",
			"function read({ data }: typeof ui): Prices { return JSON.parse(data.text); }",
			"async function read(): Promise<Prices> { return JSON.parse(ui.data.text); }",
			"const read: Prices = JSON.parse(ui.data.text) ?? { s: '' };",
		];
		expect(
			await messagesOf(
				named(Object.fromEntries(codes.map((c) => [c, read(c)]))),
			),
		).toEqual(each(codes, [OTHER]));
	});

	test("an element that may not be there, and one found by a value", async () => {
		const template = (element: string, code: string) => `---
const data = null as unknown as { n: number; };
---
${element}
<script>
import { bind } from "starbind:NAME";
const ui = bind(document);
const read: { s: string; } = JSON.parse(${code});
</script>`;
		const maybe = `{Astro.props.a && <script type="application/json" id="maybe" set:html={JSON.stringify(data)} />}`;
		const row = `{Astro.props.rows.map((r: string) => <script type="application/json" id={\`row-\${r}\`} set:html={JSON.stringify(data)} />)}`;
		const templates = {
			"?.": template(maybe, 'ui.maybe?.textContent ?? "null"'),
			"!": template(maybe, "ui.maybe!.text"),
			call: template(row, 'ui.row("a")!.textContent'),
			"call ?.": template(row, 'ui.row("a")?.text ?? "null"'),
		};
		expect(await messagesOf(named(templates))).toEqual(
			each(Object.keys(templates), [
				"the template writes { n: number; }, not { s: string; }.",
			]),
		);
	});

	test("each of two elements to what is written in it", async () => {
		const template = (a: string, b: string) => `---
const a = null as unknown as { n: number; };
const b = null as unknown as { s: string; };
---
<script type="application/json" id="a" set:html={JSON.stringify(a)} />
<script type="application/json" id="b" set:html={JSON.stringify(b)} />
<script>
import { bind } from "starbind:NAME";
const ui = bind(document);
const a: ${a} = JSON.parse(ui.a.text);
const b: ${b} = JSON.parse(ui.b.text);
</script>`;
		const N = "{ n: number; }";
		const S = "{ s: string; }";
		expect(
			await messagesOf(
				named({ own: template(N, S), exchanged: template(S, N) }),
			),
		).toEqual({
			own: [],
			exchanged: [
				`the template writes ${N}, not ${S}.`,
				`the template writes ${S}, not ${N}.`,
			],
		});
	});

	test("in another file, given the Refs", async () => {
		expect(
			await reports({
				"Form.astro": writes("{ n: number; }"),
				"read.ts": `import type { Refs } from "starbind:Form";
interface Prices { s: string }
export const read = (refs: Refs): Prices => JSON.parse(refs.data.text);
export const first = ({ data }: Refs) => (<Prices>JSON.parse(data.text)).s;`,
			}),
		).toEqual([`read.ts:3: ${OTHER}`, `read.ts:4: ${OTHER}`]);
	});
});

test("a check after another has the files as they are then, also once closed", async () => {
	const { folder, written, declarations } = await astro.handed({
		"Form.astro": writes("{ n: number; }"),
	});
	const read = (type: string) =>
		writeFile(
			path.join(folder, "read.ts"),
			`import type { Refs } from "starbind:Form";
import type { Prices } from "./types/prices";
export const read = (refs: Refs): Prices => JSON.parse(refs.data.text);
export type Other = ${type};`,
		);
	const prices = (type: string) =>
		writeFile(
			path.join(folder, "types/prices.ts"),
			`export type Prices = ${type};`,
		);
	await mkdir(path.join(folder, "types"));
	await writeFile(path.join(folder, "starbind.d.ts"), declarations);
	await writeFile(
		path.join(folder, "tsconfig.json"),
		JSON.stringify({
			extends: "astro/tsconfigs/strict",
			contentMappers: [
				{ package: "@astrojs/ts-content-mapper", extensions: [".astro"] },
			],
		}),
	);
	await read("1");
	await prices("{ s: string; }");
	const types = openTypes(
		typescript,
		folder,
		path.join(folder, "tsconfig.json"),
		ALL,
	);
	const messages = () => types.check(written).map(({ message }) => message);
	const OTHER = ["the template writes { n: number; }, not Prices."];
	try {
		expect(messages()).toEqual(OTHER);
		// Of a template that cannot be read now, nothing is known.
		expect(types.check([])).toEqual([]);
		await prices("{ n: number; }");
		expect(messages()).toEqual([]);
		await prices("{ n: string; }");
		expect(messages()).toEqual(OTHER);
		types.close();
		types.close();
		await prices("{ n: number; }");
		expect(messages()).toEqual([]);
	} finally {
		types.close();
	}
});

test("a template the tsconfig.json has not is not checked", async () => {
	const { folder, written } = await astro.handed({
		"Form.astro": writes("{ n: bigint; }"),
	});
	const tsconfig = path.join(folder, "tsconfig.json");
	await writeFile(tsconfig, JSON.stringify({ files: [], include: [] }));
	const types = openTypes(typescript, folder, tsconfig, ALL);
	try {
		expect(types.check(written)).toEqual([]);
	} finally {
		types.close();
	}
});
