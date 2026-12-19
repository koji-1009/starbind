// An expression → the id it renders: its text known at build time, from strings, numbers and
// the constants a template's frontmatter declares or imports from other modules, around the
// values known only at run time.

import { parse } from "@astrojs/compiler-rs";
import { toCamelCaseIdentifier } from "./dom-types.ts";

/** An ESTree node as the compiler's JSON gives it. */
export interface AstNode {
	type: string;
	[key: string]: unknown;
}

export function isNode(value: unknown): value is AstNode {
	return typeof (value as { type?: unknown } | null)?.type === "string";
}

/** A module a template imports: its id, by which modules it imports are read, and its source. */
export interface ModuleSource {
	id: string;
	source: string;
}

/**
 * Reads the module a specifier names, imported by the module with the id `importer` (null:
 * the template itself); null when there is none.
 */
export type ModuleReader = (
	specifier: string,
	importer: string | null,
) => ModuleSource | null;

/** Another primitive known at build time, by the text it renders: `true`, `null`, `/re/`, `1n`. */
class Primitive {
	readonly text: string;
	constructor(text: string) {
		this.text = text;
	}
}

/** `null` and `undefined`, for which Astro renders no attribute. */
const NULL = new Primitive("null");
const UNDEFINED = new Primitive("undefined");

/**
 * A readonly object (`as const`) or a module's namespace: its known properties, and the text
 * it renders, null when it may render another (`toString`) or none.
 */
class ObjectValue extends Map<string, Value> {
	readonly text: string | null;
	constructor(text: string | null) {
		super();
		this.text = text;
	}
}

/** A component, an `.astro` module's default export: its text is its code, not known. */
class Component extends ObjectValue {
	readonly module: ModuleSource;
	constructor(module: ModuleSource) {
		super(null);
		this.module = module;
	}
}

/** A value known at build time. */
type Value = string | number | Primitive | ObjectValue;

/** Names bound to constants, each evaluated when it is first used. */
export type Scope = ReadonlyMap<string, () => Value | null>;

const NO_NAMES: ReadonlySet<string> = new Set();

/** A value evaluated on first use; a use while it is being evaluated, as in a cycle, is null. */
function once(evaluate: () => Value | null): () => Value | null {
	let started = false;
	let value: Value | null = null;
	return () => {
		if (!started) {
			started = true;
			value = evaluate();
		}
		return value;
	};
}

/** `x` in `as const`. */
function isConstType(node: unknown): boolean {
	const type = node as AstNode;
	return (
		type.type === "TSTypeReference" &&
		(type.typeName as AstNode).type === "Identifier" &&
		(type.typeName as AstNode).name === "const"
	);
}

/** Two texts joined, or null when either is not known. */
function concat(a: string | null, b: string | null): string | null {
	return a === null || b === null ? null : a + b;
}

/** The name an import or export specifier, or a property's key, gives: `x`, `"x"` or `1`. */
function nameOf(node: unknown): string {
	const name = node as AstNode;
	return String(name.type === "Literal" ? name.value : name.name);
}

/** A template literal's text between its expressions. */
type Quasi = { value: { cooked: string } };

/** The text a value renders, as `String` gives it; null when it is not known. */
function textOf(value: Value | null): string | null {
	if (value instanceof Primitive || value instanceof ObjectValue)
		return value.text;
	return value === null ? null : String(value);
}

/** Keys by which an object renders other than "[object Object]", or not at all. */
const CONVERSIONS = new Set(["toString", "valueOf", "__proto__"]);

/**
 * The value of an expression at build time, else null: literals, joined with template
 * literals and `+`, constants in `scope` that are not among the names `shadowed`, and the
 * properties of readonly objects. An object is readonly when it is, or is in, an object
 * written `as const`.
 */
function evaluate(
	node: unknown,
	scope: Scope,
	shadowed: ReadonlySet<string>,
	readonly = false,
): Value | null {
	if (!isNode(node)) return null;
	const inner = (child: unknown, frozen = readonly) =>
		evaluate(child, scope, shadowed, frozen);
	const text = (child: unknown) => textOf(inner(child));
	switch (node.type) {
		case "ParenthesizedExpression":
		case "TSSatisfiesExpression":
		case "TSNonNullExpression":
			return inner(node.expression);
		case "TSAsExpression":
			return inner(
				node.expression,
				readonly || isConstType(node.typeAnnotation),
			);
		case "Literal":
			if (typeof node.value === "string" || typeof node.value === "number")
				return node.value;
			if (typeof node.value === "boolean")
				return new Primitive(String(node.value));
			if (typeof node.bigint === "string")
				return new Primitive(BigInt(node.bigint).toString());
			// A regular expression renders its pattern, and its flags in their own order, which the
			// compiler gives; the other literal is `null`.
			if (node.regex) {
				const { pattern, flags } = node.regex as {
					pattern: string;
					flags: string;
				};
				return new Primitive(`/${pattern}/${flags}`);
			}
			return NULL;
		case "TemplateLiteral": {
			const quasis = node.quasis as Quasi[];
			const parts = (node.expressions as unknown[]).map(text);
			if (parts.includes(null)) return null;
			return quasis.map((q, i) => q.value.cooked + (parts[i] ?? "")).join("");
		}
		case "BinaryExpression": {
			if (node.operator !== "+") return null;
			const left = inner(node.left);
			const right = inner(node.right);
			// Two numbers add; with a string, or an object, which becomes one, `+` joins the text
			// of both. Other primitives may add, or throw (`1n + 1`).
			if (typeof left === "number" && typeof right === "number")
				return left + right;
			const joins = (v: Value | null) =>
				typeof v === "string" || v instanceof ObjectValue;
			return joins(left) || joins(right)
				? concat(textOf(left), textOf(right))
				: null;
		}
		case "Identifier": {
			const name = node.name as string;
			if (shadowed.has(name)) return null;
			const value = scope.get(name);
			if (value !== undefined) return value();
			return name === "undefined" ? UNDEFINED : null;
		}
		case "MemberExpression": {
			const object = inner(node.object);
			const key = node.computed
				? text(node.property)
				: ((node.property as AstNode).name as string);
			return object instanceof ObjectValue && key !== null
				? (object.get(key) ?? null)
				: null;
		}
		case "ObjectExpression": {
			if (!readonly) return null;
			const properties = node.properties as AstNode[];
			const keyOf = (property: AstNode) => nameOf(property.key);
			const object = new ObjectValue(
				properties.some(
					(p) => p.type === "Property" && CONVERSIONS.has(keyOf(p)),
				)
					? null
					: "[object Object]",
			);
			for (const property of properties) {
				// A spread, a computed key or an accessor may give any key any value.
				if (
					property.type !== "Property" ||
					property.computed ||
					property.kind !== "init"
				)
					return null;
				// `__proto__:` sets the prototype, which gives the object no property of its own.
				if (
					keyOf(property) === "__proto__" &&
					!property.shorthand &&
					!property.method
				)
					continue;
				// Of two values for a key, the object keeps the last.
				const value = inner(property.value);
				if (value === null) object.delete(keyOf(property));
				else object.set(keyOf(property), value);
			}
			return object;
		}
		default:
			return null;
	}
}

/**
 * An id as an expression renders it: its text, around the values known only at run time,
 * each named for the parameter it is passed by. `parts` has one more item than `params`.
 */
export interface IdTemplate {
	parts: string[];
	params: string[];
}

/** Part of an id, and whether its value is surely a string, so that `+` joins it. */
interface Piece extends IdTemplate {
	string: boolean;
}

function join(a: Piece, b: Piece): Piece {
	return {
		parts: [
			...a.parts.slice(0, -1),
			(a.parts.at(-1) as string) + b.parts[0],
			...b.parts.slice(1),
		],
		params: [...a.params, ...b.params],
		string: true,
	};
}

/** An expression without what changes only its type, or makes it optional: `( )`, `as`, `!`, `?.`. */
function strip(node: unknown): AstNode {
	let inner = node as AstNode;
	while (
		[
			"ParenthesizedExpression",
			"TSAsExpression",
			"TSSatisfiesExpression",
			"TSNonNullExpression",
			"ChainExpression",
		].includes(inner.type)
	)
		inner = inner.expression as AstNode;
	return inner;
}

/** The words an expression is written with: `item.id` → item, id; `getId(x)` → getId. */
function wordsOf(node: unknown): string[] {
	const expression = strip(node);
	switch (expression.type) {
		case "Identifier":
			return [expression.name as string];
		case "MemberExpression": {
			const object = wordsOf(expression.object);
			const key = expression.property as AstNode;
			if (!expression.computed) return [...object, key.name as string];
			return typeof key.value === "string" ? [...object, key.value] : object;
		}
		case "CallExpression":
			return wordsOf(expression.callee);
		default:
			return [];
	}
}

/** Words a parameter cannot be named, in strict mode. */
const RESERVED = new Set(
	"arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield".split(
		" ",
	),
);

/** The name of the parameter a value is passed by: from its expression, else `value`. */
function paramName(node: unknown): string {
	const name = toCamelCaseIdentifier(wordsOf(node).join("-")) || "value";
	return RESERVED.has(name) ? `${name}Value` : name;
}

/** The pieces of an id: text known at build time, around the values left to run time. */
function pieceOf(
	node: unknown,
	scope: Scope,
	shadowed: ReadonlySet<string>,
	value = evaluate(node, scope, shadowed),
): Piece {
	const text = textOf(value);
	if (text !== null)
		return {
			parts: [text],
			params: [],
			string: typeof value === "string" || value instanceof ObjectValue,
		};
	const expression = strip(node);
	const piece = (child: unknown) => pieceOf(child, scope, shadowed);
	if (expression.type === "TemplateLiteral") {
		const quasis = expression.quasis as Quasi[];
		const text = (i: number): Piece => ({
			parts: [(quasis[i] as Quasi).value.cooked],
			params: [],
			string: true,
		});
		return (expression.expressions as unknown[]).reduce(
			(joined: Piece, child, i) =>
				join(join(joined, piece(child)), text(i + 1)),
			text(0),
		);
	}
	if (expression.type === "BinaryExpression" && expression.operator === "+") {
		const left = piece(expression.left);
		const right = piece(expression.right);
		// Values that may both be numbers may add: the sum is one value.
		if (left.string || right.string) return join(left, right);
	}
	return { parts: ["", ""], params: [paramName(expression)], string: false };
}

/**
 * The id an expression renders, else null for one that renders none: nothing (`{}`), `null`
 * or `undefined`. Any other value renders its text, as `String` gives it. The text known at
 * build time is evaluated; every other value is one the id's function is passed at run time.
 */
export function evaluateId(
	node: unknown,
	scope: Scope,
	shadowed: ReadonlySet<string>,
): IdTemplate | null {
	const value = evaluate(node, scope, shadowed);
	if (
		value === NULL ||
		value === UNDEFINED ||
		strip(node).type === "JSXEmptyExpression"
	)
		return null;
	const { parts, params } = pieceOf(node, scope, shadowed, value);
	// Each parameter has its own name: `a`, `a2`, `a3`.
	const names = new Set<string>();
	const unique = params.map((param) => {
		let name = param;
		for (let n = 2; names.has(name); n++) name = `${param}${n}`;
		names.add(name);
		return name;
	});
	return { parts, params: unique };
}

/**
 * The module of the component a tag names in a scope: an import (`Card`), or a member of one
 * (`UI.Card`); null for any other.
 */
export function componentOf(tag: string, scope: Scope): ModuleSource | null {
	const [first, ...members] = tag.split(".");
	let value = scope.get(first as string)?.() ?? null;
	for (const member of members)
		value = value instanceof ObjectValue ? (value.get(member) ?? null) : null;
	return value instanceof Component ? value.module : null;
}

/**
 * The constants of a template's frontmatter: its top-level `const`s, and what it imports from
 * modules `read` reads, whose own `const`s, imports and exports are followed in turn.
 */
export function frontmatterScope(
	frontmatter: unknown,
	read: ModuleReader,
): Scope {
	/** The exports of each module read, by id. */
	const modules = new Map<string, Map<string, () => Value | null>>();

	/** The exports of the module a specifier names, imported by `importer`. */
	function exportsOf(specifier: unknown, importer: string | null): Scope {
		const module = read(specifier as string, importer);
		if (module === null) return new Map();
		const known = modules.get(module.id);
		if (known !== undefined) return known;
		const exports = new Map<string, () => Value | null>();
		// Known before it is linked, so that a cycle of imports ends.
		modules.set(module.id, exports);
		if (module.id.endsWith(".astro")) {
			const component = new Component(module);
			exports.set("default", () => component);
			return exports;
		}
		// The compiler parses a module as a frontmatter; one it cannot parse has no statements.
		const { ast } = parse(`---\n${module.source}\n---\n`);
		link((ast as AstNode).frontmatter as AstNode, module.id, exports);
		return exports;
	}

	/**
	 * An object of a module's exports, as `import * as` gives it. Having no prototype, it has
	 * no `toString`, and renders none: `String` throws.
	 */
	function namespaceOf(exports: Scope): Value {
		const object = new ObjectValue(null);
		for (const [name, value] of exports) {
			const v = value();
			if (v !== null) object.set(name, v);
		}
		return object;
	}

	/** The constants a program declares and imports; its exports go into `exports`. */
	function link(
		frontmatter: AstNode,
		id: string | null,
		exports: Map<string, () => Value | null>,
	): Scope {
		const body = (frontmatter.program as AstNode).body as AstNode[];
		const scope = new Map<string, () => Value | null>();
		const local = (name: string) => () => scope.get(name)?.() ?? null;
		const imported = (from: unknown, name: string) => () =>
			exportsOf(from, id).get(name)?.() ?? null;
		/** The names a `const` declares, each bound to its value. */
		const declare = (declaration: AstNode): string[] => {
			if (
				declaration.type !== "VariableDeclaration" ||
				declaration.kind !== "const"
			)
				return [];
			const names: string[] = [];
			for (const declarator of declaration.declarations as AstNode[]) {
				const target = declarator.id as AstNode;
				if (target.type !== "Identifier") continue;
				const name = target.name as string;
				scope.set(
					name,
					once(() => evaluate(declarator.init, scope, NO_NAMES)),
				);
				names.push(name);
			}
			return names;
		};
		/** `export * from`, after the rest: a module's own exports come first. */
		const stars: AstNode[] = [];

		for (const statement of body) {
			if (statement.importKind === "type" || statement.exportKind === "type")
				continue;
			switch (statement.type) {
				case "ImportDeclaration":
					for (const specifier of statement.specifiers as AstNode[]) {
						if (specifier.importKind === "type") continue;
						const name = (specifier.local as AstNode).name as string;
						const from = (statement.source as AstNode).value;
						scope.set(
							name,
							once(
								specifier.type === "ImportNamespaceSpecifier"
									? () => namespaceOf(exportsOf(from, id))
									: imported(
											from,
											specifier.type === "ImportDefaultSpecifier"
												? "default"
												: nameOf(specifier.imported),
										),
							),
						);
					}
					break;
				case "VariableDeclaration":
					declare(statement);
					break;
				case "ExportNamedDeclaration": {
					if (statement.declaration !== null) {
						for (const name of declare(statement.declaration as AstNode))
							exports.set(name, local(name));
						break;
					}
					const from = (statement.source as AstNode | null)?.value;
					for (const specifier of statement.specifiers as AstNode[]) {
						if (specifier.exportKind === "type") continue;
						const name = nameOf(specifier.local);
						exports.set(
							nameOf(specifier.exported),
							from === undefined ? local(name) : once(imported(from, name)),
						);
					}
					break;
				}
				case "ExportDefaultDeclaration":
					exports.set(
						"default",
						once(() => evaluate(statement.declaration, scope, NO_NAMES)),
					);
					break;
				case "ExportAllDeclaration":
					stars.push(statement);
					break;
			}
		}
		for (const star of stars) {
			const from = (star.source as AstNode).value;
			if (star.exported !== null) {
				exports.set(
					nameOf(star.exported),
					once(() => namespaceOf(exportsOf(from, id))),
				);
				continue;
			}
			for (const [name, value] of exportsOf(from, id))
				if (name !== "default" && !exports.has(name)) exports.set(name, value);
		}
		return scope;
	}

	return link(frontmatter as AstNode, null, new Map());
}
