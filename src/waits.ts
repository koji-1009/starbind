// What a check waits for in the templates' code, and what ends its wait for a promise that nothing
// settles, which Astro may never wait for: before Node ends a process that has nothing left to do,
// it says so (`beforeExit`), and the check goes on without the value.

import { AsyncLocalStorage } from "node:async_hooks";

/** What a wait given up fails with. */
export const GIVEN_UP = Symbol("given up");

/** A module that loads, and how many modules it waits for, whose own waits are given up first. */
interface Loading {
	id: string;
	imports: number;
}
/** None in what renders. */
const loading = new AsyncLocalStorage<Loading>();

interface Wait {
	module: Loading | undefined;
	/** Its place among the waits: after those it is in. */
	place: number;
	giveUp(): void;
}

/** The waits of one check. */
export class Waits {
	/** Those that have not ended. */
	readonly #open = new Set<Wait>();
	#places = 0;

	/** The place of a wait for a value, taken before what makes the value begins waits in it. */
	place(): number {
		return this.#places++;
	}

	/** What the code gives, or what `failed` gives where it fails or is given up. */
	for<T>(
		given: Promise<T>,
		failed?: () => T,
		place = this.place(),
	): Promise<T> {
		return new Promise((resolve, reject) => {
			const fail = (err: unknown) => {
				this.#open.delete(wait);
				if (failed) resolve(failed());
				else reject(err);
			};
			const wait: Wait = {
				module: loading.getStore(),
				place,
				giveUp() {
					fail(GIVEN_UP);
					// Node says that it ends the process again only once the event loop has run.
					setImmediate(() => {});
				},
			};
			this.#open.add(wait);
			// As `await` waits for a promise of another realm: in a job of its own.
			queueMicrotask(() =>
				given.then((value) => {
					this.#open.delete(wait);
					resolve(value);
				}, fail),
			);
		});
	}

	/** Runs a module: what `run` waits for is the module's. */
	load<T>(id: string, run: () => T): T {
		return loading.run({ id, imports: 0 }, run);
	}

	/** Notes that the module that runs, if one does, waits for another, until the function given is called. */
	importing(): () => void {
		const module = loading.getStore() ?? { imports: 0 };
		module.imports++;
		return () => {
			module.imports--;
		};
	}

	/**
	 * The wait to give up: a module's before that of the module or template that imports it. Which of
	 * two modules began to load first may differ from run to run, their ids do not. Else it is the
	 * last by its place, which none of the others is in.
	 */
	#innermost(): Wait | undefined {
		const open = [...this.#open].sort((a, b) => a.place - b.place);
		const modules = open.filter((wait) => wait.module !== undefined);
		const idOf = (wait: Wait) => (wait.module as Loading).id;
		const last = modules
			.filter((wait) => wait.module?.imports === 0)
			.map(idOf)
			.sort()
			.at(-1);
		return (
			modules.find((wait) => idOf(wait) === last) ??
			modules.at(-1) ??
			open.at(-1)
		);
	}

	/** Node is about to end the process: nothing in it settles what the check waits for. */
	readonly onExit = () => this.#innermost()?.giveUp();
}
