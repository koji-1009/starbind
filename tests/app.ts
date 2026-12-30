// An Astro project in a temporary folder that Astro's commands run in, as an app's: its files, the
// dev server told of their changes, and what a test waits for or holds of it.

import nodeFs, { existsSync } from "node:fs";
import fs, {
	mkdir,
	mkdtemp,
	readdir,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type AstroInlineConfig, type AstroIntegration, dev } from "astro";
import type { Plugin, ViteDevServer } from "vite";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { Receiver } from "../src/reporter.ts";
import { unwatched, withoutOptimizer } from "./project.ts";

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
 * A project of these files, made anew for each test of the file that calls it, for Astro's commands
 * to run in: with what a test does to it, and what ends with the test.
 */
export function commandProject(prefix: string, files: Record<string, string>) {
	let root: string;
	/** The dev servers started, stopped after each test. */
	const running: { stop(): Promise<void> }[] = [];
	/** The Vite server told of what the test changes, as its own watcher says nothing (`unwatched`). */
	let told: ViteDevServer[] = [];
	/** Puts back the process's variables as they were before the test. */
	let restoreEnv: () => void;
	/** What waits for the process to end before the test: `astro sync` adds its check. */
	let exits: NodeJS.ExitListener[];

	/** What the test has wait for the process to end. */
	const addedExits = () =>
		process.listeners("exit").filter((listener) => !exits.includes(listener));
	/** Writes files, by their paths from the root, and tells the server of each once. */
	const write = (changed: Record<string, string>) =>
		writeFiles(root, changed, told);
	/** Removes a file, by its path from the root, and tells the server of it once. */
	const remove = (name: string) => removeFile(path.join(root, name), told);
	/** Has a server told of what the test changes. */
	const tellOf = (server: ViteDevServer) => {
		told = [server];
	};
	const configOf = (integrations: AstroIntegration[]): AstroInlineConfig => ({
		root,
		configFile: false,
		logLevel: "silent",
		integrations: [...integrations, withoutOptimizer],
	});
	/** `astro dev` started, the first check of its templates ended. */
	const astroDev = async (integrations: AstroIntegration[]) => {
		let started: ViteDevServer | undefined;
		running.push(
			await dev({
				...configOf([
					...integrations,
					unwatched,
					eachServer((s) => {
						started = s;
					}),
				]),
				server: { port: 0 },
			}),
		);
		const server = started as ViteDevServer;
		tellOf(server);
		await checksEnded(server);
		return server;
	};

	beforeEach(async () => {
		restoreEnv = withoutTestEnv();
		exits = process.listeners("exit");
		root = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
		// A build of a project outside the working directory writes its server's code in that one's
		// `.astro/`, as those of other test files do, which run at the same time.
		vi.spyOn(process, "cwd").mockReturnValue(root);
		await linkModules(root);
		await write(files);
	});
	afterEach(async () => {
		releaseHolds();
		for (const astro of running.splice(0)) await astro.stop();
		told = [];
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		for (const listener of addedExits()) process.off("exit", listener);
		restoreEnv();
		await rm(root, { recursive: true, force: true, maxRetries: 10 });
	});
	return {
		get root() {
			return root;
		},
		running,
		addedExits,
		write,
		remove,
		tellOf,
		configOf,
		astroDev,
	};
}

/**
 * Gives `take` what starbind hands the Vite plugin named `receiving`, and that plugin what `take`
 * returns.
 */
export function handing<Handed>(
	receiving: string,
	take: (handed: Handed[]) => Handed[],
): AstroIntegration {
	const plugin: Plugin = {
		name: "handing",
		configResolved({ plugins }) {
			const { api } = plugins.find(({ name }) => name === receiving) as Plugin<
				Receiver<Handed>
			>;
			if (api === undefined || vi.isMockFunction(api.checked)) return;
			const { checked } = api;
			vi.spyOn(api, "checked").mockImplementation((handed) =>
				checked(take(handed)),
			);
		},
	};
	return {
		name: "handing",
		hooks: {
			"astro:config:setup": ({ updateConfig }) => {
				updateConfig({ vite: { plugins: [plugin] } });
			},
		},
	};
}

/** Keeps in `all` what starbind hands that plugin, each time. */
export const handedTo = <Handed>(receiving: string, all: Handed[][]) =>
	handing<Handed>(receiving, (handed) => {
		all.push(handed);
		return handed;
	});

/** Keeps in `log` what an integration logs. */
export const logging = (log: string[], integration: AstroIntegration) =>
	withLogger(integration, {
		warn: (message) => log.push(`warn ${message}`),
		error: (message) => log.push(`error ${message}`),
	});

/** What a dev server logs in `log` of a change, once the checks have ended. */
export async function logsOf(
	log: string[],
	server: ViteDevServer,
	change: () => Promise<void>,
): Promise<string[]> {
	log.length = 0;
	await change();
	await settled();
	await checksEnded(server);
	await new Promise((resolve) => setTimeout(resolve, 50));
	return [...log];
}

/** What is written to stderr at once, kept from it; TypeScript is written to the same way. */
export function stderrOf(): string[] {
	const written: string[] = [];
	const { writeSync } = nodeFs;
	vi.spyOn(nodeFs, "writeSync").mockImplementation(((
		fd: number,
		...args: [string]
	) => {
		if (fd !== process.stderr.fd) return writeSync(fd, ...args);
		written.push(args[0]);
		return args[0].length;
	}) as typeof writeSync);
	return written;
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
