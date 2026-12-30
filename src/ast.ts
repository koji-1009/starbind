// The ASTs of the server's modules and of their sources: their nodes, which of them are in which,
// and the names they declare.

import type { ESTree, VisitorObject } from "vite";

/** A node of the ESTree ASTs Vite's `parseSync` and compiler-rs give. */
export interface Node {
	type: string;
	start: number;
	end: number;
	[key: string]: unknown;
}

/** What walks an AST: Vite's. */
export interface Walker {
	Visitor: typeof import("vite").Visitor;
}

/**
 * The nodes of some types in a program, or in a template but its frontmatter, in the order they
 * start, as Vite's visitor comes to them.
 */
export function nodesOf(
	{ Visitor }: Walker,
	types: keyof VisitorObject | (keyof VisitorObject)[],
	tree: Node,
): Node[] {
	const nodes: Node[] = [];
	const add = (node: Node) => nodes.push(node);
	new Visitor(
		Object.fromEntries([types].flat().map((type) => [type, add])),
	).visit(tree as unknown as ESTree.Program);
	return nodes;
}

/** Finds those of each of some types in a tree, as `nodesOf` does, which it walks once. */
export function finderOf<T extends keyof VisitorObject>(
	walker: Walker,
	types: T[],
	tree: Node,
) {
	const nodes = nodesOf(walker, types, tree);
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

/** The nodes of a type in a binding pattern, not in the code of its defaults and keys. */
export function patternNodes(
	walker: Walker,
	type: "Identifier" | "AssignmentPattern",
	pattern: Node,
): Node[] {
	const all = finderOf(
		walker,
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
export const patternNames = (walker: Walker, pattern: Node): string[] =>
	// Most are a name alone, which needs no walk.
	pattern.type === "Identifier"
		? [pattern.name as string]
		: [
				...new Set(
					patternNodes(walker, "Identifier", pattern).map(
						(n) => n.name as string,
					),
				),
			];

export function declaredNames(walker: Walker, statement: Node): string[] {
	if (statement.type === "VariableDeclaration")
		return (statement.declarations as Node[]).flatMap((d) =>
			patternNames(walker, d.id as Node),
		);
	const id = statement.id as Node | null | undefined;
	return id ? [id.name as string] : [];
}

export const FUNCTIONS = new Set([
	"FunctionExpression",
	"ArrowFunctionExpression",
	"FunctionDeclaration",
] as const);

export const isFunction = ({ type }: Node) =>
	(FUNCTIONS as Set<string>).has(type);

const WRAPPERS = new Set([
	"ParenthesizedExpression",
	"TSAsExpression",
	"TSSatisfiesExpression",
	"TSNonNullExpression",
	"TSTypeAssertion",
	"TSInstantiationExpression",
]);

/** An expression without what changes nothing of its value: `( )`, `as`, `!`. */
export function strip(node: Node): Node {
	let n = node;
	while (WRAPPERS.has(n.type)) n = n.expression as Node;
	return n;
}

/** Statements in the order they run: function declarations first. */
export function inOrder(statements: Node[]): Node[] {
	const hoisted = (s: Node) => s.type === "FunctionDeclaration";
	return [
		...statements.filter(hoisted),
		...statements.filter((s) => !hoisted(s)),
	];
}
