# starbinddata

`starbinddata()` is an integration beside `starbind()`. It checks the data that templates write for scripts ([JSON in a script](guide.md#json-in-a-script)): that it arrives as the type the script reads it as. It reports only what is certain, and changes no type or diagnostic of `starbind()`.

## Setup

It reads the types with the project's own TypeScript, 7.1 or later, and Astro's content mapper for it:

```sh
pnpm add -D typescript@^7.1 @astrojs/ts-content-mapper
```

The content mapper goes in the `tsconfig.json` at Astro's root, or in one that file extends:

```json
{
	"extends": "astro/tsconfigs/strict",
	"contentMappers": [
		{ "package": "@astrojs/ts-content-mapper", "extensions": [".astro"] }
	]
}
```

```js
// astro.config.mjs
import { defineConfig } from "astro/config";
import starbind, { starbinddata } from "starbind";

export default defineConfig({
	integrations: [starbind(), starbinddata()],
});
```

`astro check` does not run on TypeScript 7. Check the types of the project, its `.astro` files included, with `tsc`, as a script of `package.json`:

```sh
astro sync && tsc --noEmit --runExternalCode
```

With `types: false` ([Options](#options)), as for a project on an older TypeScript, it needs neither the two packages nor the change to `tsconfig.json`.

Where something is missing, Astro stops as it reads its config, except in `astro preview`:

- `add starbind() to integrations: it reads the templates starbinddata checks.`
- `install typescript 7.1 or later and @astrojs/ts-content-mapper in the project.`
- `add { "package": "@astrojs/ts-content-mapper", "extensions": [".astro"] } to "contentMappers" in tsconfig.json.`

## Options

Everything it reports is on, and each kind is turned off by an option that is `false`:

| Option              | What it turns off                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `dataAttributes`    | JSON in `data-…` attributes ([Data outside an element of its own](#data-outside-an-element-of-its-own)) |
| `defineVars`        | `<script define:vars={…}>` (the same)                                                                   |
| `types.scriptEnd`   | [JSON that ends its script](#json-that-ends-its-script)                                                 |
| `types.unsupported` | [Data JSON does not carry](#data-json-does-not-carry)                                                   |
| `types.any`         | Data read as `any` ([Data read as another type](#data-read-as-another-type))                            |
| `types.mismatch`    | Data read as a type it is not of (the same)                                                             |

```js
starbinddata({ dataAttributes: false, types: { any: false } });
```

`types: false` turns off all four of the types. No type is read then, and TypeScript is not needed.

## When it reports

Each report names its file and line, as a [diagnostic](diagnostics.md) of `starbind()` does. An error fails a command; a warning is only logged.

- **`astro build`** fails with every error before it builds the pages. Where `starbind()` has a diagnostic, the build stops there, and nothing is reported here.
- **`astro sync`** writes the types, then logs the reports, and exits with 1 where one is an error. The diagnostics of `starbind()` do not change the exit code.
- **`astro check`**, which runs `astro sync` first, logs the reports once it has checked the types, and exits with 1 where one is an error. Where it finds a type error, it exits without them.
- **`astro dev`** logs them once the server has started, and after each change those that were not there before it.
- **`astro preview`** and Vitest check nothing.

The types are those of the project of the `tsconfig.json` at Astro's root, as `tsc` reads them: a file it does not include is not checked. Where TypeScript itself fails, a command fails with its error, and `astro dev` logs it and goes on.

## What it reports

### JSON that ends its script

- `the data may end the <script> it is written in: write it with scriptJson(…) of starbind/json.` An error, for a `<script set:html={JSON.stringify(data)} />` of any `type`, where some value of `data`'s type has a string with `</script>` in it, or `<!-- <script>`, after which the browser takes the script's own end tag for text. Written as `scriptJson(data)`, or `JSON.stringify(data).replaceAll("<", "\\u003c")`, the data is read the same, and [the elements after it stay required](guide.md#json-in-a-script).

A string is any that may hold a `<`: `string`, `any`, `unknown`, a literal type or a property's name with a `<`, and a key of `Record<string, T>`. Numbers, booleans, a `Date`, and literal types without a `<` have none. Where the text is a [build-time constant](guide.md#build-time-constants), it is reported only if that text does end the script.

### Data JSON does not carry

- `"tags" is a Map, which JSON writes as {}.` An error, for a value written in a `<script>` whose type has a `Map`, `Set`, `WeakMap`, `WeakSet` or `RegExp`. Write its entries, `[...tags]`, or the `source` of a `RegExp`. An `Error` is not reported: JSON has the properties of its own that it may have, such as `code`, and not its `message`.
- `"id" is a bigint, which JSON.stringify throws on.` The same, for a `bigint`. Write `String(id)`.
- `"[].since" is a Date in the script's type, which JSON.parse never gives back: write what JSON has for it on the server.` An error, where the type a script gives the data has a `Date`, `RegExp`, `URL`, `Map`, `Set`, `WeakMap`, `WeakSet`, `bigint`, `symbol` or function. JSON of a `Date` is a string: give it the type `string`, and make the `Date` of it in the script. A property that may be absent (`since?: Date`) is reported only where the template writes it.

The name is the path of the value in the data: `[]` is an item of a list, or a value of a `Record`. Of data that is one itself, the message says `the data`.

Data with such a value is not compared with the type it is read as, also with `unsupported: false`.

### Data read as another type

A script reads the data of its own component through starbind's reference to the `<script>`:

```ts
const prices: Price[] = JSON.parse(bind(document).prices.text);
```

- `the data is read as any, which no change is checked against: give it the type of what the template writes.` An error, where nothing gives the result a type.
- `the template writes { n: number; }, not { s: string; }.` An error, where the JSON of what the template writes is of no such type. Two types of one name are written with the file each is from.

### Data outside an element of its own

- `data-points holds JSON, which HTML has an element for: write it to <script type="application/json">.` A warning, for a `data-…` attribute of an HTML element, custom elements among them, whose value is [JSON](specification.md#json): `<div data-points={JSON.stringify(points)}>`. A string or a number in one (`data-id={id}`) is not reported, nor is a component's prop.
- `define:vars makes the script inline, one for each copy, with no imports and no types: write the data to <script type="application/json">.` A warning, for `<script define:vars={…}>`. A `<style define:vars={…}>` is not reported.
- `define:vars makes an inline script the page's Content Security Policy blocks: write the data to <script type="application/json">.` The same, as an error, where Astro's `security.csp` is on: the script does not run.

## Which data is compared

What a template writes in the `set:html` of a `<script>`, as [JSON](specification.md#json), by `scriptJson` or `JSON.stringify`, or without the `.replace`s, is compared with the type a script gives it.

Not compared:

- what is written with a second argument to `JSON.stringify`, or read with one to `JSON.parse`;
- what a function the source declares returns: nothing is known of what it writes, and only the type it is read as is checked;
- an element found by `getElementById` or `querySelector`.

A script **reads** the data of an element where it calls `JSON.parse` with the element's `textContent` or `text`, and the element is a property of a component's `Refs` whose type has `HTMLScriptElement`:

- `ui.prices`, `ui["prices"]`, `bind(document).prices`, and what an [id set at run time](specification.md#ids-set-at-run-time) finds: `ui.row(id)`.
- A name it is destructured into (`const { prices } = ui;`, `({ prices }: Refs) => …`), and a `const` that is the element or its text.
- In any file of the project, by the type `Refs` ([Using the types elsewhere](guide.md#using-the-types-elsewhere)).
- With `!`, `?.`, `( )`, `as` or `?? "null"` for an element that may not be there.

The **type it is given** is that of the variable, parameter, return or assignment it is written to, or that of an `as T` or `satisfies T` on it (`as unknown as T` is `T`). A destructuring gives none. Where none is given, it is what `JSON.parse` is declared to return: `any`, or `unknown` where the project declares that. Where several elements have the name, the data of each is compared.

## How types are compared

Types are compared as JSON has their values, and only a value that no such type has is reported:

- What `toJSON` returns stands for the type that has it: a `Date` is a `string`, and so is a `bigint` where the project declares `interface BigInt { toJSON(): string }`.
- `readonly` changes nothing.
- A `string` may be of any type of strings (`"bar" | "line"`), a `number` of any of numbers, and a `boolean` may be `true`: TypeScript gives `{ kind: "bar" }` the type `{ kind: string }`. So may a string of a pattern (`` `a${string}` ``, `Uppercase<string>`) be one that matches it (`"ab"`), or of any other pattern.
- A property that may be `undefined`, a function or a symbol may be absent: it fits `note?: string`, and not `note: string`. An item of a list that may be one is `null`.
- A tuple is also a list of the types of its items, and a list is an `Iterable` of them, which `new Set(…)` and `new Map(…)` take.
- Any property may be of a `Record<string, T>`, and is a `T`.
- `string & { … }` is a `string`, and an enum's member its value.
- A type that `JSON.parse` never gives back (a `Date`, a function) is reported wherever the type read has it, but for a property that may be absent (`run?: () => void`) and that the type written does not have, or has only as what JSON leaves out.
- A type parameter, a conditional type, `any`, `unknown` and `object`, and a type of TypeScript's own library that is none of these, fit any type, as does what is nested more than ten deep.
