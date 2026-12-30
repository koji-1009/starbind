// What the app's Astro resolves: its version, its Vite, its compiler.

import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

/** Resolves a module as the app's Astro does. */
const ofAstro = createRequire(import.meta.resolve("astro"));

/** What `Astro.generator` is with the app's Astro. */
export const GENERATOR = `Astro v${ofAstro("astro/package.json").version}`;

/** A module as the app's Astro resolves it: its Vite, its compiler. */
export function fromAstro(specifier: string) {
	return import(pathToFileURL(ofAstro.resolve(specifier)).href);
}
