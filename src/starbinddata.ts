// The integration that checks the data templates write in `<script type="application/json">` against
// what scripts read of it. starbind reads the templates, and hands it what they write.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import {
	misplaced,
	type PlaceChecks,
	RECEIVER,
	type Receiver,
	type Written,
} from "./check.ts";
import { reporter } from "./reporter.ts";
import {
	mappedExtensions,
	openTypes,
	type TypeChecks,
	type Types,
	typescriptOf,
} from "./types.ts";

/** What it reports: each is on unless it is `false`. */
export interface StarbinddataOptions extends Partial<PlaceChecks> {
	/**
	 * What it finds by the types of the data, all of it or each. Where any is on, the project needs
	 * TypeScript 7.1 or later and its content mapper.
	 */
	types?: boolean | Partial<TypeChecks>;
}

/** What is reported of the types, by the option; null for nothing. */
function typeChecksOf(
	types: StarbinddataOptions["types"] = true,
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

/** A file TypeScript reads by itself. */
const SOURCE = /\.(?:[cm]?[jt]sx?|json)$/;

/** What stops Astro as it has its config. */
const lacking = (message: string) => new Error(`[starbinddata] ${message}`);

export function starbinddata({
	dataAttributes = true,
	defineVars = true,
	types: typesOption,
}: StarbinddataOptions = {}): AstroIntegration {
	const checks = typeChecksOf(typesOption);
	/** Whether the pages have a Content Security Policy. Set by `configured`. */
	let csp: boolean;
	/** The types of the project. Set by `configured`. */
	let types: Types;
	/** The extensions of the other files TypeScript reads. Set by `configured`. */
	let extensions: string[];
	/** What the templates write, as last handed over. */
	let written: Written[] = [];

	return reporter<Receiver>({
		name: "starbinddata",
		receiver: RECEIVER,
		receive: (check) => ({
			checked(handed) {
				written = handed;
				check();
			},
			reads: (file) =>
				checks !== null &&
				(SOURCE.test(file) || extensions.some((e) => file.endsWith(e))),
		}),
		async configured(config) {
			csp = Boolean(config.security.csp);
			if (checks === null) {
				types = UNCHECKED;
				return;
			}
			// Where a link leads, as starbind names the templates' files.
			const root = await fs.promises.realpath(fileURLToPath(config.root));
			const typescript = await typescriptOf(root);
			if (typescript === null)
				throw lacking(
					"install typescript 7.1 or later and @astrojs/ts-content-mapper in the project.",
				);
			const tsconfig = path.join(root, "tsconfig.json");
			const mapped = mappedExtensions(typescript, root, tsconfig);
			if (mapped === null)
				throw lacking(
					'add { "package": "@astrojs/ts-content-mapper", "extensions": [".astro"] } to "contentMappers" in tsconfig.json.',
				);
			extensions = mapped;
			types = openTypes(typescript, root, tsconfig, checks);
		},
		problems() {
			const places = misplaced(written, csp, { dataAttributes, defineVars });
			try {
				return [...places, ...types.check(written)];
			} catch (err) {
				// The process of TypeScript's API ended.
				throw new Error(`TypeScript failed: ${(err as Error).message}`, {
					cause: err,
				});
			}
		},
		close: () => types.close(),
	});
}
