// What JSON a source writes, and whether it may end the `<script>` it is in.

import { parseSync } from "vite";
import { expect, test } from "vitest";
import { endsScript, jsonOf } from "../src/json.ts";
import type { Node } from "../src/realm.ts";

/** An expression as JSON: whether it may end its `<script>`, and the code of its call. */
function read(code: string) {
	const { program } = parseSync("json.ts", code);
	const [statement] = program.body as unknown as Node[];
	const json = jsonOf(statement?.expression as Node, new Map(), []);
	return json && [json.json, code.slice(json.call.start, json.call.end)];
}

test("a text ends its `<script>`, or keeps it open, where Chromium reads it so", () => {
	for (const text of [
		"</script>",
		"</SCRIPT\t",
		"</script/",
		"<!-- </script>",
		"<!-- <script>",
		"<!--<ScRiPt/",
		"<!-- <script> --> <!-- <script>",
		"<!-- <script> </script> <script>",
		"<!-- <script> </script> </script>",
		"<!-- <script> <!-- -- > ->",
	])
		expect(endsScript(text), text).toBe(true);
	for (const text of [
		"",
		"</scripty>",
		"</ script>",
		"<script>",
		"<!-- a",
		"<!-- <script> </script>",
		"<!-- <script> </script> -->",
		"<!-- a --> <script>",
		"<!--> <script>",
		"<!---> <script>",
		"<!-- <script> -->",
		"<!-- <script",
		"<!-- <scripty>",
		"<script> <!--",
	])
		expect(endsScript(text), text).toBe(false);
});

test("JSON may end its `<script>` where a value leaves `</script`, or `<!--` and `<script` after it, in it", () => {
	for (const replaces of [
		"",
		String.raw`.replace("<", "\\u003c")`,
		String.raw`.replace(/</, "\\u003c")`,
		String.raw`.replaceAll("</", "<\\/")`,
		'.replaceAll("<!--", "")',
		String.raw`.replace(/<\/script>/g, "")`,
		'.replaceAll("&", "")',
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
	])
		expect(read(`JSON.stringify(d)${replaces}`)?.[0], replaces).toBe("unknown");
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
