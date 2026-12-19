// A .astro template → its bindings: the elements with an id, and what is wrong with them.

import { parse } from "@astrojs/compiler-rs";
import { resolveDomType, toCamelCaseIdentifier } from "./dom-types.ts";
import {
	type AstNode,
	type BuildConstants,
	conditionOf,
	type Env,
	evaluate,
	evaluateId,
	frontmatterScope,
	isKnown,
	isNode,
	type ModuleReader,
	type Scope,
	stringOf,
	tagValue,
	truthy,
	UNKNOWN,
	type Value,
} from "./evaluate.ts";
import {
	asRead,
	DROPPABLE,
	end,
	holdsText,
	isTemplate,
	nextTag,
	type OpenElements,
	start,
	textEnd,
} from "./html.ts";
import { templateDiagnostics } from "./page.ts";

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

/**
 * An element with an id that its owner always renders: the id, a build-time constant (as the
 * browser reads it) or made of the props; its tag; and where it is.
 */
export interface RenderedId {
	id: Value;
	tagName: string;
	/** The id's text in the template, which a diagnostic quotes. */
	text: string;
	start: number;
	line: number;
}

/**
 * What a component's tag passes: a prop and its value, or a spread (`{...value}`), which
 * passes the value's properties.
 */
export type Pass = { name: string; value: Value } | { spread: Value };

/**
 * Children passed to a component's slot: the slot's name, written as text (`slot="a"`, or none
 * for the default one) or as an expression (`slot={name}`), and what they render.
 */
export interface RenderedFill {
	name: Value;
	expression: boolean;
	rendered: Rendered;
}

/**
 * A component its owner always renders: its tag's value (a component, or a string, which
 * renders an element of that name), its `id` attribute for that element, the props it passes,
 * and its children, by slot.
 */
export interface RenderedComponent {
	/** Its tag: `Card`, `UI.Card`. */
	name: string;
	line: number;
	tag: Value;
	id: RenderedId | null;
	/** What its tag passes, in order: of two of a prop, the last. */
	passes: Pass[];
	fills: RenderedFill[];
}

/** A `<slot>` its owner always renders, and what renders when nothing fills it. */
export interface RenderedSlot {
	name: Value;
	line: number;
	fallback: Rendered;
}

/**
 * Content that renders by a test made of the props, or not known (`{test ? a : b}`,
 * `{test && a}`): what renders when it is truthy, and when it is falsy.
 */
export interface RenderedBranch {
	test: Value;
	truthy: Rendered;
	falsy: Rendered;
}

/**
 * What a template, or markup it passes, renders whenever it renders: the elements with an id,
 * the components, its own `<slot>`s, what renders by a test not known at build time, and the
 * values made of the props it renders (`{Astro.props.sidebar}`), which may be markup.
 */
export interface Rendered {
	ids: RenderedId[];
	components: RenderedComponent[];
	slots: RenderedSlot[];
	branches: RenderedBranch[];
	values: Value[];
}

export interface ParsedAstroBindings {
	bindings: ElementBinding[];
	diagnostics: BindingDiagnostic[];
	rendered: Rendered;
}

export function renderedNothing(): Rendered {
	return { ids: [], components: [], slots: [], branches: [], values: [] };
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
	value: Value;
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
	/** What the element is rendered with: the template, or markup it passes. */
	owner: Rendered;
	/** Whether the element renders whenever its owner does: in no `{…}`, slot fallback or text. */
	certain: boolean;
	/** Whether markup there is a value (`a={<b />}`), which renders where what it is passed to renders it. */
	value: boolean;
}

/** Content that may render any number of times, none included: never certain. */
function optional(ctx: Context): Context {
	return { ...ctx, conditional: true, certain: false };
}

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
}

/** Text that renders nothing, and so passes no slot: white space. */
function isBlank(node: AstNode): boolean {
	return node.type === "JSXText" && (node.value as string).trim() === "";
}

/**
 * The bindings of a template, and what is wrong with them. `read` reads the modules its
 * frontmatter imports; `constants` are what the build fixes besides the source.
 */
export function parseAstroBindings(
	source: string,
	read: ModuleReader = () => null,
	constants: BuildConstants | null = null,
): ParsedAstroBindings {
	// A template the compiler cannot read is Astro's to report: it compiles every file.
	const { ast } = parse(source);
	const scope: Scope = frontmatterScope(
		(ast as AstNode).frontmatter,
		read,
		constants,
	);
	const errors = new Map<string, BindingDiagnostic>();
	/** The line of an offset, which counts UTF-16 code units, as a string does. */
	const lineOf = (at: number) => source.slice(0, at).split("\n").length;
	/** A diagnostic about the text at an offset. */
	const error = (message: string, at: number) =>
		errors.set(`${at} ${message}`, { message, line: lineOf(at) });

	const occurrences: Occurrence[] = [];

	/** What markup written as a value renders, by where it starts. */
	const markups = new Map<number, Rendered>();
	const markupOf = (node: AstNode): Rendered => {
		const at = node.start as number;
		let rendered = markups.get(at);
		if (rendered === undefined) {
			rendered = renderedNothing();
			markups.set(at, rendered);
		}
		return rendered;
	};
	const envOf = (ctx: Context): Env => ({
		scope,
		shadowed: ctx.shadowed,
		markup: markupOf,
	});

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
				value: unquote(text),
				html: true,
				text,
				start: at,
			};
		const env = envOf(ctx);
		const id = evaluateId(value.expression, env);
		if (id === null) return null;
		return {
			...id,
			value: evaluate(value.expression, env),
			html: false,
			text,
			start: at,
		};
	}

	/**
	 * The value a component's attribute passes, as Astro passes it: `true` without a value,
	 * a string as written, an expression's value; markup not in `{…}` (`a=<b />`) is the
	 * string `[JSX]`.
	 */
	function passedValue(attr: AstNode, ctx: Context): Value {
		const value = attr.value;
		if (!isNode(value)) return true;
		if (value.type === "Literal")
			return unquote(source.slice(value.start as number, value.end as number));
		if (value.type !== "JSXExpressionContainer") return "[JSX]";
		return evaluate(value.expression, envOf(ctx));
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

	/** An element's id as its owner renders it, or null for one not known even where it renders. */
	function renderedId(
		written: WrittenValue,
		tagName: string,
	): RenderedId | null {
		const id =
			written.params.length === 0
				? asRead(written.parts[0] as string)
				: written.value;
		if (id === UNKNOWN) return null;
		return {
			id,
			tagName,
			text: written.text,
			start: written.start,
			line: lineOf(written.start),
		};
	}

	function readId(
		written: WrittenValue,
		tagName: string,
		domTypes: string[],
		ctx: Context,
	): void {
		const { conditional, certain } = ctx;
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
		};
		const kept = !DROPPABLE.has(tagName.toLowerCase());
		const record = () => {
			const id = renderedId(written, tagName);
			if (id !== null && certain && kept && once(ctx.owner, written.start))
				ctx.owner.ids.push(id);
		};
		// An id set at run time is named for its text, else for its values; its function
		// finds the element only if it is there. Made of the props, it is known where the
		// template renders.
		if (params.length > 0) {
			occurrences.push({
				...occurrence,
				propName:
					toCamelCaseIdentifier(parts.join("-")) ||
					toCamelCaseIdentifier(params.join("-")),
				conditional: true,
			});
			record();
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
		record();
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
			readId(element.id, element.tagName, [...element.domTypes], {
				...ctx,
				conditional: ctx.conditional || element.times < states.length,
				certain: ctx.certain && element.times === states.length,
			});
		return distinct(after);
	}

	/**
	 * The slot a `slot` or `name` attribute names: `default` without the attribute or a value
	 * for it, its text as written, or the key an expression's value is.
	 */
	function slotName(attr: AstNode | undefined, ctx: Context): Value {
		if (attr === undefined || !isNode(attr.value)) return "default";
		const value = attr.value;
		if (value.type === "Literal")
			return unquote(source.slice(value.start as number, value.end as number));
		const name = evaluate((value as AstNode).expression, envOf(ctx));
		return isKnown(name) ? stringOf(name) : name;
	}

	function visitElement(node: AstNode, ctx: Context, states: States): States {
		const opening = node.openingElement as AstNode;
		const written = getJsxName(opening.name as AstNode);
		const allAttrs = opening.attributes as AstNode[];
		// A JSXSpreadAttribute (`{...props}`) names nothing to bind.
		const attrs = allAttrs.filter((a) => a.type === "JSXAttribute");
		const names = attrs.map((a) => getJsxName(a.name as AstNode));
		// A tag that names a string renders an element of that name.
		const tag = isComponentTag(written)
			? tagValue(written, envOf(ctx))
			: written;
		const tagName = typeof tag === "string" ? tag : written;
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
		if (written === "Fragment")
			return rendersChildren ? visitChildren(ctx, states) : states;
		if (written === "slot" && !names.includes("is:inline")) {
			// What it renders when nothing fills it is certain then.
			const slot = ctx.certain ? slotOf(ctx.owner, node, ctx) : null;
			return visitOptional(
				(s) =>
					visitChildren(
						slot === null
							? optional(ctx)
							: { ...ctx, conditional: true, owner: slot.fallback },
						s,
					),
				states,
			);
		}
		if (typeof tag !== "string") return visitComponent(node, tag, ctx, states);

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
		const lower = tagName.toLowerCase();
		const placed = states.map((s) => start(s, lower, values, false));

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
			[...after, ...skipped.map((p) => p.open)].map((s) => end(s, lower)),
		);
	}

	/**
	 * A component: it renders its children only where and if it has a `<slot>` they fill, and
	 * markup it is passed where and if it chooses. Its children go to the slot their `slot`
	 * names, else the default one; Astro passes its attributes and spreads in order, the last of
	 * a prop winning. A tag whose value is a string where the template renders renders an
	 * element, with every slot's children in it.
	 */
	function visitComponent(
		node: AstNode,
		tag: Value,
		ctx: Context,
		states: States,
	): States {
		const opening = node.openingElement as AstNode;
		const allAttrs = opening.attributes as AstNode[];
		const names = allAttrs
			.filter((a) => a.type === "JSXAttribute")
			.map((a) => getJsxName(a.name as AstNode));
		const rendersChildren = !names.some((n) => CONTENT_DIRECTIVES.has(n));
		const env = envOf(ctx);
		const passes = allAttrs.map(
			(attr): Pass =>
				attr.type === "JSXAttribute"
					? {
							name: getJsxName(attr.name as AstNode),
							value: passedValue(attr, ctx),
						}
					: { spread: evaluate(attr.argument, env) },
		);
		const idAttr = attributeNamed(opening, "id");
		const idValue =
			idAttr === undefined ||
			allAttrs
				.slice(0, allAttrs.indexOf(idAttr))
				.some((a) => a.type === "JSXSpreadAttribute")
				? null
				: readValue(idAttr, ctx);
		const component: RenderedComponent = {
			name: getJsxName(opening.name as AstNode),
			line: lineOf(node.start as number),
			tag,
			id:
				idValue === null
					? null
					: renderedId(idValue, getJsxName(opening.name as AstNode)),
			passes,
			fills: [],
		};
		const recording = ctx.certain && once(ctx.owner, node.start as number);
		if (recording) ctx.owner.components.push(component);
		const fills = new Map<string, RenderedFill>();
		/** What a child renders with: the fill of the slot it goes to. */
		const fillOf = (child: unknown): Rendered => {
			// An element that is all of `{…}` goes to the slot it names, as one written bare does.
			const element =
				isNode(child) && child.type === "JSXExpressionContainer"
					? unwrap(child.expression)
					: child;
			const attr =
				isNode(element) && element.type === "JSXElement"
					? attributeNamed(element.openingElement as AstNode, "slot")
					: undefined;
			const expression =
				attr !== undefined &&
				isNode(attr.value) &&
				attr.value.type === "JSXExpressionContainer";
			const name = slotName(attr, ctx);
			// Children with a slot written as text go to one fill; one written as an expression
			// is a fill of its own.
			const key = expression
				? `${(child as AstNode).start}`
				: `"${name as string}`;
			let fill = fills.get(key);
			if (fill === undefined) {
				fill = { name, expression, rendered: renderedNothing() };
				fills.set(key, fill);
				component.fills.push(fill);
			}
			return fill.rendered;
		};
		const inFill = (child: unknown): Context => ({
			...ctx,
			conditional: true,
			certain: recording,
			owner: recording ? fillOf(child) : ctx.owner,
		});
		const children = (node.children as AstNode[]).filter(
			// White space, a comment and nothing (`{}`) pass no slot.
			(child) =>
				!isBlank(child) &&
				child.type !== "AstroComment" &&
				!(
					child.type === "JSXExpressionContainer" &&
					(child.expression as AstNode).type === "JSXEmptyExpression"
				),
		);
		return visitOptional((s) => {
			const afterProps = visit(allAttrs, { ...optional(ctx), value: true }, s);
			if (!rendersChildren) return afterProps;
			if (names.includes("is:raw")) {
				const closing = node.closingElement as AstNode | null;
				return closing === null
					? afterProps
					: visitMarkup(
							opening.end as number,
							closing.start as number,
							inFill(null),
							afterProps,
						);
			}
			return children.reduce(
				(states: States, child) => visit(child, inFill(child), states),
				afterProps,
			);
		}, states);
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

	/** The `<slot>` of an owner an element is: recorded once. */
	const slots = new WeakMap<Rendered, Map<number, RenderedSlot>>();
	function slotOf(owner: Rendered, node: AstNode, ctx: Context): RenderedSlot {
		const at = node.start as number;
		const byStart = slots.get(owner) ?? new Map<number, RenderedSlot>();
		slots.set(owner, byStart);
		let slot = byStart.get(at);
		if (slot === undefined) {
			slot = {
				name: slotName(
					attributeNamed(node.openingElement as AstNode, "name"),
					ctx,
				),
				line: lineOf(at),
				fallback: renderedNothing(),
			};
			byStart.set(at, slot);
			owner.slots.push(slot);
		}
		return slot;
	}

	/** The branch of an owner that content starting at `at` renders in: recorded once. */
	const branches = new WeakMap<Rendered, Map<number, RenderedBranch>>();
	function branchOf(owner: Rendered, at: number, test: Value): RenderedBranch {
		const byStart = branches.get(owner) ?? new Map<number, RenderedBranch>();
		branches.set(owner, byStart);
		let branch = byStart.get(at);
		if (branch === undefined) {
			branch = { test, truthy: renderedNothing(), falsy: renderedNothing() };
			byStart.set(at, branch);
			owner.branches.push(branch);
		}
		return branch;
	}

	/**
	 * Content that renders by a test: `{test ? a : b}`, or `{left && a}`, `{left || a}`,
	 * `{left ?? a}`, which render `left`'s value otherwise. A test that is a build-time
	 * constant renders one side, as if written alone. Of a ternary otherwise, exactly one
	 * branch renders, so an id that each branch always renders is always rendered; any other
	 * element of a branch may be absent.
	 */
	function visitChoice(node: AstNode, ctx: Context, states: States): States {
		const ternary = node.type === "ConditionalExpression";
		const testNode = ternary ? node.test : node.left;
		const before = visitOptional(
			(s) => visit(testNode, optional(ctx), s),
			states,
		);
		const env = envOf(ctx);
		const left = evaluate(testNode, env);
		const test = ternary ? left : conditionOf(left, node.operator as string);
		const thenNode = ternary ? node.consequent : node.right;
		if (isKnown(test)) {
			if (truthy(test)) return visitBranch(thenNode, ctx, before);
			return ternary ? visitBranch(node.alternate, ctx, before) : before;
		}
		const branch = ctx.certain
			? branchOf(ctx.owner, (thenNode as AstNode).start as number, test)
			: null;
		const inBranch = (rendered: Rendered | undefined): Context =>
			rendered === undefined
				? { ...ctx, certain: false }
				: { ...ctx, owner: rendered, certain: true };
		if (!ternary) {
			// Otherwise it renders the test's value, which may be markup.
			if (
				branch !== null &&
				!isKnown(left) &&
				left !== UNKNOWN &&
				once(branch.falsy, (testNode as AstNode).start as number)
			)
				branch.falsy.values.push(left);
			return visitOptional(
				(s) =>
					visitBranch(
						thenNode,
						{ ...inBranch(branch?.truthy), conditional: true },
						s,
					),
				before,
			);
		}
		const startAt = occurrences.length;
		const afterFirst = visitBranch(thenNode, inBranch(branch?.truthy), before);
		const first = occurrences.splice(startAt);
		const afterSecond = visitBranch(
			node.alternate,
			inBranch(branch?.falsy),
			before,
		);
		const second = occurrences.splice(startAt);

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
	 * An expression that renders: `{…}` or a side of a condition. It always renders the element
	 * it is, or one a condition renders; anything else may render nothing, or many times, and a
	 * value made of the props may be markup.
	 */
	function visitBranch(node: unknown, ctx: Context, states: States): States {
		const branch = unwrap(node) as AstNode;
		if (
			branch.type === "ConditionalExpression" ||
			branch.type === "LogicalExpression"
		)
			return visitChoice(branch, ctx, states);
		if (branch.type === "JSXElement" || branch.type === "JSXFragment")
			return visit(
				branch,
				ctx.value
					? { ...ctx, owner: markupOf(branch), certain: true, value: false }
					: ctx,
				states,
			);
		if (ctx.certain) {
			const value = evaluate(branch, envOf(ctx));
			if (
				!isKnown(value) &&
				value !== UNKNOWN &&
				once(ctx.owner, branch.start as number)
			)
				ctx.owner.values.push(value);
		}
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
				// `{…}` renders what its expression is, as a side of a condition does.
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
			owner: rendered,
			certain: true,
			value: false,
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

	return {
		bindings: [...bindings.values()].map((m) => m.binding),
		diagnostics: [...errors.values(), ...templateDiagnostics(rendered)],
		rendered,
	};
}
