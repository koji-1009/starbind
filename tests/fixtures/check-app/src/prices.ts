/** A price, as JSON has it. */
export interface Price {
	name: string;
	price: number;
	since: string;
	note?: string;
}
