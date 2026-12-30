# Diagnostics

What `starbind()` reports. What the integrations beside it report is in [starbinddata](starbinddata.md) and [starbindpage](starbindpage.md).

A diagnostic is reported where a template's types would not match what it renders, such as an id on a tag the browser makes no element of, or where a template, on its own or with the components it renders, renders the same id twice for certain ([the exact rules](specification.md#ids-rendered-twice)). It names its file and line:

```
src/components/OrderForm.astro:3: ids "plan-type" and "plan_type" collide on "planType".
```

The exception is a template that reads [shared state written as a template renders](specification.md#shared-state-written-as-a-template-renders), such as a property of `globalThis`: an id may be reported there that does not render twice.

## When they are reported

- **`astro build`** fails with every diagnostic, each on its own line.
- **`astro sync`** logs them, writes the [types](guide.md#generated-types) and succeeds.
- **`astro check`** runs `astro sync` first, so it logs them too, then checks the types. It does not fail on a diagnostic: run `astro build` for that.
- **`astro dev`** starts without waiting for them. They are logged once found, and a script that imports the module of a component with one fails to load, so the error shows in the browser, with the template's code at its line.
- **Code the server runs** (a frontmatter, or a module it imports) may import a `starbind:` module too. starbind runs that code to read the templates, so the import does not wait for that: it gets the references as last read, and never fails on a diagnostic. In `astro dev`, a page whose server code uses them has none until the templates are read for the first time, and after an edit has those from before it until the page is loaded again.

A check may also fail on an error that is no diagnostic, such as a Vite plugin that changes the markup Astro's compile wrote. `astro build`, `astro sync` and `astro check` then fail with that error. `astro dev` logs it and goes on: the types and modules stay as last read, a script that imports the module of a component not read yet fails to load on the same error, and the next edit to a component, or to a file one reads, checks again.

## In a template

- `` `id="…"` on <p> has no letter or digit to name it by. `` For a [bound](specification.md#which-elements-are-bound) `id`. An empty one without a value (`<p id>`) or from an expression (`id={""}`) is not bound.
- `` `id="a&amp;b"` on <p> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`. `` For a bound `id` written on an element in HTML.
- `ids "plan-type" and "plan_type" collide on "planType".` Two ids that become the same name, as `row` and `` `row-${id}` `` do too.
- `` `id="x"` on <form> is on no element: the browser makes none of a <form> in a <form>. Move it out. `` For a bound `id` on a tag the browser makes no element of, for certain: a `<select>` in a `<select>`, and [others](specification.md#ids-on-no-element). `bind` would find no element for it.
- `` `id="x"` on <b> repeats the id of <p> on line 1: both always render, and an id must be unique. `` For an id that is a [build-time constant](guide.md#build-time-constants) and that the template renders twice for certain. Content under a build-time condition counts on the side that renders. An id that each branch of a ternary renders once counts once.

What depends on run time is not checked:

- an id in one branch of a ternary, or in `{a && …}`, whose test is not a build-time constant;
- an id in `.map`, or set from a value; or after [unknown HTML](guide.md#elements-after-unknown-html), which [a page](#in-a-page) counts;
- elements that scripts or other components add;
- elements the browser may drop or merge depending on where the component is placed (`<form>`, `<select>`, `<tr>`, `<body>`, …), unless the template itself opens the element that keeps them, such as a `<tr>` inside its own `<table>`.

## In a component with those it renders

A component is also checked with the components it renders, whether a page renders it or not, as [a page](#in-a-page) is. It fails when they render an id twice for certain, for example:

- `<Label for="email" /><Input id="email" /><Input id="email" />`, where the input renders `<input id={Astro.props.id} />`;
- `<Card /><Card />`, where the card renders `<h2 id="title" />`.

```
src/components/Cards.astro:4: id "title" renders twice in this component: <h2> at src/components/Card.astro:1 through <Card> on line 4, and <h2> at src/components/Card.astro:1 through <Card> on line 4.
```

What depends on the props and slots it is given (`{Astro.props.open && <Card />}`, a slot's fallback) or on the page's route is not known in it: the page that renders it is checked for that. What a component reports, no component or page that renders it reports again. Its types match what it renders, so its module loads.

## In a page

Every page is checked with the components it renders, including pages that integrations add. A page fails when it renders an id twice for certain, for example:

- `<Layout><h1 id="site-title" /></Layout>`, where the layout also renders `<h1 id="site-title" />`;
- `<Card /><Card />` in the page, where the card renders `<h2 id="title" />`;
- `<Toast id={Ids.toast} />` beside `<p id="toast" />`;
- `<Cond open />` beside `<dialog id="dlg" />`, where `Cond` renders `{Astro.props.open && <dialog id="dlg" />}`.

```
src/pages/index.astro:7: id "toast" renders twice on this page: <p> on line 6, and <div> at src/components/Toast.astro:4 through <Toast> on line 7.
```

Unlike a component's own types, the page check knows the props and slots each tag passes, and the page's route ([the exact rules](specification.md#pages)). It takes [unknown HTML](guide.md#elements-after-unknown-html) to leave nothing open, and counts what follows it: if that HTML does leave a comment open, an element the browser drops into the comment is counted all the same.

## Reported by Astro

Astro, not starbind, reports a template it cannot build (one its compiler cannot parse, whose module Vite cannot transform, or with an invalid regular expression, such as `/(/`), and a component whose import finds no file. The template binds nothing until it is mended.

In `astro dev`, a component whose import finds no file binds nothing until the file is created and the component is edited: Vite then transforms it again. Where the file was there and has been removed, as by a change of branch, adding it again is enough, unless the component was edited in between, or the file is outside the project's root, where Vite's watcher may let go of a removed file: it is then seen with the next change that has the templates read.
