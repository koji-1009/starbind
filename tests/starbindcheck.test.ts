// starbindcheck in Astro projects: `astro build`, `astro sync` and `astro dev` run with it beside
// starbind in a temporary folder, and what starbind hands it, and what it reports, is read.

import childProcess, { type ChildProcess, execFile } from "node:child_process";
import nodeFs from "node:fs";
import { mkdtemp, readFile, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
	type AstroInlineConfig,
	type AstroIntegration,
	build,
	dev,
	preview,
	sync,
} from "astro";
import { getViteConfig } from "astro/config";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Receiver, Written } from "../src/check.ts";
import starbind, { starbindcheck } from "../src/index.ts";
import {
	checksEnded,
	cliEnv,
	eachServer,
	eventually,
	heldWrite,
	linkModules,
	modules,
	releaseHolds,
	removeFile,
	settled,
	withLogger,
	withoutTestEnv,
	writeFiles,
} from "./app.ts";
import { unwatched, withoutOptimizer } from "./project.ts";

const MAPPER = {
	package: "@astrojs/ts-content-mapper",
	extensions: [".astro"],
};
const FORM = String.raw`<script id="prices" type="application/json" set:html={JSON.stringify(Astro.props.prices).replaceAll("<", "\\u003c")} />`;

let root: string;
/** The dev servers started, stopped after each test. */
let running: { stop(): Promise<void> }[] = [];
/** The Vite server told of what the test changes, as its own watcher says nothing (`unwatched`). */
let told: ViteDevServer[] = [];
/** Puts back the process's variables as they were before the test. */
let restoreEnv: () => void;
/** What waits for the process to end before the test: `astro sync` adds its check. */
let exits: NodeJS.ExitListener[];

beforeEach(async () => {
	restoreEnv = withoutTestEnv();
	exits = process.listeners("exit");
	root = await realpath(await mkdtemp(path.join(tmpdir(), "starbindcheck-")));
	// A build of a project outside the working directory writes its server's code in that one's
	// `.astro/`, as those of `index.test.ts` do, which run at the same time.
	vi.spyOn(process, "cwd").mockReturnValue(root);
	await linkModules(root);
	await write({
		"tsconfig.json": JSON.stringify({ contentMappers: [MAPPER] }),
		"src/pages/index.astro": "<h1>Home</h1>",
		"src/components/Form.astro": FORM,
	});
});

afterEach(async () => {
	releaseHolds();
	for (const astro of running) await astro.stop();
	running = [];
	told = [];
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	for (const listener of addedExits()) process.off("exit", listener);
	restoreEnv();
	await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

/** What the test has wait for the process to end. */
const addedExits = () =>
	process.listeners("exit").filter((listener) => !exits.includes(listener));

/** Writes files, by their paths from the root, and tells the server of each once. */
const write = (files: Record<string, string>) => writeFiles(root, files, told);

/** Removes a file, by its path from the root, and tells the server of it once. */
const remove = (name: string) => removeFile(path.join(root, name), told);

/** Gives `take` what starbind hands starbindcheck, and starbindcheck what `take` returns. */
function handing(take: (written: Written[]) => Written[]): AstroIntegration {
	const plugin: Plugin = {
		name: "handing",
		configResolved({ plugins }) {
			const { api } = plugins.find(
				({ name }) => name === "vite-plugin-starbindcheck",
			) as Plugin<Receiver>;
			if (api === undefined || vi.isMockFunction(api.checked)) return;
			const { checked } = api;
			vi.spyOn(api, "checked").mockImplementation((written) =>
				checked(take(written)),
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

/** Keeps in `handed` what starbind hands starbindcheck. */
const kept = (handed: Written[][]) =>
	handing((written) => {
		handed.push(written);
		return written;
	});

const configOf = (integrations: AstroIntegration[]): AstroInlineConfig => ({
	root,
	configFile: false,
	logLevel: "silent",
	integrations: [...integrations, withoutOptimizer],
});

/** `astro dev` started, the first check of its templates ended. */
async function astroDev(integrations: AstroIntegration[]) {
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
	told = [server];
	await checksEnded(server);
	return server;
}

/** The names of the files whose templates write what was handed over, in order. */
const namesOf = (written: Written[] | undefined) =>
	written?.map(({ name }) => name).sort();

const ALL = ["src/components/Form.astro", "src/pages/index.astro"];

describe("what starbind hands over", () => {
	test.each([
		["before", () => [starbind(), starbindcheck()]],
		["after", () => [starbindcheck(), starbind()]],
	])(
		"is what each template writes, once in a build, with starbind %s starbindcheck",
		async (_, integrations) => {
			const handed: Written[][] = [];
			await build(configOf([...integrations(), kept(handed)]));
			expect(handed.map(namesOf)).toEqual([ALL]);
			expect(
				handed[0]?.find(({ name }) => name === "src/components/Form.astro"),
			).toEqual({
				module: "starbind:components/Form",
				file: path
					.join(root, "src/components/Form.astro")
					.replaceAll("\\", "/"),
				name: "src/components/Form.astro",
				data: [
					{
						names: ["prices"],
						line: 1,
						call: FORM.indexOf("JSON.stringify("),
						breaks: false,
					},
				],
				attributes: [],
				vars: [],
			});
		},
	);

	test("comes in `astro sync` too", async () => {
		const handed: Written[][] = [];
		await sync(configOf([starbind(), starbindcheck(), kept(handed)]));
		expect(handed.map(namesOf)).toEqual([ALL]);
	});

	test("comes in `astro dev` after each change, also of a file no template reads", async () => {
		const handed: Written[][] = [];
		const server = await astroDev([starbind(), starbindcheck(), kept(handed)]);
		const next = async (change: () => Promise<void>) => {
			const before = handed.length;
			await change();
			await eventually(() => {
				expect(handed.length).toBeGreaterThan(before);
			});
			await checksEnded(server);
			expect(handed).toHaveLength(before + 1);
			return namesOf(handed.at(-1));
		};
		expect(handed.map(namesOf)).toEqual([ALL]);
		const client = "src/scripts/client.ts";
		expect(await next(() => write({ [client]: "export {};" }))).toEqual(ALL);
		expect(
			await next(() => write({ [client]: "export const a = 1;" })),
		).toEqual(ALL);
		expect(await next(() => remove(client))).toEqual(ALL);
		expect(
			await next(() => write({ "src/components/B.astro": "<b></b>" })),
		).toEqual(["src/components/B.astro", ...ALL]);
		expect(await next(() => remove("src/components/B.astro"))).toEqual(ALL);
		// One Astro cannot build writes nothing.
		expect(
			await next(() =>
				write({ "src/components/Form.astro": "---\nconst = ;\n---" }),
			),
		).toEqual(["src/pages/index.astro"]);
	});

	test("does not come after a change of a file neither reads, but for that of a change before it", async () => {
		const handed: Written[][] = [];
		const server = await astroDev([starbind(), starbindcheck(), kept(handed)]);
		const before = handed.length;
		await write({ "src/a.css": "p {}", "src/a.md": "a", "src/a.vue": "" });
		await settled();
		await checksEnded(server);
		expect(handed).toHaveLength(before);
		// The check of the first ends as the change of the stylesheet waits.
		const { begun, release } = heldWrite();
		await write({ "src/components/Form.astro": `<p id="a"></p>` });
		await begun();
		await write({ "src/a.css": "p { color: red; }" });
		await settled();
		release();
		await eventually(() => {
			expect(handed).toHaveLength(before + 1);
		});
		await checksEnded(server);
		expect(handed).toHaveLength(before + 1);
	});

	test("comes after one of a file the content mappers have TypeScript read", async () => {
		await write({
			"tsconfig.json": JSON.stringify({
				contentMappers: [MAPPER, { package: "other", extensions: [".vue"] }],
			}),
		});
		const handed: Written[][] = [];
		await astroDev([starbind(), starbindcheck(), kept(handed)]);
		const before = handed.length;
		await write({ "src/a.vue": "" });
		await eventually(() => {
			expect(handed).toHaveLength(before + 1);
		});
	});

	test("is only of the last of the changes that wait", async () => {
		const handed: Written[][] = [];
		const server = await astroDev([starbind(), starbindcheck(), kept(handed)]);
		const form = (id: string) => ({
			"src/components/Form.astro": `<script type="application/json" id="${id}" set:html={JSON.stringify(1)} />`,
		});
		// The check of the first ends once the second waits: held as it writes the types.
		const { begun, release } = heldWrite();
		await write(form("a"));
		await begun();
		await write(form("b"));
		await settled();
		release();
		await eventually(() => {
			expect(handed.length).toBeGreaterThan(1);
		});
		await checksEnded(server);
		const ids = handed.map((written) =>
			written.flatMap(({ data }) => data.flatMap(({ names }) => names)),
		);
		expect(ids.at(-1)).toEqual(["b"]);
		expect(ids).not.toContainEqual(["a"]);
	});

	test("does not come of a check that fails, until one ends", async () => {
		const handed: Written[][] = [];
		// Changes what the template writes after Astro's compile, which fails the check.
		let isBroken = false;
		const breaks: AstroIntegration = {
			name: "breaks",
			hooks: {
				"astro:config:setup": ({ updateConfig }) => {
					const plugin: Plugin = {
						name: "breaks",
						enforce: "post",
						transform: (code, id) =>
							isBroken && id.endsWith("/Form.astro")
								? code.replace("<p", "<b><p")
								: null,
					};
					updateConfig({ vite: { plugins: [plugin] } });
				},
			},
		};
		const server = await astroDev([
			starbind(),
			starbindcheck(),
			kept(handed),
			breaks,
		]);
		const before = handed.length;
		isBroken = true;
		await write({ "src/components/Form.astro": `<p id="a"></p>` });
		await settled();
		await checksEnded(server);
		await write({ "src/scripts/client.ts": "export {};" });
		await settled();
		await checksEnded(server);
		expect(handed).toHaveLength(before);
		isBroken = false;
		await write({ "src/components/Form.astro": `<p id="b"></p>` });
		await eventually(() => {
			expect(handed.length).toBeGreaterThan(before);
		});
	});

	test("has the new places after an edit that moves lines, which reloads no module of a component", async () => {
		const handed: Written[][] = [];
		const server = await astroDev([starbind(), starbindcheck(), kept(handed)]);
		const id = "\0starbind:components/Form";
		const { client } = server.environments;
		await client.transformRequest("starbind:components/Form");
		const before = client.moduleGraph.getModuleById(id)?.transformResult;
		expect(before).toBeTruthy();
		const places = () =>
			handed
				.at(-1)
				?.find(({ module }) => module === "starbind:components/Form")
				?.data.map(({ line, call }) => [line, call]);
		const call = FORM.indexOf("JSON.stringify(");
		expect(places()).toEqual([[1, call]]);
		// Said of the template alone, not of the file the module watches, which reloads it.
		const invalidated = vi.spyOn(client.moduleGraph, "invalidateModule");
		await write({ "src/components/Form.astro": `\n\n${FORM}` });
		await eventually(() => {
			expect(places()).toEqual([[3, call + 2]]);
		});
		await checksEnded(server);
		// Vite passes the time of the change where it invalidates the modules of the edited file.
		expect(
			invalidated.mock.calls.filter(
				([module, ...change]) => module.id === id && change.length === 0,
			).length,
		).toBe(0);
	});
});

describe("what the project lacks stops Astro as it has its config", () => {
	const DEPENDENCIES =
		"install typescript 7.1 or later and @astrojs/ts-content-mapper in the project.";
	const REGISTER =
		'add { "package": "@astrojs/ts-content-mapper", "extensions": [".astro"] } to "contentMappers" in tsconfig.json.';
	const both = () => configOf([starbind(), starbindcheck()]);

	test("starbind()", async () => {
		await expect(build(configOf([starbindcheck()]))).rejects.toThrow(
			"[starbindcheck] add starbind() to integrations: it reads the templates starbindcheck checks.",
		);
	});

	test.each(["typescript", "@astrojs/ts-content-mapper"])(
		"%s",
		async (name) => {
			await rm(path.join(root, "node_modules", name));
			await expect(build(both())).rejects.toThrow(
				`[starbindcheck] ${DEPENDENCIES}`,
			);
			await expect(sync(both())).rejects.toThrow(
				`[starbindcheck] ${DEPENDENCIES}`,
			);
		},
	);

	test("a TypeScript with the API: 6 and 7.0 have none", async () => {
		await rm(path.join(root, "node_modules/typescript"));
		await write({
			"node_modules/typescript/package.json": JSON.stringify({
				name: "typescript",
				version: "7.0.2",
				exports: { ".": "./version.cjs", "./package.json": "./package.json" },
			}),
			"node_modules/typescript/version.cjs": "",
		});
		await expect(build(both())).rejects.toThrow(DEPENDENCIES);
	});

	test.each([
		["none", "{}"],
		["one for other files", { ...MAPPER, extensions: [".vue"] }],
		["another package's", { ...MAPPER, package: "other" }],
	])("the content mapper in tsconfig.json, which has %s", async (_, mapper) => {
		await write({
			"tsconfig.json":
				typeof mapper === "string"
					? mapper
					: JSON.stringify({ contentMappers: [mapper] }),
		});
		await expect(build(both())).rejects.toThrow(`[starbindcheck] ${REGISTER}`);
	});

	test("tsconfig.json itself", async () => {
		await remove("tsconfig.json");
		await expect(build(both())).rejects.toThrow(REGISTER);
	});

	test("but not the content mapper of a config it extends", async () => {
		await write({
			"base.json": JSON.stringify({ contentMappers: [MAPPER] }),
			"tsconfig.json": `{ "extends": "./base.json" /* a comment */ }`,
		});
		await build(both());
	});

	test("but not `astro preview`, which checks nothing", async () => {
		await build(configOf([starbind()]));
		await remove("tsconfig.json");
		await rm(path.join(root, "node_modules/typescript"));
		running.push(
			await preview({ ...configOf([starbindcheck()]), server: { port: 0 } }),
		);
	});
});

/** starbindcheck, what it logs kept in `log`. */
const logged = (log: string[], ...options: Parameters<typeof starbindcheck>) =>
	withLogger(starbindcheck(...options), {
		warn: (message) => log.push(`warn ${message}`),
		error: (message) => log.push(`error ${message}`),
	});

describe("what it reports", () => {
	const DATA = "<div data-points={JSON.stringify(Astro.props.points)}></div>";
	const VARS =
		"<script define:vars={{ a: Astro.props.a }}>console.log(a);</script>";
	const POINTS =
		'data-points holds JSON, which HTML has an element for: write it to <script type="application/json">.';
	const INLINE =
		'define:vars makes the script inline, one for each copy, with no imports and no types: write the data to <script type="application/json">.';
	const BLOCKED =
		'define:vars makes an inline script the page\'s Content Security Policy blocks: write the data to <script type="application/json">.';

	/** What is written to stderr at once, kept from it; TypeScript is written to the same way. */
	function stderrOf(): string[] {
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

	test("a build logs the warnings, by file and line, and goes on", async () => {
		await write({
			"src/components/B.astro": `<p></p>\n${DATA}`,
			"src/components/A.astro": `${VARS}\n\n${DATA}\n<p></p>`,
		});
		const log: string[] = [];
		await build(configOf([starbind(), logged(log)]));
		expect(log).toEqual([
			`warn src/components/A.astro:1: ${INLINE}`,
			`warn src/components/A.astro:3: ${POINTS}`,
			`warn src/components/B.astro:2: ${POINTS}`,
		]);
	});

	test("the errors fail a build, all in one, after it logs the warnings", async () => {
		await write({
			"src/components/B.astro": `<p></p>\n${VARS}`,
			"src/components/A.astro": `${VARS}\n${DATA}`,
		});
		const log: string[] = [];
		const config = configOf([starbind(), logged(log)]);
		await expect(build({ ...config, security: { csp: true } })).rejects.toThrow(
			new Error(
				`[starbindcheck] src/components/A.astro:1: ${BLOCKED}\n[starbindcheck] src/components/B.astro:2: ${BLOCKED}`,
			),
		);
		expect(log).toEqual([`warn src/components/A.astro:2: ${POINTS}`]);
	});

	test("a build starbind has a diagnostic of stops there", async () => {
		await write({
			"src/components/A.astro": `<p id="a"></p><p id="a"></p>${DATA}`,
		});
		const log: string[] = [];
		await expect(build(configOf([starbind(), logged(log)]))).rejects.toThrow(
			"[starbind]",
		);
		expect(log).toEqual([]);
	});

	test("the dev server logs each once it has started, not again while it is there, and again once it is back", async () => {
		await write({ "src/components/A.astro": DATA });
		const log: string[] = [];
		const server = await astroDev([starbind(), logged(log)]);
		const A = `warn src/components/A.astro:1: ${POINTS}`;
		await eventually(() => {
			expect(log).toEqual([A]);
		});
		/** What it logs of a change, once the checks have ended. */
		const logsOf = async (files: Record<string, string>) => {
			log.length = 0;
			await write(files);
			await settled();
			await checksEnded(server);
			await new Promise((resolve) => setTimeout(resolve, 50));
			return [...log];
		};
		expect(await logsOf({ "src/scripts/client.ts": "export {};" })).toEqual([]);
		expect(await logsOf({ "src/components/B.astro": VARS })).toEqual([
			`warn src/components/B.astro:1: ${INLINE}`,
		]);
		expect(await logsOf({ "src/components/A.astro": "<p></p>" })).toEqual([]);
		expect(await logsOf({ "src/components/A.astro": DATA })).toEqual([A]);
	});

	test("the dev server logs an error as one, and goes on", async () => {
		await write({ "src/components/A.astro": VARS });
		const log: string[] = [];
		await astroDev([
			starbind(),
			logged(log),
			{
				name: "csp",
				hooks: {
					"astro:config:setup": ({ updateConfig }) => {
						updateConfig({ security: { csp: true } });
					},
				},
			},
		]);
		await eventually(() => {
			expect(log).toEqual([`error src/components/A.astro:1: ${BLOCKED}`]);
		});
	});

	test("the dev server logs it again as Astro reads its config again: the integration is another", async () => {
		await write({ "src/components/A.astro": DATA });
		const log: string[] = [];
		let server: ViteDevServer | undefined;
		vi.stubGlobal("given", () => ({
			integrations: [
				starbind(),
				logged(log),
				withoutOptimizer,
				unwatched,
				eachServer((s) => {
					server ??= s;
				}),
			],
		}));
		const config = (text: string) => ({
			"astro.config.mjs": `export default globalThis.given(); // ${text}`,
		});
		await write(config("a"));
		running.push(await dev({ root, logLevel: "silent", server: { port: 0 } }));
		told = [server as ViteDevServer];
		await eventually(() => {
			expect(log).toHaveLength(1);
		});
		await write(config("b"));
		await eventually(() => {
			expect(log).toHaveLength(2);
		});
	});

	test("Vitest, whose server Astro does not start, logs nothing", async () => {
		await write({ "src/components/A.astro": DATA });
		const log: string[] = [];
		const config = await getViteConfig(
			{ root, logLevel: "silent" },
			{ ...configOf([starbind(), logged(log)]) },
		)({ mode: "test", command: "serve" });
		const server = await createServer({
			...config,
			server: {
				...config.server,
				watch: null,
				middlewareMode: true,
				ws: false,
			},
		});
		try {
			await checksEnded(server);
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(log).toEqual([]);
		} finally {
			await server.close();
		}
	});

	test("`astro sync` reports as its process ends, and not where that is on a failure", async () => {
		await write({ "src/components/A.astro": `${VARS}\n${DATA}` });
		await sync({
			...configOf([starbind(), starbindcheck()]),
			security: { csp: true },
		});
		const written = stderrOf();
		const { exitCode } = process;
		try {
			for (const listener of addedExits()) listener(1);
			expect(written).toEqual([]);
			expect(process.exitCode).toBe(exitCode);
			for (const listener of addedExits()) listener(0);
			expect(written).toEqual([
				`[ERROR] [starbindcheck] src/components/A.astro:1: ${BLOCKED}\n`,
				`[WARN] [starbindcheck] src/components/A.astro:2: ${POINTS}\n`,
			]);
			expect(process.exitCode).toBe(1);
		} finally {
			process.exitCode = exitCode;
		}
	});

	test("`astro sync` leaves the exit code as it is where it only warns", async () => {
		await write({ "src/components/A.astro": DATA });
		await sync(configOf([starbind(), starbindcheck()]));
		const written = stderrOf();
		const { exitCode } = process;
		for (const listener of addedExits()) listener(0);
		expect(written).toHaveLength(1);
		expect(process.exitCode).toBe(exitCode);
	});

	describe("with `types: false`", () => {
		const A = `src/components/A.astro:2: ${POINTS}`;
		beforeEach(async () => {
			await write({
				"src/components/A.astro": `<script type="application/json" set:html={JSON.stringify(Astro.props.d)} />\n${DATA}`,
			});
		});
		/** Takes from the project all that only the check of the types needs. */
		const withoutTypeScript = async () => {
			await remove("tsconfig.json");
			for (const name of ["typescript", "@astrojs/ts-content-mapper"])
				await rm(path.join(root, "node_modules", name));
		};

		test("a build checks no types, and needs no TypeScript", async () => {
			await expect(
				build(configOf([starbind(), starbindcheck()])),
			).rejects.toThrow(
				"src/components/A.astro:1: the data may end the <script>",
			);
			await withoutTypeScript();
			const log: string[] = [];
			await build(configOf([starbind(), logged(log, { types: false })]));
			expect(log).toEqual([`warn ${A}`]);
		});

		test("the dev server and `astro sync` check none either", async () => {
			await withoutTypeScript();
			const log: string[] = [];
			await astroDev([starbind(), logged(log, { types: false })]);
			await eventually(() => {
				expect(log).toEqual([`warn ${A}`]);
			});
			await sync(configOf([starbind(), starbindcheck({ types: false })]));
			const written = stderrOf();
			for (const listener of addedExits()) listener(0);
			expect(written).toEqual([`[WARN] [starbindcheck] ${A}\n`]);
		});

		test("starbind() is needed all the same", async () => {
			await expect(
				build(configOf([starbindcheck({ types: false })])),
			).rejects.toThrow("[starbindcheck] add starbind() to integrations");
		});
	});

	describe("`astro sync`, in a process of its own", () => {
		test("writes the types, and exits with 1 on an error", async () => {
			await write({ "src/components/A.astro": `${VARS}\n${DATA}` });
			await expect(
				alone(
					"sync",
					["starbind()", "starbindcheck()"],
					"security: { csp: true }",
				),
			).resolves.toEqual({
				code: 1,
				stderr: `[ERROR] [starbindcheck] src/components/A.astro:1: ${BLOCKED}\n[WARN] [starbindcheck] src/components/A.astro:2: ${POINTS}\n`,
			});
			expect(
				await readFile(path.join(root, ".astro/types.d.ts"), "utf8"),
			).toContain("integrations/starbind/types.d.ts");
		});

		test("exits with 0 on warnings", async () => {
			await write({ "src/components/A.astro": DATA });
			await expect(
				alone("sync", ["starbind()", "starbindcheck()"]),
			).resolves.toEqual({
				code: 0,
				stderr: `[WARN] [starbindcheck] src/components/A.astro:1: ${POINTS}\n`,
			});
		});

		test("reports nothing where it fails", async () => {
			await write({
				"src/components/A.astro": DATA,
				"src/content.config.ts": "throw new Error('fails');",
			});
			const { code, stderr } = await alone("sync", [
				"starbind()",
				"starbindcheck()",
			]);
			expect(code).toBe(1);
			expect(stderr).toContain("fails");
			expect(stderr).not.toContain("[starbindcheck]");
		});
	});
});

const TSCONFIG = {
	"tsconfig.json": JSON.stringify({
		extends: "astro/tsconfigs/strict",
		contentMappers: [MAPPER],
	}),
};

describe("an option turns off its own reports, and no other", () => {
	/** By the option that turns each off, the lines it is reported at. */
	const LINES = {
		scriptEnd: [9],
		unsupported: [10, 20],
		dataAttributes: [12],
		defineVars: [13],
		any: [18],
		mismatch: [19],
	};
	const linesWithout = (...options: (keyof typeof LINES)[]) =>
		Object.entries(LINES)
			.filter(([option]) => !options.includes(option as keyof typeof LINES))
			.flatMap(([, lines]) => lines)
			.sort((a, b) => a - b);

	beforeEach(async () => {
		await write({
			...TSCONFIG,
			"src/components/A.astro": `---
interface Props {
	text: string;
	map: Map<number, number>;
	n: number;
}
const { text, map, n } = Astro.props;
---
<script type="application/json" set:html={JSON.stringify(text)} />
<script type="application/json" set:html={JSON.stringify(map)} />
<script type="application/json" id="data" set:html={JSON.stringify(n)} />
<p data-n={JSON.stringify(n)}></p>
<script define:vars={{ n }}>console.log(n);</script>
<script>
import { bind } from "starbind:components/A";

const { data } = bind(document);
const untyped = JSON.parse(data.text);
const other: string = JSON.parse(data.text);
const date: Date = JSON.parse(data.text);
console.log(untyped, other, date);
</script>`,
		});
	});

	/** The lines a build reports, as warnings and as errors. */
	async function reported(...options: Parameters<typeof starbindcheck>) {
		const log: string[] = [];
		const failure = await build(
			configOf([starbind(), logged(log, ...options)]),
		).then(
			() => "",
			(err: Error) => err.message,
		);
		return [...log, ...failure.split("\n")]
			.flatMap((text) => /A\.astro:(\d+): /.exec(text)?.[1] ?? [])
			.map(Number)
			.sort((a, b) => a - b);
	}

	test("none turned off", async () => {
		const all = linesWithout();
		expect(await reported()).toEqual(all);
		expect(await reported({ types: true })).toEqual(all);
		expect(await reported({ types: {} })).toEqual(all);
	});

	test.each(["dataAttributes", "defineVars"] as const)("%s", async (option) => {
		expect(await reported({ [option]: false })).toEqual(linesWithout(option));
	});

	test.each(["scriptEnd", "unsupported", "any", "mismatch"] as const)(
		"types.%s",
		async (option) => {
			expect(await reported({ types: { [option]: false } })).toEqual(
				linesWithout(option),
			);
		},
	);

	test("each of the types: it needs no TypeScript then, as with `types: false`", async () => {
		await rm(path.join(root, "node_modules/typescript"));
		const types = {
			scriptEnd: false,
			unsupported: false,
			any: false,
			mismatch: false,
		};
		for (const options of [{ types }, { types: false }])
			expect(await reported(options)).toEqual(
				linesWithout("scriptEnd", "unsupported", "any", "mismatch"),
			);
		expect(
			await reported({ types, dataAttributes: false, defineVars: false }),
		).toEqual([]);
	});
});

describe("the types of the data", () => {
	/** A component whose script reads the prices of a collection as of a type. */
	const prices = (type: string) => ({
		"src/content.config.ts": `import { defineCollection } from "astro:content";
import { z } from "astro/zod";
export const collections = {
	prices: defineCollection({
		loader: async () => [{ id: "a", price: 1 }],
		schema: z.object({ price: z.number() }),
	}),
};`,
		"src/components/A.astro": `---
import { getCollection } from "astro:content";
const prices = (await getCollection("prices")).map(({ data }) => data);
---
<script type="application/json" id="prices" set:html={JSON.stringify(prices)} />
<script>
import { bind } from "starbind:components/A";
const prices: ${type} = JSON.parse(bind(document).prices.text);
console.log(prices);
</script>`,
	});
	const OTHER =
		"src/components/A.astro:8: the template writes { price: number; }[], not { price: string; }[].";

	/** The processes TypeScript is started in. */
	function processes(): ChildProcess[] {
		const started: ChildProcess[] = [];
		const { spawn } = childProcess;
		vi.spyOn(childProcess, "spawn").mockImplementation(((
			...args: Parameters<typeof spawn>
		) => {
			const child = spawn(...args);
			if (args[1]?.includes("--api")) started.push(child);
			return child;
		}) as typeof spawn);
		return started;
	}
	const run = (started: ChildProcess[]) =>
		started.filter(({ killed }) => !killed).length;

	test("are those of the collections in a build, also where Astro has written none before", async () => {
		await write({ ...TSCONFIG, ...prices("{ price: string }[]") });
		const started = processes();
		await expect(
			build(configOf([starbind(), starbindcheck()])),
		).rejects.toThrow(new Error(`[starbindcheck] ${OTHER}`));
		expect(started.length).toBeGreaterThan(0);
		expect(run(started)).toBe(0);
		await write(prices("{ price: number }[]"));
		await build(configOf([starbind(), starbindcheck()]));
		expect(run(started)).toBe(0);
	});

	test("are those of a project whose folder is found by a link", async () => {
		await write({ ...TSCONFIG, ...prices("{ price: string }[]") });
		const link = `${root}-link`;
		await symlink(root, link, "junction");
		try {
			await expect(
				build({ ...configOf([starbind(), starbindcheck()]), root: link }),
			).rejects.toThrow(new Error(`[starbindcheck] ${OTHER}`));
		} finally {
			await rm(link);
		}
	});

	test("leave no process of TypeScript where the check throws", async () => {
		await write({ ...TSCONFIG });
		/** Has the check throw once it has started TypeScript. */
		const throwing = handing((written) =>
			written.map((w) => ({
				...w,
				get file(): string {
					throw new Error("the check throws");
				},
			})),
		);
		const config = () => configOf([starbind(), starbindcheck(), throwing]);
		const started = processes();
		await expect(build(config())).rejects.toThrow("the check throws");
		expect(started.length).toBeGreaterThan(0);
		expect(run(started)).toBe(0);
		await sync(config());
		const before = started.length;
		expect(() => {
			for (const listener of addedExits()) listener(0);
		}).toThrow("the check throws");
		expect(started.length).toBeGreaterThan(before);
		expect(run(started)).toBe(0);
	});

	test("are so in `astro sync`", async () => {
		await write({ ...TSCONFIG, ...prices("{ price: string }[]") });
		await expect(
			alone("sync", ["starbind()", "starbindcheck()"]),
		).resolves.toEqual({
			code: 1,
			stderr: `[ERROR] [starbindcheck] ${OTHER}\n`,
		});
	});

	test("are read again in `astro dev` after a change of a script, or of a type it reads, and TypeScript ends with the server", async () => {
		await write({
			...TSCONFIG,
			"src/components/A.astro": `---
import type { Price } from "../types";
const price = null as unknown as Price;
---
<script type="application/json" id="price" set:html={JSON.stringify(price)} />`,
			"src/types.ts": "export interface Price { n: number }",
			"src/scripts/read.ts": "export {};",
		});
		const read = (type: string) => ({
			"src/scripts/read.ts": `import type { Refs } from "starbind:components/A";
export const read = ({ price }: Refs): ${type} => JSON.parse(price.text);`,
		});
		const started = processes();
		const log: string[] = [];
		await astroDev([starbind(), logged(log)]);
		await eventually(() => {
			expect(run(started)).toBe(1);
		});
		expect(log).toEqual([]);
		const logs = async (files: Record<string, string>, type: string) => {
			log.length = 0;
			await write(files);
			await eventually(() => {
				expect(log).toEqual([
					`error src/scripts/read.ts:2: the template writes Price, not ${type}.`,
				]);
			});
		};
		await logs(read("{ s: string; }"), "{ s: string; }");
		await logs(read("{ n: string; }"), "{ n: string; }");
		await write({ "src/types.ts": "export interface Price { n: string }" });
		await settled();
		await logs(
			{ "src/types.ts": "export interface Price { n: boolean }" },
			"{ n: string; }",
		);
		expect(run(started)).toBe(1);
		// Where TypeScript fails, the server goes on, and the next check starts it again.
		log.length = 0;
		started.at(-1)?.kill("SIGKILL");
		await write(read("{ s: string; }"));
		await eventually(() => {
			expect(log).toEqual([
				expect.stringMatching(/^error TypeScript failed: ./),
			]);
		});
		await logs(read("{ s: number; }"), "{ s: number; }");
		expect(run(started)).toBe(1);
		for (const astro of running.splice(0)) await astro.stop();
		expect(run(started)).toBe(0);
	});
});

/**
 * A command of Astro in a process of its own, as a user runs it, with these integrations: its
 * exit code, and what it writes to stderr.
 */
async function alone(
	command: string,
	integrations: string[],
	config = "",
	args: string[] = [],
) {
	const index = new URL("../src/index.ts", import.meta.url).href;
	await write({
		"astro.config.mjs": `import starbind, { starbindcheck } from ${JSON.stringify(index)};
export default { integrations: [${integrations}], ${config} };`,
	});
	return new Promise<{ code: number; stderr: string }>((resolve) => {
		execFile(
			process.execPath,
			[...args, path.join(modules, "astro/bin/astro.mjs"), command],
			{ cwd: root, env: cliEnv() },
			(error, _stdout, stderr) =>
				resolve({ code: Number(error?.code ?? 0), stderr }),
		);
	});
}

test("starbind() alone, or with starbindcheck({ types: false }), loads no TypeScript", async () => {
	await write({
		"without.mjs": `import { registerHooks } from "node:module";
registerHooks({
	resolve(specifier, context, next) {
		if (/^typescript(?:\\/|$)|ts-content-mapper/.test(specifier))
			throw new Error("loads " + specifier);
		return next(specifier, context);
	},
});`,
	});
	const without = pathToFileURL(path.join(root, "without.mjs")).href;
	const args = ["--import", without];
	for (const integrations of [
		["starbind()"],
		["starbind()", "starbindcheck({ types: false })"],
	])
		expect((await alone("build", integrations, "", args)).code).toBe(0);
	const { code, stderr } = await alone(
		"build",
		["starbind()", "starbindcheck()"],
		"",
		args,
	);
	expect(code).toBe(1);
	expect(stderr).toContain("install typescript 7.1 or later");
});
