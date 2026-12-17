// A .astro template → its bindings: the elements with an id, and what is wrong with them.

import { parse } from "@astrojs/compiler-rs";
import { resolveDomType, toCamelCaseIdentifier } from "./dom-types.ts";
import {
	end,
	holdsText,
	isTemplate,
	nextTag,
	type OpenElements,
	start,
	textEnd,
} from "./html.ts";

export interface ElementBinding {
	propName: string;
	/** The id the browser reads, which names the binding. */
	id: string;
	tagNames: string[];
	domTypes: string[];
	isNullable: boolean;
}

export interface BindingDiagnostic {
	message: string;
	/** The line of the template it is about, from 1. */
	line: number;
}

export interface ParsedAstroBindings {
	bindings: ElementBinding[];
	diagnostics: BindingDiagnostic[];
}

/** An ESTree node as the compiler's JSON gives it. */
interface AstNode {
	type: string;
	[key: string]: unknown;
}

function isNode(value: unknown): value is AstNode {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as { type?: unknown }).type === "string"
	);
}

/** An expression without the parentheses around it. */
function unwrap(node: unknown): unknown {
	let inner = node;
	while (isNode(inner) && inner.type === "ParenthesizedExpression")
		inner = inner.expression;
	return inner;
}

/**
 * The name of a JSX tag or attribute: `a`, `A.B`. The compiler gives every other name,
 * `xlink:href` and `set:html` included, as one `JSXIdentifier`.
 */
function getJsxName(node: AstNode): string {
	return node.type === "JSXMemberExpression"
		? `${getJsxName(node.object as AstNode)}.${getJsxName(node.property as AstNode)}`
		: (node.name as string);
}

/** An attribute value that is a static string. */
interface StaticValue {
	/** The value as written: `x` in `a="x"` or `a={"x"}`. */
	value: string;
	/** Whether it is written in HTML (`a="x"`, `a=x`): `a={"x"}` is not, and Astro escapes it. */
	html: boolean;
	/** Its text in the template: `"x"`, `{"x"}`. */
	text: string;
	/** Where in the template it starts. */
	start: number;
}

/** The value of an attribute written in HTML, without its quotes. */
function unquote(text: string): string {
	return /^["']/.test(text) ? text.slice(1, -1) : text;
}

/** The browser's input stream reads CR and CRLF as LF, and NUL in an attribute as U+FFFD. */
function asRead(text: string): string {
	return text.replace(/\r\n?/g, "\n").replaceAll("\0", "\uFFFD");
}

function isComponentTag(tagName: string): boolean {
	return /^[A-Z]/.test(tagName) || tagName.includes(".");
}

/** Astro directives that replace an element's children. */
const CONTENT_DIRECTIVES = new Set(["set:html", "set:text"]);

/** Where in the template an element is. */
interface Context {
	/** Whether the element may be absent at run time: in `{…}`, a component's or a slot's children. */
	conditional: boolean;
}

/**
 * The sets of elements the browser's parser may have open at a point of the template: one,
 * unless what renders before it may or may not close SVG or MathML.
 */
type States = OpenElements[];

function distinct(states: States): States {
	const byKey = new Map<string, OpenElements>();
	for (const open of states) {
		const key = open.map((e) => `${e.ns}:${e.tag}:${e.takes}`).join(" ");
		if (!byKey.has(key)) byKey.set(key, open);
	}
	return [...byKey.values()];
}

/** One element with an id, before elements with the same id are merged. */
interface Occurrence {
	id: string;
	/** The id's text in the template, which a diagnostic quotes. */
	text: string;
	propName: string;
	tagName: string;
	domTypes: string[];
	conditional: boolean;
	start: number;
}

export function parseAstroBindings(source: string): ParsedAstroBindings {
	// A template the compiler cannot read is Astro's to report: it compiles every file.
	const { ast } = parse(source);
	const errors = new Map<string, BindingDiagnostic>();
	/** A diagnostic about the text at an offset, which counts UTF-16 code units, as a string does. */
	const error = (message: string, at: number) =>
		errors.set(`${at} ${message}`, {
			message,
			line: source.slice(0, at).split("\n").length,
		});

	const occurrences: Occurrence[] = [];

	/** The value of an attribute that is a static string, else null. */
	function readValue(attr: AstNode): StaticValue | null {
		const value = attr.value;
		if (!isNode(value)) return null;
		const at = value.start as number;
		const text = source.slice(at, value.end as number);
		if (value.type === "Literal")
			return { value: unquote(text), html: true, text, start: at };
		const expression = value.expression as AstNode;
		if (expression.type === "Literal" && typeof expression.value === "string")
			return { value: expression.value, html: false, text, start: at };
		return null;
	}

	function readId(
		written: StaticValue,
		tagName: string,
		domTypes: string[],
		conditional: boolean,
	): void {
		const value = asRead(written.value);
		const propName = toCamelCaseIdentifier(value);
		if (propName === "") {
			error(
				`\`id="${value}"\` on <${tagName}> has no letter or digit to name it by.`,
				written.start,
			);
			return;
		}
		// In HTML, `&` may start a character reference, which the browser reads.
		if (written.html && value.includes("&")) {
			error(
				`\`id="${value}"\` on <${tagName}> has \`&\`, which the browser may read as a character reference: write the id as \`id={"…"}\`.`,
				written.start,
			);
			return;
		}
		occurrences.push({
			id: value,
			text: written.text,
			propName,
			tagName,
			domTypes,
			conditional,
			start: written.start,
		});
	}

	/** Markup Astro renders as written (`is:raw`), from `from` to `to`, read as the browser does. */
	function visitMarkup(
		from: number,
		to: number,
		ctx: Context,
		states: States,
	): States {
		const text = source.slice(0, to);
		const found = new Map<
			number,
			{ id: StaticValue; tagName: string; domTypes: Set<string>; times: number }
		>();
		const after: States = [];
		for (const state of states) {
			let open = state;
			let at = from;
			for (;;) {
				const current = open.at(-1);
				const tag = nextTag(
					text,
					at,
					current !== undefined && current.ns !== "html",
				);
				if (tag === null) break;
				at = tag.next;
				if (tag.isEnd) {
					open = end(open, tag.name);
					continue;
				}
				const values = new Map<string, string | null>(
					tag.attrs.map((a) => [
						a.name,
						a.text === null ? null : unquote(a.text),
					]),
				);
				const inDocument = !open.some(isTemplate);
				const placed = start(open, tag.name, values, tag.selfClosing);
				open = placed.open;
				const id = tag.attrs.find((a) => a.name === "id");
				if (inDocument && id !== undefined && id.text !== null) {
					const element = found.get(id.start) ?? {
						id: {
							value: unquote(id.text),
							html: true,
							text: id.text,
							start: id.start,
						},
						tagName: tag.name,
						domTypes: new Set<string>(),
						times: 0,
					};
					element.domTypes.add(resolveDomType(placed.tag, placed.ns));
					element.times++;
					found.set(id.start, element);
				}
				if (holdsText(placed)) at = textEnd(text, at, placed.tag);
			}
			after.push(open);
		}
		for (const [, element] of [...found].sort(([a], [b]) => a - b))
			readId(
				element.id,
				element.tagName,
				[...element.domTypes],
				ctx.conditional || element.times < states.length,
			);
		return distinct(after);
	}

	function visitElement(node: AstNode, ctx: Context, states: States): States {
		const opening = node.openingElement as AstNode;
		const tagName = getJsxName(opening.name as AstNode);
		// Astro processes <script> and <style> itself.
		if (tagName === "script" || tagName === "style") return states;
		const allAttrs = opening.attributes as AstNode[];
		// A JSXSpreadAttribute (`{...props}`) names nothing to bind.
		const attrs = allAttrs.filter((a) => a.type === "JSXAttribute");
		const names = attrs.map((a) => getJsxName(a.name as AstNode));
		const closing = node.closingElement as AstNode | null;
		const visitChildren = (c: Context, s: States) =>
			!names.includes("is:raw")
				? visit(node.children, c, s)
				: closing === null
					? s
					: visitMarkup(opening.end as number, closing.start as number, c, s);

		// Astro renders set:html and set:text in place of the children of an element, a
		// component or <Fragment>, but not of a <slot>.
		const rendersChildren = !names.some((n) => CONTENT_DIRECTIVES.has(n));

		// A component renders its children only where and if it has a <slot>, and the markup
		// in its props where and if it chooses; a <slot> renders its own children when nothing
		// fills it, and <Fragment> always. `<slot is:inline>` is an element.
		if (tagName === "Fragment")
			return rendersChildren ? visitChildren(ctx, states) : states;
		if (tagName === "slot" && !names.includes("is:inline"))
			return visitOptional(
				(s) => visitChildren({ conditional: true }, s),
				states,
			);
		if (isComponentTag(tagName))
			return visitOptional((s) => {
				const afterProps = visit(allAttrs, { conditional: true }, s);
				return rendersChildren
					? visitChildren({ conditional: true }, afterProps)
					: afterProps;
			}, states);

		// Attribute names are not case-sensitive, and the first of a name is the one kept.
		const byName = new Map<string, AstNode>();
		for (const [i, attr] of attrs.entries()) {
			const name = (names[i] as string).toLowerCase();
			if (!byName.has(name)) byName.set(name, attr);
		}
		const values = new Map<string, string | null>(
			[...byName].map(([name, attr]) => [name, readValue(attr)?.value ?? null]),
		);
		const tag = tagName.toLowerCase();
		const placed = states.map((s) => start(s, tag, values, false));

		// A spread before the id may render an id of its own, which the browser keeps.
		const idAttr = byName.get("id");
		const id = idAttr === undefined ? null : readValue(idAttr);
		if (
			id !== null &&
			!allAttrs
				.slice(0, allAttrs.indexOf(idAttr as AstNode))
				.some((a) => a.type === "JSXSpreadAttribute")
		)
			readId(
				id,
				tagName,
				[...new Set(placed.map((p) => resolveDomType(p.tag, p.ns)))],
				ctx.conditional,
			);

		// The browser makes no elements of text content, nor puts a <template>'s in the document.
		const parsed = placed.filter(
			(p) => rendersChildren && !holdsText(p) && !isTemplate(p),
		);
		const skipped = placed.filter((p) => !parsed.includes(p));
		const after =
			parsed.length === 0
				? []
				: visitChildren(
						{ conditional: ctx.conditional || skipped.length > 0 },
						parsed.map((p) => p.open),
					);
		return distinct(
			[...after, ...skipped.map((p) => p.open)].map((s) => end(s, tag)),
		);
	}

	/**
	 * Content rendered any number of times, none included. Each time it closes only elements
	 * open before it, so the states repeat within as many times as there are such elements;
	 * the bound also ends markup in `is:raw` that leaves elements open each time.
	 */
	function visitOptional(
		visitContent: (states: States) => States,
		states: States,
	): States {
		let all = states;
		const bound = states.reduce((n, open) => n + open.length + 1, 0);
		for (let times = 0; times < bound; times++) {
			const next = distinct([...all, ...visitContent(all)]);
			if (next.length === all.length) break;
			all = next;
		}
		return all;
	}

	/**
	 * `{test ? a : b}`: exactly one branch renders, so an id that each branch always renders
	 * is always rendered. Any other element of a branch may be absent.
	 */
	function visitTernary(node: AstNode, ctx: Context, states: States): States {
		const before = visitOptional(
			(s) => visit(node.test, { conditional: true }, s),
			states,
		);
		const start = occurrences.length;
		const afterFirst = visitBranch(node.consequent, ctx, before);
		const first = occurrences.splice(start);
		const afterSecond = visitBranch(node.alternate, ctx, before);
		const second = occurrences.splice(start);

		const always = (list: Occurrence[]) =>
			new Set(list.filter((o) => !o.conditional).map((o) => o.id));
		const inFirst = always(first);
		const inSecond = always(second);
		for (const o of [...first, ...second])
			if (!inFirst.has(o.id) || !inSecond.has(o.id)) o.conditional = true;
		occurrences.push(...first, ...second);
		return distinct([...afterFirst, ...afterSecond]);
	}

	/**
	 * An expression that renders: `{…}` or a branch of a ternary. It always renders the element
	 * it is, or a ternary's; anything else may render nothing, or many times.
	 */
	function visitBranch(node: unknown, ctx: Context, states: States): States {
		const branch = unwrap(node) as AstNode;
		if (branch.type === "ConditionalExpression")
			return visitTernary(branch, ctx, states);
		if (branch.type === "JSXElement" || branch.type === "JSXFragment")
			return visit(branch, ctx, states);
		return visitOptional(
			(s) => visit(branch, { conditional: true }, s),
			states,
		);
	}

	function visit(node: unknown, ctx: Context, states: States): States {
		if (Array.isArray(node))
			return node.reduce((s: States, child) => visit(child, ctx, s), states);
		if (!isNode(node)) return states;
		switch (node.type) {
			case "JSXElement":
				return visitElement(node, ctx, states);
			case "JSXExpressionContainer":
				// `{…}` renders what its expression is, as a branch of a ternary does.
				return visitBranch(node.expression, ctx, states);
			default:
				return Object.values(node).reduce(
					(s: States, value) => visit(value, ctx, s),
					states,
				);
		}
	}

	visit((ast as AstNode).body, { conditional: false }, [[]]);

	const bindings = new Map<
		string,
		{ binding: ElementBinding; first: Occurrence }
	>();
	for (const o of occurrences) {
		const { propName } = o;
		const merged = bindings.get(propName);
		if (merged === undefined) {
			bindings.set(propName, {
				binding: {
					propName,
					id: o.id,
					tagNames: [o.tagName],
					domTypes: [...o.domTypes],
					isNullable: o.conditional,
				},
				first: o,
			});
			continue;
		}
		const { binding: existing, first } = merged;
		if (first.id !== o.id) {
			error(
				`ids ${first.text} and ${o.text} collide on "${propName}".`,
				o.start,
			);
			continue;
		}
		// Required when any of its elements is always rendered.
		existing.isNullable &&= o.conditional;
		if (!existing.tagNames.includes(o.tagName))
			existing.tagNames.push(o.tagName);
		for (const domType of o.domTypes)
			if (!existing.domTypes.includes(domType)) existing.domTypes.push(domType);
	}

	return {
		bindings: [...bindings.values()].map((m) => m.binding),
		diagnostics: [...errors.values()],
	};
}
