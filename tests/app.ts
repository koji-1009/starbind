// An Astro project in a temporary folder that Astro's commands run in, as an app's: its files, the
// dev server told of their changes, and what a test waits for or holds of it.

import { existsSync } from "node:fs";
import fs, { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import type { ViteDevServer } from "vite";
import { expect, vi } from "vitest";

/** The package's node_modules. */
export const modules = fileURLToPath(
	new URL("../node_modules", import.meta.url),
);

/** Gives a project a node_modules of its own, which a test may change: the package's, linked. */
export async function linkModules(root: string): Promise<void> {
	await mkdir(path.join(root, "node_modules/@astrojs"), { recursive: true });
	for (const folder of [".", "@astrojs"])
		for (const name of await readdir(path.join(modules, folder)))
			if (!name.startsWith(".") && name !== "@astrojs")
				await symlink(
					path.join(modules, folder, name),
					path.join(root, "node_modules", folder, name),
					"junction",
				);
}

/** Tells servers of a change to a file, as Vite's watcher does, which says nothing (`unwatched`). */
export function tell(
	servers: ViteDevServer[],
	event: "add" | "change" | "unlink",
	file: string,
): void {
	for (const { watcher } of servers) watcher.emit(event, file);
}

/** Writes files, by their paths from the root, and tells the servers of each once. */
export async function writeFiles(
	root: string,
	files: Record<string, string>,
	servers: ViteDevServer[],
): Promise<void> {
	for (const [name, text] of Object.entries(files)) {
		const file = path.join(root, name);
		const event = existsSync(file) ? "change" : "add";
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, text);
		tell(servers, event, file);
	}
}

/** Removes a file, and tells the servers of it once. */
export async function removeFile(
	file: string,
	servers: ViteDevServer[],
): Promise<void> {
	await rm(file);
	tell(servers, "unlink", file);
}

/**
 * Takes from the process's variables what Vitest sets, which Astro's CLI does not: Vite's mode
 * decides `DEV` and `PROD` only without `NODE_ENV`, and Astro sets the process's variables over
 * Vite's env. Returns what puts them back, without those `astro build` sets of the env files.
 */
export function withoutTestEnv(): () => void {
	const before = { ...process.env };
	for (const key of ["NODE_ENV", "MODE", "DEV", "PROD", "SSR", "BASE_URL"])
		delete process.env[key];
	return () => {
		for (const key of Object.keys(process.env))
			if (!(key in before)) delete process.env[key];
		Object.assign(process.env, before);
	};
}

/**
 * The variables of a process that runs Astro's CLI as in an app: without the test runner's
 * (`astro dev` serves 404s under them).
 */
export const cliEnv = () =>
	Object.fromEntries(
		Object.entries(process.env).filter(
			([name]) => name !== "NODE_ENV" && !name.startsWith("VITEST"),
		),
	);

/** An integration that logs with `logger`. */
export const withLogger = (
	{ name, hooks }: AstroIntegration,
	logger: Record<string, (message: string) => unknown>,
): AstroIntegration => ({
	name,
	hooks: Object.fromEntries(
		Object.entries(hooks).map(([hook, run]) => [
			hook,
			(options: object) =>
				(run as (options: object) => unknown)({ ...options, logger }),
		]),
	),
});

/** Gives `use` each dev server Astro starts. */
export const eachServer = (
	use: (server: ViteDevServer) => void,
): AstroIntegration => ({
	name: "server",
	hooks: { "astro:server:setup": ({ server }) => use(server) },
});

/** Waits for the checks asked for, as Vitest does before it runs the tests. */
export async function checksEnded(server: ViteDevServer): Promise<void> {
	const plugin = server.config.plugins.find(
		({ name }) => name === "vite-plugin-starbind",
	) as { configureVitest?(...args: never[]): unknown };
	await plugin.configureVitest?.();
}

/** Waits for `check` to pass, as the dev server sees a change. */
export const eventually = (check: () => Promise<void> | void) =>
	vi.waitFor(check, { timeout: 20_000, interval: 50 });

/** Waits until Vite has run its hooks for the changes it has passed on. */
export const settled = () => new Promise((resolve) => setTimeout(resolve, 500));

/** Releases what a test holds (`hold`), which a server that stops waits for. */
let holds: (() => void)[] = [];

/** What waits for `held` waits until `release`, or the test's end. */
export function hold() {
	const { promise: held, resolve: release } = Promise.withResolvers<void>();
	holds.push(release);
	return { held, release };
}

/** Releases all that is held, as a test ends. */
export function releaseHolds(): void {
	for (const release of holds) release();
	holds = [];
}

/**
 * Holds the next write of a file, as starbind writes the types, until `release`; `begun` waits for
 * it.
 */
export function heldWrite() {
	const { held, release } = hold();
	const original = fs.writeFile;
	const write = vi
		.spyOn(fs, "writeFile")
		.mockImplementationOnce(async (...args) => {
			await held;
			return original(...args);
		});
	const begun = () =>
		eventually(() => {
			expect(write).toHaveBeenCalled();
		});
	return { begun, release };
}
