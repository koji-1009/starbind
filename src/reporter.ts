// An integration that checks what starbind hands it: when it does so in each of Astro's commands,
// and how it reports what it finds. What starbinddata and starbindpage share.

import fs from "node:fs";
import type {
	AstroConfig,
	AstroIntegration,
	AstroIntegrationLogger,
} from "astro";
import type { Plugin } from "vite";

/** What such an integration reports, at a line of a file, by its path from the root. */
export interface Problem {
	name: string;
	line: number;
	message: string;
	/** Fails `astro build` and `astro sync`; else it is only logged. */
	isError: boolean;
}

/** The `api` of its Vite plugin, which starbind finds by the plugin's name. */
export interface Receiver<Handed> {
	/** Takes what starbind has read, after each of its checks. */
	checked(handed: Handed[]): void;
	/**
	 * Whether a change of a file may change what it finds, where no template is read again: without
	 * it, none does.
	 */
	reads?: ((file: string) => boolean) | undefined;
}

interface Reporter<Handed> {
	/** The name of the integration. */
	name: string;
	/** The name of its Vite plugin. */
	plugin: string;
	/** `Receiver`'s. */
	reads?: Receiver<Handed>["reads"];
	/** Reads the config of a command that checks; an error tells of what the project lacks. */
	configured?(config: AstroConfig): Promise<void>;
	/** What is wrong with what was last handed over; its error is logged in the dev server. */
	problems(handed: Handed[]): Problem[];
	/** Ends what the check runs, if anything, which the next check starts again. */
	close?(): void;
}

/** `src/components/OrderForm.astro:17: …` */
const format = ({ name, line, message }: Problem) =>
	`${name}:${line}: ${message}`;

export function reporter<Handed>({
	name,
	plugin,
	reads,
	configured,
	problems,
	close = () => {},
}: Reporter<Handed>): AstroIntegration {
	/** `astro preview`, which renders nothing, checks nothing. */
	let isPreview: boolean;
	let logger: AstroIntegrationLogger;
	let handed: Handed[] = [];
	/** Whether `astro dev` has started, and with it written the types Astro makes. */
	let isStarted: boolean;
	/** The dev server's check that waits for its turn, if one does. */
	let next: NodeJS.Immediate | undefined;
	/** What the dev server's last check found: what is there still is not logged again. */
	let reported: string[] = [];

	/** What is wrong, by file and line. */
	const sorted = () =>
		problems(handed).sort(
			(a, b) =>
				Number(a.name > b.name) - Number(a.name < b.name) || a.line - b.line,
		);

	/** The same, of a command that checks once: what the check runs ends, also where it throws. */
	const sortedOnce = () => {
		try {
			return sorted();
		} finally {
			close();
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
				found = sorted();
			} catch (err) {
				close();
				logger.error((err as Error).message);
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
		const found = sortedOnce();
		for (const problem of found)
			fs.writeSync(
				process.stderr.fd,
				`[${problem.isError ? "ERROR" : "WARN"}] [${name}] ${format(problem)}\n`,
			);
		if (found.some(({ isError }) => isError)) process.exitCode = 1;
	}

	const receiver: Receiver<Handed> = {
		checked(last) {
			handed = last;
			checkInDev();
		},
		reads,
	};
	return {
		name,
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
				const receiving: Plugin<Receiver<Handed>> = {
					name: plugin,
					api: receiver,
					// Vite calls it as a server closes, for each of its environments.
					buildEnd() {
						if (this.environment.name !== "client") return;
						clearImmediate(next);
						close();
					},
				};
				updateConfig({ vite: { plugins: [receiving] } });
			},
			"astro:config:done": async ({ config }) => {
				if (isPreview) return;
				if (!config.integrations.some((i) => i.name === "starbind"))
					throw new Error(
						`[${name}] add starbind() to integrations: it reads the templates ${name} checks.`,
					);
				await configured?.(config);
			},
			"astro:server:start": () => {
				isStarted = true;
				checkInDev();
			},
			// Astro has written the types, and starbind handed over what it read, before it.
			"astro:build:start": () => {
				const found = sortedOnce();
				for (const problem of found) if (!problem.isError) log(problem);
				const errors = found.filter(({ isError }) => isError);
				if (errors.length > 0)
					throw new Error(
						errors.map((e) => `[${name}] ${format(e)}`).join("\n"),
					);
			},
		},
	};
}
