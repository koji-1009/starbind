import { defineConfig } from "astro/config";
import starbind from "starbind";

export default defineConfig({
	integrations: [starbind()],
});
