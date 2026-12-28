# starbind

Typed references to the elements of an Astro component, generated from its template.

In a component's `<script>`, elements are usually found like this:

```ts
const plan = document.querySelector<HTMLSelectElement>("#plan-type")!;
```

That line repeats three things the template already says: the id, the element's type, and that the element is always there. When the template changes, the script goes out of date without any error.

starbind is an Astro integration that reads the template instead. For each `.astro` file under `srcDir`, it generates a module whose `bind()` returns the elements that have an `id`, each typed from the template:

```astro
---
// src/components/OrderForm.astro
const { showPromo = false, photos } = Astro.props;
---
<form>
	{showPromo && <div id="promo-banner">Campaign</div>}
	<select id="plan-type">…</select>
	<output id="selected-count">0</output>
	<ul id="photo-cards">{photos.map((p) => <li>{p.label}</li>)}</ul>
</form>

<script>
	import { bind } from "starbind:components/OrderForm";

	const ui = bind(document);
	ui.planType.addEventListener("change", () => {
		ui.selectedCount.value = ui.planType.value; // HTMLOutputElement, HTMLSelectElement
	});
	ui.photoCards.hidden = ui.photoCards.children.length === 0; // HTMLUListElement
	ui.promoBanner?.remove(); // HTMLDivElement | null
</script>
```

## The template is the binding

As View Binding does on Android, starbind moves element lookups out of the script and into the markup:

- The script has no selectors and no casts. `ui.planType` is this component's `<select id="plan-type">`, typed `HTMLSelectElement`.
- The types follow the template. An element the template always renders is required; one it may leave out, like `promo-banner`, is `| null`. Change `<input>` to `<textarea>`, or wrap an element in `{cond && …}`, and `astro check` flags every line of script that no longer fits.
- `bind(root)` looks only inside the `root` you give it, `root` included.

A script works with its own component's elements. To share an element between components, pass its reference in code, typed by the owning component's `Refs` ([Using the types elsewhere](https://github.com/koji-1009/starbind/blob/main/docs/guide.md#using-the-types-elsewhere)).

## Quick start

```sh
pnpm add starbind
```

```js
// astro.config.mjs
import { defineConfig } from "astro/config";
import starbind from "starbind";

export default defineConfig({
	integrations: [starbind()],
});
```

Then run `astro sync` once, and again after a checkout, so that your editor sees the types before the dev server has run.

A component's module is named by its path under `srcDir`, without `.astro`: `src/components/OrderForm.astro` is `starbind:components/OrderForm`. The integration has no options.

## Documentation

- [Guide](https://github.com/koji-1009/starbind/blob/main/docs/guide.md): what each reference is, when it is `| null` or a function, `bind`, and where the types are written.
- [Diagnostics](https://github.com/koji-1009/starbind/blob/main/docs/diagnostics.md): what fails `astro build`, and `astro check`, `astro sync` and `astro dev` log, such as an id that a page, or a component, renders twice with the components it renders.
- [Specification](https://github.com/koji-1009/starbind/blob/main/docs/specification.md): the exact rules for how a template is read and typed.

## Not supported

- Reaching another component's elements: a parent's, or those a child renders. Share an element by passing its reference in code.
- Checking how pages and components combine components beyond ids rendered twice for certain: components chosen by values that are not [build-time constants](https://github.com/koji-1009/starbind/blob/main/docs/guide.md#build-time-constants) or rendered by a framework, and ids that only some renders repeat.
- Files other than `.astro` under `srcDir`: framework components (`.jsx`, `.vue`, `.svelte`, …), Markdown and MDX. Nor a package's components, where `srcDir` holds `node_modules`.
- Following `<ClientRouter />` navigations: `bind` has to be called again for each page, and only on pages that render the component ([`bind`](https://github.com/koji-1009/starbind/blob/main/docs/guide.md#bind)).
- Templates that read shared state that rendering writes, such as a property of `globalThis` a frontmatter assigns: their types and diagnostics may be wrong ([Shared state](https://github.com/koji-1009/starbind/blob/main/docs/specification.md#shared-state-written-as-a-template-renders)).
- A `<script>` in `is:raw` or `set:html` whose text has `<!--` and then `<script`: what follows its first `</script>` may be read as elements ([`is:raw`](https://github.com/koji-1009/starbind/blob/main/docs/specification.md#israw)).
- Events, state and rendering: starbind changes neither the template nor the HTML it renders.

## What ships to the browser

Only the generated modules: each is its `bind`, which imports nothing. Templates are read at build time, with your app's own Astro, Vite and compiler, and none of it is bundled. starbind has no dependencies of its own.

## Requirements

- Astro 7, from 7.5.0 (`peerDependencies: { "astro": "^7.5.0" }`).
- Node 24 or later (`engines: { "node": ">=24" }`). ES modules only.

## License

MIT
