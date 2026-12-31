// An Astro project in a temporary folder and its dev server: templates written into it are run
// and rendered as the integration runs them (src/templates.ts, `openTemplates`), then read.

import {
	mkdir,
	mkdtemp,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type AstroConfig,
	type AstroInlineConfig,
	type AstroIntegration,
	dev,
} from "astro";
import * as vite from "vite";
import { type Written, writtenOf } from "../src/check.ts";
import { generateTypeDeclarationBlock } from "../src/codegen.ts";
import type { Counted, FoundElements } from "../src/elements.ts";
import { type PageChecks, problemsOf, type RenderedPage } from "../src/page.ts";
import {
	type Combined,
	combine,
	type ParsedAstroBindings,
	pageOf,
	parseAstroBindings,
	repeatedIds,
} from "../src/parser.ts";
import type { Route } from "../src/render.ts";
import {
	astroEnvironment,
	type Compiled,
	compiledTemplates,
	openTemplates,
	type Rendered,
	templateEnvironment,
} from "../src/templates.ts";

const modules = fileURLToPath(new URL("../node_modules", import.meta.url));

/** The module an app imports as `starbind/json`, which the projects do not have installed. */
export const SCRIPT_JSON = fileURLToPath(
	new URL("../src/script-json.ts", import.meta.url),
);

// As a dev server starts, Astro asks npm for its last version, and writes that it did in the
// project's folder: maybe once the test has removed it.
process.env.ASTRO_DISABLE_UPDATE_CHECK = "true";

export interface Project {
	/** The project's folder. */
	root: string;
	/** Writes files, by their paths in a folder of src/ of their own, which it returns. */
	write(files: Record<string, string>): Promise<string>;
	/** A template, rendered on its own and read; `files` are written beside it, as `T.astro`. */
	parse(
		source: string,
		files?: Record<string, string>,
	): Promise<ParsedAstroBindings>;
	/** What a template, rendered on its own, writes for scripts; `files` as for `parse`. */
	written(source: string, files?: Record<string, string>): Promise<Written>;
	/**
	 * What each template of `files`, rendered on its own, writes for scripts, named by its path in
	 * their folder, and the declarations of their modules, as the integration writes them.
	 */
	handed(
		files: Record<string, string>,
	): Promise<{ folder: string; written: Written[]; declarations: string }>;
	/**
	 * The diagnostics of the page `page.astro` among `files`, `line: message`: each template
	 * checked on its own, then the page rendered with the components it renders.
	 */
	page(files: Record<string, string>, route?: Route | null): Promise<string[]>;
	/**
	 * The diagnostics of ids rendered twice, `file:line: message`, as the integration finds them:
	 * each component of `files` with the components it renders, then the page `page.astro`.
	 */
	repeated(files: Record<string, string>): Promise<string[]>;
	/**
	 * What starbindpage reports, as the integration finds it: of each component of `files` on its own,
	 * each with those it renders, then the page `page.astro`. Of the page alone, `line:
	 * message`; else `file:line: message`; after `warning ` where it is one. `checks` turns some off.
	 */
	references(
		files: Record<string, string>,
		checks?: Partial<PageChecks>,
	): Promise<string[]>;
	/** A template's HTML, as Astro's container renders it in the server with `props`. */
	html(source: string, props?: Record<string, unknown>): Promise<string>;
	close(): Promise<void>;
}

/** An adapter that does nothing, without which Astro renders no server island. */
export const adapter: AstroIntegration = {
	name: "adapter",
	hooks: {
		"astro:config:done": ({ setAdapter }) => {
			setAdapter({ name: "adapter", supportedAstroFeatures: {} });
		},
	},
};

/** The rejections no code handles, of promises made as `run` runs: each an error of the process. */
export async function unhandled(run: () => Promise<void>): Promise<unknown[]> {
	const rejected: unknown[] = [];
	const onRejection = (reason: unknown) => rejected.push(reason);
	process.on("unhandledRejection", onRejection);
	try {
		await run();
		// Node tells of one once the promise's own jobs are done.
		await new Promise((done) => setTimeout(done, 20));
	} finally {
		process.off("unhandledRejection", onRejection);
	}
	return rejected;
}

/** How many modules the projects' servers have been asked for and have not given yet. */
let unanswered = 0;

/**
 * Runs `run` as in a process that has nothing else to do: each time nothing goes on that Node
 * would wait for, a server's answer or the read of a file, it is told, as Node tells it, that it
 * is about to end.
 */
export async function ending<T>(run: () => Promise<T>): Promise<T> {
	let ended = false;
	const done = run().finally(() => {
		ended = true;
	});
	while (!ended) {
		await new Promise((later) => setTimeout(later, 10));
		const reads = process
			.getActiveResourcesInfo()
			.some((name) => name.startsWith("FSReq"));
		if (!ended && unanswered === 0 && !reads) process.emit("beforeExit", 0);
	}
	return done;
}

/**
 * Keeps Vite from bundling the dependencies of the browser's modules, of which the tests read none:
 * it may still write them as its server stops, and no code handles the error where it then fails.
 */
export const withoutOptimizer: AstroIntegration = {
	name: "without-optimizer",
	hooks: {
		"astro:config:setup": ({ updateConfig }) => {
			const plugin: vite.Plugin = {
				name: "without-optimizer",
				configResolved({ environments: { client } }) {
					if (client !== undefined)
						Object.assign(client.optimizeDeps, {
							noDiscovery: true,
							include: [],
						});
				},
			};
			updateConfig({ vite: { plugins: [plugin] } });
		},
	},
};

/**
 * Has Vite's own watcher say nothing: a test tells the server of each change itself, once, where it
 * is to know. The system may tell of one write twice, or of one made before the server started, or
 * as another test renders: of a tsconfig.json, Vite then drops every module.
 */
export const unwatched: AstroIntegration = {
	name: "unwatched",
	hooks: {
		"astro:config:setup": ({ updateConfig }) => {
			const plugin: vite.Plugin = {
				name: "unwatched",
				configResolved({ server }) {
					// Astro's `server.watch` stands over a `null` given in its config.
					Object.assign(server, { watch: null });
				},
			};
			updateConfig({ vite: { plugins: [plugin] } });
		},
	},
};

/**
 * Starts the project's dev server: `config` is Astro's, beside the root and the server; `env`
 * the variables of its `.env` file.
 */
export async function project(
	config: AstroInlineConfig = {},
	env: Record<string, string> = {},
): Promise<Project> {
	const root = await realpath(await mkdtemp(path.join(tmpdir(), "starbind-")));
	await mkdir(path.join(root, "src/pages"), { recursive: true });
	await symlink(modules, path.join(root, "node_modules"), "junction");
	await writeFile(
		path.join(root, ".env"),
		Object.entries(env)
			.map(([name, value]) => `${name}=${value}\n`)
			.join(""),
	);
	let server: vite.ViteDevServer | undefined;
	let astroConfig: AstroConfig | undefined;
	const compiled: Compiled = vite.perEnvironmentState(() => new Map());
	const astro = await dev({
		...config,
		root,
		configFile: false,
		logLevel: "silent",
		server: { port: 0 },
		integrations: [
			withoutOptimizer,
			unwatched,
			{
				name: "server",
				hooks: {
					"astro:config:setup": ({ updateConfig }) => {
						updateConfig({
							vite: {
								plugins: [compiledTemplates(compiled), astroEnvironment()],
								resolve: { alias: { "starbind/json": SCRIPT_JSON } },
							},
						});
					},
					"astro:config:done": ({ config: c }) => {
						astroConfig = c;
					},
					"astro:server:setup": ({ server: s }) => {
						server = s;
						const environment = templateEnvironment(s);
						const { fetchModule } = environment;
						environment.fetchModule = async (...args) => {
							unanswered++;
							try {
								return await fetchModule.apply(environment, args);
							} finally {
								unanswered--;
							}
						};
					},
				},
			},
		],
	});
	let folders = 0;
	/** A folder's files are named with `/`, as Vite names files. */
	const write = async (files: Record<string, string>) => {
		const folder = path.posix.join(
			vite.normalizePath(root),
			"src",
			`case${++folders}`,
		);
		for (const [name, source] of Object.entries(files)) {
			const file = path.posix.join(folder, name);
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, source);
		}
		return folder;
	};
	/** Runs `use` with the templates of the server, as one check runs them. */
	const withTemplates = async <T>(
		use: (templates: Awaited<ReturnType<typeof openTemplates>>) => Promise<T>,
	) => {
		const templates = await openTemplates(
			templateEnvironment(server as vite.ViteDevServer),
			astroConfig as AstroConfig,
			compiled,
		);
		try {
			return await use(templates);
		} finally {
			await templates.close();
		}
	};
	const own = async (
		templates: Awaited<ReturnType<typeof openTemplates>>,
		file: string,
	): Promise<ParsedAstroBindings> => {
		const rendered = await templates.render(file, false, null);
		return rendered.html === null
			? {
					bindings: [],
					diagnostics: [],
					counted: new Map(),
					elements: new Map(),
				}
			: parseAstroBindings(rendered);
	};
	const handed: Project["handed"] = async (files) => {
		const folder = await write(files);
		return withTemplates(async (templates) => {
			const written: Written[] = [];
			const blocks: string[] = [];
			for (const name of Object.keys(files).filter((f) =>
				f.endsWith(".astro"),
			)) {
				const file = path.posix.join(folder, name);
				const rendered = await templates.render(file, false, null);
				if (rendered.html === null) throw new Error(`${file} does not build`);
				const { elements, bindings } = parseAstroBindings(rendered);
				const key = name.slice(0, -".astro".length);
				const module = `starbind:${key}`;
				written.push(writtenOf(rendered, elements, { module, file, name }));
				blocks.push(generateTypeDeclarationBlock(key, name, bindings));
			}
			return { folder, written, declarations: blocks.join("\n") };
		});
	};
	return {
		root,
		write,
		handed,
		parse: async (source, files = {}) => {
			const folder = await write({ ...files, "T.astro": source });
			return withTemplates((templates) =>
				own(templates, path.posix.join(folder, "T.astro")),
			);
		},
		written: async (source, files = {}) => {
			const { written } = await handed({ ...files, "T.astro": source });
			return written.find(({ name }) => name === "T.astro") as Written;
		},
		page: async (files, route = null) => {
			const folder = await write(files);
			return withTemplates(async (templates) => {
				const counted = new Map<string, Counted[]>();
				for (const name of Object.keys(files).filter((f) =>
					f.endsWith(".astro"),
				)) {
					const file = path.posix.join(folder, name);
					counted.set(file, [(await own(templates, file)).counted]);
				}
				const rendered = await templates.render(
					path.posix.join(folder, "page.astro"),
					true,
					route,
				);
				if (rendered.html === null) return [];
				return repeatedIds(combine(rendered), "page", counted, (file) =>
					path.posix.relative(folder, file),
				).map((d) => `${d.line}: ${d.message}`);
			});
		},
		repeated: async (files) => {
			const folder = await write(files);
			return withTemplates(async (templates) => {
				const counted = new Map<string, Counted[]>();
				const names = Object.keys(files).filter((f) => f.endsWith(".astro"));
				for (const name of names) {
					const file = path.posix.join(folder, name);
					counted.set(file, [(await own(templates, file)).counted]);
				}
				const read: [string, "page" | "component", Combined][] = [];
				for (const name of names) {
					const file = path.posix.join(folder, name);
					const where = name === "page.astro" ? "page" : "component";
					const combined = combine(
						(await templates.render(
							file,
							where === "page" ? true : where,
							null,
						)) as Rendered,
					);
					if (where === "component") counted.get(file)?.push(combined.counted);
					read.push([name, where, combined]);
				}
				return read.flatMap(([name, where, combined]) =>
					repeatedIds(combined, where, counted, (file) =>
						path.posix.relative(folder, file),
					).map((d) => `${name}:${d.line}: ${d.message}`),
				);
			});
		},
		references: async (files, checks) => {
			const folder = await write(files);
			const names = Object.keys(files).filter((f) => f.endsWith(".astro"));
			return withTemplates(async (templates) => {
				const pages: RenderedPage[] = [];
				const add = async (name: string, page: boolean | "component") => {
					const rendered = (await templates.render(
						path.posix.join(folder, name),
						page,
						null,
					)) as Rendered;
					const found: FoundElements = {
						isPage: page === true && !rendered.isPartial,
						elements: new Map(),
					};
					if (page) combine(rendered, found);
					else parseAstroBindings(rendered, found);
					pages.push(
						pageOf(rendered, found, ({ file }) => {
							const of = path.posix.relative(folder, file);
							return { name: of, isOwn: !of.startsWith("node_modules/") };
						}),
					);
				};
				for (const name of names)
					if (name !== "page.astro") await add(name, false);
				for (const name of names)
					await add(name, name === "page.astro" ? true : "component");
				const all = {
					buttonType: true,
					target: true,
					command: true,
					missing: true,
					nesting: true,
				};
				return problemsOf(pages, { ...all, ...checks }).map(
					({ name, line, message, isError }) =>
						`${isError ? "" : "warning "}${names.length > 1 ? `${name}:` : ""}${line}: ${message}`,
				);
			});
		},
		html: async (source, props = {}) => {
			const folder = await write({ "T.astro": source });
			const running = server as vite.ViteDevServer;
			const [{ experimental_AstroContainer }, { default: component }] =
				await Promise.all([
					running.ssrLoadModule("astro/container"),
					running.ssrLoadModule(path.posix.join(folder, "T.astro")),
				]);
			const container = await experimental_AstroContainer.create({
				astroConfig,
			});
			return container.renderToString(component, { props });
		},
		close: async () => {
			await astro.stop();
			await rm(root, { recursive: true, force: true });
		},
	};
}
