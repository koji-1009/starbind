import { describe, expect, test } from "vitest";
import { resolveDomType, toCamelCaseIdentifier } from "../src/dom-types.ts";

describe("resolveDomType", () => {
	test("in HTML, looks the tag up in the HTML maps, else HTMLElement", () => {
		expect(resolveDomType("select", "html")).toBe(
			'(HTMLElementTagNameMap extends { "select": infer E } ? E : HTMLElementDeprecatedTagNameMap extends { "select": infer E } ? E : HTMLElement)',
		);
	});

	test("in SVG, looks it up in the SVG map, else SVGElement", () => {
		expect(resolveDomType("a", "svg")).toBe(
			'(SVGElementTagNameMap extends { "a": infer E } ? E : SVGElement)',
		);
	});

	test("in MathML, looks it up in the MathML map, else MathMLElement", () => {
		expect(resolveDomType("mi", "mathml")).toBe(
			'(MathMLElementTagNameMap extends { "mi": infer E } ? E : MathMLElement)',
		);
	});
});

describe("toCamelCaseIdentifier", () => {
	test("kebab-case and snake_case become camelCase", () => {
		expect(toCamelCaseIdentifier("plan-type")).toBe("planType");
		expect(toCamelCaseIdentifier(" company__name-input ")).toBe(
			"companyNameInput",
		);
	});

	test("any character an identifier cannot hold separates words", () => {
		expect(toCamelCaseIdentifier("a b.c:d")).toBe("aBCD");
		expect(toCamelCaseIdentifier("-名前")).toBe("名前");
		expect(toCamelCaseIdentifier("--")).toBe("");
	});

	test("an id with no letter or digit has no name: an identifier character alone is not enough", () => {
		expect(toCamelCaseIdentifier("‿")).toBe("");
	});

	test("a character an identifier cannot start with, such as a digit, is prefixed with _", () => {
		expect(toCamelCaseIdentifier("2nd-step")).toBe("_2ndStep");
		expect(toCamelCaseIdentifier("٣abc")).toBe("_٣abc");
		expect(toCamelCaseIdentifier("‿a")).toBe("_‿a");
	});
});
