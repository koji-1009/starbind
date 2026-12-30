// The code of a module: what is put into it before it runs, and where it is in its source.

import {
	SourceMap,
	type SourceMapPayload,
	type SourceMapping,
} from "node:module";

/** What Astro's compile wrote for an `.astro` module: its code, and its map to the source. */
export interface Compile {
	code: string;
	map: SourceMapPayload;
}

/** What is put into the code from `from` to `to`: around it, or with no `after` in its place. */
interface Edit {
	from: number;
	to: number;
	before: string;
	after?: string;
}

/** What is called of a `magic-string`, whose types the package cannot name: it is Astro's. */
interface EditedText {
	appendRight(at: number, text: string): unknown;
	prependLeft(at: number, text: string): unknown;
	update(from: number, to: number, text: string): unknown;
	toString(): string;
}

/** What makes the text that is edited. */
export interface Editor {
	/** `offset` is added to each place it is given. */
	MagicString: new (
		code: string,
		options: { offset: number },
	) => EditedText;
}

/** Text put into a module's code, read back by range: edits inside the range only. */
export class Edits {
	/** Of two that start at the same place, the first is around the other. */
	readonly #edits: Edit[] = [];
	readonly code: string;
	readonly #MagicString: Editor["MagicString"];

	constructor(code: string, { MagicString }: Editor) {
		this.code = code;
		this.#MagicString = MagicString;
	}

	/** Puts `before` and `after` around the code from `from` to `to`. */
	wrap(from: number, to: number, before: string, after: string) {
		this.#edits.push({ from, to, before, after });
	}

	/** As `wrap`, around those there are. */
	wrapAll(from: number, to: number, before: string, after: string) {
		this.#edits.unshift({ from, to, before, after });
	}

	/** Puts `text` in place of the code from `from` to `to`. */
	replace(from: number, to: number, text: string) {
		this.#edits.push({ from, to, before: text });
	}

	/**
	 * The code from `from` to `to` with the edits in it; `inside`: without those of exactly that
	 * code, which are its parents'. What is put where it starts or ends is beside it: before the
	 * statement a template starts, say.
	 */
	slice(from: number, to: number, inside = false): string {
		const text = new this.#MagicString(this.code.slice(from, to), {
			offset: -from,
		});
		let at = from;
		const edits = this.#edits
			.filter(
				(edit) =>
					edit.from >= from &&
					edit.to <= to &&
					edit.to > from &&
					edit.from < to &&
					!(inside && edit.from === from && edit.to === to),
			)
			.sort((a, b) => a.from - b.from);
		for (const { from, to, before, after } of edits) {
			// In code that another is in place of.
			if (from < at) continue;
			if (after !== undefined) {
				text.appendRight(from, before);
				text.prependLeft(to, after);
			} else if (from === to) text.appendRight(from, before);
			else {
				text.update(from, to, before);
				at = to;
			}
		}
		return text.toString();
	}
}

function lineStarts(text: string, breaks: RegExp): number[] {
	return [0, ...[...text.matchAll(breaks)].map((m) => m.index + m[0].length)];
}

/** The index of the last line that starts at or before `at`. */
function lineOf(starts: number[], at: number): number {
	let low = 0;
	let high = starts.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if ((starts[mid] as number) <= at) low = mid;
		else high = mid - 1;
	}
	return low;
}

/** Where offsets of the code Astro's compile wrote are in its source, by its source map. */
export class Positions {
	readonly #code: number[];
	readonly #source: number[];
	readonly map: SourceMap;
	readonly source: string;

	constructor({ code, map }: Compile, source: string) {
		this.map = new SourceMap(map);
		this.source = source;
		this.#code = lineStarts(code, /\n/g);
		// What ends a line of a source, ECMA-426 leaves to the tool that writes the map: compiler-rs.
		this.#source = lineStarts(source, /\r\n?|\n/g);
	}

	/**
	 * The offset in the source that `at` maps to, by the segment at or before it on its line; null
	 * if there is none.
	 */
	sourceOf(at: number): number | null {
		const { line, entry } = this.#entry(at);
		return "originalLine" in entry && entry.generatedLine === line
			? this.#sourceOffset(entry)
			: null;
	}

	/**
	 * The segment at or before `at`, on any line: where it starts in the code, and where it
	 * points in the source.
	 */
	segmentBefore(at: number): { code: number; source: number } {
		const entry = this.#entry(at).entry as SourceMapping;
		return {
			code: (this.#code[entry.generatedLine] as number) + entry.generatedColumn,
			source: this.#sourceOffset(entry),
		};
	}

	/** The line of an offset of the code, and the map's segment at or before the offset. */
	#entry(at: number) {
		const line = lineOf(this.#code, at);
		const column = at - (this.#code[line] as number);
		return { line, entry: this.map.findEntry(line, column) };
	}

	#sourceOffset(entry: SourceMapping): number {
		return (this.#source[entry.originalLine] as number) + entry.originalColumn;
	}

	/** The line of an offset in the source, from 1. */
	lineOf(offset: number): number {
		return lineOf(this.#source, offset) + 1;
	}
}
