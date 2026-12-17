// The types used from a .ts file, as README's "Using the types elsewhere" shows.

import type { Refs } from "starbind:components/DynamicOrderForm";

export class OrderFormController {
	constructor(ui: Refs) {
		ui.planType.addEventListener("change", () => {
			ui.personalFields.disabled = ui.planType.value !== "personal"; // HTMLFieldSetElement
		});
		ui.selectedCount.value = String(ui.photoCards.children.length); // HTMLOutputElement, HTMLDivElement
		if (ui.promoBanner) ui.promoBanner.hidden = false; // HTMLDivElement | null
	}
}
