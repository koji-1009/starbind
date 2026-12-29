// The integration that checks the data templates write in `<script type="application/json">` against
// what scripts read of it. starbind reads the templates, and hands it what they write.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration, AstroIntegrationLogger } from "astro";
import type { Plugin } from "vite";
import {
	misplaced,
	type Problem,
	RECEIVER,
	type Receiver,
	type Written,
} from "./check.ts";
import {
	mapsAstro,
	openTypes,
	type TypeChecks,
	type Types,
	typescriptOf,
} from "./types.ts";

/** `src/components/OrderForm.astro:17: …` */
const format = ({ name, line, message }: Problem) =>
	`${name}:${line}: ${message}`;

/** What it reports: each is on unless it is `false`. */
export interface StarbindcheckOptions {
	/** JSON in the `data-…` attributes of elements. */
	dataAttributes?: boolean;
	/** `<script define:vars={…}>`. */
	defineVars?: boolean;
	/**
	 * What it finds by the types of the data, all of it or each. Where any is on, the project needs
	 * TypeScript 7.1 or later and its content mapper.
	 */
	types?:
		| boolean
		| {
				/** JSON that may end the `<script>` it is written in. */
				scriptEnd?: boolean;
				/** Values JSON does not carry: a `Map` or a `bigint` written, a `Date` read. */
				unsupported?: boolean;
				/** Data a script reads as `any`. */
				any?: boolean;
				/** Data a script reads as another type than the template writes. */
				mismatch?: boolean;
		  };
}

/** What is reported of the types, by the option; null for nothing. */
function typeChecksOf(
	types: StarbindcheckOptions["types"] = true,
): TypeChecks | null {
	if (types === false) return null;
	const {
		scriptEnd = true,
		unsupported = true,
		any = true,
		mismatch = true,
	} = types === true ? {} : types;
	return scriptEnd || unsupported || any || mismatch
		? { scriptEnd, unsupported, any, mismatch }
		: null;
}

/** The types of a project where nothing is reported of them: none is read. */
const UNCHECKED: Types = { check: () => [], close() {} };

export function starbindcheck({
	dataAttributes = true,
	defineVars = true,
	types: typesOption,
}: StarbindcheckOptions = {}): AstroIntegration {
	const checks = typeChecksOf(typesOption);
	/** `astro preview`, which renders nothing, checks nothing. */
	let isPreview: boolean;
	let logger: AstroIntegrationLogger;
	/** Whether the pages have a Content Security Policy. Set by astro:config:done. */
	let csp: boolean;
	/** The types of the project. Set by astro:config:done. */
	let types: Types;
	/** What the templates write, as last handed over. */
	let written: Written[] = [];
	/** Whether `astro dev` has started, and with it written the types Astro makes. */
	let isStarted: boolean;
	/** The dev server's check that waits for its turn, if one does. */
	let next: NodeJS.Immediate | undefined;
	/** What the dev server's last check found: what is there still is not logged again. */
	let reported: string[] = [];

	/** What is wrong, by file and line. */
	const problems = () =>
		[
			...misplaced(written, csp, { dataAttributes, defineVars }),
			...types.check(written),
		].sort(
			(a, b) =>
				Number(a.name > b.name) - Number(a.name < b.name) || a.line - b.line,
		);

	/** The same, of a command that checks once: TypeScript's process ends, also where it throws. */
	const problemsOnce = () => {
		try {
			return problems();
		} finally {
			types.close();
		}
	};

	const log = (problem: Problem) =>
		logger[problem.isError ? "error" : "warn"](format(problem));

	/** Has the dev server check what was handed over, once it has done what goes on. */
	function checkInDev(): void {
		if (!isStarted) return;
		clearImmediate(next);
		next = setImmediate(() => {
			let found: Problem[];
			try {
				found = problems();
			} catch (err) {
				// The process of TypeScript's API ended: the next check starts another.
				types.close();
				logger.error(`TypeScript failed: ${(err as Error).message}`);
				return;
			}
			for (const problem of found)
				if (!reported.includes(format(problem))) log(problem);
			reported = found.map(format);
		});
	}

	/**
	 * Checks as `astro sync` ends: Astro writes the types after its last hook. The process waits
	 * for nothing then, so what is found is written at once.
	 */
	function checkAtExit(code: number): void {
		// A sync that failed has not written them.
		if (code !== 0) return;
		const found = problemsOnce();
		for (const problem of found)
			fs.writeSync(
				process.stderr.fd,
				`[${problem.isError ? "ERROR" : "WARN"}] [starbindcheck] ${format(problem)}\n`,
			);
		if (found.some(({ isError }) => isError)) process.exitCode = 1;
	}

	const receiver: Receiver = {
		checked(handed) {
			written = handed;
			checkInDev();
		},
	};
	return {
		name: "starbindcheck",
		hooks: {
			"astro:config:setup": ({
				command,
				isRestart,
				updateConfig,
				logger: own,
			}) => {
				isPreview = command === "preview";
				logger = own;
				// Astro tells of the start once, not as it sets up its config again.
				isStarted = isRestart;
				if (command === "sync") process.once("exit", checkAtExit);
				const plugin: Plugin<Receiver> = {
					name: RECEIVER,
					api: receiver,
					// Vite calls it as a server closes, for each of its environments.
					buildEnd() {
						if (this.environment.name !== "client") return;
						clearImmediate(next);
						types.close();
					},
				};
				updateConfig({ vite: { plugins: [plugin] } });
			},
			"astro:config:done": async ({ config }) => {
				if (isPreview) return;
				csp = Boolean(config.security.csp);
				const stop = (message: string) => {
					throw new Error(`[starbindcheck] ${message}`);
				};
				if (!config.integrations.some(({ name }) => name === "starbind"))
					stop(
						"add starbind() to integrations: it reads the templates starbindcheck checks.",
					);
				if (checks === null) {
					types = UNCHECKED;
					return;
				}
				// Where a link leads, as starbind names the templates' files.
				const root = await fs.promises.realpath(fileURLToPath(config.root));
				const typescript = await typescriptOf(root);
				if (typescript === null)
					return stop(
						"install typescript 7.1 or later and @astrojs/ts-content-mapper in the project.",
					);
				const tsconfig = path.join(root, "tsconfig.json");
				if (!mapsAstro(typescript, root, tsconfig))
					stop(
						'add { "package": "@astrojs/ts-content-mapper", "extensions": [".astro"] } to "contentMappers" in tsconfig.json.',
					);
				types = openTypes(typescript, root, tsconfig, checks);
			},
			"astro:server:start": () => {
				isStarted = true;
				checkInDev();
			},
			// Astro has written the types, and starbind handed over what it read, before it.
			"astro:build:start": () => {
				const found = problemsOnce();
				for (const problem of found) if (!problem.isError) log(problem);
				const errors = found.filter(({ isError }) => isError);
				if (errors.length > 0)
					throw new Error(
						errors.map((e) => `[starbindcheck] ${format(e)}`).join("\n"),
					);
			},
		},
	};
}
