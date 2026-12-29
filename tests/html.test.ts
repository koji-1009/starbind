// The tags of markup as the browser reads them (each case as Chromium reads it).

import { describe, expect, test } from "vitest";
import {
	endsScript,
	endTagStart,
	markupAt,
	nextTag,
	textEnd,
} from "../src/html.ts";

/** The tags of a text: names, end tags with a leading `/`. */
function tags(text: string, cdata = false): string[] {
	const found: string[] = [];
	let at = 0;
	for (;;) {
		const tag = nextTag(text, at, cdata);
		if (tag === null || typeof tag === "number") return found;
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
			start: 0,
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
		expect(nextTag("<a h= b>", 0, false)).toMatchObject({
			attrs: [{ name: "h", text: "b", start: 6 }],
		});
		// A quoted value ends at its quote, spaces included.
		expect(nextTag(`<a b='c d' e="f g">`, 0, false)).toMatchObject({
			attrs: [
				{ name: "b", text: "'c d'", start: 5 },
				{ name: "e", text: '"f g"', start: 13 },
			],
		});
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
		expect(nextTag("<a/>", 0, false)).toMatchObject({ selfClosing: true });
		expect(nextTag("<a / b>", 0, false)).toMatchObject({ selfClosing: false });
	});

	test("markup the text ends in, which what follows it may finish, is where it starts: a tag, a comment, a declaration, `<` and `</`", () => {
		expect(nextTag("a<b", 0, false)).toBe(1);
		expect(nextTag("<i><a b", 0, false)).toMatchObject({ name: "i" });
		expect(nextTag("<i><a b", 3, false)).toBe(3);
		expect(nextTag(`<a b="c>`, 0, false)).toBe(0);
		expect(nextTag("<a b=c", 0, false)).toBe(0);
		expect(nextTag("a<!-- <i>", 0, false)).toBe(1);
		expect(nextTag("<!---->a<!--", 0, false)).toBe(8);
		expect(nextTag("a<!x", 0, false)).toBe(1);
		expect(nextTag("a<!", 0, false)).toBe(1);
		expect(nextTag("a<?x", 0, false)).toBe(1);
		expect(nextTag("a</ x", 0, false)).toBe(1);
		expect(nextTag("a</", 0, false)).toBe(1);
		expect(nextTag("a<", 0, false)).toBe(1);
		expect(nextTag("a<![CDATA[<p>", 0, true)).toBe(1);
		// `<` before anything but a letter is text, which ends nothing.
		expect(nextTag("a<3", 0, false)).toBe(null);
	});
});

describe("markupAt", () => {
	test("the markup at a `<`: a tag; else where the text after it starts; null when the text ends in it", () => {
		expect(markupAt("<a b>c", 0, false)).toMatchObject({ name: "a", next: 5 });
		expect(markupAt("<!-->c", 0, false)).toBe(5);
		expect(markupAt("<!-- a -->c", 0, false)).toBe(10);
		expect(markupAt("<?x>c", 0, false)).toBe(4);
		expect(markupAt("</ x>c", 0, false)).toBe(5);
		expect(markupAt("<3", 0, false)).toBe(1);
		expect(markupAt("<!-- a", 0, false)).toBe(null);
		expect(markupAt("<a b='>", 0, false)).toBe(null);
	});
});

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

describe("textEnd", () => {
	test("text content ends at the element's end tag, in any case", () => {
		expect(textEnd("a</textareax></TEXTAREA >", 0, "textarea")).toBe(13);
		expect(textEnd("a</textarea", 0, "textarea")).toBe(11);
	});

	test("<plaintext> has no end tag", () => {
		expect(textEnd("a</plaintext>", 0, "plaintext")).toBe(13);
	});
});

describe("endTagStart", () => {
	test("where an end tag the text ends in may start, which what follows it may finish", () => {
		expect(endTagStart("a<", 0, "textarea")).toBe(1);
		expect(endTagStart("a</TEXT", 0, "textarea")).toBe(1);
		expect(endTagStart("a</textarea", 0, "textarea")).toBe(1);
		expect(endTagStart("a</textx", 0, "textarea")).toBe(null);
		expect(endTagStart("a</textarea ", 0, "textarea")).toBe(null);
		expect(endTagStart("a", 0, "textarea")).toBe(null);
		// Before where the text starts, none.
		expect(endTagStart("</te", 1, "textarea")).toBe(null);
		expect(endTagStart("a</plaintext", 0, "plaintext")).toBe(null);
	});
});
