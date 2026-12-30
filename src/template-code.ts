// The code of an `.astro` module as it runs: the templates in it, and what is read of some code
// without running it: the names it declares, whether it waits, whether it may change something.

import {
	declaredNames,
	FUNCTIONS,
	finderOf,
	isFunction,
	isIn,
	type Node,
	nodesOf,
	ownOf,
	patternNames,
	type Walker,
} from "./ast.ts";
import {
	CALLS_PASSED,
	calledBy,
	isName,
	likeOf,
	methodOf,
	NO_NAMED_FUNCTION,
} from "./methods.ts";
import { type Dependencies, type Module, runnerImport } from "./module.ts";
import { compiledOf } from "./source.ts";

/** The names the runtime is imported as: those of the import of `createComponent`. */
const runtimeNames = (module: Module, walker: Walker) =>
	new Set(
		(module.program.body as Node[]).flatMap((s) => {
			const [d] = (s.declarations ?? []) as Node[];
			const call = runnerImport(module, d);
			const options = (call?.arguments as Node[] | undefined)?.[1];
			const names = (options?.properties as Node[] | undefined)?.find(
				(p) => (p.key as Node).value === "importedNames",
			)?.value as Node | undefined;
			const imported = (names?.elements as Node[] | undefined)?.some(
				(e) => e.value === "createComponent",
			);
			return imported ? patternNames(walker, d?.id as Node) : [];
		}),
	);

/** The templates Astro's compile wrote, in the order they start. */
function templatesWritten(module: Module, dependencies: Dependencies): Node[] {
	// It may write TypeScript: read it into the AST the code that runs is read into.
	const compiled = dependencies.parseSync(module.id, compiledOf(module).code, {
		lang: "ts",
		astType: "js",
		preserveParens: false,
	}).program as unknown as Node;
	// Not always its first statement: another plugin may put an import before it.
	const runtimeImport = (compiled.body as Node[]).find(
		(s) => (s.source as Node | null)?.value === "astro/compiler-runtime",
	) as Node;
	const render = (
		(runtimeImport.specifiers as Node[]).find(
			(x) => (x.imported as Node).name === "render",
		) as Node
	).local as Node;
	return nodesOf(dependencies, "TaggedTemplateExpression", compiled).filter(
		(t) => (t.tag as Node).name === render.name,
	);
}

/**
 * The quasis and `{…}`s of the templates that run, with those Astro's compile wrote: the map Vite
 * passes on may place no element of them, as when `vite:define` prints the module again.
 */
function twinsOf(
	{ file }: Module,
	run: Node[],
	written: Node[],
): Map<Node, Node> {
	const raws = (templates: Node[]) =>
		JSON.stringify(
			templates.map((t) =>
				((t.quasi as Node).quasis as Node[]).map(
					(q) => (q.value as { raw: string }).raw,
				),
			),
		);
	if (raws(run) !== raws(written))
		throw new Error(
			`[starbind] ${file}: a Vite plugin after Astro's compile changed the markup its templates write.`,
		);
	const twins = new Map<Node, Node>();
	for (const [i, t] of run.entries())
		for (const key of ["quasis", "expressions"])
			for (const [j, node] of ((t.quasi as Node)[key] as Node[]).entries())
				twins.set(
					node,
					(((written[i] as Node).quasi as Node)[key] as Node[])[j] as Node,
				);
	return twins;
}

export class TemplateCode {
	/** The templates that run. */
	readonly run: Node[];
	readonly functions: Node[];
	readonly calls: Node[];
	readonly properties: Node[];
	readonly returns: Node[];
	/** The `try` blocks whose `catch` may go on past what they return. */
	readonly caught: Node[];
	readonly tests: Node[];
	readonly chains: Node[];
	/**
	 * Whether a slot it is passed may render elsewhere than where a `<slot>` that names it is: it
	 * reads `Astro.slots` for more than whether one is passed, or `Astro` as a whole, or has a
	 * `<slot>` named by an expression.
	 */
	readonly takesSlots: boolean;
	readonly #waiting: Node[];
	readonly #constructions: Node[];
	/** What changes something, or may. */
	readonly #changes: Node[];
	readonly #declaring: Node[];
	/** The bodies of functions and classes. */
	readonly #bodies: Node[];
	readonly #walker: Walker;
	readonly #code: string;
	readonly #runtime: Set<string>;
	readonly #twins: Map<Node, Node>;

	constructor(module: Module, dependencies: Dependencies) {
		this.#walker = dependencies;
		this.#code = module.edits.code;
		this.#runtime = runtimeNames(module, dependencies);
		const all = finderOf(
			dependencies,
			[
				...FUNCTIONS,
				"ClassDeclaration",
				"ClassExpression",
				"VariableDeclaration",
				"CatchClause",
				"TryStatement",
				"ReturnStatement",
				"AwaitExpression",
				"YieldExpression",
				"CallExpression",
				"ChainExpression",
				"ConditionalExpression",
				"LogicalExpression",
				"AssignmentExpression",
				"UpdateExpression",
				"UnaryExpression",
				"NewExpression",
				"ForInStatement",
				"ForOfStatement",
				"Property",
				"TaggedTemplateExpression",
				"Identifier",
				"MemberExpression",
				"VariableDeclarator",
			],
			module.program,
		);
		this.run = all("TaggedTemplateExpression").filter(
			(t) => this.runtimeName(t.tag) === "render",
		);
		this.#twins = twinsOf(
			module,
			this.run,
			templatesWritten(module, dependencies),
		);
		this.functions = all(...FUNCTIONS);
		this.calls = all("CallExpression");
		this.properties = all("Property");
		this.returns = all("ReturnStatement");
		this.caught = all("TryStatement")
			.filter((n) => n.handler)
			.map((n) => n.block as Node);
		this.tests = all("ConditionalExpression", "LogicalExpression");
		this.chains = all("ChainExpression");
		const members = all("MemberExpression");
		const reads = (of: Node, name: string) =>
			!of.computed && (of.property as Node).name === name;
		const harmless = new Set([
			// The compiler declares it.
			...all("VariableDeclarator").map((d) => d.id),
			...members
				.filter((m) => !m.computed && !reads(m, "slots"))
				.flatMap((m) => {
					const of = m.object as Node;
					return reads(m, "has") && of.type === "MemberExpression"
						? [of.object]
						: [of];
				}),
		]);
		this.takesSlots =
			all("Identifier").some((n) => n.name === "Astro" && !harmless.has(n)) ||
			members.some(
				(m) =>
					(m.object as Node).name === "$$slots" &&
					(m.property as Node).type !== "Literal",
			);
		this.#waiting = all("AwaitExpression", "YieldExpression");
		this.#constructions = all("NewExpression");
		this.#changes = [
			...all(
				"AssignmentExpression",
				"UpdateExpression",
				"ForInStatement",
				"ForOfStatement",
			),
			...all("UnaryExpression").filter((n) => n.operator === "delete"),
			...all("TaggedTemplateExpression").filter((t) => !this.run.includes(t)),
		];
		this.#declaring = all(
			"VariableDeclaration",
			"CatchClause",
			"FunctionDeclaration",
			"ClassDeclaration",
		);
		this.#bodies = [
			...this.functions,
			...all("ClassDeclaration", "ClassExpression"),
		].map((n) => n.body as Node);
	}

	/** The runtime function a callee names (`X.render`, `(0, X.render)`). */
	runtimeName(callee: unknown): string | undefined {
		let node = callee as Node | undefined;
		if (node?.type === "SequenceExpression")
			node = (node.expressions as Node[]).at(-1) as Node;
		return node?.type === "MemberExpression" &&
			this.#runtime.has((node.object as Node).name as string)
			? ((node.property as Node).name as string)
			: undefined;
	}

	/** Where a quasi or `{…}` of a template that runs is in the code Astro's compile wrote. */
	twin(node: Node): Node {
		return this.#twins.get(node) as Node;
	}

	/**
	 * The names a function, or a class's `static` block, declares for the code in it: its name,
	 * parameters and declarations.
	 */
	namesDeclaredBy(fn: Node): string[] {
		return [
			...((fn.params ?? []) as Node[]).flatMap((p) =>
				patternNames(this.#walker, p),
			),
			...declaredNames(this.#walker, fn),
			...ownOf(
				this.#declaring,
				fn,
				// It may be the body of the function around it: `(a) => (b) => …`.
				this.#bodies.filter((b) => b !== fn.body && b !== fn),
			).flatMap((n) =>
				n.param
					? patternNames(this.#walker, n.param as Node)
					: declaredNames(this.#walker, n),
			),
		];
	}

	/** Whether code awaits a value, or yields one, but in a function, a template or one of `others`. */
	awaits(code: Node, others: Iterable<Node>): boolean {
		return (
			ownOf(this.#waiting, code, [...this.functions, ...others, ...this.run])
				.length > 0
		);
	}

	/** Whether code writes markup: a `render` template in it. */
	writesMarkup(node: Node): boolean {
		return this.run.some((t) => isIn(t, node));
	}

	/** Whether code has a test in it, or is one. */
	hasTest(node: Node): boolean {
		return this.tests.some((t) => isIn(t, node));
	}

	readonly #textOf = (node: Node) => this.#code.slice(node.start, node.end);

	/**
	 * The code of the functions some code calls, which changes nothing if they do not
	 * (`Renderer.#isStill`); null if it may, or calls what is not read without running it.
	 */
	stillIf(codes: Node[]): string | null {
		const inThem = (nodes: Node[]) =>
			nodes.filter((n) => codes.some((code) => isIn(n, code)));
		if (inThem(this.#changes).length > 0) return null;
		// What only the code itself gives a value.
		const own = new Set(
			inThem(this.functions).flatMap((fn) => this.namesDeclaredBy(fn)),
		);
		const isOwn = (node: Node): boolean =>
			node.type === "MemberExpression"
				? isOwn(node.object as Node)
				: own.has(node.name as string);
		const reads = new Set<string>();
		for (const call of inThem([...this.calls, ...this.#constructions])) {
			if (this.runtimeName(call.callee)) continue;
			const callee = calledBy(call);
			if (isFunction(callee)) continue;
			const method = methodOf(call);
			const like = method && likeOf(method.on, this.#textOf);
			if (!isName(callee) && !like) return null;
			const passed = CALLS_PASSED.test(method?.name ?? "")
				? (call.arguments as Node[]).filter(
						(a) => !NO_NAMED_FUNCTION.test(a.type),
					)
				: [];
			if (!passed.every(isName)) return null;
			const named = [...(isName(callee) ? [callee] : []), ...passed];
			if (named.some(isOwn)) return null;
			for (const name of named) reads.add(this.#textOf(name));
			if (!isName(callee)) reads.add(`${like}.${method?.name}`);
		}
		return `[${[...reads].map((read) => `()=>${read}`).join()}]`;
	}

	/** The code that gives those of some functions the build may not know; null if none is one. */
	functionsOf(nodes: Node[]): string | null {
		if (nodes.some(isFunction)) return "$sb.unknown";
		const names = nodes.filter(isName);
		return names.length > 0 ? `()=>[${names.map(this.#textOf).join()}]` : null;
	}
}
