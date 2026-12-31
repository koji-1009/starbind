// `starbind/json`: what a template calls to write JSON for its script. starbind knows a call of it by
// its import (src/json.ts).

/**
 * The JSON of a value, for the `set:html` of a `<script type="application/json">`. Nothing in it
 * ends the `<script>`: each `<` is written `\u003c`, which `JSON.parse` reads as `<`.
 *
 * It throws on a value that has no JSON: `undefined`, a function, a symbol or a `bigint`.
 */
export function scriptJson(value: unknown): string {
	return JSON.stringify(value).replaceAll("<", "\\u003c");
}
