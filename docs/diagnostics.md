# Diagnostics

starbind reports a diagnostic where a template's types would not match what it renders, or where a template, on its own or with the components it renders, renders the same id twice for certain. For the exact rules, see the [specification](specification.md#ids-rendered-twice). The exception is a template that reads [shared state written as a template renders](specification.md#shared-state-written-as-a-template-renders), such as a property of `globalThis`: an id may be reported there that does not render twice.

Each diagnostic names its file and line:

```
src/components/OrderForm.astro:3: …
```

## When they are reported

- **`astro build`** fails with every diagnostic, each on its own line.
- **`astro sync`** logs them, writes the [types](guide.md#generated-types) and succeeds.
- **`astro check`** runs `astro sync` first, so it logs them too, then checks the types. It fails on type errors only: run `astro build` to fail on a diagnostic.
- **`astro dev`** starts without waiting for them. They are logged once found, and a script that imports the module of a component with one fails to load, so the error shows in the browser, with the template's code at its line.
- **Code the server runs** (a frontmatter, or a module it imports) may import a `starbind:` module too. starbind runs that code to read the templates, so the import does not wait for that: it gets the references as last read, and never fails on a diagnostic. In `astro dev`, a page whose server code uses them has none until the templates are read for the first time, and after an edit has those from before it until the page is loaded again.

A check may also fail on an error that is no diagnostic, such as a Vite plugin that changes the markup Astro's compile wrote. `astro build`, `astro sync` and `astro check` then fail with that error. `astro dev` logs it and goes on: the types and modules stay as last read, a script that imports the module of a component not read yet fails to load on the same error, and the next edit to a component, or to a file one reads, checks again.

## In a template

- A [bound](specification.md#which-elements-are-bound) `id` with no letter or digit. An empty one without a value (`<p id>`) or from an expression (`id={""}`) is not bound.
- A bound `id` written on an element in HTML with `&` (`id="a&amp;b"`). Write it as `id={"…"}`.
- Two ids that become the same name (`plan-type` and `plan_type`, or `row` and `` `row-${id}` ``).
- An id that is a [build-time constant](guide.md#build-time-constants) and that the template renders twice for certain (`<p id="x"></p><b id="x"></b>`): HTML requires an id to be unique.
  - Content under a build-time condition counts on the side that renders. An id in both branches of a ternary counts once.

What depends on run time is not checked:

- an id in one branch of a ternary, or in `{a && …}`, whose test is not a build-time constant;
- an id in `.map`, or set from a value; or after [unknown HTML](guide.md#elements-after-unknown-html), which [a page](#in-a-page) counts;
- elements that scripts or other components add;
- elements the browser may drop or merge depending on where the component is placed (`<form>`, `<select>`, `<tr>`, `<body>`, …), unless the template itself opens the element that keeps them, such as a `<tr>` inside its own `<table>`.

## In a component with those it renders

A component is also checked with the components it renders, whether a page renders it or not, as [a page](#in-a-page) is. It fails when they render an id twice for certain, for example:

- `<Label for="email" /><Input id="email" /><Input id="email" />`, where the input renders `<input id={Astro.props.id} />`;
- `<Card /><Card />`, where the card renders `<h2 id="title" />`.

What depends on the props and slots it is given (`{Astro.props.open && <Card />}`, a slot's fallback) or on the page's route is not known in it: the page that renders it is checked for that. What a component reports, no component or page that renders it reports again. Its types match what it renders, so its module loads.

## In a page

Every page is checked with the components it renders, including pages that integrations add. In `astro dev`, a page is checked again as a file it reads changes. A page fails when it renders an id twice for certain, for example:

- `<Layout><h1 id="site-title" /></Layout>`, where the layout also renders `<h1 id="site-title" />`;
- `<Card /><Card />` in the page, where the card renders `<h2 id="title" />`;
- `<Toast id={Ids.toast} />` beside `<p id="toast" />`;
- `<Cond open />` beside `<dialog id="dlg" />`, where `Cond` renders `{Astro.props.open && <dialog id="dlg" />}`.

Unlike a component's own types, the page check knows what each tag passes:

- **Props and slots.** Each component is read with the props and slots its tag passes: `id={Astro.props.id}` with `<Toast id={Ids.toast} />`, a prop's default with `<Notice />`, `{Astro.slots.has("aside") && …}`. This follows components that pass them on (`<Toast id={Astro.props.target} />`, `<Toast {...Astro.props} />`, the `...rest` of `Astro.props`, `{...DEFAULTS}`).
- **Which components count.** A component counts when it renders for certain and its file is found as Vite finds it (relative path, alias, package, or a module that re-exports it, as in `<UI.Card />`), or when a constant chooses it (`const Comp = WIDE ? Wide : Narrow;`). A tag whose value is a string renders that element (`const { as: Tag = "div" } = Astro.props;`), and `Fragment` renders its default slot. An `.astro` component with `server:defer` renders its `fallback` slot. One imported from an SVG file is [unknown HTML](guide.md#elements-after-unknown-html).
- **What follows unknown HTML** (`<title>{title}</title>`, `{posts.map(…)}`) counts: the page check takes that HTML to leave nothing open. If it does, as when a component maps `items={[<Fragment set:html="<!--" />]}`, an element the browser drops into the comment is counted all the same.
- **Markup passed to a slot** counts each time the component renders that `<slot>` for certain, including ids it repeats itself (`<Layout><h1 id="x" /><h2 id="x" /></Layout>`). Children fill slots as Astro's compiler assigns them: `{SHOW && <p slot="aside" />}` fills `aside`, not the default slot, and `{OPEN ? <p slot="a" /> : <p slot="b" />}` fills the slot of the side its test takes.
- **A slot's fallback** counts when nothing is passed to that slot.
- **A slot named at run time** (`slot={name}`) may be any slot, so nothing the component it is passed to renders counts.
- **Markup passed as a prop** counts where the component renders that prop.
- **Templates outside `srcDir`**, or in a `node_modules` in it, which have no check of their own, have their own repeated ids counted here.

## Reported by Astro

Astro, not starbind, reports a template it cannot build (one its compiler cannot parse, or whose module Vite cannot transform or JavaScript cannot run, such as one with the regular expression `/(/`), and a component whose import finds no file. The template binds nothing until it is mended. In `astro dev`, a component whose import finds no file binds nothing until the file is created and the component is edited again. Where the file was there and has been removed, as by a change of branch, adding it again is enough, unless the component was edited in between.
