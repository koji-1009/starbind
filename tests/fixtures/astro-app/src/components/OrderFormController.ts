// The types used from a .ts file, as the guide's "Using the types elsewhere" shows.

import type { Refs } from "starbind:components/DynamicOrderForm";

export class OrderFormController {
	constructor(ui: Refs) {
		ui.planType.addEventListener("change", () => {
			ui.personalFields.disabled = ui.planType.value !== "personal"; // HTMLFieldSetElement
		});
		ui.selectedCount.value = String(ui.photoCards.children.length); // HTMLOutputElement, HTMLDivElement
		if (ui.promoBanner) ui.promoBanner.hidden = false; // HTMLDivElement | null
		// An id set at run time: `photo-${photo}` may also be "photo-cards", an HTMLDivElement.
		// What `photos.map(…)` renders is not known: the button may be made in any namespace.
		const photo = ui.photo("b"); // HTMLButtonElement | SVGElement | MathMLElement | HTMLDivElement | null
		photo?.setAttribute("title", "found");
	}
}
