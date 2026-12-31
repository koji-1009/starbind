// What scriptJson writes: the JSON of a value, which ends no `<script>`.

import { expect, test } from "vitest";
import { endsScript } from "../src/html.ts";
import { scriptJson } from "../src/script-json.ts";

test("is the JSON of the value, with each `<` escaped", () => {
	expect(scriptJson({ html: "<b></b>", n: [1, null] })).toBe(
		String.raw`{"html":"\u003cb>\u003c/b>","n":[1,null]}`,
	);
});

test("ends no `<script>`, and is parsed as the value", () => {
	const value = ["</script>", "<!-- <script>", { "</SCRIPT >": "\\u003c <" }];
	expect(endsScript(JSON.stringify(value))).toBe(true);
	expect(endsScript(scriptJson(value))).toBe(false);
	expect(JSON.parse(scriptJson(value))).toEqual(value);
});

test("throws of a value that has no JSON", () => {
	expect(() => scriptJson(undefined)).toThrow(TypeError);
	expect(() => scriptJson(1n)).toThrow(TypeError);
});
