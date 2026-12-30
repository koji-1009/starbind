// What code that calls a method gives, and what it calls, by the method's name and what the code
// writes it on.

import type { Node } from "./ast.ts";

/** The methods that call what they are passed, of those that change nothing (`Realm.pure`). */
export const CALLS_PASSED =
	/^(every|filter|find|findIndex|findLast|findLastIndex|flatMap|forEach|map|reduce|reduceRight|replace|replaceAll|some|toSorted)$/;

/** Code that gives no function, or one written there. */
export const NO_NAMED_FUNCTION =
	/^(Array|ArrowFunction|Function|Object)Expression$|^(Literal|TemplateLiteral)$/;

/** The methods of an array that give an array. */
const GIVES_ARRAY =
	/^(concat|copyWithin|fill|filter|flat|flatMap|map|reverse|slice|sort|splice|toReversed|toSorted|toSpliced|with)$/;

/** The methods of an array that call the function they are passed if the array has an item. */
export const CALLS =
	/^(every|filter|find|findIndex|findLast|findLastIndex|flatMap|forEach|map|some)$/;

/** The methods of an array that give, of one with no item, one with none. */
const KEEPS_EMPTY =
	/^(copyWithin|filter|flat|flatMap|map|reverse|slice|sort|splice|toReversed|toSorted)$/;

/** The method of some code that calls one by its name, and what it calls it on. */
export function methodOf(node: Node): { name: string; on: Node } | null {
	const callee = node.callee as Node | undefined;
	return node.type === "CallExpression" &&
		callee?.type === "MemberExpression" &&
		!callee.computed
		? {
				name: (callee.property as Node).name as string,
				on: callee.object as Node,
			}
		: null;
}

/** What a call calls (`(0, X.f)()` calls `X.f`). */
export const calledBy = ({ callee }: Node) =>
	((callee as Node).expressions as Node[] | undefined)?.at(-1) ??
	(callee as Node);

/** Whether code gives an array: one it writes, or what a method of such an array gives. */
function isArray(node: Node): boolean {
	const method = methodOf(node);
	return method === null
		? node.type === "ArrayExpression"
		: GIVES_ARRAY.test(method.name) && isArray(method.on);
}

/**
 * What an array the code writes is passed on its way through methods that keep one with no item
 * so: the functions each item goes through. Where one of them is not known, the code gives an
 * array with no item, or what is not known. Null for other code.
 */
export function passedTo(node: Node): Node[] | null {
	const method = methodOf(node);
	if (method === null) return node.type === "ArrayExpression" ? [] : null;
	const before = KEEPS_EMPTY.test(method.name) ? passedTo(method.on) : null;
	return (
		before && [
			...before,
			...(CALLS.test(method.name)
				? (node.arguments as Node[]).slice(0, 1)
				: []),
		]
	);
}

/**
 * Code whose methods are those of what some code gives, without running it: `[]`, `""`, a name, or
 * the `prototype` of the class it makes an object of.
 * Null for other code. What the code calls is read on its own (`TemplateCode.stillIf`): `slice`
 * gives an array or a string, and a string has no method that changes it.
 */
export function likeOf(
	node: Node,
	text: (name: Node) => string,
): string | null {
	if (isName(node)) return text(node);
	if (node.type === "ArrayExpression") return "[]";
	if (node.type === "TemplateLiteral" || typeof node.value === "string")
		return '""';
	if (node.type === "NewExpression" && isName(node.callee as Node))
		return `${text(node.callee as Node)}.prototype`;
	const method = methodOf(node);
	if (method === null) return null;
	if (method.name === "join") return '""';
	const { on, name } = method;
	if (on.name === "Object" || name === "split") return "[]";
	const like = likeOf(on, text);
	return like === '""' ? like : like && GIVES_ARRAY.test(name) ? "[]" : null;
}

/** Whether code joins an array, which gives text whatever is not known in it. */
export function isJoin(node: Node): boolean {
	const method = methodOf(node);
	return method?.name === "join" && isArray(method.on);
}

/** Whether code is a name, or a property of one by its name: reading it again changes nothing. */
export function isName(node: Node): boolean {
	return (
		node.type === "Identifier" ||
		(node.type === "MemberExpression" &&
			!node.computed &&
			isName(node.object as Node))
	);
}
