// The generated modules the browser tests import (vitest.config.ts serves them from the
// fixtures), typed loosely: tests/generated.test.ts checks the real declarations with tsc.

declare module "starbind:*" {
	export function bind(root: ParentNode): Record<string, unknown>;
}
