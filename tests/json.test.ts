// What JSON a source writes, and whether it may end the `<script>` it is in.

import { parseSync } from "vite";
import { describe, expect, test } from "vitest";
import type { Node } from "../src/ast.ts";
import { jsonOf } from "../src/json.ts";

/**
 * An expression as JSON: whether it may end its `<script>`, and the code of its call; `constants`:
 * what the frontmatter declares.
 */
function read(code: string, constants = new Map<string, Node | null>()) {
	const { program } = parseSync("json.ts", code);
	const [statement] = program.body as unknown as Node[];
	const json = jsonOf(statement?.expression as Node, constants, []);
	return json && [json.json, code.slice(json.call.start, json.call.end)];
}

test("JSON may end its `<script>` where a value leaves `</script`, or `<!--` and `<script` after it, in it", () => {
	for (const replaces of [
		"",
		String.raw`.replace("<", "\\u003c")`,
		String.raw`.replace(/</, "\\u003c")`,
		String.raw`.replaceAll("</", "<\\/")`,
		'.replaceAll("<!--", "")',
		String.raw`.replace(/<\/script>/g, "")`,
		'.replaceAll("&", "")',
		'.replaceAll("<<", "")',
		// It throws as it renders.
		'.replaceAll(/</, "")',
		// Only from where the text starts, whichever order its flags are written in.
		'.replace(/</gy, "")',
		'.replace(/</yg, "")',
		'.replace(/</giy, "")',
		// What it writes for `<` has it.
		'.replaceAll("<", "$&")',
		// A class that matches two at once, and not one alone.
		String.raw`.replace(/[\q{\<\<}]/gv, "")`,
	])
		expect(read(`JSON.stringify(d)${replaces}`), replaces).toEqual([
			"unsafe",
			"JSON.stringify(d)",
		]);
});

test("JSON does not where each `<` is replaced by what has none", () => {
	for (const replaces of [
		'.replaceAll("<", "")',
		String.raw`.replace(/\x3c/g, "")`,
		String.raw`.replace(/\u003C/gu, "")`,
		String.raw`.replaceAll(/[&\]<]/g, "$1")`,
		'.replace(/[^a]/g, "")',
		'.replaceAll("&", "<").replaceAll("<", "").replaceAll("a", "b")',
	])
		expect(read(`JSON.stringify(d, null)${replaces}`), replaces).toEqual([
			"safe",
			"JSON.stringify(d, null)",
		]);
});

test("whether it does is not known where neither is certain", () => {
	for (const replaces of [
		String.raw`.replaceAll("</", "<\\/").replaceAll("<!--", "")`,
		'.replaceAll("<", "").replaceAll("a", "<")',
		'.replaceAll("<", by)',
		'.replaceAll(find, "")',
		'.replaceAll("<")',
		// A `<` only where something else is, or is not, beside it.
		'.replace(/(?<!a)</g, "")',
		'.replace(/<(?!b)/g, "")',
	])
		expect(read(`JSON.stringify(d)${replaces}`)?.[0], replaces).toBe("unknown");
});

test("JSON of a type TypeScript is told is JSON as it is without", () => {
	for (const code of [
		"<string>JSON.stringify(d)",
		"(JSON.stringify(d) as string)",
		"JSON.stringify(d)!",
		"JSON.stringify(d) satisfies string",
	])
		expect(read(code), code).toEqual(["unsafe", "JSON.stringify(d)"]);
});

describe("a call of `scriptJson`", () => {
	/** An expression as JSON, as `read` gives it, after an import that declares `name`. */
	const readAfter = (statement: string, name: string, code: string) => {
		const [declaration] = parseSync("json.ts", statement).program
			.body as unknown as Node[];
		return read(code, new Map([[name, declaration as Node]]));
	};

	test("is JSON that does not end its `<script>`, by the name it is imported as", () => {
		for (const [statement, name] of [
			['import { scriptJson } from "starbind/json";', "scriptJson"],
			['import { scriptJson as write } from "starbind/json";', "write"],
		] as const)
			expect(readAfter(statement, name, `${name}(d)`), statement).toEqual([
				"safe",
				`${name}(d)`,
			]);
	});

	test("may end it where a `.replace` after it writes a `<`", () => {
		const statement = 'import { scriptJson } from "starbind/json";';
		for (const [replace, json] of [
			['.replaceAll("a", "b")', "safe"],
			[String.raw`.replaceAll("\\u003c", "<")`, "unsafe"],
			['.replaceAll("u", "<")', "unknown"],
		] as const)
			expect(
				readAfter(statement, "scriptJson", `scriptJson(d)${replace}`)?.[0],
				replace,
			).toBe(json);
	});

	test("is not that of another function", () => {
		for (const [statement, name, code] of [
			['import { scriptJson } from "./json";', "scriptJson", "scriptJson(d)"],
			['import { other } from "starbind/json";', "other", "other(d)"],
			[
				'import scriptJson from "starbind/json";',
				"scriptJson",
				"scriptJson(d)",
			],
			['import * as json from "starbind/json";', "json", "json.scriptJson(d)"],
			[
				'import { scriptJson } from "starbind/json";',
				"scriptJson",
				"scriptJson",
			],
		] as const)
			expect(readAfter(statement, name, code), statement).toBeNull();
	});
});

test("other code is no JSON", () => {
	for (const code of [
		"d",
		"help(d)",
		"JSON.parse(d)",
		'JSON["stringify"](d)',
		"own.stringify(d)",
		"own().stringify(d)",
		"JSON.stringify(d).trim()",
		"JSON.stringify(d)?.trim()",
	])
		expect(read(code), code).toBeNull();
});
