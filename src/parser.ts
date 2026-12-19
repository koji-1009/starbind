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
	FRAGMENT,
	frontmatterScope,
	isKnown,
	isNode,
	Markup,
	type ModuleReader,
	ObjectValue,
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
import {
	elementId,
	evaluateSlots,
	rendersOf,
	templateDiagnostics,
} from "./page.ts";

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
 * passes the value's properties; its text in the template, and where it is.
 */
export type Pass = ({ name: string; value: Value } | { spread: Value }) & {
	text: string;
	start: number;
	line: number;
};

/**
 * What a component's tag passes to its slots, as Astro passes them: children that fill the slot
 * a value names (`slot="a"`, `default` without one), and what they render; a choice of passes by
 * a test (`{a ? <p slot="x" /> : <p slot="y" />}`); or passes Astro makes at run time
 * (`{items.map(…)}` with slots), which may fill any slot, with what is not known.
 */
export type SlotPass =
	| { name: Value; rendered: Rendered }
	| { test: Value; truthy: SlotPass[]; falsy: SlotPass[] }
	| { any: true };

/**
 * A component its owner always renders: its tag's value (a component; `Fragment`; or a string,
 * which renders an element of that name, with its props as its attributes), the props it
 * passes, and what it passes to its slots, in order: a later pass of a slot replaces one before.
 */
export interface RenderedComponent {
	/** Its tag: `Card`, `UI.Card`. */
	name: string;
	line: number;
	tag: Value;
	/** What its tag passes, in order: of two of a prop, the last. */
	passes: Pass[];
	slots: SlotPass[];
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

// How a tag's children pass slots follows Astro's compiler (@astrojs/compiler-rs v0.6.0), which
// exposes it in no API: https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs

/**
 * A component's children that pass a slot: not white space, a comment, nor nothing (`{}`)
 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L471-L482).
 */
function passing(child: AstNode): boolean {
	return (
		!isBlank(child) &&
		child.type !== "AstroComment" &&
		!(
			child.type === "JSXExpressionContainer" &&
			(child.expression as AstNode).type === "JSXEmptyExpression"
		)
	);
}

/**
 * The `slot` attribute Astro reads of an element: the first with a value
 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L36-L56).
 */
function slotAttribute(element: AstNode): AstNode | undefined {
	return ((element.openingElement as AstNode).attributes as AstNode[]).find(
		(a) =>
			a.type === "JSXAttribute" &&
			getJsxName(a.name as AstNode) === "slot" &&
			isNode(a.value) &&
			(a.value.type === "Literal" ||
				(a.value.type === "JSXExpressionContainer" &&
					(a.value.expression as AstNode).type !== "JSXEmptyExpression")),
	);
}

/**
 * The statements a function's `return`s may be in
 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L393-L467).
 */
function collectFromStatements(statements: unknown[], out: AstNode[]): void {
	for (const statement of statements) {
		if (!isNode(statement)) continue;
		switch (statement.type) {
			case "ReturnStatement":
				collectSlots(statement.argument, out);
				break;
			case "SwitchStatement":
				for (const c of statement.cases as AstNode[])
					collectFromStatements(c.consequent as unknown[], out);
				break;
			case "BlockStatement":
				collectFromStatements(statement.body as unknown[], out);
				break;
			case "IfStatement":
				collectFromStatements([statement.consequent, statement.alternate], out);
				break;
			case "TryStatement":
				collectFromStatements(
					[
						statement.block,
						(statement.handler as AstNode | null)?.body,
						statement.finalizer,
					],
					out,
				);
				break;
			case "ForStatement":
			case "ForInStatement":
			case "ForOfStatement":
			case "WhileStatement":
			case "DoWhileStatement":
			case "LabeledStatement":
				collectFromStatements([statement.body], out);
				break;
		}
	}
}

/**
 * A function a call is passed, or an arrow: what it returns
 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L241-L255,
 * https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L368-L391).
 */
function collectFromFunction(fn: AstNode, out: AstNode[]): void {
	if (fn.type === "ArrowFunctionExpression" && fn.expression)
		collectSlots(fn.body, out);
	else collectFromStatements((fn.body as AstNode).body as unknown[], out);
}

/**
 * The `slot` attributes of the elements an expression renders as the compiler finds them,
 * which decide the slots it passes: the element it is; of a ternary, both branches; of `&&`,
 * `||` and `??`, the right side; what a call's functions return, and its arguments, and its
 * receiver's; an array's items
 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L257-L357).
 */
function collectSlots(node: unknown, out: AstNode[]): void {
	if (!isNode(node)) return;
	switch (node.type) {
		case "JSXElement": {
			const attr = slotAttribute(node);
			if (attr !== undefined) out.push(attr);
			return;
		}
		case "ConditionalExpression":
			collectSlots(node.consequent, out);
			collectSlots(node.alternate, out);
			return;
		case "LogicalExpression":
			collectSlots(node.right, out);
			return;
		case "ParenthesizedExpression":
			collectSlots(node.expression, out);
			return;
		case "ArrowFunctionExpression":
			collectFromFunction(node, out);
			return;
		case "ChainExpression":
			collectSlots(
				(node.expression as AstNode).type === "CallExpression"
					? node.expression
					: null,
				out,
			);
			return;
		case "CallExpression":
			for (const arg of node.arguments as AstNode[])
				if (
					arg.type === "ArrowFunctionExpression" ||
					arg.type === "FunctionExpression"
				)
					collectFromFunction(arg, out);
				else if (arg.type !== "SpreadElement") collectSlots(arg, out);
			if ((node.callee as AstNode).type === "MemberExpression")
				collectSlots((node.callee as AstNode).object, out);
			return;
		case "ArrayExpression":
			for (const element of node.elements as (AstNode | null)[])
				collectSlots(
					element?.type === "SpreadElement" ? element.argument : element,
					out,
				);
			return;
	}
}

/** The names an expression binds anywhere in it: parameters, variables, functions, classes. */
function boundNames(node: unknown, names: Set<string>): Set<string> {
	if (Array.isArray(node)) {
		for (const child of node) boundNames(child, names);
		return names;
	}
	if (!isNode(node)) return names;
	if (FUNCTIONS_AND_CLASSES.has(node.type)) {
		patternNames(node.id, names);
		for (const param of (node.params ?? []) as unknown[])
			patternNames(param, names);
	}
	if (node.type === "VariableDeclarator") patternNames(node.id, names);
	if (node.type === "CatchClause") patternNames(node.param, names);
	for (const value of Object.values(node)) boundNames(value, names);
	return names;
}

/** Whether an expression reads a name: not as a property's name (`a.name`, `{ name: … }`). */
function reads(node: unknown, names: ReadonlySet<string>): boolean {
	if (Array.isArray(node)) return node.some((child) => reads(child, names));
	if (!isNode(node)) return false;
	if (node.type === "Identifier") return names.has(node.name as string);
	if (node.type === "MemberExpression")
		return (
			reads(node.object, names) ||
			(!!node.computed && reads(node.property, names))
		);
	if (node.type === "Property")
		return (
			(!!node.computed && reads(node.key, names)) || reads(node.value, names)
		);
	return Object.values(node).some((value) => reads(value, names));
}

/** An expression without what changes only its type, or its parentheses. */
function innerExpression(node: unknown): AstNode {
	let inner = node as AstNode;
	while (
		[
			"ParenthesizedExpression",
			"TSAsExpression",
			"TSSatisfiesExpression",
			"TSNonNullExpression",
			"TSTypeAssertion",
		].includes(inner.type)
	)
		inner = inner.expression as AstNode;
	return inner;
}

/**
 * The slots a component's child that is all of `{…}` passes, as the compiler decides them: with
 * no element with a `slot`, it is the default one's; with one, it is that slot's, whatever else
 * it renders; with more, the slots its value gives as it renders ("merged"); with an array of
 * them, or with a slot named by what a function in it declares
 * (`{items.map((i) => <p slot={i.slot} />)}`), those its value gives, collected from arrays
 * ("collected")
 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L89-L149).
 */
function expressionSlots(
	expression: unknown,
): { slot: AstNode | null } | "merged" | "collected" {
	const found: AstNode[] = [];
	collectSlots(expression, found);
	const bound = boundNames(expression, new Set());
	if (
		bound.size > 0 &&
		found.some(
			(attr) =>
				(attr.value as AstNode).type === "JSXExpressionContainer" &&
				reads((attr.value as AstNode).expression, bound),
		)
	)
		return "collected";
	if (
		innerExpression(expression).type === "ArrayExpression" &&
		found.length > 0
	)
		return "collected";
	if (found.length > 1) return "merged";
	return { slot: found[0] ?? null };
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
	const scope: Scope = frontmatterScope(
		(ast as AstNode).frontmatter,
		read,
		constants,
		markupOf,
	);
	const errors = new Map<string, BindingDiagnostic>();
	/** The line of an offset, which counts UTF-16 code units, as a string does. */
	const lineOf = (at: number) => source.slice(0, at).split("\n").length;
	/** A diagnostic about the text at an offset. */
	const error = (message: string, at: number) =>
		errors.set(`${at} ${message}`, { message, line: lineOf(at) });

	const occurrences: Occurrence[] = [];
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
		// fills it, and <Fragment> those of its default slot. `<slot is:inline>` is an element.
		if (written === "Fragment" || tag === FRAGMENT)
			return visitElementLike(node, FRAGMENT, ctx, ctx, states);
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
		// A string a tag names renders an element of that name, with its props as attributes.
		const stringTag = isComponentTag(written);

		// Attribute names are not case-sensitive, and the first of a name is the one kept; of
		// props, the last of a name is the one passed.
		const byName = new Map<string, AstNode>();
		for (const [i, attr] of attrs.entries()) {
			const name = (names[i] as string).toLowerCase();
			if (stringTag || !byName.has(name)) byName.set(name, attr);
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
		const domTypes = [
			...new Set(placed.map((p) => resolveDomType(p.tag, p.ns))),
		];

		if (stringTag) readStringTagId(opening, tagName, domTypes, ctx);
		else {
			// A spread before the id may render an id of its own, which the browser keeps.
			const idAttr = byName.get("id");
			const id = idAttr === undefined ? null : readValue(idAttr, ctx);
			if (
				id !== null &&
				!allAttrs
					.slice(0, allAttrs.indexOf(idAttr as AstNode))
					.some((a) => a.type === "JSXSpreadAttribute")
			)
				readId(id, tagName, domTypes, ctx);
		}

		// The browser makes no elements of text content, nor puts a <template>'s in the document.
		const parsed = placed.filter(
			(p) => rendersChildren && !holdsText(p) && !isTemplate(p),
		);
		const skipped = placed.filter((p) => !parsed.includes(p));
		const inside: Context = {
			...ctx,
			conditional: ctx.conditional || skipped.length > 0,
			certain: ctx.certain && skipped.length === 0,
		};
		const after = stringTag
			? visitElementLike(
					node,
					tag,
					ctx,
					inside,
					parsed.map((p) => p.open),
				)
			: parsed.length === 0
				? []
				: visitChildren(
						inside,
						parsed.map((p) => p.open),
					);
		return distinct(
			[...after, ...skipped.map((p) => p.open)].map((s) => end(s, lower)),
		);
	}

	/**
	 * The id of an element a string names (`<Tag id="x" {...rest}>`): its props, as Astro merges
	 * them, the last of a name winning, render as its attributes, and the browser keeps the first
	 * that is an `id`. Where a spread whose properties are not known may set it, the id written
	 * may be absent. The compiler passes the props as one object, in order
	 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/components.rs#L352-L510),
	 * which Astro renders by its keys for a string
	 * (https://github.com/withastro/astro/blob/@astrojs/runtime@0.1.4/packages/runtime/src/internal/server/render/component.ts#L303-L310,
	 * https://github.com/withastro/astro/blob/@astrojs/runtime@0.1.4/packages/runtime/src/internal/server/render/util.ts#L222),
	 * `null` and `undefined` as none
	 * (https://github.com/withastro/astro/blob/@astrojs/runtime@0.1.4/packages/runtime/src/internal/server/render/util.ts#L140-L141).
	 */
	function readStringTagId(
		opening: AstNode,
		tagName: string,
		domTypes: string[],
		ctx: Context,
	): void {
		const passes = passesOf(opening, ctx);
		const { id, pass, open } = elementId(passes, null);
		// The element and what it renders are checked as a component of its owner.
		const types = { ...ctx, certain: false };
		const attrs = (opening.attributes as AstNode[]).filter(
			(a) =>
				a.type === "JSXAttribute" &&
				getJsxName(a.name as AstNode).toLowerCase() === "id",
		);
		const attr = (p: Pass) =>
			attrs.find((a) => passStart(a) === p.start) as AstNode;
		if (open) {
			// A spread whose properties are not known may set it: the id written may be absent.
			const last = attrs.at(-1);
			const written = last === undefined ? null : readValue(last, ctx);
			if (written !== null)
				readId({ ...written, html: false }, tagName, domTypes, {
					...types,
					conditional: true,
				});
			return;
		}
		if (pass === null) return;
		if ("name" in pass) {
			const written = readValue(attr(pass), ctx);
			if (written !== null)
				readId({ ...written, html: false }, tagName, domTypes, types);
			return;
		}
		// A spread's known `id`.
		if (typeof id === "string")
			readId(
				{
					parts: [id],
					params: [],
					value: id,
					html: false,
					text: pass.text,
					start: pass.start,
				},
				tagName,
				domTypes,
				types,
			);
	}

	/** Where a pass's text starts: an attribute's value, or the attribute. */
	function passStart(attr: AstNode): number {
		return (
			attr.type === "JSXAttribute" && isNode(attr.value)
				? attr.value.start
				: attr.start
		) as number;
	}

	/** What a tag passes, in order: each attribute as Astro passes it, and each spread's value. */
	function passesOf(opening: AstNode, ctx: Context): Pass[] {
		const env = envOf(ctx);
		return (opening.attributes as AstNode[]).map((attr): Pass => {
			const startAt = passStart(attr);
			const at = {
				text: source.slice(
					startAt,
					(attr.type === "JSXAttribute" && isNode(attr.value)
						? attr.value.end
						: attr.end) as number,
				),
				start: startAt,
				line: lineOf(startAt),
			};
			return attr.type === "JSXAttribute"
				? {
						name: getJsxName(attr.name as AstNode),
						value: passedValue(attr, ctx),
						...at,
					}
				: { spread: evaluate(attr.argument, env), ...at };
		});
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
		const allAttrs = (node.openingElement as AstNode).attributes as AstNode[];
		const { component, slots } = componentOf(node, tag, ctx);
		const after = visitOptional((s) => {
			const afterProps = visit(allAttrs, { ...optional(ctx), value: true }, s);
			// Children render only where and if the component renders their slot.
			return slots.visit({ ...ctx, conditional: true }, () => true, afterProps);
		}, states);
		component.slots = slots.passes();
		return after;
	}

	/**
	 * An element a component renders as its own (`Fragment`, or one a string names): what its
	 * children pass to its slots that it renders, the default slot of a `Fragment`, every slot
	 * of an element, renders where it does, for certain where that pass is. Astro renders a
	 * `Fragment`'s default slot only
	 * (https://github.com/withastro/astro/blob/@astrojs/runtime@0.1.4/packages/runtime/src/internal/server/render/component.ts#L427-L428),
	 * and every slot of a string's element
	 * (https://github.com/withastro/astro/blob/@astrojs/runtime@0.1.4/packages/runtime/src/internal/server/render/component.ts#L303-L305).
	 */
	function visitElementLike(
		node: AstNode,
		tag: Value,
		ctx: Context,
		inside: Context,
		states: States,
	): States {
		const { component, slots } = componentOf(node, tag, ctx);
		const rendered = slotRenders(slots.passes(), tag === FRAGMENT);
		// Where the browser parses none of its content, it has no elements.
		const after =
			states.length === 0
				? []
				: slots.visit(inside, (fill) => rendered.has(fill), states);
		component.slots = slots.passes();
		return after;
	}

	/**
	 * A component's tag, recorded in its owner where it renders for certain: its props and the
	 * slots its children pass.
	 */
	function componentOf(node: AstNode, tag: Value, ctx: Context) {
		const opening = node.openingElement as AstNode;
		const component: RenderedComponent = {
			name: getJsxName(opening.name as AstNode),
			line: lineOf(node.start as number),
			tag,
			passes: passesOf(opening, ctx),
			slots: [],
		};
		const recording = ctx.certain && once(ctx.owner, node.start as number);
		if (recording) ctx.owner.components.push(component);
		return { component, recording, slots: childSlots(node, ctx, recording) };
	}

	/**
	 * The fills a tag's slot passes render for certain where the tag renders, evaluated without
	 * a frame: of an element, every slot's; of a `Fragment`, the default one's.
	 */
	function slotRenders(passes: SlotPass[], fragment: boolean): Set<Rendered> {
		return new Set(
			rendersOf(evaluateSlots(passes, null), fragment).map((f) => f.rendered),
		);
	}

	/**
	 * What a tag's children pass to its slots, as Astro's compiler passes them, in its order:
	 * the default slot's children (those without a `slot`, and each `{…}` with no element with
	 * one); then each slot named as text (`slot="a"`, and each `{…}` with one element with it);
	 * then each child with a slot named by an expression; then each `{…}` with one element with
	 * one; then each `{…}` with more, whose value gives its slots as it renders
	 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L527-L722).
	 */
	function childSlots(node: AstNode, ctx: Context, recording: boolean) {
		const opening = node.openingElement as AstNode;
		const names = (opening.attributes as AstNode[])
			.filter((a) => a.type === "JSXAttribute")
			.map((a) => getJsxName(a.name as AstNode));
		const env = envOf(ctx);
		const children = (node.children as AstNode[]).filter(passing);
		const raw = names.includes("is:raw");
		// set:html and set:text are the default slot's content, which renders no element bound.
		const replaced = names.some((n) => CONTENT_DIRECTIVES.has(n));
		let defaults: Rendered | null =
			replaced || (raw && node.closingElement !== null)
				? renderedNothing()
				: null;
		const named = new Map<string, Rendered>();
		const dynamic: SlotPass[] = [];
		const dynamicExpressions: SlotPass[] = [];
		const merged: SlotPass[] = [];
		const collected: SlotPass[] = [];
		/** The fill each child renders in. */
		const fills = new Map<AstNode, Rendered>();
		/** The elements of each child whose value gives its slots, and the fill each renders in. */
		const leaves = new Map<
			AstNode,
			{ element: AstNode; rendered: Rendered }[]
		>();
		const toNamed = (child: AstNode, name: string) => {
			let rendered = named.get(name);
			if (rendered === undefined) {
				rendered = renderedNothing();
				named.set(name, rendered);
			}
			fills.set(child, rendered);
		};
		if (!replaced && !raw)
			for (const child of children) {
				const slots =
					child.type === "JSXElement"
						? { slot: slotAttribute(child) ?? null }
						: child.type === "JSXExpressionContainer"
							? expressionSlots(child.expression)
							: { slot: null };
				if (slots === "merged" || slots === "collected") {
					const own: { element: AstNode; rendered: Rendered }[] = [];
					leaves.set(child, own);
					(slots === "merged" ? merged : collected).push(
						...passesOfValue(child.expression, env, slots === "collected", own),
					);
					continue;
				}
				const attr = slots.slot;
				if (attr === null) {
					defaults ??= renderedNothing();
					fills.set(child, defaults);
				} else if ((attr.value as AstNode).type === "Literal")
					toNamed(child, slotName(attr, ctx) as string);
				else {
					const rendered = renderedNothing();
					fills.set(child, rendered);
					(child.type === "JSXElement" ? dynamic : dynamicExpressions).push({
						name: slotName(attr, ctx),
						rendered,
					});
				}
			}
		const passes = (): SlotPass[] => [
			...(defaults === null ? [] : [{ name: "default", rendered: defaults }]),
			...[...named].map(([name, rendered]) => ({ name, rendered })),
			...dynamic,
			...dynamicExpressions,
			...merged,
			...collected,
		];
		/** Leaves recorded, once each. */
		const recorded = new Set<AstNode>();
		return {
			passes,
			/**
			 * Visits the children, each in the fill it renders in: `renders` tells whether the
			 * tag renders a fill for certain where it renders.
			 */
			visit(
				base: Context,
				renders: (fill: Rendered) => boolean,
				states: States,
			): States {
				if (replaced) return states;
				const certain = recording && base.certain;
				const inFill = (fill: Rendered): Context => ({
					...base,
					conditional: !renders(fill) || base.conditional,
					certain,
					owner: certain ? fill : base.owner,
				});
				if (raw) {
					const closing = node.closingElement as AstNode | null;
					return closing === null
						? states
						: visitMarkup(
								opening.end as number,
								closing.start as number,
								inFill(defaults as Rendered),
								states,
							);
				}
				return (node.children as AstNode[]).reduce((s: States, child) => {
					const fill = fills.get(child);
					if (fill !== undefined) return visit(child, inFill(fill), s);
					const own = leaves.get(child);
					// Each element that passes a slot renders in that slot's fill.
					if (own !== undefined && certain && !recorded.has(child)) {
						recorded.add(child);
						for (const leaf of own) {
							const mark = occurrences.length;
							visit(
								leaf.element,
								{
									...base,
									conditional: true,
									owner: leaf.rendered,
									certain: true,
									value: false,
								},
								s,
							);
							occurrences.splice(mark);
						}
					}
					return visit(
						child,
						{ ...base, conditional: true, certain: false },
						s,
					);
				}, states);
			},
		};
	}

	/**
	 * The slots an expression's value passes as it renders, as the compiler makes them: an
	 * element, the slot its `slot` names (`default` without one); a ternary, its branches by its
	 * test; `&&`, `||` and `??`, their right side by their test, else their left side's value,
	 * an object of which may pass any slot; an array, collected, each item's; anything else,
	 * any slot. `leaves` gets each element and the fill it renders in. The compiler turns each
	 * element into an object of its slot
	 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L1156-L1220),
	 * collects arrays
	 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L748-L752),
	 * and Astro merges objects and what functions return, leaving out other values
	 * (https://github.com/withastro/astro/blob/@astrojs/runtime@0.1.4/packages/runtime/src/server/index.ts#L51).
	 */
	function passesOfValue(
		node: unknown,
		env: Env,
		collect: boolean,
		leaves: { element: AstNode; rendered: Rendered }[],
	): SlotPass[] {
		const any: SlotPass[] = [{ any: true }];
		const choice = (
			test: Value,
			whenTruthy: () => SlotPass[],
			whenFalsy: () => SlotPass[],
		): SlotPass[] => {
			if (isKnown(test)) return truthy(test) ? whenTruthy() : whenFalsy();
			return [{ test, truthy: whenTruthy(), falsy: whenFalsy() }];
		};
		const branch = (e: AstNode): SlotPass[] => {
			switch (e.type) {
				case "JSXElement": {
					const rendered = renderedNothing();
					leaves.push({ element: e, rendered });
					const attr = slotAttribute(e);
					const name =
						attr === undefined
							? "default"
							: (attr.value as AstNode).type === "Literal"
								? unquote(
										source.slice(
											(attr.value as AstNode).start as number,
											(attr.value as AstNode).end as number,
										),
									)
								: evaluateSlotName((attr.value as AstNode).expression, env);
					return [{ name, rendered }];
				}
				case "ParenthesizedExpression":
					return branch(e.expression as AstNode);
				case "ConditionalExpression":
					return choice(
						evaluate(e.test, env),
						() => branch(e.consequent as AstNode),
						() => branch(e.alternate as AstNode),
					);
				case "LogicalExpression": {
					const left = evaluate(e.left, env);
					// Its left side's value, when it renders that: `&&`'s is falsy, so no object.
					const leftPasses =
						e.operator === "&&" ||
						(isKnown(left) && !(left instanceof ObjectValue))
							? []
							: any;
					return choice(
						conditionOf(left, e.operator as string),
						() => branch(e.right as AstNode),
						() => leftPasses,
					);
				}
				case "ArrayExpression":
					return collect
						? (e.elements as (AstNode | null)[]).flatMap((item) =>
								item === null
									? []
									: item.type === "SpreadElement"
										? any
										: branch(item),
							)
						: any;
				default: {
					const value = evaluate(e, env);
					return isKnown(value) && !(value instanceof ObjectValue) ? [] : any;
				}
			}
		};
		return branch(node as AstNode);
	}

	/** The slot an expression names: its value's text. */
	function evaluateSlotName(expression: unknown, env: Env): Value {
		const name = evaluate(expression, env);
		return isKnown(name) ? stringOf(name) : name;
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
		const value = evaluate(branch, envOf(ctx));
		// Markup the frontmatter writes renders here, as if written here.
		if (value instanceof Markup && value.node !== null) {
			if (ctx.certain && once(ctx.owner, branch.start as number))
				ctx.owner.values.push(value);
			return renderFrontmatterMarkup(value.node, ctx, states);
		}
		if (
			ctx.certain &&
			!isKnown(value) &&
			value !== UNKNOWN &&
			once(ctx.owner, branch.start as number)
		)
			ctx.owner.values.push(value);
		return visitOptional((s) => visit(branch, optional(ctx), s), states);
	}

	/** The frontmatter's markup being rendered: markup that renders itself renders nothing more. */
	const rendering = new Set<AstNode>();

	/**
	 * Markup the frontmatter writes, where the template renders it (`ctx`): its elements are the
	 * template's, rendered there; what it renders for certain is recorded in its own content,
	 * which renders where its value does.
	 */
	function renderFrontmatterMarkup(
		node: AstNode,
		ctx: Context,
		states: States,
	): States {
		if (rendering.has(node)) return states;
		rendering.add(node);
		const after = visit(
			node,
			{ ...ctx, owner: markupOf(node), certain: true, value: false },
			states,
		);
		rendering.delete(node);
		return after;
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
			case "Identifier": {
				// A name bound to markup the frontmatter writes may render it, any number of times.
				const value = evaluate(node, envOf(ctx));
				return value instanceof Markup && value.node !== null
					? visitOptional(
							(s) =>
								renderFrontmatterMarkup(
									value.node as AstNode,
									optional(ctx),
									s,
								),
							states,
						)
					: states;
			}
			// A property's name is no name read.
			case "MemberExpression":
				return visit(
					node.computed ? [node.object, node.property] : node.object,
					ctx,
					states,
				);
			case "Property":
				return visit(
					node.computed ? [node.key, node.value] : node.value,
					ctx,
					states,
				);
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
