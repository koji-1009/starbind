// What starbindcheck asks TypeScript: the app's own, by its API, which reads `.astro` files through
// the content mapper the app's tsconfig.json names. The data a template writes is matched here with
// the `JSON.parse` that reads it, through the `Refs` starbind declares, and their types compared.

import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
	CallExpression,
	Expression,
	Node,
	PropertyAccessExpression,
	SourceFile,
} from "typescript/ast";
import type { API, Project, Snapshot, Type } from "typescript/sync";
import type { Problem, Written, WrittenJson } from "./check.ts";
import { jsonTypes, type Part } from "./json-types.ts";

const MAPPER = "@astrojs/ts-content-mapper";

/** The TypeScript a project has: its API, and its syntax trees. */
export interface TypeScript {
	sync: typeof import("typescript/sync");
	ast: typeof import("typescript/ast");
}

/**
 * The TypeScript a project's folder resolves; null where it, or the content mapper, is not there,
 * or it has no such API, as before 7.1.
 */
export async function typescriptOf(root: string): Promise<TypeScript | null> {
	const { resolve } = createRequire(path.join(root, "package.json"));
	const load = (name: string) => import(pathToFileURL(resolve(name)).href);
	try {
		// It has no entry point of its own.
		resolve(`${MAPPER}/package.json`);
		return {
			sync: await load("typescript/sync"),
			ast: await load("typescript/ast"),
		};
	} catch {
		return null;
	}
}

/** Whether a tsconfig.json, or one it extends, has TypeScript read `.astro` files. */
export function mapsAstro(
	{ sync }: TypeScript,
	root: string,
	tsconfig: string,
): boolean {
	const api = new sync.API({ cwd: root });
	try {
		const { raw } = api.parseConfigFile(tsconfig);
		const mappers = (raw as { contentMappers?: unknown } | undefined)
			?.contentMappers as { package: string; extensions: string[] }[];
		return (mappers ?? []).some(
			(m) => m.package === MAPPER && m.extensions.includes(".astro"),
		);
	} catch {
		// It throws where it cannot read the file.
		return false;
	} finally {
		api.close();
	}
}

/** What is reported of the types of the data. */
export interface TypeChecks {
	/** JSON that may end the `<script>` it is written in. */
	scriptEnd: boolean;
	/** Values JSON does not carry, written or read. */
	unsupported: boolean;
	/** Data read as `any`. */
	any: boolean;
	/** Data read as another type than the template writes. */
	mismatch: boolean;
}

/** The types of a project, which TypeScript reads in a process of its own. */
export interface Types {
	/** What is wrong with the data the templates write, by its types as the files are now. */
	check(written: Written[]): Problem[];
	/** Ends the process, until the next check. */
	close(): void;
}

export function openTypes(
	typescript: TypeScript,
	root: string,
	tsconfig: string,
	checks: TypeChecks,
): Types {
	let open: { api: API; snapshot: Snapshot } | null = null;
	return {
		check(written) {
			if (open === null) {
				// The content mapper is code of the app's.
				const api = new typescript.sync.API({
					cwd: root,
					runExternalCode: true,
				});
				const snapshot = api.createSnapshot({ openProjects: [tsconfig] });
				open = { api, snapshot };
			} else {
				const before = open.snapshot;
				// Without the project's name, it gives the types of before.
				open.snapshot = before.update({
					openProjects: [tsconfig],
					fileNotifications: { invalidateAll: true },
				});
				before.dispose();
			}
			const [project] = open.snapshot.getProjects();
			return compared(typescript, project as Project, root, written, checks);
		},
		close() {
			try {
				open?.api.close();
			} catch {
				// The process has ended.
			}
			open = null;
		},
	};
}

const isData = ({ tag, attribute }: WrittenJson) =>
	tag === "script" && attribute === "set:html";

/** `"[].since"`, or the data itself. */
const nameOf = ({ path }: Part) => (path === "" ? "the data" : `"${path}"`);

const MAY_END =
	'the data may end the <script> it is written in: add .replaceAll("<", "\\\\u003c") to the JSON.';
const IS_ANY =
	"the data is read as any, which no change is checked against: give it the type of what the template writes.";
const lostMessage = (part: Part) =>
	`${nameOf(part)} is a ${part.name}, which ${part.name === "bigint" ? "JSON.stringify throws on" : "JSON writes as {}"}.`;
const neverReadMessage = (part: Part) =>
	`${nameOf(part)} is a ${part.name} in the script's type, which JSON.parse never gives back: write what JSON has for it on the server.`;

function compared(
	{ sync, ast }: TypeScript,
	project: Project,
	root: string,
	written: Written[],
	checks: TypeChecks,
): Problem[] {
	const { program, checker } = project;
	/** The root, as TypeScript names a folder. */
	const folder = path.resolve(root).replaceAll("\\", "/");
	const types = jsonTypes(sync, project);
	const { bare, callsOf, positionOf } = syntax(ast);
	const problems: Problem[] = [];

	/** The type of what each JSON expression writes, by its template's module and its tag. */
	const values = new Map<string, Type>();
	const placeOf = (module: string, element: number) => `${element} ${module}`;
	for (const { module, file, name, json } of written) {
		const source = program.getSourceFile(file);
		if (source === undefined) continue;
		const calls = new Map(
			callsOf(source, "stringify").map(([call]) => [
				positionOf(source, call),
				call,
			]),
		);
		for (const { element, line, call, breaks } of json.filter(isData)) {
			const [value] = calls.get(call ?? -1)?.arguments ?? [];
			if (value === undefined) continue;
			const type = checker.getTypeAtLocation(value) as Type;
			values.set(placeOf(module, element), type);
			const lost = checks.unsupported ? types.lost(type) : undefined;
			const messages = [
				...(checks.scriptEnd && breaks && types.mayHoldTag(type)
					? [MAY_END]
					: []),
				...(lost === undefined ? [] : [lostMessage(lost)]),
			];
			for (const message of messages)
				problems.push({ name, line, message, isError: true });
		}
	}

	const elements = new Map(written.map((w) => [w.module, w.elements]));
	const { refOf, textOf, givenOf } = reading(ast, sync, project, bare);
	for (const fileName of program.getSourceFileNames()) {
		if (/\/node_modules\/|\.d\.[cm]?ts$/.test(fileName)) continue;
		const source = program.getSourceFile(fileName) as SourceFile;
		for (const [call, json] of callsOf(source, "parse")) {
			const [text, ...others] = call.arguments;
			if (text === undefined || others.length > 0) continue;
			const element = textOf(text);
			const ref = element === null ? null : refOf(element);
			if (ref === null || !types.isLibrary(checker.getSymbolAtLocation(json)))
				continue;
			// `any` where nothing gives it a type, unless the project declares another.
			const given = givenOf(call) ?? (checker.getTypeAtLocation(call) as Type);
			const from = (elements.get(ref.module)?.get(ref.name) ?? []).flatMap(
				(at) => values.get(placeOf(ref.module, at)) ?? [],
			);
			const name = path
				.relative(root, source.canonicalSourceFileName ?? fileName)
				.replaceAll("\\", "/");
			const line = source.originalText
				.slice(0, positionOf(source, call))
				.split("\n").length;
			for (const message of new Set(messagesOf(from, given)))
				problems.push({ name, line, message, isError: true });
		}
	}
	return problems;

	/** What is wrong with data of some types read as another. */
	function messagesOf(from: Type[], given: Type): string[] {
		if ((given.flags & sync.TypeFlags.Any) !== 0)
			return given.isErrorType() || !checks.any ? [] : [IS_ANY];
		// Data with a value JSON does not carry is not compared, also where that is not reported.
		const neverRead = types.neverRead(given, from);
		if (neverRead !== undefined)
			return checks.unsupported ? [neverReadMessage(neverRead)] : [];
		if (!checks.mismatch) return [];
		return from
			.filter(
				(type) => types.lost(type) === undefined && !types.fits(type, given),
			)
			.map(
				(type) => `the template writes ${textsOf(type, given).join(", not ")}.`,
			);
	}

	/** Two types as TypeScript writes them, with where they are from where that is the same. */
	function textsOf(...both: [Type, Type]): string[] {
		const texts = both.map((type) => checker.typeToString(type));
		return texts[0] === texts[1]
			? both.map((type) =>
					checker
						.typeToString(
							type,
							undefined,
							sync.TypeFormatFlags.UseFullyQualifiedType,
						)
						.replaceAll(`import("${folder}/`, 'import("./'),
				)
			: texts;
	}
}

type Ast = TypeScript["ast"];

/** What the check reads of a file's syntax tree. */
function syntax(ast: Ast) {
	/** An expression without what changes nothing of its value: `( )`, `as`, `satisfies`, `!`. */
	const bare = (node: Expression): Expression =>
		ast.isParenthesizedExpression(node) ||
		ast.isAsExpression(node) ||
		ast.isSatisfiesExpression(node) ||
		ast.isTypeAssertion(node) ||
		ast.isNonNullExpression(node)
			? bare(node.expression)
			: node;

	/** The calls `JSON.<method>(…)` of a file, each with its `JSON`. */
	function callsOf(
		source: SourceFile,
		method: string,
	): [CallExpression, Node][] {
		const calls: [CallExpression, Node][] = [];
		const visit = (node: Node): void => {
			const callee = ast.isCallExpression(node) ? bare(node.expression) : node;
			const on = ast.isPropertyAccessExpression(callee)
				? bare(callee.expression)
				: null;
			if (
				ast.isCallExpression(node) &&
				on !== null &&
				ast.isIdentifier(on) &&
				on.text === "JSON" &&
				(callee as PropertyAccessExpression).name.text === method
			)
				calls.push([node, on]);
			node.forEachChild(visit);
		};
		// Most files have none.
		if (source.text.includes("JSON")) visit(source);
		return calls;
	}

	/** Where a node starts in the file as it is written, of which TypeScript reads another text. */
	const positionOf = (source: SourceFile, node: Node): number => {
		const start = node.getStart(source);
		return source.spanMap?.virtualToOriginalPosition(start).position ?? start;
	};
	return { bare, callsOf, positionOf };
}

/** How a script reads the data of an element. */
function reading(
	ast: Ast,
	{ TypeFlags }: TypeScript["sync"],
	project: Project,
	bare: (node: Expression) => Expression,
) {
	const { checker } = project;
	const declarationOf = (node: Node) =>
		checker.getSymbolAtLocation(node)?.valueDeclaration?.resolve(project);

	/** An expression, or what the `const` it names is written as. */
	function resolved(expression: Expression): Expression {
		const seen = new Set<Node>();
		let node = bare(expression);
		while (ast.isIdentifier(node)) {
			const declaration = declarationOf(node);
			if (
				declaration === undefined ||
				!ast.isVariableDeclaration(declaration) ||
				declaration.initializer === undefined ||
				(declaration.parent.flags & ast.NodeFlags.Const) === 0 ||
				// `const a = b; const b = a;`
				seen.has(declaration)
			)
				break;
			seen.add(declaration);
			node = bare(declaration.initializer);
		}
		return node;
	}

	/** The element whose text an expression is: `ui.a` of `ui.a?.textContent ?? "null"`. */
	function textOf(expression: Expression): Expression | null {
		const node = resolved(expression);
		if (
			ast.isBinaryExpression(node) &&
			node.operatorToken.kind === ast.SyntaxKind.QuestionQuestionToken
		)
			return textOf(node.left);
		return ast.isPropertyAccessExpression(node) &&
			(node.name.text === "textContent" || node.name.text === "text")
			? node.expression
			: null;
	}

	/** The property of a `Refs` that an expression, a `<script>` of a template, is. */
	function refOf(
		expression: Expression,
	): { module: string; name: string } | null {
		const element = resolved(expression);
		const type = checker.getTypeAtLocation(element) as Type;
		const isScript = (type.isUnionType() ? type.getTypes() : [type]).some(
			(t) => t.getSymbol()?.name === "HTMLScriptElement",
		);
		if (!isScript) return null;
		// One found by a value: `ui.row(id)`.
		const node = ast.isCallExpression(element)
			? bare(element.expression)
			: element;
		let declaration = declarationOf(
			ast.isPropertyAccessExpression(node)
				? node.name
				: ast.isElementAccessExpression(node)
					? node.argumentExpression
					: node,
		);
		if (declaration !== undefined && ast.isBindingElement(declaration)) {
			const name = declaration.propertyName ?? declaration.name;
			declaration =
				name !== undefined &&
				(ast.isIdentifier(name) || ast.isStringLiteral(name))
					? checker
							.getPropertyOfType(
								checker.getTypeAtLocation(declaration.parent) as Type,
								name.text,
							)
							?.valueDeclaration?.resolve(project)
					: undefined;
		}
		const module = declaration?.parent?.parent?.parent;
		return declaration !== undefined &&
			ast.isPropertySignatureDeclaration(declaration) &&
			module !== undefined &&
			ast.isModuleDeclaration(module) &&
			module.name.text.startsWith("starbind:")
			? {
					module: module.name.text,
					name: (declaration.name as { text: string }).text,
				}
			: null;
	}

	/** The type an expression is given where it is; null where none is. */
	function givenOf(expression: Expression): Type | null {
		const { parent } = expression;
		if (
			ast.isAsExpression(parent) ||
			ast.isTypeAssertion(parent) ||
			ast.isSatisfiesExpression(parent)
		) {
			const type = checker.getTypeFromTypeNode(parent.type);
			// `as unknown as T`
			return (type.flags & TypeFlags.Unknown) !== 0
				? (givenOf(parent) ?? type)
				: type;
		}
		if (
			ast.isParenthesizedExpression(parent) ||
			ast.isNonNullExpression(parent)
		)
			return givenOf(parent);
		let whole: Node = expression;
		while (
			ast.isParenthesizedExpression(whole.parent) ||
			(ast.isBinaryExpression(whole.parent) &&
				!ast.isAssignmentOperator(whole.parent.operatorToken.kind))
		)
			whole = whole.parent;
		// The names a value is taken apart into give it no type.
		if (
			ast.isVariableDeclaration(whole.parent) &&
			whole.parent.type === undefined
		)
			return null;
		const type = checker.getContextualType(expression);
		// In an async function, what is returned may be a promise of it too.
		return type === undefined ? null : (checker.getAwaitedType(type) ?? type);
	}
	return { textOf, refOf, givenOf };
}
