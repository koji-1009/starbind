// What starbinddata asks TypeScript: the app's own, by its API, which reads `.astro` files through
// the content mapper the app's tsconfig.json names. The data a template writes is matched here with
// the `JSON.parse` that reads it, through the `Refs` starbind declares, and their types compared.

import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
	CallExpression,
	Expression,
	Node,
	SourceFile,
} from "typescript/ast";
import type { API, Project, Snapshot, Type } from "typescript/sync";
import type { Written } from "./check.ts";
import { jsonTypes, type Part } from "./json-types.ts";
import type { Problem } from "./reporter.ts";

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

/**
 * The extensions of the files a tsconfig.json, or one it extends, has TypeScript read through a
 * content mapper; null where Astro's does not read `.astro` files.
 */
export function mappedExtensions(
	{ sync }: TypeScript,
	root: string,
	tsconfig: string,
): string[] | null {
	const api = new sync.API({ cwd: root });
	try {
		const { raw } = api.parseConfigFile(tsconfig);
		const { contentMappers = [] } = raw as {
			contentMappers?: { package: string; extensions: string[] }[];
		};
		const isMapped = contentMappers.some(
			(m) => m.package === MAPPER && m.extensions.includes(".astro"),
		);
		return isMapped ? contentMappers.flatMap((m) => m.extensions) : null;
	} catch {
		// It throws where it cannot read the file.
		return null;
	} finally {
		api.close();
	}
}

/** What is reported of the types of the data. */
export interface TypeChecks {
	/** JSON that may end the `<script>` it is written in. */
	scriptEnd: boolean;
	/** Values JSON does not carry: a `Map` or a `bigint` written, a `Date` read. */
	unsupported: boolean;
	/** Data a script reads as `any`. */
	any: boolean;
	/** Data a script reads as another type than the template writes. */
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
			const project = open.snapshot.getConfiguredProject(tsconfig) as Project;
			return compared(typescript, project, root, written, checks);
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

/** `"[].since"`, or the data itself. */
const nameOf = ({ path }: Part) => (path === "" ? "the data" : `"${path}"`);

const MAY_END =
	"the data may end the <script> it is written in: write it with scriptJson(…) of starbind/json.";
const IS_ANY =
	"the data is read as any, which no change is checked against: give it the type of what the template writes.";
const lostMessage = (part: Part) =>
	`${nameOf(part)} is a ${part.name}, which ${part.name === "bigint" ? "JSON.stringify throws on" : "JSON writes as {}"}.`;
const neverReadMessage = (part: Part) =>
	`${nameOf(part)} is a ${part.name} in the script's type, which JSON.parse never gives back: write what JSON has for it on the server.`;

function compared(
	typescript: TypeScript,
	project: Project,
	root: string,
	written: Written[],
	checks: TypeChecks,
): Problem[] {
	const { sync } = typescript;
	const { program, checker } = project;
	/** The root, as TypeScript names a folder. */
	const folder = path.resolve(root).replaceAll("\\", "/");
	const types = jsonTypes(sync, project);
	const { writesOf, parsesOf, positionOf, textOf, refOf, givenOf } = reading(
		typescript,
		project,
	);
	const problems: Problem[] = [];
	const report = (name: string, line: number, message: string) =>
		problems.push({ name, line, message, isError: true });

	/** The type of what the templates write, by the module and the name it is found by. */
	const values: { module: string; name: string; type: Type }[] = [];
	for (const { module, file, name, data } of written) {
		const source = program.getSourceFile(file);
		if (source === undefined) continue;
		const calls = writesOf(source);
		for (const { names, line, call, breaks } of data) {
			const [value] = calls.get(call ?? -1)?.arguments ?? [];
			if (value === undefined) continue;
			const type = checker.getTypeAtLocation(value) as Type;
			for (const ref of names) values.push({ module, name: ref, type });
			if (checks.scriptEnd && breaks && types.mayHoldTag(type))
				report(name, line, MAY_END);
			const lost = checks.unsupported ? types.lost(type) : undefined;
			if (lost !== undefined) report(name, line, lostMessage(lost));
		}
	}

	for (const fileName of program.getSourceFileNames()) {
		if (/\/node_modules\/|\.d\.[cm]?ts$/.test(fileName)) continue;
		const source = program.getSourceFile(fileName) as SourceFile;
		for (const [call, json] of parsesOf(source)) {
			const [text, ...others] = call.arguments;
			if (text === undefined || others.length > 0) continue;
			const element = textOf(text);
			const ref = element === null ? null : refOf(element);
			if (ref === null || !types.isLibrary(checker.getSymbolAtLocation(json)))
				continue;
			// `any` where nothing gives it a type, unless the project declares another.
			const given = givenOf(call) ?? (checker.getTypeAtLocation(call) as Type);
			const from = values
				.filter((v) => v.module === ref.module && v.name === ref.name)
				.map(({ type }) => type);
			const name = path
				.relative(root, source.canonicalSourceFileName ?? fileName)
				.replaceAll("\\", "/");
			const line = source.originalText
				.slice(0, positionOf(source, call))
				.split("\n").length;
			for (const message of new Set(messagesOf(from, given)))
				report(name, line, message);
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

/** What the check reads of the files' syntax trees: what writes JSON, and how a script reads data. */
function reading({ ast, sync: { TypeFlags } }: TypeScript, project: Project) {
	const { checker } = project;
	const declarationOf = (node: Node) =>
		checker.getSymbolAtLocation(node)?.valueDeclaration?.resolve(project);

	/** An expression without what changes nothing of its value: `( )`, `as`, `satisfies`, `!`. */
	const bare = (node: Expression): Expression =>
		ast.isParenthesizedExpression(node) ||
		ast.isAsExpression(node) ||
		ast.isSatisfiesExpression(node) ||
		ast.isTypeAssertion(node) ||
		ast.isNonNullExpression(node)
			? bare(node.expression)
			: node;

	/** The calls of a file, each with what it calls. */
	function callsOf(source: SourceFile): [CallExpression, Expression][] {
		const calls: [CallExpression, Expression][] = [];
		const visit = (node: Node): void => {
			if (ast.isCallExpression(node)) calls.push([node, bare(node.expression)]);
			node.forEachChild(visit);
		};
		visit(source);
		return calls;
	}

	/** The `JSON` of a `JSON.<method>`; null for other code. */
	function jsonOf(callee: Expression, method: string): Node | null {
		if (!ast.isPropertyAccessExpression(callee) || callee.name.text !== method)
			return null;
		const on = bare(callee.expression);
		return ast.isIdentifier(on) && on.text === "JSON" ? on : null;
	}

	/**
	 * The calls of a file that may write JSON, by where each starts in it as it is written: of
	 * `JSON.stringify`, and of a name, as `scriptJson` is imported by any. Which do, starbind says.
	 */
	const writesOf = (source: SourceFile): Map<number, CallExpression> =>
		new Map(
			callsOf(source)
				.filter(
					([, callee]) =>
						ast.isIdentifier(callee) || jsonOf(callee, "stringify") !== null,
				)
				.map(([call]) => [positionOf(source, call), call]),
		);

	/** The calls `JSON.parse(…)` of a file, each with its `JSON`. */
	const parsesOf = (source: SourceFile): [CallExpression, Node][] =>
		// Most files have none.
		source.text.includes("JSON")
			? callsOf(source).flatMap(([call, callee]) => {
					const json = jsonOf(callee, "parse");
					return json === null ? [] : [[call, json]];
				})
			: [];

	/** Where a node starts in the file as it is written, of which TypeScript reads another text. */
	const positionOf = (source: SourceFile, node: Node): number => {
		const start = node.getStart(source);
		return source.spanMap?.virtualToOriginalPosition(start).position ?? start;
	};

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
	return { writesOf, parsesOf, positionOf, textOf, refOf, givenOf };
}
