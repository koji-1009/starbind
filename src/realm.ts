// The server's modules as Vite's module runner gives them, run one statement at a time in one
// node:vm realm: a name that a statement declares is a build-time constant unless what gives
// it its value failed or read what the build does not decide (docs/guide.md, "Build-time
// constants").

import { AsyncLocalStorage } from "node:async_hooks";
import {
	SourceMap,
	type SourceMapPayload,
	type SourceMapping,
} from "node:module";
import { promiseHooks } from "node:v8";
import vm from "node:vm";
import type { ESTree, VisitorObject } from "vite";
import type { ModuleRunner } from "vite/module-runner";
import { GIVEN_UP, Waits } from "./waits.ts";

/** A node of the ESTree ASTs Vite's `parseSync` and compiler-rs give. */
export interface Node {
	type: string;
	start: number;
	end: number;
	[key: string]: unknown;
}

/**
 * What the evaluation running did: read what the build does not decide; reach, before that, a
 * `return` of a component's function; reach the end of the code run; wait for what nothing settled.
 */
interface Evaluation {
	unknown: boolean;
	returned: boolean;
	ended: boolean;
	givenUp?: boolean;
}
/** None outside the templates' code. */
const evaluation = new AsyncLocalStorage<Evaluation | undefined>();

/** What reading a value the build does not decide does: it marks the evaluation, and throws. */
export function unknown(): never {
	const store = evaluation.getStore();
	if (store !== undefined) store.unknown = true;
	throw new Error("[starbind] not known at build time");
}

/** Whether the promise made is `handle`'s own. */
let handling = false;

/**
 * Handles a promise the templates' code makes, as it is made: what is not known may reject one
 * the source awaits later, or never, and a rejection nothing handles by then is an error of the
 * process.
 */
function handle(promise: Promise<unknown>) {
	if (handling || evaluation.getStore() === undefined) return;
	handling = true;
	// The promise may be of a class of the source's, whose code this must not run: `then` makes its
	// own with the constructor this one names or, where it names none, with V8's.
	Object.defineProperty(promise, "constructor", { configurable: true });
	Promise.prototype.then.call(promise, undefined, () => {});
	Reflect.deleteProperty(promise, "constructor");
	handling = false;
}

/** How much of the templates' code runs: while any does, Node tells `handle` of each promise. */
let running = 0;
let stop: ReturnType<typeof promiseHooks.onInit>;

function enter() {
	if (running++ === 0) stop = promiseHooks.onInit(handle);
}

function leave() {
	if (--running === 0) stop();
}

/**
 * Runs `run`, and gives what it returns with what it read: `unknown` is set once it reads what
 * is not known, even if it catches what that throws, and in what it runs after an `await`.
 */
export function tracked<T>(run: () => T): [T, Evaluation] {
	const store = { unknown: false, returned: false, ended: false };
	enter();
	try {
		return [evaluation.run(store, run), store];
	} finally {
		leave();
	}
}

/** Runs `run`: its value, or `fallback`'s when it throws or reads what is not known. */
export function attempt<T>(run: () => T, fallback: () => T): T {
	try {
		const [value, store] = tracked(run);
		if (!store.unknown) return value;
	} catch {}
	return fallback();
}

/** What code run gives: its value, if known, and whether it returned for certain. */
interface Ran {
	value: unknown;
	known: boolean;
	returned: boolean;
}

const opaques = new WeakMap<object, object>();
/** The views binding a value makes, which binding again leaves as they are. */
const views = new WeakSet<object>();
/** A proxy's traps that each read what is not known. */
export const UNKNOWN_HANDLER = Object.fromEntries(
	Object.getOwnPropertyNames(Reflect).map((trap) => [trap, unknown]),
);

/** A value known only as itself: reading, calling or changing it is not known. */
export function opaque(value: object): object {
	let view = opaques.get(value);
	if (view === undefined) {
		view = new Proxy(value, UNKNOWN_HANDLER);
		opaques.set(value, view);
		views.add(view);
	}
	return view;
}

/** A value not known, a prop's or a name's: reading it is not known. */
export const NOT_KNOWN = opaque({});
/** Whether a value is a function known only as itself: calling it is not known. */
export const isOpaque = (value: unknown) =>
	typeof value === "function" && views.has(value);
/** A primitive not known, a name's: reading it is not known, but for `isText`. */
export const SOME_TEXT = opaque({});

/**
 * Leaves out the functions an object holds by the names that match: each is read as the function
 * it is, and only a call of it is not known.
 */
function leaveOut(
	holder: Record<string, () => unknown> | undefined,
	names: RegExp,
) {
	const functions = Object(holder);
	for (const name of Object.getOwnPropertyNames(functions))
		if (names.test(name))
			functions[name] = new Proxy(functions[name], { apply: unknown });
}

/** What is put into the code from `from` to `to`: around it, or with no `after` in its place. */
interface Edit {
	from: number;
	to: number;
	before: string;
	after?: string;
}

/** What is called of a `magic-string`, whose types the package cannot name: it is Astro's. */
interface EditedText {
	appendRight(at: number, text: string): unknown;
	prependLeft(at: number, text: string): unknown;
	update(from: number, to: number, text: string): unknown;
	toString(): string;
}

/** Text put into a module's code, read back by range: edits inside the range only. */
class Edits {
	/** Of two that start at the same place, the first is around the other. */
	readonly #edits: Edit[] = [];
	readonly code: string;
	readonly #MagicString: Dependencies["MagicString"];

	constructor(code: string, { MagicString }: Dependencies) {
		this.code = code;
		this.#MagicString = MagicString;
	}

	/** Puts `before` and `after` around the code from `from` to `to`. */
	wrap(from: number, to: number, before: string, after: string) {
		this.#edits.push({ from, to, before, after });
	}

	/** As `wrap`, around those there are. */
	wrapAll(from: number, to: number, before: string, after: string) {
		this.#edits.unshift({ from, to, before, after });
	}

	/** Puts `text` in place of the code from `from` to `to`. */
	replace(from: number, to: number, text: string) {
		this.#edits.push({ from, to, before: text });
	}

	/**
	 * The code from `from` to `to` with the edits in it; `inside`: without those of exactly that
	 * code, which are its parents'. What is put where it starts or ends is beside it: before the
	 * statement a template starts, say.
	 */
	slice(from: number, to: number, inside = false): string {
		const text = new this.#MagicString(this.code.slice(from, to), {
			offset: -from,
		});
		let at = from;
		const edits = this.#edits
			.filter(
				(edit) =>
					edit.from >= from &&
					edit.to <= to &&
					edit.to > from &&
					edit.from < to &&
					!(inside && edit.from === from && edit.to === to),
			)
			.sort((a, b) => a.from - b.from);
		for (const { from, to, before, after } of edits) {
			// In code that another is in place of.
			if (from < at) continue;
			if (after !== undefined) {
				text.appendRight(from, before);
				text.prependLeft(to, after);
			} else if (from === to) text.appendRight(from, before);
			else {
				text.update(from, to, before);
				at = to;
			}
		}
		return text.toString();
	}
}

/** The nodes of some types in a program, or in a template but its frontmatter, in the order they start. */
export function nodesOf(
	{ Visitor }: Dependencies,
	types: keyof VisitorObject | (keyof VisitorObject)[],
	tree: Node,
): Node[] {
	const nodes: Node[] = [];
	const add = (node: Node) => nodes.push(node);
	new Visitor(
		Object.fromEntries([types].flat().map((type) => [type, add])),
	).visit(tree as unknown as ESTree.Program);
	return nodes.sort((a, b) => a.start - b.start);
}

/** Finds those of each of some types in a tree, as `nodesOf` does, which it walks once. */
export function finderOf<T extends keyof VisitorObject>(
	dependencies: Dependencies,
	types: T[],
	tree: Node,
) {
	const nodes = nodesOf(dependencies, types, tree);
	return (...found: T[]) =>
		nodes.filter((n) => (found as string[]).includes(n.type));
}

export const isIn = (node: Node, around: Node) =>
	node.start >= around.start && node.end <= around.end;

/** Those of some nodes that are not in one of others. */
export const outside = (nodes: Node[], others: Node[]) =>
	nodes.filter((n) => !others.some((o) => isIn(n, o)));

/** Those of some nodes that are in some code, but not in one of `others` in it. */
export const ownOf = (nodes: Node[], code: Node, others: Node[]) =>
	outside(
		nodes.filter((n) => isIn(n, code)),
		others.filter((o) => isIn(o, code)),
	);

function lineStarts(text: string, breaks: RegExp): number[] {
	return [0, ...[...text.matchAll(breaks)].map((m) => m.index + m[0].length)];
}

/** The index of the last line that starts at or before `at`. */
function lineOf(starts: number[], at: number): number {
	let low = 0;
	let high = starts.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if ((starts[mid] as number) <= at) low = mid;
		else high = mid - 1;
	}
	return low;
}

/** Where offsets of the code Astro's compile wrote are in its source, by its source map. */
class Positions {
	readonly #code: number[];
	readonly #source: number[];
	readonly map: SourceMap;
	readonly source: string;

	constructor({ code, map }: Compile, source: string) {
		this.map = new SourceMap(map);
		this.source = source;
		this.#code = lineStarts(code, /\n/g);
		// What ends a line of a source, ECMA-426 leaves to the tool that writes the map: compiler-rs.
		this.#source = lineStarts(source, /\r\n?|\n/g);
	}

	/**
	 * The offset in the source that `at` maps to, by the segment at or before it on its line; null
	 * if there is none.
	 */
	sourceOf(at: number): number | null {
		const { line, entry } = this.#entry(at);
		return "originalLine" in entry && entry.generatedLine === line
			? this.#sourceOffset(entry)
			: null;
	}

	/**
	 * The segment at or before `at`, on any line: where it starts in the code, and where it
	 * points in the source.
	 */
	segmentBefore(at: number): { code: number; source: number } {
		const entry = this.#entry(at).entry as SourceMapping;
		return {
			code: (this.#code[entry.generatedLine] as number) + entry.generatedColumn,
			source: this.#sourceOffset(entry),
		};
	}

	/** The line of an offset of the code, and the map's segment at or before the offset. */
	#entry(at: number) {
		const line = lineOf(this.#code, at);
		const column = at - (this.#code[line] as number);
		return { line, entry: this.map.findEntry(line, column) };
	}

	#sourceOffset(entry: SourceMapping): number {
		return (this.#source[entry.originalLine] as number) + entry.originalColumn;
	}

	/** The line of an offset in the source, from 1. */
	lineOf(offset: number): number {
		return lineOf(this.#source, offset) + 1;
	}
}

/** A module the realm runs: its code, the statements in it, and what its source says. */
export interface Module {
	id: string;
	/** Its file, as the module runner names it. */
	file: string;
	program: Node;
	edits: Edits;
	/**
	 * The declarations of the source by where the statements they are compiled to start in the
	 * code; null for a source not JavaScript.
	 */
	declarations: Map<number, Node> | null;
	/** The tags an `.astro` source writes and their attributes, in the order they start. */
	template: Record<"JSXOpeningElement" | "JSXAttribute", Node[]> | null;
	/**
	 * The names an `.astro` source's frontmatter declares at its top: what a `const` that is a name
	 * alone is written as; null for any other.
	 */
	constants: Map<string, Node | null>;
	/** For an `.astro` source: the code Astro's compile wrote, and where it is in the source. */
	compiled: { code: string; positions: Positions } | null;
	/** The names the module runner gives the module. */
	keys: string[];
}

/** The nodes of a type in a binding pattern, not in the code of its defaults and keys. */
function patternNodes(
	dependencies: Dependencies,
	type: "Identifier" | "AssignmentPattern",
	pattern: Node,
): Node[] {
	const all = finderOf(
		dependencies,
		["Identifier", "AssignmentPattern", "Property"],
		{ ...pattern, type: "Program", body: [pattern] },
	);
	return outside(all(type), [
		...all("AssignmentPattern").map((n) => n.right as Node),
		// The key of `{ a }` is where its name is.
		...all("Property")
			.filter((p) => !p.shorthand)
			.map((p) => p.key as Node),
	]);
}

/** The names a binding pattern declares. */
export const patternNames = (
	dependencies: Dependencies,
	pattern: Node,
): string[] =>
	// Most are a name alone, which needs no walk.
	pattern.type === "Identifier"
		? [pattern.name as string]
		: [
				...new Set(
					patternNodes(dependencies, "Identifier", pattern).map(
						(n) => n.name as string,
					),
				),
			];

/** The call of a declarator that imports as the module runner writes it: `await <key>(…)`. */
export function runnerImport(
	module: Module,
	declarator: Node | undefined,
): Node | undefined {
	const call = (declarator?.init as Node | null | undefined)?.argument as
		| Node
		| undefined;
	return module.keys.includes(
		(call?.callee as Node | undefined)?.name as string,
	)
		? call
		: undefined;
}

export function declaredNames(
	dependencies: Dependencies,
	statement: Node,
): string[] {
	if (statement.type === "VariableDeclaration")
		return (statement.declarations as Node[]).flatMap((d) =>
			patternNames(dependencies, d.id as Node),
		);
	const id = statement.id as Node | null | undefined;
	return id ? [id.name as string] : [];
}

/**
 * A value written `as const` or `<const>`, in `( )`, or before `satisfies` or `!`, which leave
 * it so.
 */
function isAsConst(node: unknown): boolean {
	let n = node as Node | null | undefined;
	while (
		n?.type === "TSSatisfiesExpression" ||
		n?.type === "ParenthesizedExpression" ||
		n?.type === "TSNonNullExpression"
	)
		n = n.expression as Node;
	const type = n?.typeAnnotation as Node | undefined;
	return (
		(n?.type === "TSAsExpression" || n?.type === "TSTypeAssertion") &&
		type?.type === "TSTypeReference" &&
		(type.typeName as Node).name === "const"
	);
}

/** The names of the enum or namespace a declaration declares, outermost first: `A.B`, or `A`. */
function dottedNames({ id }: Node): string[] {
	const names: string[] = [];
	let left = id as Node;
	for (; left.type === "TSQualifiedName"; left = left.left as Node)
		names.unshift((left.right as Node).name as string);
	return [left.name as string, ...names];
}

/** A declaration of a source, `depth` dots into its name: in `namespace A.B`, `B` is 1 deep. */
interface Declared {
	node: Node;
	depth: number;
}

/** The name Vite gives the value of a default export that has none. */
const DEFAULT_EXPORT = /^__vi.+_export_default__$/;

/** The names a declaration gives in the code; `default`, which is no name, for a default export. */
function namesOf(
	dependencies: Dependencies,
	{ node, depth }: Declared,
): string[] {
	if (TS_DECLARATIONS.has(node.type))
		return [dottedNames(node)[depth] as string];
	return node.type === "ExportDefaultDeclaration"
		? ["default"]
		: declaredNames(dependencies, node);
}

/**
 * The declarations of a source by where the statements they are compiled to start in the code: by
 * their names, which Vite, oxc and Astro's compiler keep. A source map does not tell: the tools
 * that write one differ in what ends a line.
 */
function declarationsOf(
	dependencies: Dependencies,
	program: Node,
	source: Node,
): Map<number, Node> {
	const found = new Map<number, Node>();
	const match = (statements: Node[], declared: Declared[]) => {
		const byName = new Map<string, Declared[]>();
		for (const d of declared)
			for (const name of namesOf(dependencies, d))
				byName.set(name, [...(byName.get(name) ?? []), d]);
		// `declare module "m"` has no name, nor have most statements.
		const named = (name: unknown) => byName.get((name ?? "") as string) ?? [];
		for (const statement of statements) {
			const [name] = declaredNames(dependencies, statement);
			const own = named(name?.replace(DEFAULT_EXPORT, "default"));
			// Merged with a namespace, a class or a function is the statement of its own type.
			const [first] = [
				...own.filter(({ node }) => node.type === statement.type),
				...own,
			];
			if (first) found.set(statement.start, first.node);
			const filled = filledAgain(statement);
			const again = named(filled?.name).filter(({ node }) =>
				TS_DECLARATIONS.has(node.type),
			);
			if (filled && again[0]) {
				found.set(statement.start, again[0].node);
				match(
					filled.statements,
					again.flatMap(({ node, depth }) => inNamespace(node, depth)),
				);
			}
		}
	};
	// What a frontmatter exports is beside its component's function, the first passed `$$result`.
	const component = nodesOf(dependencies, [...FUNCTIONS], program).find(
		(fn) => (fn.params as Node[])[0]?.name === "$$result",
	);
	match(
		[
			...(program.body as Node[]),
			...(((component?.body as Node | undefined)?.body ?? []) as Node[]),
		],
		declaredIn(source.body as Node[]),
	);
	return found;
}

/**
 * What a statement fills as TypeScript writes an enum declared again (`A = function(A) { … }(A)`)
 * and a namespace (`(function(_A) { … })(A || (A = {}))`), which no source writes: the name, and
 * the statements that fill it; null for any other statement.
 */
function filledAgain({
	expression,
}: Node): { name: unknown; statements: Node[] } | null {
	const whole = expression as Node | undefined;
	const assigns = whole?.type === "AssignmentExpression";
	const call = (assigns ? whole.right : whole) as Node | undefined;
	const { callee, arguments: args } = (call ?? {}) as {
		callee?: Node;
		arguments: Node[];
	};
	if (callee?.type !== "FunctionExpression") return null;
	const assignment = assigns ? whole : (args[0]?.right as Node | undefined);
	return assignment?.type === "AssignmentExpression"
		? {
				name: (assignment.left as Node).name,
				statements: (callee.body as Node).body as Node[],
			}
		: null;
}

/** What the statements of a source declare that is in the code: not its types. */
const declaredIn = (statements: Node[]): Declared[] =>
	statements
		.flatMap((s) => [s, s.declaration as Node | null | undefined])
		.filter((node) => node && VALUE_DECLARATIONS.has(node.type))
		.map((node) => ({ node: node as Node, depth: 0 }));

/** The names the statements of a frontmatter declare, as `Module` has them. */
function constantsOf(
	dependencies: Dependencies,
	statements: Node[],
): Module["constants"] {
	const imported = statements
		.filter((s) => s.type === "ImportDeclaration")
		.flatMap((s) => s.specifiers as Node[])
		.map((s) => (s.local as Node).name as string);
	const declared = declaredIn(statements).map(({ node }) => node);
	const names = declared.flatMap((node) => declaredNames(dependencies, node));
	return new Map<string, Node | null>([
		...[...imported, ...names].map((name) => [name, null] as const),
		...declared
			.filter((node) => node.kind === "const")
			.flatMap((node) => node.declarations as Node[])
			.filter(({ id }) => (id as Node).type === "Identifier")
			.map(
				({ id, init }) =>
					[(id as Node).name as string, init as Node | null] as const,
			),
	]);
}

/** What is declared in a namespace, or in the one its dotted name nests in it. */
const inNamespace = (node: Node, depth: number): Declared[] =>
	depth + 1 < dottedNames(node).length
		? [{ node, depth: depth + 1 }]
		: declaredIn(((node.body as Node).body ?? []) as Node[]);

/** What a statement that gives a name a value in the code is written as in a source. */
const VALUE_DECLARATIONS = new Set([
	"VariableDeclaration",
	"FunctionDeclaration",
	"ClassDeclaration",
	"ExportDefaultDeclaration",
	"TSEnumDeclaration",
	"TSModuleDeclaration",
]);

/** What a name is bound to: its value as the build knows it, or `NOT_KNOWN`. */
type Binder = (value: unknown) => unknown;
const asIs: Binder = (value) => value;
const notKnown: Binder = () => NOT_KNOWN;
/** How many items V8 is given of a value not known: more than a pattern names. */
const ITEMS = 1000;

/** How the runtime marks what it renders, and what a statement's names are bound to. */
interface Hooks {
	/** Edits an `.astro` module's code before it runs. */
	instrument(module: Module, scope: object): void;
	/**
	 * The exports of a module that runs outside the realm, as a module of it imports them:
	 * Astro's runtime, wrapped; null for any other, whose exports are bound as the template's
	 * own values are.
	 */
	external(namespace: Record<string, unknown>): Record<string, unknown> | null;
	/** Whether an object is known as it is: a component, markup, the props a page passes. */
	isKnown(value: unknown): boolean;
	/** Props as a template reads them: one that is `NOT_KNOWN` is not known. */
	passed(props: Record<string, unknown>): object;
}

export const FUNCTIONS = new Set([
	"FunctionExpression",
	"ArrowFunctionExpression",
	"FunctionDeclaration",
] as const);
const TS_DECLARATIONS = new Set(["TSEnumDeclaration", "TSModuleDeclaration"]);

const WRAPPERS = new Set([
	"ParenthesizedExpression",
	"TSAsExpression",
	"TSSatisfiesExpression",
	"TSNonNullExpression",
	"TSTypeAssertion",
	"TSInstantiationExpression",
]);

export const isFunction = ({ type }: Node) =>
	(FUNCTIONS as Set<string>).has(type);

/** An expression without what changes nothing of its value: `( )`, `as`, `!`. */
export function strip(node: Node): Node {
	let n = node;
	while (WRAPPERS.has(n.type)) n = n.expression as Node;
	return n;
}

/** The enum or namespace of the source that a statement of the code is compiled from. */
function typeScriptDeclaration(
	{ declarations }: Module,
	statement: Node,
): Node | undefined {
	const source = declarations?.get(statement.start);
	return TS_DECLARATIONS.has(source?.type as string) ? source : undefined;
}

/** Statements in the order they run: function declarations first. */
export function inOrder(statements: Node[]): Node[] {
	const hoisted = (s: Node) => s.type === "FunctionDeclaration";
	return [
		...statements.filter(hoisted),
		...statements.filter((s) => !hoisted(s)),
	];
}

/**
 * Throws where a literal is an invalid regular expression, which the parser does not say, and with
 * which JavaScript runs nothing of the module. Marked, as Vite's runner marks what the server could
 * not transform: it is Astro's to report too.
 */
function checkRegex({ regex }: Node, { file }: Module): void {
	if (!regex) return;
	const { pattern, flags } = regex as { pattern: string; flags: string };
	try {
		new RegExp(pattern, flags);
	} catch (err) {
		throw Object.assign(err as Error, { runnerError: err, id: file });
	}
}

/**
 * Makes a call of a function the source declares not known (docs/guide.md, "Build-time constants"):
 * every function in the code but those Vite (the getters of exports), Astro (a component's and
 * its slots', passed `$$result`) and TypeScript (the function that makes an enum or a namespace)
 * write. And puts `goOn` where code may go on after it waited, but around each `await`, which it
 * returns: that is inside any other edit that starts where the `await` does.
 */
function instrumentFunctions(
	module: Module,
	dependencies: Dependencies,
): Node[] {
	const { program, edits, keys } = module;
	const find = finderOf(
		dependencies,
		[
			...FUNCTIONS,
			"BlockStatement",
			"StaticBlock",
			"SwitchCase",
			"CallExpression",
			"ForOfStatement",
			"AwaitExpression",
			"Literal",
		],
		program,
	);
	for (const literal of find("Literal")) checkRegex(literal, module);
	const functions = find(...FUNCTIONS);
	// The compiler's own functions, named `$$` as its names are, hold only its code.
	const compilers = functions.filter((fn) =>
		((fn.id as Node | null)?.name as string | undefined)?.startsWith("$$"),
	);
	const all = (...types: Parameters<typeof find>) =>
		outside(find(...types), compilers);
	/** The statements in blocks. */
	const inner = all("BlockStatement", "StaticBlock", "SwitchCase").flatMap(
		(n) => (n.body ?? n.consequent) as Node[],
	);
	const statements = [...(program.body as Node[]), ...inner].sort(
		(a, b) => a.start - b.start,
	);
	const calls = all("CallExpression");
	/** The functions not to make unknown, as what they are passed to, or called by, writes them. */
	const given = new Set(
		calls
			.filter((c) => keys.includes((c.callee as Node).name as string))
			.flatMap((c) => c.arguments as Node[]),
	);
	/** The functions TypeScript makes, each called where it is written. */
	const made = new Set<Node>();
	for (const call of calls) {
		const fn = call.callee as Node;
		if (!isFunction(fn)) continue;
		// The innermost: a frontmatter's are in its component's function.
		const statement = statements.findLast((s) => isIn(call, s)) as Node;
		if (typeScriptDeclaration(module, statement)) made.add(fn);
	}
	for (const fn of all(...FUNCTIONS)) {
		if (
			given.has(fn) ||
			made.has(fn) ||
			((fn.params as Node[])[0]?.name as string) === "$$result"
		)
			continue;
		const { type, start, end } = fn.body as Node;
		if (type === "BlockStatement")
			edits.replace(start + 1, start + 1, "$sb.unknown();");
		else edits.wrap(start, end, "($sb.unknown(),", ")");
	}
	// In a block: maybe a `catch`, or after a loop that waits.
	for (const { start } of inner) edits.replace(start, start, "$sb.goOn();");
	for (const loop of all("ForOfStatement").filter((n) => n.await)) {
		const { start, end } = loop.body as Node;
		edits.wrap(start, end, "{$sb.goOn();", "}");
	}
	return all("AwaitExpression");
}

/** What Astro's compile wrote for an `.astro` module: its code, and its map to the source. */
export interface Compile {
	code: string;
	map: SourceMapPayload;
}

export interface Dependencies {
	parseSync: typeof import("vite").parseSync;
	Visitor: typeof import("vite").Visitor;
	/** compiler-rs's `parse`. */
	parseAstro(source: string): { ast: Node };
	moduleRunner: typeof import("vite/module-runner");
	/** `offset` is added to each place it is given. */
	MagicString: new (
		code: string,
		options: { offset: number },
	) => EditedText;
	/**
	 * What Astro's compile wrote for the module of an id, as Vite's plugins passed it on; undefined
	 * for one it did not compile.
	 */
	compiled(id: string): Compile | undefined;
}

/** The methods of an array that do not change it. */
const CHANGES_NOTHING =
	/^(at|concat|entries|every|filter|find(Last)?(Index)?|flat(Map)?|forEach|includes|(lastI|i)ndexOf|join|keys|map|reduce(Right)?|slice|some|to(Reversed|Sorted|Spliced)|values|with)$/;

/** The realm the server's modules run in, with what the build does not decide taken out. */
export class Realm {
	readonly context = vm.createContext(
		{},
		{ codeGeneration: { strings: false, wasm: false } },
	);

	/** What the code put into modules calls: `unknown`, and the renderer's helpers. */
	readonly helpers: Record<string, unknown> = {
		unknown,
		/** A `return` reached: for certain, if nothing read before it is not known. */
		returns: () => {
			const store = evaluation.getStore() as Evaluation;
			store.returned ||= !store.unknown;
		},
		end: () => {
			(evaluation.getStore() as Evaluation).ended = true;
		},
		/**
		 * Where code may go on after it waited: code given up stops there, which other code of the
		 * check has settled what it waited for, and which might change what is known by then.
		 */
		goOn: (value: unknown) => {
			if (evaluation.getStore()?.givenUp) unknown();
			return value;
		},
	};
	/** JavaScript's own functions that change nothing but through a function they are passed. */
	readonly pure: Set<unknown>;
	readonly waits = new Waits();
	/** The modules run, by their ids. */
	readonly modules = new Map<string, Module>();
	/** The modules run, by the object of their exports. */
	readonly byExports = new WeakMap<object, Module>();
	readonly hooks: Hooks;
	readonly dependencies: Dependencies;
	readonly #global: object;

	constructor(hooks: Hooks, dependencies: Dependencies) {
		this.hooks = hooks;
		this.dependencies = dependencies;
		const global = vm.runInContext("globalThis", this.context);
		this.#global = global;
		global.$sb = this.helpers;
		this.helpers.String = global.String;
		this.helpers.Boolean = global.Boolean;
		this.pure = new Set(
			[
				{
					holder: global,
					names: /^(String|Number|Boolean|is(NaN|Finite)|Map|RegExp|Set)$/,
				},
				{ holder: globalThis, names: /^URL(SearchParams)?$/ },
				{ holder: global.Math, names: /./ },
				{ holder: global.Object, names: /^(keys|values|entries)$/ },
				{ holder: global.String.prototype, names: /./ },
				{ holder: global.Array.prototype, names: CHANGES_NOTHING },
			].flatMap(({ holder, names }) =>
				Object.getOwnPropertyNames(holder)
					.filter((name) => names.test(name))
					.map((name) => holder[name]),
			),
		);
		// What gives another value for the same arguments: chance, the clock and the machine's time
		// zone, the locale.
		// Node has `Temporal` from 26.
		const temporal = Object(global.Temporal);
		leaveOut(global.Math, /^random$/);
		leaveOut(temporal.Now, /^/);
		const classes = [global, temporal].flatMap((holder) =>
			Object.getOwnPropertyNames(holder).map((name) => holder[name]),
		);
		for (const cls of [...classes, Object.getPrototypeOf(global.Int8Array)])
			leaveOut(cls?.prototype, /^(toLocale|localeCompare)/);
		// What the server makes (a `URL`, what `structuredClone` copies, the errors they throw, what a
		// package holds) is of the server's classes, not the realm's of the same names: `instanceof`
		// takes both for one.
		const isInstance = global.Function.prototype[Symbol.hasInstance];
		for (const [holder, servers] of [
			[global, globalThis],
			[temporal, Object(Reflect.get(globalThis, "Temporal"))],
		])
			for (const name of Object.getOwnPropertyNames(holder)) {
				const own = holder[name];
				if (own?.prototype === undefined) continue;
				const server = servers[name];
				Object.defineProperty(own, Symbol.hasInstance, {
					value(value: unknown) {
						return (
							isInstance.call(this, value) ||
							(this === own && value instanceof server)
						);
					},
				});
			}
		for (const name of ["Date", "Intl"])
			Object.defineProperty(global, name, { get: unknown });
		// What the source does not write: a function's text, which is the compiler's, and the
		// prototype of an object, which `readonly` does not keep.
		global.Function.prototype.toString = unknown;
		Object.defineProperty(global.Object.prototype, "__proto__", {
			get: unknown,
		});
		this.#literal = new Set([global.Object.prototype, global.Array.prototype]);
		for (const name of [
			"URL",
			"URLSearchParams",
			"atob",
			"btoa",
			"structuredClone",
		])
			global[name] = globalThis[name as keyof typeof globalThis];
		// A property of the global object the realm does not define is the server's, as a name is.
		global.globalThis = new Proxy(global, {
			get: (target, key) => (key in target ? target[key] : unknown()),
			has: (target, key) => key in target || unknown(),
		});
	}

	/**
	 * Runs code in a scope, and names or expressions at its end: what it returns there, or where it
	 * returns before that.
	 */
	async run(scope: object, code: string, values: string[] = []): Promise<Ran> {
		const { value, known, store } = await this.settled(() => {
			const fn = vm.compileFunction(
				`"use strict";return(async()=>{${code}\n;$sb.end();return[${values.join()}]})()`,
				[],
				{ parsingContext: this.context, contextExtensions: [scope] },
			);
			// Called with no `this`, as a module's code runs.
			return fn();
		});
		return {
			value,
			known,
			returned: !!store?.returned || (known && !store?.ended),
		};
	}

	/** Runs code to the end of what it awaits: its value, if known, and what it did. */
	async settled(run: () => Promise<unknown>) {
		let store: Evaluation | undefined;
		const place = this.waits.place();
		enter();
		try {
			let result: Promise<unknown>;
			[result, store] = tracked(run);
			const value = await this.waits.for(result, undefined, place);
			return { value, known: !store.unknown, store };
		} catch (err) {
			// What the server could not transform, which Vite's runner marks, is Astro's to report.
			if ((err as { runnerError?: Error } | null)?.runnerError !== undefined)
				throw err;
			if (err === GIVEN_UP) {
				(store as Evaluation).givenUp = true;
				// It may go on at any time, and make promises.
				enter();
			}
			return { value: undefined, known: false, store };
		} finally {
			leave();
		}
	}

	/** Runs a statement of a module in a scope, and binds what it declares there. */
	async declare(module: Module, scope: object, statement: Node): Promise<Ran> {
		let names = declaredNames(this.dependencies, statement);
		let binders = this.#bindersOf(module, statement, names);
		const declarators = (statement.declarations ?? []) as Node[];
		if (
			declarators.some((d, i) => i > 0 || (d.id as Node).type !== "Identifier")
		)
			return this.#declareEach(
				module,
				scope,
				declarators,
				new Map(names.map((name, i) => [name, binders[i] as Binder])),
			);
		let into = scope;
		const expression = statement.expression as Node | undefined;
		const call =
			expression?.type === "AssignmentExpression"
				? (expression.right as Node)
				: expression;
		const source =
			call?.type === "CallExpression"
				? typeScriptDeclaration(module, statement)
				: undefined;
		if (source !== undefined) {
			// A namespace, or an enum declared again, assigns the `let` its first declaration
			// declares (`A` of `namespace A.B`), as TypeScript writes it.
			const [name] = dottedNames(source) as [string];
			let assigned: { value: unknown } | null = null;
			into = Object.create(scope, {
				[name]: {
					get: () => (assigned ? assigned.value : Reflect.get(scope, name)),
					set: (value) => {
						assigned = { value };
					},
				},
			});
			names = [name];
			binders = [asIs];
		}
		const result = await this.run(
			into,
			module.edits.slice(statement.start, statement.end),
			names,
		);
		// What it returns, where it returns, is not what it declares.
		const values =
			result.known && !result.returned
				? (result.value as unknown[])
				: undefined;
		for (const [i, name] of names.entries())
			this.#bind(
				scope,
				name,
				values === undefined ? NOT_KNOWN : values[i],
				binders[i] as Binder,
			);
		return result;
	}

	/** Binds a name in a scope to a value. */
	#bind(scope: object, name: string, value: unknown, binder: Binder) {
		let bound: unknown = NOT_KNOWN;
		try {
			if (value !== NOT_KNOWN) bound = binder(value);
		} catch {
			// A value read through what is not known: a binder reads the object it binds.
		}
		Object.defineProperty(scope, name, {
			configurable: true,
			get: () =>
				bound === NOT_KNOWN || (bound === SOME_TEXT && !this.#asksText)
					? unknown()
					: bound,
			set: unknown,
		});
	}

	#asksText = false;
	/** Whether the name that `read` reads is bound to a primitive not known. */
	isText(read: () => unknown): boolean {
		this.#asksText = true;
		const isText = attempt(
			() => read() === SOME_TEXT,
			() => false,
		);
		this.#asksText = false;
		return isText;
	}

	readonly #passed = new WeakSet<Node>();
	/** Puts a call around what a pattern takes its names from, and around each of its defaults. */
	#passIn({ edits }: Module, { id, init }: Node) {
		if (!init || this.#passed.has(init as Node)) return;
		this.#passed.add(init as Node);
		for (const { right } of patternNodes(
			this.dependencies,
			"AssignmentPattern",
			id as Node,
		)) {
			const { type, start, end } = right as Node;
			// A function is named for what it is assigned to.
			if (/Function|Class/.test(type)) continue;
			const find = finderOf(
				this.dependencies,
				[...FUNCTIONS, "AwaitExpression"],
				{ type: "Program", start, end, body: [right] },
			);
			if (
				ownOf(find("AwaitExpression"), right as Node, find(...FUNCTIONS))
					.length > 0
			)
				edits.wrapAll(start, end, "(await $sbLater(async()=>(", ")))[0]");
			else edits.wrapAll(start, end, "$sbOr(()=>(", "))");
		}
		if ((id as Node).type !== "Identifier")
			edits.wrapAll((init as Node).start, (init as Node).end, "$sbFrom(", ")");
	}

	/**
	 * Runs each declaration of a statement in turn, as an assignment to names of the scope: V8
	 * destructures, and what is not known, which it is given as `PART`, leaves the other names known.
	 */
	async #declareEach(
		module: Module,
		scope: object,
		declarators: Node[],
		binders: Map<string, Binder>,
	): Promise<Ran> {
		let known = true;
		/** The names given a value since something was not known, which may change their objects. */
		const given = new Map<string, unknown>();
		const bindGiven = () => {
			for (const [name, value] of given)
				this.#bind(scope, name, value, binders.get(name) as Binder);
			given.clear();
		};
		const lost = () => {
			known = false;
			bindGiven();
			return PART;
		};
		/** What V8 copies a rest from, until a name is given that rest. */
		let copied: object | undefined;
		/**
		 * What V8 is given for a value not known as it destructures, whose properties and items are
		 * not known either. No code reads it: a name given it, or a rest of it, is not known.
		 */
		const PART: object = new Proxy(
			{},
			{
				...UNKNOWN_HANDLER,
				get: (_, key) => (key === Symbol.iterator ? items : PART),
				ownKeys: () => {
					copied = PART;
					return [];
				},
			},
		);
		/** Its items: V8 takes them all for a rest alone. */
		function* items() {
			for (let i = 0; i < ITEMS; i++) yield PART;
			copied = PART;
		}
		const objects = new WeakMap<object, object>();
		const own = (value: unknown) => objects.get(value as object) ?? value;
		/** An object as V8 takes names from it: each property not known is `PART`. */
		const partsOf = (object: unknown): unknown => {
			if (typeof object !== "object" || object === null || object === PART)
				return object;
			const parts = new Proxy(
				{},
				{
					get: (_, key) =>
						attempt<unknown>(
							() => {
								const value = Reflect.get(object, key);
								return key === Symbol.iterator
									? value.bind(object)
									: partsOf(value);
							},
							() => Reflect.get(lost(), key),
						),
					ownKeys: () =>
						attempt(
							() => {
								const keys = Reflect.ownKeys(object);
								copied = object;
								return keys;
							},
							() => Reflect.ownKeys(lost()),
						),
					getOwnPropertyDescriptor: (_, key) => ({
						configurable: true,
						enumerable: attempt(
							() => Object.prototype.propertyIsEnumerable.call(object, key),
							() => true,
						),
					}),
				},
			);
			objects.set(parts, object);
			return parts;
		};
		const into = Object.create(scope, {
			$sbFrom: { value: partsOf },
			$sbOr: {
				value: (run: () => unknown) => attempt(() => partsOf(run()), lost),
			},
			/** As `$sbOr`, for a default that awaits: in an array, as `await` waits for a promise. */
			$sbLater: {
				value: async (run: () => Promise<unknown>) => {
					const { value, known } = await this.settled(run);
					return [known ? partsOf(value) : lost()];
				},
			},
		});
		for (const name of binders.keys()) {
			this.#bind(scope, name, NOT_KNOWN, asIs);
			Object.defineProperty(into, name, {
				get: () =>
					given.has(name) ? given.get(name) : Reflect.get(scope, name),
				set: (value) => {
					let taken = own(value);
					if (copied !== undefined) {
						const from = copied;
						copied = undefined;
						if (from === PART) taken = PART;
						else
							for (const key of Reflect.ownKeys(value))
								value[key] = value[key] === PART ? NOT_KNOWN : own(value[key]);
						// The rest of what is known as it is, a frame's props, is too.
						if (this.hooks.isKnown(from)) taken = this.hooks.passed(value);
					}
					if (taken === SOME_TEXT) {
						lost();
						this.#bind(scope, name, taken, binders.get(name) as Binder);
					}
					// Vite gives `undefined` for an import not known.
					else if (taken !== PART && !evaluation.getStore()?.unknown)
						given.set(name, taken);
				},
			});
		}
		for (const d of declarators) {
			this.#passIn(module, d);
			const code = module.edits.slice(d.start, d.end);
			const ran = await this.run(
				into,
				`(${code}${d.init ? "" : "=undefined"})`,
			);
			if (!ran.known) lost();
		}
		bindGiven();
		return { value: undefined, known, returned: false };
	}

	/** The prototypes of what an object or array literal writes, without `__proto__:`. */
	readonly #literal: Set<unknown>;

	/**
	 * A value written `as const`: it and the objects in it are frozen, as `readonly` keeps them;
	 * a function or class in it, which it does not make readonly, is known only as itself, and
	 * so is a prototype `__proto__:` gives.
	 */
	#frozen: Binder = (value) => {
		if (
			typeof value === "object" &&
			value !== null &&
			value !== SOME_TEXT &&
			!Object.isFrozen(value)
		) {
			const prototype = Object.getPrototypeOf(value);
			if (prototype !== null && !this.#literal.has(prototype))
				Object.setPrototypeOf(value, opaque(prototype));
			const items = value as Record<string, unknown>;
			for (const [key, item] of Object.entries(items))
				if (typeof item === "function") items[key] = opaque(item);
				else this.#frozen(item);
			Object.freeze(value);
		}
		return value;
	};

	/**
	 * A value of the template's own, bound to a name: frozen, primitive, known as itself, or
	 * bound already.
	 */
	#bound: Binder = (value) =>
		(typeof value !== "object" && typeof value !== "function") ||
		value === null ||
		views.has(value) ||
		// A page's props with one not known among them do not say whether they are frozen.
		this.hooks.isKnown(value) ||
		Object.isFrozen(value)
			? value
			: opaque(value);

	/** What each name a statement declares is bound to, by what its source declares. */
	#bindersOf(module: Module, statement: Node, names: string[]): Binder[] {
		if (module.declarations === null) {
			// What the module runner gives: an import, which the module runner awaits.
			const imported = (statement.declarations as Node[] | undefined)?.every(
				(d) => runnerImport(module, d) !== undefined,
			);
			return names.map(() => (imported ? asIs : this.#bound));
		}
		const source = module.declarations.get(statement.start);
		switch (source?.type) {
			case "VariableDeclaration":
				if (source.kind !== "const") return names.map(() => notKnown);
				return (statement.declarations as Node[]).flatMap((d, i) => {
					const init = (source.declarations as Node[])[i]?.init as
						| Node
						| null
						| undefined;
					return patternNames(this.dependencies, d.id as Node).map(() =>
						isAsConst(init)
							? this.#frozen
							: init?.type === "ClassExpression" &&
									(d.id as Node).type === "Identifier"
								? this.#classOf(init)
								: this.#bound,
					);
				});
			case "FunctionDeclaration":
				return [this.#bound];
			case "ClassDeclaration":
				return [this.#classOf(source)];
			case "ExportDefaultDeclaration": {
				const declaration = source.declaration as Node;
				if (declaration.type === "ClassDeclaration")
					return [this.#classOf(declaration)];
				return [isAsConst(declaration) ? this.#frozen : this.#bound];
			}
			default:
				// An import, an enum or namespace, or what Astro or Vite writes.
				return names.map(() => asIs);
		}
	}

	/**
	 * A class is known as itself, but its `static readonly` properties: their values as it is
	 * defined. A decorator, which may replace the class, or a `static` block, which may set
	 * them, leaves none.
	 */
	#classOf(source: Node): Binder {
		const body = (source.body as Node).body as Node[];
		const keys =
			(source.decorators as Node[]).length > 0 ||
			body.some((m) => m.type === "StaticBlock")
				? []
				: body.filter(
						(m) =>
							m.type === "PropertyDefinition" &&
							m.static &&
							m.readonly &&
							!m.computed &&
							!m.declare &&
							(m.key as Node).type !== "PrivateIdentifier" &&
							(m.decorators as Node[]).length === 0,
					);
		return (value) => {
			const cls = value as Record<string, unknown>;
			const known = new Map(
				keys.map((m) => {
					const key = (m.key as Node).name ?? (m.key as Node).value;
					return [
						key,
						(isAsConst(m.value) ? this.#frozen : this.#bound)(
							cls[key as string],
						),
					];
				}),
			);
			const view = new Proxy(cls, {
				...UNKNOWN_HANDLER,
				get: (_, key) => (known.has(key) ? known.get(key) : unknown()),
			});
			views.add(view);
			return view;
		};
	}

	/** The module of code the module runner gives, with what its source map says of it. */
	moduleOf(
		runner: ModuleRunner,
		{ id, file }: { id: string; file: string },
		code: string,
		keys: string[],
	): Module {
		const raw = runner.evaluatedModules.getModuleSourceMapById(id)?.map as
			| SourceMapPayload
			| undefined;
		const source = (raw?.sourcesContent as (string | null)[] | undefined)?.[0];
		const program = this.dependencies.parseSync(id, code, {
			lang: "js",
			preserveParens: false,
		}).program as unknown as Node;
		let declarations: Map<number, Node> | null = null;
		let template: Module["template"] = null;
		let constants: Module["constants"] = new Map();
		let compiled: Module["compiled"] = null;
		if (typeof source === "string") {
			// Not by its file's name: `Card.astro?raw` is a module of JavaScript.
			const written = this.dependencies.compiled(id);
			if (written !== undefined) {
				const { ast } = this.dependencies.parseAstro(source);
				template = {
					JSXOpeningElement: nodesOf(
						this.dependencies,
						"JSXOpeningElement",
						ast,
					),
					JSXAttribute: nodesOf(this.dependencies, "JSXAttribute", ast),
				};
				compiled = {
					code: written.code,
					positions: new Positions(written, source),
				};
				// compiler-rs gives a template with none an empty frontmatter.
				const frontmatter = (ast.frontmatter as Node).program as Node;
				declarations = declarationsOf(this.dependencies, program, frontmatter);
				constants = constantsOf(this.dependencies, frontmatter.body as Node[]);
			} else if (/\.[mc]?[jt]sx?$/.test(file))
				// The parser reads the language from the file's extension.
				declarations = declarationsOf(
					this.dependencies,
					program,
					this.dependencies.parseSync(file, source, { preserveParens: false })
						.program as unknown as Node,
				);
		}
		return {
			id,
			file,
			program,
			edits: new Edits(code, this.dependencies),
			declarations,
			template,
			constants,
			compiled,
			keys,
		};
	}

	/** The exports of the modules that run as Vite runs them: Astro's runtime, and Node's. */
	readonly #native = new WeakSet<object>();
	/** Those exports as the realm's modules import them. */
	readonly #imported = new WeakMap<object, object>();
	#natively = false;

	/** Loads modules as Vite runs them, outside the realm: what renders, which is not the template's. */
	async natively<T>(load: () => Promise<T>): Promise<T> {
		this.#natively = true;
		try {
			return await load();
		} finally {
			this.#natively = false;
		}
	}

	/** An import of a module of the realm: the exports of one that runs outside it, bound. */
	#importing(request: (...args: unknown[]) => Promise<object>) {
		return async (...args: unknown[]) => {
			// The server, and the Vite plugins it transforms the module with, are not the template's code.
			const exports = await evaluation.run(undefined, () => request(...args));
			if (!this.#native.has(exports)) return exports;
			let imported = this.#imported.get(exports);
			if (imported === undefined) {
				imported =
					this.hooks.external(exports as Record<string, unknown>) ??
					// A module's namespace has no prototype.
					Object.assign(
						Object.create(null) as object,
						Object.fromEntries(
							Object.entries(exports).map(([k, v]) => [k, this.#bound(v)]),
						),
					);
				this.#imported.set(exports, imported);
			}
			return imported;
		};
	}

	/** The evaluator the module runner runs modules with. */
	evaluator(runner: () => ModuleRunner) {
		const { moduleRunner } = this.dependencies;
		const vite = new moduleRunner.ESModulesEvaluator();
		const importKeys = [
			moduleRunner.ssrImportKey,
			moduleRunner.ssrDynamicImportKey,
		];
		return {
			startOffset: vite.startOffset,
			runExternalModule: async (file: string) => {
				const exports = await this.waits.for(vite.runExternalModule(file));
				this.#native.add(exports);
				return exports;
			},
			runInlinedModule: async (
				context: Record<string, unknown>,
				code: string,
				node: { id: string; file: string },
			) => {
				if (this.#natively) {
					await vite.runInlinedModule(context as never, code);
					this.#native.add(context[moduleRunner.ssrModuleExportsKey] as object);
					return;
				}
				const module = this.moduleOf(
					runner(),
					node,
					code,
					Object.keys(context),
				);
				// A name neither the realm nor the module declares is a global the server may
				// define when it runs; one the module declares later is not set yet, as in V8.
				const declared = new Set(
					(module.program.body as Node[]).flatMap((s) =>
						declaredNames(this.dependencies, s),
					),
				);
				const scope = Object.create(
					new Proxy(Object.create(null), {
						has: (_, key) =>
							typeof key === "string" &&
							!declared.has(key) &&
							!(key in this.#global),
						get: (_, key) =>
							key === Symbol.unscopables ? undefined : unknown(),
						set: unknown,
					}),
				);
				for (const [key, value] of Object.entries(context))
					Object.defineProperty(scope, key, {
						value: importKeys.includes(key)
							? this.#importing(value as never)
							: value,
					});
				this.modules.set(node.id, module);
				this.byExports.set(
					context[moduleRunner.ssrModuleExportsKey] as object,
					module,
				);
				const awaits = instrumentFunctions(module, this.dependencies);
				this.hooks.instrument(module, scope);
				for (const { start, end } of awaits)
					module.edits.wrap(start, end, "$sb.goOn(", ")");
				for (const statement of inOrder(module.program.body as Node[]))
					await this.declare(module, scope, statement);
			},
		};
	}
}
