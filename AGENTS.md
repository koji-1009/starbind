# AGENTS.md

How to change starbind without breaking `README.md`, which is the user-facing contract, and `docs/specification.md`, which holds its exact template rules.

## Scope

starbind makes two things from each `.astro` file under `srcDir`, and only these:

- the Vite virtual module `starbind:<path>`: `bind`, which imports nothing;
- its declaration, written to `.astro/integrations/starbind/bindings.d.ts`, which the injected `.astro/integrations/starbind/types.d.ts` references.

What they are for is README's "The template is the binding": a component's client script reaches the elements its own template gives an `id` through typed references, without selectors: View Binding for Astro. A change serves that or is not made. Do not add what README lists under "Not supported"; point to it when asked.

What ships to the browser is README's "What ships to the browser". To keep it: the one dependency is `@astrojs/compiler-rs`, and templates are found with `node:fs` `glob`.

## Layout

The repository is the package. `src/` is the whole library, compiled one to one into `dist/` by `tsconfig.build.json`; every `exports` entry is a file there. The package ships `dist/`.

| Module             | What it holds                                                                                                                        | Imports from                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| `src/dom-types.ts` | tag name → DOM interface, id → identifier                                                                                            | nothing                         |
| `src/html.ts`      | markup → tags; tags → the namespace each element is parsed in; text as the browser reads it                                          | dom-types                       |
| `src/evaluate.ts`  | expression → its value: a build-time constant (source, standard library, build), one made of the frame (props, slots), or run time's | dom-types                       |
| `src/parser.ts`    | template → bindings, diagnostics, what it renders for certain (via `@astrojs/compiler-rs`)                                           | dom-types, html, evaluate, page |
| `src/page.ts`      | what a template renders, alone or in a page's frames → the ids it renders twice for certain                                          | evaluate, html, parser (types)  |
| `src/codegen.ts`   | bindings → the module (JavaScript) and its declaration                                                                               | parser                          |
| `src/index.ts`     | the integration and its Vite plugin (build constants, resolve, load, HMR, types file, page check)                                    | all                             |

| Config                | Checks                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `tsconfig.json`       | `src/` and tests as Node runs them (type stripping)                                                              |
| `tsconfig.build.json` | compiles `src/` into `dist/`                                                                                     |
| `vitest.config.ts`    | the tests in Node and in Chromium, at 100% coverage of `src/` (lines, functions, and both sides of every branch) |

`tests/fixtures/astro-app/` is an Astro project that installs the built package, as an app does. It is the one pnpm workspace member, because its `astro check` needs a TypeScript that `@astrojs/check` supports, not the package's.

## Commands

```sh
pnpm install  # Node from .node-version; pnpm from packageManager
pnpm test     # typecheck, Biome, build, tests at 100% coverage
pnpm format   # Biome format and safe fixes
pnpm build    # dist/
```

`pnpm test` must pass before a change is done.

## Map

| Path                              | Role                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `tests/dom-types.test.ts`         | tag names to DOM interfaces, ids to identifiers                                                           |
| `tests/html.test.ts`              | markup read into tags as Chromium reads it                                                                |
| `tests/parser.test.ts`            | what a template binds and every diagnostic                                                                |
| `tests/codegen.test.ts`           | the generated module and declaration, whole                                                               |
| `tests/generated.browser.test.ts` | generated modules run in Chromium against the markup of `tests/fixtures/components/*.astro`               |
| `tests/generated.test.ts`         | the declaration of the same template, and others, compiled by `tsc` against code using them               |
| `tests/page.test.ts`              | the page check: components in the frames their tags pass                                                  |
| `tests/index.test.ts`             | the integration through its hooks, Astro and Vite replaced by what they pass; the pages' diagnostics      |
| `tests/package.test.ts`           | what is published: entry points built from `src/`                                                         |
| `tests/astro.test.ts`             | `astro check` of `tests/fixtures/astro-app/`, and its page from `astro build` and `astro dev` in Chromium |

## Rules

1. **Test first.** Reproduce with a failing test before touching `src/`.
2. **Expectations are written by hand.** Generated code and declarations are compared whole.
3. **Types follow the template**, as closely as TypeScript allows: an element is required only where the template always renders it.
4. **What the build decides.** Every build-time constant is evaluated: an expression whose value the source and the build (its config, env, and the frame of props and slots a template renders in) decide, as JavaScript would compute it — not only a JavaScript `const` (`README.md`, "Build-time constants"). A diagnostic exists only where a file's types would otherwise not match what its template renders, or where its template, or a page with the components it renders, renders an id twice for certain. What depends on run time (values not decided, which elements render, how many times) is not a diagnostic.
5. **100% coverage with behaviour tests.** Remove a branch no input reaches instead of testing it artificially.
6. **The README is the contract.** A user-observable change (generated code, types, diagnostics) updates `README.md`, and `docs/specification.md` where it changes how a template is read, typed or looked up, in the same change.
7. **Biome** formats and lints (`pnpm format`); a `biome-ignore` needs a reason that holds.
8. **Generated modules are tested in a browser.** A test of what runs in an app's page is named `*.browser.test.ts` and runs in Chromium through Playwright (`vitest.config.ts`); every other test runs in Node. `tests/astro.test.ts` runs in Node, because it starts Astro, and opens the fixture's page in Chromium itself.

## Commits

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/): `type(scope): description`, imperative, lower case, no period. Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`; scopes: `parser`, `codegen`. A behaviour change goes in one commit with its tests and docs; a breaking change uses `!` and a `BREAKING CHANGE:` footer.
