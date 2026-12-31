// A module as Vite's module runner gives it, and what its source, whose types and `as const` the code
// does not have, says of what it declares.

import type { SourceMapPayload } from "node:module";
import type { ModuleRunner } from "vite/module-runner";
import {
	declaredNames,
	FUNCTIONS,
	type Node,
	nodesOf,
	type Walker,
} from "./ast.ts";
import { type Compile, type Editor, Edits, Positions } from "./code.ts";

/** What is called of the app's Vite, and of the compiler of its Astro. */
export interface Dependencies extends Walker, Editor {
	parseSync: typeof import("vite").parseSync;
	/** compiler-rs's `parse`. */
	parseAstro(source: string): { ast: Node };
	moduleRunner: typeof import("vite/module-runner");
	/**
	 * What Astro's compile wrote for the module of an id, as Vite's plugins passed it on; undefined
	 * for one it did not compile.
	 */
	compiled(id: string): Compile | undefined;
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
	 * alone is written as; the declaration that imports an imported one; null for any other.
	 */
	constants: Map<string, Node | null>;
	/** For an `.astro` source: the code Astro's compile wrote, and where it is in the source. */
	compiled: { code: string; positions: Positions } | null;
	/** The names the module runner gives the module. */
	keys: string[];
}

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

/**
 * A value written `as const` or `<const>`, in `( )`, or before `satisfies` or `!`, which leave
 * it so.
 */
export function isAsConst(node: unknown): boolean {
	let n = node as Node | null | undefined;
	while (
		n?.type === "TSSatisfiesExpression" ||
		n?.type === "ParenthesizedExpression" ||
		n?.type === "TSNonNullExpression"
	)
		n = n.expression as Node;
	const type = n?.typeAnnotation as Node | undefined;
	return (
		type?.type === "TSTypeReference" && (type.typeName as Node).name === "const"
	);
}

/** The names of the enum or namespace a declaration declares, outermost first: `A.B`, or `A`. */
export function dottedNames({ id }: Node): string[] {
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

const TS_DECLARATIONS = new Set(["TSEnumDeclaration", "TSModuleDeclaration"]);

/** What a statement that gives a name a value in the code is written as in a source. */
const VALUE_DECLARATIONS = new Set([
	"VariableDeclaration",
	"FunctionDeclaration",
	"ClassDeclaration",
	"ExportDefaultDeclaration",
	"TSEnumDeclaration",
	"TSModuleDeclaration",
]);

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
		.flatMap((s) =>
			(s.specifiers as Node[]).map(
				({ local }) => [(local as Node).name as string, s] as const,
			),
		);
	const declared = declaredIn(statements).map(({ node }) => node);
	const names = declared.flatMap((node) => declaredNames(dependencies, node));
	return new Map<string, Node | null>([
		...imported,
		...names.map((name) => [name, null] as const),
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

/** The enum or namespace of the source that a statement of the code is compiled from. */
export function typeScriptDeclaration(
	{ declarations }: Module,
	statement: Node,
): Node | undefined {
	const source = declarations?.get(statement.start);
	return TS_DECLARATIONS.has(source?.type as string) ? source : undefined;
}

/** The module of code the module runner gives, with what its source map says of it. */
export function moduleOf(
	dependencies: Dependencies,
	runner: ModuleRunner,
	{ id, file }: { id: string; file: string },
	code: string,
	keys: string[],
): Module {
	const raw = runner.evaluatedModules.getModuleSourceMapById(id)?.map as
		| SourceMapPayload
		| undefined;
	const source = (raw?.sourcesContent as (string | null)[] | undefined)?.[0];
	const program = dependencies.parseSync(id, code, {
		lang: "js",
		preserveParens: false,
	}).program as unknown as Node;
	let declarations: Map<number, Node> | null = null;
	let template: Module["template"] = null;
	let constants: Module["constants"] = new Map();
	let compiled: Module["compiled"] = null;
	if (typeof source === "string") {
		// Not by its file's name: `Card.astro?raw` is a module of JavaScript.
		const written = dependencies.compiled(id);
		if (written !== undefined) {
			const { ast } = dependencies.parseAstro(source);
			template = {
				JSXOpeningElement: nodesOf(dependencies, "JSXOpeningElement", ast),
				JSXAttribute: nodesOf(dependencies, "JSXAttribute", ast),
			};
			compiled = {
				code: written.code,
				positions: new Positions(written, source),
			};
			// compiler-rs gives a template with none an empty frontmatter.
			const frontmatter = (ast.frontmatter as Node).program as Node;
			declarations = declarationsOf(dependencies, program, frontmatter);
			constants = constantsOf(dependencies, frontmatter.body as Node[]);
		} else if (/\.[mc]?[jt]sx?$/.test(file))
			// The parser reads the language from the file's extension.
			declarations = declarationsOf(
				dependencies,
				program,
				dependencies.parseSync(file, source, { preserveParens: false })
					.program as unknown as Node,
			);
	}
	return {
		id,
		file,
		program,
		edits: new Edits(code, dependencies),
		declarations,
		template,
		constants,
		compiled,
		keys,
	};
}
