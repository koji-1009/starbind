import type { Refs } from "starbind:components/PriceTable";
import type { Price } from "../prices";

export function show({ prices, total, names }: Refs): void {
	const read: Price[] = JSON.parse(prices.text);
	for (const { name, since } of read) {
		const item = document.createElement("li");
		item.textContent = `${name} (${new Date(since).getUTCFullYear()})`;
		names.append(item);
	}
	total.textContent = String(read.reduce((sum, { price }) => sum + price, 0));
}
