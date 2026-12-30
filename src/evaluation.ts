// What the build knows of the values the templates' code reads: an evaluation that reads one it does
// not is not known, whatever it does with what that throws.

import { AsyncLocalStorage } from "node:async_hooks";
import { promiseHooks } from "node:v8";

/**
 * What the evaluation running did: read what the build does not decide; reach, before that, a
 * `return` of a component's function; reach the end of the code run; wait for what nothing settled.
 */
export interface Evaluation {
	unknown: boolean;
	returned: boolean;
	ended: boolean;
	givenUp?: boolean;
}
/** None outside the templates' code. */
export const evaluation = new AsyncLocalStorage<Evaluation | undefined>();

/** What reading a value the build does not decide does: it marks the evaluation, and throws. */
export function unknown(): never {
	const store = evaluation.getStore();
	if (store !== undefined) store.unknown = true;
	throw new Error("[starbind] not known at build time");
}

/** Whether the promise made is `handle`'s own. */
let handling = false;

/**
 * Handles a promise the templates' code makes, as it is made: what is not known may reject one
 * the source awaits later, or never, and a rejection nothing handles by then is an error of the
 * process.
 */
function handle(promise: Promise<unknown>) {
	if (handling || evaluation.getStore() === undefined) return;
	handling = true;
	// The promise may be of a class of the source's, whose code this must not run: `then` makes its
	// own with the constructor this one names or, where it names none, with V8's.
	Object.defineProperty(promise, "constructor", { configurable: true });
	Promise.prototype.then.call(promise, undefined, () => {});
	Reflect.deleteProperty(promise, "constructor");
	handling = false;
}

/** How much of the templates' code runs: while any does, Node tells `handle` of each promise. */
let running = 0;
let stop: ReturnType<typeof promiseHooks.onInit>;

export function enter() {
	if (running++ === 0) stop = promiseHooks.onInit(handle);
}

export function leave() {
	if (--running === 0) stop();
}

/**
 * Runs `run`, and gives what it returns with what it read: `unknown` is set once it reads what
 * is not known, even if it catches what that throws, and in what it runs after an `await`.
 */
export function tracked<T>(run: () => T): [T, Evaluation] {
	const store = { unknown: false, returned: false, ended: false };
	enter();
	try {
		return [evaluation.run(store, run), store];
	} finally {
		leave();
	}
}

/** Runs `run`: its value, or `fallback`'s when it throws or reads what is not known. */
export function attempt<T>(run: () => T, fallback: () => T): T {
	try {
		const [value, store] = tracked(run);
		if (!store.unknown) return value;
	} catch {}
	return fallback();
}

const opaques = new WeakMap<object, object>();
/** The views binding a value makes, which binding again leaves as they are. */
export const views = new WeakSet<object>();
/** A proxy's traps that each read what is not known. */
export const UNKNOWN_HANDLER = Object.fromEntries(
	Object.getOwnPropertyNames(Reflect).map((trap) => [trap, unknown]),
);

/** A value known only as itself: reading, calling or changing it is not known. */
export function opaque(value: object): object {
	let view = opaques.get(value);
	if (view === undefined) {
		view = new Proxy(value, UNKNOWN_HANDLER);
		opaques.set(value, view);
		views.add(view);
	}
	return view;
}

/** A value not known, a prop's or a name's: reading it is not known. */
export const NOT_KNOWN = opaque({});
/** Whether a value is a function known only as itself: calling it is not known. */
export const isOpaque = (value: unknown) =>
	typeof value === "function" && views.has(value);
/** A primitive not known, a name's: reading it is not known, but for `isText`. */
export const SOME_TEXT = opaque({});
