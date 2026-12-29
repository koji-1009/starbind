import { defineConfig } from "astro/config";
import starbind, { starbindcheck } from "starbind";

export default defineConfig({
	integrations: [starbind(), starbindcheck()],
});
