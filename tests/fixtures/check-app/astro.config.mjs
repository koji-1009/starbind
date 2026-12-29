import { defineConfig } from "astro/config";
import starbind, { starbinddata } from "starbind";

export default defineConfig({
	integrations: [starbind(), starbinddata()],
});
