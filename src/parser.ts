// A .astro template → its bindings: the elements with an id, and what is wrong with them.

import { parse } from "@astrojs/compiler-rs";
import { resolveDomType, toCamelCaseIdentifier } from "./dom-types.ts";
import {
	type AstNode,
	componentOf,
	evaluateId,
	frontmatterScope,
	isNode,
	type ModuleReader,
	type ModuleSource,
	type Scope,
} from "./evaluate.ts";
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
	/**
	 * The id the browser reads: its text, around the values passed at run time to a binding
	 * whose id is set then. One more item than `params`: one, for an id known at build time.
	 */
	parts: string[];
	/** The names of the values the binding's function is passed; none for a binding known at build time. */
	params: string[];
	tagNames: string[];
	domTypes: string[];
	isNullable: boolean;
}

export interface BindingDiagnostic {
	message: string;
	/** The line of the template it is about, from 1. */
	line: number;
}

/** An element with an id known at build time that a template always renders. */
export interface RenderedId {
	id: string;
	tagName: string;
	line: number;
}

/** A component a template always renders, and the markup it passes to each of its slots. */
export interface RenderedComponent {
	/** Its tag: `Card`, `UI.Card`. */
	name: string;
	line: number;
	/** By slot name, `default` for children without `slot`. */
	slots: Map<string, Rendered>;
}

/**
 * What a template, or the markup it passes to a slot, renders whenever it renders: the
 * elements with an id known at build time, the components, and its own `<slot>`s, by name.
 */
export interface Rendered {
	ids: RenderedId[];
	components: RenderedComponent[];
	slots: { name: string; line: number }[];
}

export interface ParsedAstroBindings {
	bindings: ElementBinding[];
	diagnostics: BindingDiagnostic[];
	rendered: Rendered;
	/** The module of the component a tag of `rendered` names, as the frontmatter imports it. */
	componentOf: (tag: string) => ModuleSource | null;
}

function renderedNothing(): Rendered {
	return { ids: [], components: [], slots: [] };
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

/** The first attribute of an element with a name; a spread (`{...props}`) names none. */
function attributeNamed(opening: AstNode, name: string): AstNode | undefined {
	return (opening.attributes as AstNode[]).find(
		(a) => a.type === "JSXAttribute" && getJsxName(a.name as AstNode) === name,
	);
}

/** An attribute's value: text, and for an expression, the values it leaves to run time. */
interface WrittenValue {
	/** The text as written in HTML (`x` in `a="x"`), or as an expression evaluates (`a={X}`). */
	parts: string[];
	/** The names of the values an expression leaves to run time, between `parts`. */
	params: string[];
	/** Whether it is written in HTML (`a="x"`, `a=x`): `a={…}` is not, and Astro escapes it. */
	html: boolean;
	/** Its text in the template: `"x"`, `{"x"}`. */
	text: string;
	/** Where in the template it starts. */
	start: number;
}

/** A value's text when it is known at build time; else null. */
function knownText(value: WrittenValue | null): string | null {
	return value?.params.length === 0 ? (value.parts[0] as string) : null;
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
	/** The names functions and classes around the element declare, which hide the frontmatter's. */
	shadowed: ReadonlySet<string>;
	/** The outermost ternary around the element, by the order it is visited in; null outside any. */
	ternary: number | null;
	/** What the element is rendered with: the template, or the markup passed to a slot. */
	owner: Rendered;
	/** Whether the element renders whenever its owner does: in no `{…}`, slot fallback or text. */
	certain: boolean;
}

/** Content that may render any number of times, none included: never certain. */
function optional(ctx: Context): Context {
	return { ...ctx, conditional: true, certain: false };
}

/**
 * HTML elements the browser drops, or merges into one it has, depending on the elements open
 * around them (`<tr>` outside a table, `<form>` in a form, a second `<body>`), which include
 * those of the page the component is placed in.
 */
const DROPPABLE = new Set(
	"html head body form select caption col colgroup tbody thead tfoot tr td th frame frameset".split(
		" ",
	),
);

/** The names a binding pattern declares: `a`, `{ a, b: [c, ...d] = [] }`, `private a`. */
function patternNames(pattern: unknown, names: Set<string>): void {
	// Null in an array pattern's hole, and for a `catch` or function without one.
	if (!isNode(pattern)) return;
	switch (pattern.type) {
		case "Identifier":
			names.add(pattern.name as string);
			break;
		case "ObjectPattern":
			for (const property of pattern.properties as AstNode[])
				patternNames(
					property.type === "Property" ? property.value : property,
					names,
				);
			break;
		case "ArrayPattern":
			for (const element of pattern.elements as unknown[])
				patternNames(element, names);
			break;
		case "RestElement":
			patternNames(pattern.argument, names);
			break;
		case "AssignmentPattern":
			patternNames(pattern.left, names);
			break;
		case "TSParameterProperty":
			patternNames(pattern.parameter, names);
			break;
	}
}

const FUNCTIONS_AND_CLASSES = new Set([
	"ArrowFunctionExpression",
	"FunctionExpression",
	"FunctionDeclaration",
	"ClassExpression",
	"ClassDeclaration",
]);

/** The names declared in a node, outside the functions and classes in it, which have their own. */
function scopeNames(node: unknown, names: Set<string>): void {
	if (Array.isArray(node)) {
		for (const child of node) scopeNames(child, names);
		return;
	}
	if (!isNode(node)) return;
	switch (node.type) {
		// A function or class declaration's name is declared around it, an expression's in it.
		case "FunctionDeclaration":
		case "ClassDeclaration":
			patternNames(node.id, names);
			return;
		case "ArrowFunctionExpression":
		case "FunctionExpression":
		case "ClassExpression":
			return;
		case "VariableDeclarator":
			patternNames(node.id, names);
			break;
		case "CatchClause":
			patternNames(node.param, names);
			break;
	}
	for (const value of Object.values(node)) scopeNames(value, names);
}

/**
 * The names a function or class declares in itself: its name, parameters, and the variables,
 * functions, classes and `catch`es in it, outside the functions and classes in it. In a
 * template, every declaration is in a function or class, so these are the names that may hide
 * a frontmatter's in it.
 */
function declaredNames(node: AstNode, names: Set<string>): Set<string> {
	patternNames(node.id, names);
	for (const param of (node.params ?? []) as unknown[])
		patternNames(param, names);
	const { id, params, ...rest } = node;
	scopeNames(Object.values(rest), names);
	return names;
}

/**
 * The sets of elements the browser's parser may have open at a point of the template: one,
 * unless what renders before it may or may not close SVG or MathML.
 */
type States = OpenElements[];

function distinct(states: States): States {
	return [
		...new Map(states.map((open) => [JSON.stringify(open), open])).values(),
	];
}

/**
 * Whether two ids may be the same: text, around values passed at run time, each of which may
 * be any text. So `photo-${p}` may be `photo-cards`, and `${a}-end` may be `photo-${p}`.
 */
function mayBeSame(a: string[], b: string[]): boolean {
	/** One code unit, or null for a value. */
	const units = (parts: string[]) =>
		parts.flatMap((part, i) => [...(i > 0 ? [null] : []), ...part.split("")]);
	const x = units(a);
	const y = units(b);
	const known = new Map<number, boolean>();
	/** Whether what is left from x[i] and from y[j] may be the same text. */
	const match = (i: number, j: number): boolean => {
		const at = i * (y.length + 1) + j;
		let result = known.get(at);
		if (result !== undefined) return result;
		if (i === x.length && j === y.length) result = true;
		// A value may be empty, or take what the other has next.
		else if (x[i] === null)
			result = match(i + 1, j) || (j < y.length && match(i, j + 1));
		else if (y[j] === null)
			result = match(i, j + 1) || (i < x.length && match(i + 1, j));
		else
			result =
				i < x.length && j < y.length && x[i] === y[j] && match(i + 1, j + 1);
		known.set(at, result);
		return result;
	};
	return match(0, 0);
}

/** One element with an id, before elements with the same id are merged. */
interface Occurrence {
	parts: string[];
	params: string[];
	/** What makes two ids the same: their text, and where values go in it. */
	key: string;
	/** The id's text in the template, which a diagnostic quotes. */
	text: string;
	propName: string;
	tagName: string;
	domTypes: string[];
	conditional: boolean;
	start: number;
	ternary: number | null;
	/** Whether the browser keeps the element wherever it is placed: it is not `DROPPABLE`. */
	kept: boolean;
}

/**
 * The bindings of a template, and what is wrong with them. `read` reads the modules its
 * frontmatter imports, for the constants an `id` may use.
 */
export function parseAstroBindings(
	source: string,
	read: ModuleReader = () => null,
): ParsedAstroBindings {
	// A template the compiler cannot read is Astro's to report: it compiles every file.
	const { ast } = parse(source);
	const constants: Scope = frontmatterScope((ast as AstNode).frontmatter, read);
	const errors = new Map<string, BindingDiagnostic>();
	/** The line of an offset, which counts UTF-16 code units, as a string does. */
	const lineOf = (at: number) => source.slice(0, at).split("\n").length;
	/** A diagnostic about the text at an offset. */
	const error = (message: string, at: number) =>
		errors.set(`${at} ${message}`, { message, line: lineOf(at) });

	const occurrences: Occurrence[] = [];
	/** The ternaries visited, which number their branches. */
	let ternaries = 0;

	/** The value of an attribute, else null for one that renders none. */
	function readValue(attr: AstNode, ctx: Context): WrittenValue | null {
		const value = attr.value;
		if (!isNode(value)) return null;
		const at = value.start as number;
		const text = source.slice(at, value.end as number);
		if (value.type === "Literal")
			return {
				parts: [unquote(text)],
				params: [],
				html: true,
				text,
				start: at,
			};
		const id = evaluateId(value.expression, constants, ctx.shadowed);
		return id === null ? null : { ...id, html: false, text, start: at };
	}

	function readId(
		written: WrittenValue,
		tagName: string,
		domTypes: string[],
		ctx: Context,
	): void {
		const { conditional, certain, ternary } = ctx;
		const parts = written.parts.map(asRead);
		const { params } = written;
		const occurrence = {
			parts,
			params,
			key: JSON.stringify(parts),
			text: written.text,
			tagName,
			domTypes,
			start: written.start,
			ternary,
			kept: !DROPPABLE.has(tagName.toLowerCase()),
		};
		// An id set at run time is named for its text, else for its values; its function
		// finds the element only if it is there.
		if (params.length > 0) {
			occurrences.push({
				...occurrence,
				propName:
					toCamelCaseIdentifier(parts.join("-")) ||
					toCamelCaseIdentifier(params.join("-")),
				conditional: true,
			});
			return;
		}
		const value = parts[0] as string;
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
		occurrences.push({ ...occurrence, propName, conditional });
		if (certain && occurrence.kept && once(ctx.owner, written.start))
			ctx.owner.ids.push({ id: value, tagName, line: lineOf(written.start) });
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
			{
				id: WrittenValue;
				tagName: string;
				domTypes: Set<string>;
				times: number;
			}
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
							parts: [unquote(id.text)],
							params: [],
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
			readId(element.id, element.tagName, [...element.domTypes], {
				...ctx,
				conditional: ctx.conditional || element.times < states.length,
				certain: ctx.certain && element.times === states.length,
			});
		return distinct(after);
	}

	/** The starts recorded into each owner: content visited more than once is recorded once. */
	const recorded = new WeakMap<Rendered, Set<number>>();
	function once(owner: Rendered, at: number): boolean {
		const starts = recorded.get(owner) ?? new Set<number>();
		recorded.set(owner, starts);
		if (starts.has(at)) return false;
		starts.add(at);
		return true;
	}

	/**
	 * The slot a `slot` or `name` attribute names: `default` without the attribute or a value
	 * for it, else its text known at build time; null for one set at run time, which may be any.
	 */
	function slotName(attr: AstNode | undefined, ctx: Context): string | null {
		if (attr === undefined || !isNode(attr.value)) return "default";
		return knownText(readValue(attr, ctx));
	}

	function visitElement(node: AstNode, ctx: Context, states: States): States {
		const opening = node.openingElement as AstNode;
		const tagName = getJsxName(opening.name as AstNode);
		const allAttrs = opening.attributes as AstNode[];
		// A JSXSpreadAttribute (`{...props}`) names nothing to bind.
		const attrs = allAttrs.filter((a) => a.type === "JSXAttribute");
		const names = attrs.map((a) => getJsxName(a.name as AstNode));
		// Astro processes a <style> itself, unless it is:inline. A <script> it processes has
		// no attribute but `src`, so no id: one with an id is rendered as written.
		if (tagName === "style" && !names.includes("is:inline")) return states;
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
		if (tagName === "slot" && !names.includes("is:inline")) {
			const name = slotName(attributeNamed(opening, "name"), ctx);
			if (name !== null && ctx.certain && once(ctx.owner, node.start as number))
				ctx.owner.slots.push({ name, line: lineOf(node.start as number) });
			return visitOptional((s) => visitChildren(optional(ctx), s), states);
		}
		if (isComponentTag(tagName)) {
			// Its children go to its slots: the one their `slot` names, else the default one; a
			// slot named at run time may be any, so what is passed to it renders nowhere certain.
			const component: RenderedComponent = {
				name: tagName,
				line: lineOf(node.start as number),
				slots: new Map(),
			};
			if (ctx.certain && once(ctx.owner, node.start as number))
				ctx.owner.components.push(component);
			const slotOf = (child: unknown): Rendered => {
				// An element that is all of `{…}` goes to the slot it names, as one written bare does.
				const element =
					isNode(child) && child.type === "JSXExpressionContainer"
						? unwrap(child.expression)
						: child;
				const name = slotName(
					isNode(element) && element.type === "JSXElement"
						? attributeNamed(element.openingElement as AstNode, "slot")
						: undefined,
					ctx,
				);
				if (name === null) return renderedNothing();
				const slot = component.slots.get(name) ?? renderedNothing();
				component.slots.set(name, slot);
				return slot;
			};
			const inSlot = (child: unknown): Context => ({
				...ctx,
				conditional: true,
				owner: slotOf(child),
			});
			return visitOptional((s) => {
				const afterProps = visit(allAttrs, optional(ctx), s);
				if (!rendersChildren) return afterProps;
				if (names.includes("is:raw"))
					return visitChildren(inSlot(null), afterProps);
				return (node.children as unknown[]).reduce(
					(states: States, child) => visit(child, inSlot(child), states),
					afterProps,
				);
			}, states);
		}

		// Attribute names are not case-sensitive, and the first of a name is the one kept.
		const byName = new Map<string, AstNode>();
		for (const [i, attr] of attrs.entries()) {
			const name = (names[i] as string).toLowerCase();
			if (!byName.has(name)) byName.set(name, attr);
		}
		const values = new Map<string, string | null>(
			// Only a value known at build time tells how the browser parses the element.
			[...byName].map(([name, attr]) => [
				name,
				knownText(readValue(attr, ctx)),
			]),
		);
		const tag = tagName.toLowerCase();
		const placed = states.map((s) => start(s, tag, values, false));

		// A spread before the id may render an id of its own, which the browser keeps.
		const idAttr = byName.get("id");
		const id = idAttr === undefined ? null : readValue(idAttr, ctx);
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
				ctx,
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
						{
							...ctx,
							conditional: ctx.conditional || skipped.length > 0,
							certain: ctx.certain && skipped.length === 0,
						},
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
			(s) => visit(node.test, optional(ctx), s),
			states,
		);
		const start = occurrences.length;
		const inner = {
			...ctx,
			ternary: ctx.ternary ?? ternaries++,
			certain: false,
		};
		const afterFirst = visitBranch(node.consequent, inner, before);
		const first = occurrences.splice(start);
		const afterSecond = visitBranch(node.alternate, inner, before);
		const second = occurrences.splice(start);

		const always = (list: Occurrence[]) =>
			new Set(list.filter((o) => !o.conditional).map((o) => o.key));
		const inFirst = always(first);
		const inSecond = always(second);
		for (const o of [...first, ...second])
			if (!inFirst.has(o.key) || !inSecond.has(o.key)) o.conditional = true;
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
		return visitOptional((s) => visit(branch, optional(ctx), s), states);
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
			default: {
				// What a function or class declares hides the frontmatter's names inside it.
				const inner = FUNCTIONS_AND_CLASSES.has(node.type)
					? { ...ctx, shadowed: declaredNames(node, new Set(ctx.shadowed)) }
					: ctx;
				return Object.values(node).reduce(
					(s: States, value) => visit(value, inner, s),
					states,
				);
			}
		}
	}

	const rendered = renderedNothing();
	visit(
		(ast as AstNode).body,
		{
			conditional: false,
			shadowed: new Set(),
			ternary: null,
			owner: rendered,
			certain: true,
		},
		[[]],
	);

	/** A binding typed by the element of an occurrence as well. */
	const add = (binding: ElementBinding, o: Occurrence) => {
		if (!binding.tagNames.includes(o.tagName)) binding.tagNames.push(o.tagName);
		for (const domType of o.domTypes)
			if (!binding.domTypes.includes(domType)) binding.domTypes.push(domType);
	};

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
					parts: o.parts,
					params: o.params,
					tagNames: [o.tagName],
					domTypes: [...o.domTypes],
					isNullable: o.conditional,
				},
				first: o,
			});
			continue;
		}
		const { binding: existing, first } = merged;
		if (first.key !== o.key) {
			error(
				`ids ${first.text} and ${o.text} collide on "${propName}".`,
				o.start,
			);
			continue;
		}
		// Required when any of its elements is always rendered.
		existing.isNullable &&= o.conditional;
		add(existing, o);
	}

	// A function finds the first element with the id its values make: one of any element
	// whose id they may make. An id known at build time is typed by its own elements.
	for (const { binding } of bindings.values())
		if (binding.params.length > 0)
			for (const o of occurrences)
				if (mayBeSame(binding.parts, o.parts)) add(binding, o);

	// An id renders twice for certain when two of what renders it always do: an element always
	// rendered outside any ternary, or a ternary each of whose branches always renders it, in
	// one of them. An element the browser may drop or merge is not certain to be there.
	const renders = new Map<string, Occurrence[]>();
	for (const o of occurrences) {
		if (o.conditional || !o.kept) continue;
		const sources = renders.get(o.key) ?? [];
		if (o.ternary === null || !sources.some((s) => s.ternary === o.ternary))
			sources.push(o);
		renders.set(o.key, sources);
	}
	for (const [first, ...again] of renders.values())
		for (const o of again)
			error(
				`\`id=${o.text}\` on <${o.tagName}> repeats the id of <${(first as Occurrence).tagName}> on line ${lineOf((first as Occurrence).start)}: both always render, and an id must be unique.`,
				o.start,
			);

	return {
		bindings: [...bindings.values()].map((m) => m.binding),
		diagnostics: [...errors.values()],
		rendered,
		// A tag in a function, which may name what the function declares, is never always
		// rendered: the frontmatter's names are the ones a component of `rendered` uses.
		componentOf: (tag) => componentOf(tag, constants),
	};
}
