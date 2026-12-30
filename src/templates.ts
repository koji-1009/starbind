// The templates of a Vite server, run in an environment of it with the Vite, compiler and runtime of
// the app's Astro.

import type { AstroConfig } from "astro";
import type {
	Plugin,
	ResolvedConfig,
	RunnableDevEnvironment,
	ViteDevServer,
} from "vite";
import type { ModuleRunner } from "vite/module-runner";
import type { Compile } from "./code.ts";
import { attempt } from "./evaluation.ts";
import { fromAstro } from "./from-astro.ts";
import type { Module } from "./module.ts";
import { type Context, Renderer, type Route } from "./render.ts";
import { GIVEN_UP } from "./waits.ts";

/** What a template rendered: its HTML, marked, by the renderer that marked it. */
export interface Rendered {
	html: string;
	/** Whether it has a component in it. */
	nests: boolean;
	/** Whether it exports that, as a page, it is a partial, or may. */
	isPartial: boolean;
	renderer: Renderer;
	module: Module;
	/** The files it reads, as the module runner ran it: its own, and its imports'. */
	files: Set<string>;
}

/** A template Astro cannot build, which it reports: its file, and the module that failed. */
interface Reported {
	html: null;
	files: Set<string>;
}

/** The templates of a Vite server, run by one module runner. */
interface Templates {
	/** A template's component, rendered on its own, or with the components it renders (`Context`). */
	render(
		file: string,
		page: Context["page"],
		route: Route | null,
	): Promise<Rendered | Reported>;
	close(): Promise<void>;
}

/**
 * What Astro's compile wrote for each `.astro` module, by the module's id, in each environment:
 * Vite gives an environment's own to a plugin that runs in it.
 */
export type Compiled = ReturnType<
	typeof import("vite").perEnvironmentState<Map<string, Compile>>
>;

/**
 * The environment of a server the templates run in: Astro's own, which runs in Node whatever the
 * adapter. Not `ssr`, the one its pages run in: Vite tells only the first runner that asks for a
 * module after a change, which would be a check's, that the module has changed.
 */
export const templateEnvironment = ({ environments }: ViteDevServer) =>
	environments.astro as RunnableDevEnvironment;

/**
 * Gives Astro's own environment what the templates find only in `ssr`: how it resolves imports,
 * and its `define`, where Node runs `ssr` too; else only the names of the modules built into its
 * runtime, which Node does not have, so that what they hold is not known; and the pages the app's
 * manifest reads (`astro:actions`, `astro:config/server`), of which there are none, as Astro gives
 * them only to the environments that serve or build pages. Its modules are as in an app without an
 * adapter, not bundled: the bundle Cloudflare's asks for is made once the server listens, and has
 * another copy of Astro's runtime than the templates ran with before.
 */
export function astroEnvironment(): Plugin {
	const id = "\0starbind-pages";
	return {
		name: "vite-plugin-starbind-environment",
		configResolved({ environments }) {
			const { ssr, astro } = environments as Record<
				"ssr" | "astro",
				ResolvedConfig["environments"][string]
			>;
			// An adapter whose runtime is not Node makes the environment itself.
			if (ssr.dev.createEnvironment === astro.dev.createEnvironment)
				Object.assign(astro, { resolve: ssr.resolve, define: ssr.define });
			else
				astro.resolve.builtins = [
					...astro.resolve.builtins,
					...ssr.resolve.builtins,
				];
			Object.assign(astro.optimizeDeps, { noDiscovery: true, include: [] });
		},
		applyToEnvironment: (environment) => environment.name === "astro",
		resolveId: {
			filter: { id: /^virtual:astro:pages$/ },
			handler: () => id,
		},
		load: {
			filter: { id: new RegExp(`^${id}$`) },
			handler: () => "export const pageMap = new Map();",
		},
	};
}

/**
 * Keeps the code and map of each `.astro` module as Astro's compile wrote it: Vite passes on only
 * the map of all its plugins, in which one that prints the module again (`vite:define`) may place
 * no element of a template. Astro compiles a file imported with a query as well (`?container`), but
 * not each (`?raw`): it says of each module it compiles what it found (`meta.astro`).
 */
export function compiledTemplates(compiled: Compiled): Plugin {
	return {
		name: "vite-plugin-starbind-compiled",
		transform: {
			filter: { id: /\.astro(?:\?|$)/ },
			handler(code, id) {
				if (this.getModuleInfo(id)?.meta.astro === undefined) return;
				compiled(this).set(id, {
					code,
					map: this.getCombinedSourcemap() as unknown as Compile["map"],
				});
			},
		},
	};
}

/**
 * Runs the templates in an environment of a server (`templateEnvironment`) with the Vite and
 * compiler of the app's Astro, and the `site` of its config; `compiled` holds what Astro's
 * compile wrote for them (`compiledTemplates`).
 */
export async function openTemplates(
	environment: RunnableDevEnvironment,
	astroConfig: AstroConfig,
	compiled: Compiled,
): Promise<Templates> {
	const { parseSync, Visitor }: typeof import("vite") = await fromAstro("vite");
	const compiler = await fromAstro("@astrojs/compiler-rs");
	const { default: MagicString } = await fromAstro("magic-string");
	const moduleRunner: typeof import("vite/module-runner") =
		await fromAstro("vite/module-runner");
	// Of a plugin's context, it reads only the environment.
	const templates = compiled({ environment } as never);
	const renderer = new Renderer({
		parseSync,
		Visitor,
		parseAstro: (source) => compiler.parse(source),
		moduleRunner,
		MagicString,
		compiled: (id) => templates.get(id),
	});
	const runner: ModuleRunner = new moduleRunner.ModuleRunner(
		{
			// It asks the environment itself: the channel `createServerModuleRunner` asks through
			// closes with the server, and what a check then waits for never comes.
			transport: {
				invoke: (payload) => environment.hot.handleInvoke(payload),
			},
			createImportMeta: moduleRunner.createNodeImportMeta,
			hmr: false,
			sourcemapInterceptor: false,
		},
		renderer.realm.evaluator(() => runner) as never,
	);
	await renderer.start(runner, astroConfig);
	const { modules, waits } = renderer.realm;
	process.on("beforeExit", waits.onExit);
	// The files of the modules the realm ran, the template's own: not Astro's runtime.
	const filesOf = (id: string, files = new Set<string>()) => {
		const module = modules.get(id);
		if (module === undefined || files.has(module.file)) return files;
		files.add(module.file);
		const node = runner.evaluatedModules.getModuleById(id) as {
			imports: Set<string>;
		};
		for (const imported of node.imports) filesOf(imported, files);
		return files;
	};
	return {
		async render(file, page, route) {
			// What the server could not transform, which Vite's runner marks, is Astro's to report;
			// any other error is ours.
			const imported = await waits.for(runner.import(file)).then(
				(exports) => ({ exports }),
				(err: { runnerError?: Error; id?: unknown }) => {
					if ((err as unknown) === GIVEN_UP) {
						// What has run exports a `then`, and the runner waits for it as for a promise. The
						// server does not end the transform of any other, which is Astro's to wait for.
						const ran = runner.evaluatedModules.getModuleByUrl(file)?.exports;
						return ran ? { exports: ran } : { failed: file };
					}
					if (err.runnerError === undefined) throw err;
					return { failed: err.id };
				},
			);
			if (!("exports" in imported)) {
				const { failed } = imported;
				return {
					html: null,
					files: new Set(typeof failed === "string" ? [file, failed] : [file]),
				};
			}
			const { exports } = imported;
			// Found by what it exports: its file is another than `file` where that is a link.
			const module = renderer.realm.byExports.get(exports) as Module;
			// What a `{…}` renders that fails is not known (`#renderValue`).
			const html = await renderer.render(exports.default, page, route);
			return {
				html,
				nests: renderer.nests,
				isPartial: attempt(
					() => Boolean(exports.partial),
					() => true,
				),
				renderer,
				module,
				files: filesOf(module.id),
			};
		},
		close: () => {
			process.off("beforeExit", waits.onExit);
			return runner.close();
		},
	};
}
