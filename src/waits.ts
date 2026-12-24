// What a check waits for in the templates' code, and what ends its wait for a promise that nothing
// settles, which Astro may never wait for: before Node ends a process that has nothing left to do,
// it says so (`beforeExit`), and the check goes on without the value.

/** What a wait given up fails with. */
export const GIVEN_UP = Symbol("given up");

interface Wait {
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

	/**
	 * Node is about to end the process: nothing in it settles what the check waits for. It gives up
	 * the last wait by its place. None of the others is in it, but where it is an `import()`'s for a
	 * module that another had begun to load.
	 */
	readonly onExit = () =>
		[...this.#open]
			.sort((a, b) => a.place - b.place)
			.at(-1)
			?.giveUp();
}
