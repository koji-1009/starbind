import { defineConfig } from "astro/config";
import starbind, { starbindpage } from "starbind";

export default defineConfig({
	integrations: [starbind(), starbindpage()],
});
