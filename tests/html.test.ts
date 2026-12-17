// The tags of markup as the browser reads them (each case as Chromium reads it).

import { describe, expect, test } from "vitest";
import { nextTag, textEnd } from "../src/html.ts";

/** The tags of a text: names, end tags with a leading `/`. */
function tags(text: string, cdata = false): string[] {
	const found: string[] = [];
	let at = 0;
	for (;;) {
		const tag = nextTag(text, at, cdata);
		if (tag === null) return found;
		found.push(tag.isEnd ? `/${tag.name}` : tag.name);
		at = tag.next;
	}
}

describe("nextTag", () => {
	test("reads tag names in lower case, end tags included", () => {
		expect(tags("a<P>b<DIV\n/></DIV >")).toEqual(["p", "div", "/div"]);
	});

	test("skips comments, `<!-->` and `<!--->` included, which end at `-->` or `--!>`", () => {
		expect(tags("<!--><i><!---><b><!-- --!><u><!-- <s> --><em>")).toEqual([
			"i",
			"b",
			"u",
			"em",
		]);
		expect(tags("<!--!><i>")).toEqual([]);
		expect(tags("<!-- <i>")).toEqual([]);
	});

	test("skips doctypes and other markup declarations up to `>`, and CDATA sections where they exist", () => {
		expect(tags("<!doctype html><![CDATA[a>b<p>]]>")).toEqual(["p"]);
		expect(tags("<!x <i>><b>")).toEqual(["b"]);
		expect(tags("<![CDATA[a>b<p>]]><i>", true)).toEqual(["i"]);
		expect(tags("a]]><![CDATA[<p>]]><i>", true)).toEqual(["i"]);
		expect(tags("<!x><i>", true)).toEqual(["i"]);
		expect(tags("<![CDATA[<p>", true)).toEqual([]);
	});

	test("`<` before anything but a letter is text, `</` and `<?` start a comment up to `>`, and `</>` is dropped", () => {
		expect(tags("<?x><i></><b></ x><u>a<3<s></")).toEqual(["i", "b", "u", "s"]);
		expect(tags("<?x <i>><b></ <u>><s>")).toEqual(["b", "s"]);
		expect(tags("</ x")).toEqual([]);
	});

	test("reads the first attribute of each name, its value as written", () => {
		expect(
			nextTag(`<a b=1 c='2'\td="3" e = "4" f g/ ID=5 id=6 =i h=>`, 0, false),
		).toEqual({
			name: "a",
			isEnd: false,
			attrs: [
				{ name: "b", text: "1", start: 5 },
				{ name: "c", text: "'2'", start: 9 },
				{ name: "d", text: '"3"', start: 15 },
				{ name: "e", text: '"4"', start: 23 },
				{ name: "f", text: null, start: 27 },
				{ name: "g", text: null, start: 29 },
				{ name: "id", text: "5", start: 35 },
				{ name: "=i", text: null, start: 42 },
				{ name: "h", text: "", start: 47 },
			],
			selfClosing: false,
			next: 48,
		});
		// Spaces after `=` come before the value.
		expect(nextTag("<a h= b>", 0, false)?.attrs).toEqual([
			{ name: "h", text: "b", start: 6 },
		]);
		// A quoted value ends at its quote, spaces included.
		expect(nextTag(`<a b='c d' e="f g">`, 0, false)?.attrs).toEqual([
			{ name: "b", text: "'c d'", start: 5 },
			{ name: "e", text: '"f g"', start: 13 },
		]);
	});

	test("space, LF, tab, FF and CR separate a tag's name and attributes", () => {
		expect(nextTag("<a\fb\rc\td\ne f>", 0, false)).toMatchObject({
			name: "a",
			attrs: [
				{ name: "b", text: null, start: 3 },
				{ name: "c", text: null, start: 5 },
				{ name: "d", text: null, start: 7 },
				{ name: "e", text: null, start: 9 },
				{ name: "f", text: null, start: 11 },
			],
		});
	});

	test("a tag is self-closing when `/` is right before `>`", () => {
		expect(nextTag("<a/>", 0, false)?.selfClosing).toBe(true);
		expect(nextTag("<a / b>", 0, false)?.selfClosing).toBe(false);
	});

	test("a tag the text ends in is no tag", () => {
		expect(tags("<a")).toEqual([]);
		expect(tags("<a b")).toEqual([]);
		expect(tags(`<a b="c>`)).toEqual([]);
		expect(tags("<a b=c")).toEqual([]);
	});
});

describe("textEnd", () => {
	test("text content ends at the element's end tag, in any case", () => {
		expect(textEnd("a</textareax></TEXTAREA >", 0, "textarea")).toBe(13);
		expect(textEnd("a</textarea", 0, "textarea")).toBe(11);
	});

	test("<plaintext> has no end tag", () => {
		expect(textEnd("a</plaintext>", 0, "plaintext")).toBe(13);
	});
});
