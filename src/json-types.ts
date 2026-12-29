// Types as JSON: what a value of a type is once `JSON.stringify` has written it, and
// `JSON.parse` read it. What is not certain is not told of.

import type {
	Project,
	Symbol as TsSymbol,
	Type,
	TypeReference,
} from "typescript/sync";

/** A part of a type: `[].since`, empty for the whole, and the name of what is there: `Date`. */
export interface Part {
	path: string;
	name: string;
}

export interface JsonTypes {
	/** Whether a symbol is of TypeScript's own library: `JSON`, `Date`. */
	isLibrary(symbol: TsSymbol | undefined): boolean;
	/** The first part of a written value that JSON loses, or throws on. */
	lost(type: Type): Part | undefined;
	/** The first part of a type that no JSON is read as, of `data`, the types of what is written. */
	neverRead(type: Type, data: Type[]): Part | undefined;
	/** Whether the JSON of a value may have a string with a `<` in it. */
	mayHoldTag(type: Type): boolean;
	/** Whether JSON of a value of `from` may be a value of `to`: false only where none is. */
	fits(from: Type, to: Type): boolean;
}

/** How deep a type is followed: one may go on without end (`interface A<T> { a: A<T[]> }`). */
const DEEPEST = 10;

/**
 * The types of the library that JSON writes as {}. Not `Error`, which may have properties of its
 * own.
 */
const EMPTIED = /^(?:Readonly)?((?:Weak)?(?:Map|Set)|RegExp)$/;

/** A part of a type: its type, its path, and what the data that is read as it has there. */
type Within = [type: Type, path: string, data: Type[] | null];

export function jsonTypes(
	{
		IndexKind,
		SignatureKind,
		SymbolFlags,
		TypeFlags,
	}: typeof import("typescript/sync"),
	{ program, checker }: Project,
): JsonTypes {
	const PRIMITIVE =
		TypeFlags.StringLike |
		TypeFlags.NumberLike |
		TypeFlags.BigIntLike |
		TypeFlags.BooleanLike |
		TypeFlags.ESSymbolLike |
		TypeFlags.Null |
		TypeFlags.Undefined |
		TypeFlags.Void;
	/** `a${string}`, `Uppercase<string>`. */
	const PATTERN = TypeFlags.TemplateLiteral | TypeFlags.StringMapping;
	const has = (type: Type, flags: number) => (type.flags & flags) !== 0;
	const isStruct = (type: Type) =>
		type.isObjectType() || type.isIntersectionType();

	/** The types a value may be of, each; `string & { brand: true }` is `string`. */
	const membersOf = (type: Type): Type[] =>
		(type.isUnionType() ? type.getTypes() : [type]).map((member) =>
			member.isIntersectionType()
				? (member.getTypes().find((t) => has(t, PRIMITIVE)) ?? member)
				: member,
		);

	const isLibrary = (symbol: TsSymbol | undefined) =>
		symbol?.declarations.some(
			({ path }) =>
				program.getSourceFileMetadataByPath(path)?.isDefaultLibrary === true,
		) === true;
	/** The name of a type of the library: `Date`; empty for any other. */
	const libraryName = (type: Type) => {
		const symbol = type.getSymbol();
		// The library writes `Record` and the like for types of the app's, and `{ [k: string]: T }`
		// for what `Object.fromEntries` returns.
		return symbol === undefined ||
			(symbol.flags & SymbolFlags.TypeLiteral) !== 0 ||
			!isLibrary(symbol)
			? ""
			: symbol.name;
	};

	const isFunction = (type: Type) =>
		type.isObjectType() &&
		[SignatureKind.Call, SignatureKind.Construct].some(
			(kind) => checker.getSignaturesOfType(type, kind).length > 0,
		);
	/** Whether JSON leaves a property of a type out, and writes null for an item of a list. */
	const isLeftOut = (type: Type) =>
		has(type, TypeFlags.Undefined | TypeFlags.Void | TypeFlags.ESSymbolLike) ||
		isFunction(type);

	/** The primitive that JSON is written of, of an object that holds one; undefined for others. */
	const heldBy = (type: Type): Type | undefined => {
		switch (libraryName(type)) {
			case "String":
				return checker.getStringType();
			case "Number":
				return checker.getNumberType();
			case "Boolean":
				return checker.getBooleanType();
			default:
				return undefined;
		}
	};
	/**
	 * What JSON is written of: what `toJSON` returns, of a type that has it, as a project may declare
	 * of `BigInt`. JSON.stringify calls that of no other primitive.
	 */
	const writtenOf = (type: Type): Type => {
		const toJSON =
			isStruct(type) || has(type, TypeFlags.BigIntLike)
				? checker.getTypeOfPropertyOfType(type, "toJSON")
				: undefined;
		if (toJSON === undefined) return heldBy(type) ?? type;
		const [signature] = checker.getSignaturesOfType(toJSON, SignatureKind.Call);
		return signature === undefined
			? type
			: checker.getReturnTypeOfSignature(signature);
	};

	/**
	 * The types of a list's items; null for a type that is none. JSON has no other property of a
	 * list: `string[] & { brand: true }` is `string[]`.
	 */
	const itemsOf = (type: Type): readonly Type[] | null => {
		if (type.isTupleType()) return checker.getTypeArguments(type);
		if (!isStruct(type) || !checker.isArrayLikeType(type)) return null;
		return [checker.getIndexTypeOfType(type, IndexKind.Number) as Type];
	};
	/** The same, of a type a list is read as: `new Set(…)` takes an `Iterable`. */
	const readItemsOf = (type: Type): readonly Type[] | null =>
		libraryName(type) === "Iterable"
			? checker.getTypeArguments(type as TypeReference).slice(0, 1)
			: itemsOf(type);

	/** What JSON has of values of some types: each, as it is written, and none that is left out. */
	const jsonOf = (types: readonly Type[]): Type[] =>
		types
			.flatMap(membersOf)
			.filter((member) => !isLeftOut(member))
			.flatMap((member) => membersOf(writtenOf(member)));
	const valuesOf = (type: Type) =>
		checker.getIndexInfosOfType(type).map((i) => i.valueType);

	/**
	 * The parts of a type, where it is one that `data` is read as with what `data` has there: a
	 * property that may be absent, and is, is no part.
	 */
	function partsOf(type: Type, path: string, data: Type[] | null): Within[] {
		const dataAt = (parts: (type: Type) => readonly Type[]) =>
			data === null ? null : jsonOf(data.filter(isStruct).flatMap(parts));
		const items = data === null ? itemsOf(type) : readItemsOf(type);
		if (items !== null) {
			const own = dataAt((d) => itemsOf(d) ?? []);
			return items.map((item) => [item, `${path}[]`, own]);
		}
		if (!isStruct(type) || libraryName(type) !== "") return [];
		const values = dataAt((d) => [
			...checker.getTypeOfSymbol(checker.getPropertiesOfType(d)),
			...valuesOf(d),
		]);
		return [
			...checker.getPropertiesOfType(type).flatMap((p): Within[] => {
				const own = dataAt((d) => {
					const property = checker.getTypeOfPropertyOfType(d, p.name);
					return property === undefined ? valuesOf(d) : [property];
				});
				if (own?.length === 0 && (p.flags & SymbolFlags.Optional) !== 0)
					return [];
				const at = path === "" ? p.name : `${path}.${p.name}`;
				return [[checker.getTypeOfSymbol(p), at, own]];
			}),
			...valuesOf(type).map((value): Within => [value, `${path}[]`, values]),
		];
	}

	/**
	 * The first part of a type that `test` names: of one that JSON is written of, or, given `data`,
	 * the types JSON is written of, of one it is read as.
	 */
	function find(
		type: Type,
		test: (type: Type) => string | undefined,
		data: Type[] | null = null,
	): Part | undefined {
		const isWritten = data === null;
		const seen = new Set<string>();
		const within = (
			type: Type,
			path: string,
			data: Type[] | null,
			depth: number,
		): Part | undefined => {
			if (depth > DEEPEST) return undefined;
			for (const member of membersOf(type)) {
				// JSON of a Date is a text with nothing to find in it.
				const isPlain =
					isWritten && (isLeftOut(member) || libraryName(member) === "Date");
				const key = [member, ...(data ?? [])].map((t) => t.id).join(" ");
				if (isPlain || seen.has(key)) continue;
				seen.add(key);
				const json = isWritten ? writtenOf(member) : member;
				const name = json === member ? test(member) : undefined;
				if (name !== undefined) return { path, name };
				const parts: Within[] =
					json === member ? partsOf(member, path, data) : [[json, path, data]];
				for (const [part, at, own] of parts) {
					const found = within(part, at, own, depth + 1);
					if (found !== undefined) return found;
				}
			}
			return undefined;
		};
		return within(type, "", data === null ? null : jsonOf(data), 0);
	}

	const emptied = (type: Type) => EMPTIED.exec(libraryName(type))?.[1];
	const bigint = (type: Type) =>
		has(type, TypeFlags.BigIntLike) ? "bigint" : undefined;

	/** Whether a string of a type may have a `<` in it. */
	const isText = (type: Type): boolean => {
		if (type.isStringLiteralType()) return type.value.includes("<");
		if (type.isTemplateLiteralType())
			return (
				type.texts.some((text) => text.includes("<")) ||
				type.getTypes().some(isText)
			);
		return has(
			type,
			TypeFlags.Any |
				TypeFlags.Unknown |
				TypeFlags.String |
				TypeFlags.StringMapping,
		);
	};
	const hasTextKey = (type: Type) =>
		isStruct(type) &&
		libraryName(type) === "" &&
		itemsOf(type) === null &&
		(checker.getIndexInfosOfType(type).some((i) => isText(i.keyType)) ||
			checker.getPropertiesOfType(type).some((p) => p.name.includes("<")));

	/** What `fits` has found of two types: true while it still compares them. */
	const compared = new Map<string, boolean>();

	function fits(from: Type, to: Type, isItem: boolean, depth: number): boolean {
		if (depth > DEEPEST || checker.isTypeAssignableTo(from, to)) return true;
		const pair = `${from.id} ${to.id} ${isItem}`;
		const known = compared.get(pair);
		if (known !== undefined) return known;
		compared.set(pair, true);
		const members = membersOf(from);
		const flags = members.filter((m) => has(m, TypeFlags.BooleanLiteral));
		// `true` and `false` are one type, `boolean`, as `string` is.
		const whole =
			flags.length < 2
				? members
				: [
						...members.filter((m) => !flags.includes(m)),
						checker.getBooleanType(),
					];
		const result = whole.every((member) => {
			if (isLeftOut(member))
				return !isItem || checker.isTypeAssignableTo(checker.getNullType(), to);
			const json = writtenOf(member);
			return json === member
				? fitsOne(member, to, depth)
				: fits(json, to, isItem, depth + 1);
		});
		compared.set(pair, result);
		return result;
	}

	/** The same, of a type that is no union. */
	function fitsOne(from: Type, to: Type, depth: number): boolean {
		if (membersOf(to).some((member) => compare(from, member, depth)))
			return true;
		// What is of several of them, by a property that is of several types itself:
		// `{ a: "b" | "c" }` of `{ a: "b" } | { a: "c" }`.
		const several = checker.getNonNullableType(to);
		return (
			several.isUnionType() &&
			isStruct(from) &&
			itemsOf(from) === null &&
			checker
				.getPropertiesOfType(from)
				.some((p) => checker.getTypeOfSymbol(p).isUnionType()) &&
			fitsStruct(from, several, depth)
		);
	}

	/** Whether what values of a type are is known: not of a type parameter, a conditional type… */
	const isDecided = (type: Type): boolean =>
		type.isIntersectionType()
			? type.getTypes().every(isDecided)
			: type.isObjectType() || has(type, PRIMITIVE);

	function compare(from: Type, to: Type, depth: number): boolean {
		if (checker.isTypeAssignableTo(from, to)) return true;
		// An enum's member is another type than its value.
		if (from.isLiteralType() && to.isLiteralType())
			return from.value === to.value;
		// A `string` may be a `"bar"`: TypeScript gives `{ kind: "bar" }` the type `{ kind: string }`.
		if (has(from, PRIMITIVE) && checker.isTypeAssignableTo(to, from))
			return true;
		// One string may match both `a${string}` and `${string}b`.
		if (has(from, PATTERN) && has(to, PATTERN)) return true;
		if (!isDecided(from) || !isDecided(to)) return true;
		if (!isStruct(from) || !isStruct(to)) return false;
		const items = itemsOf(from);
		const others = readItemsOf(to);
		if (items !== null)
			return others === null
				? checker
						.getPropertiesOfType(to)
						.every(
							(p) =>
								(p.flags & SymbolFlags.Optional) !== 0 ||
								checker.getPropertyOfType(from, p.name) !== undefined,
						)
				: items.every((item) =>
						others.some((other) => fits(item, other, true, depth + 1)),
					);
		// JSON has only some of what the library's types declare.
		if (libraryName(from) !== "") return true;
		return others === null && fitsStruct(from, to, depth);
	}

	/** Whether the JSON of an object may have the properties of another type. */
	function fitsStruct(from: Type, to: Type, depth: number): boolean {
		const isNumber = (key: Type) => has(key, TypeFlags.Number);
		const indexes = checker.getIndexInfosOfType(from);
		const index = indexes.find(({ keyType }) => !isNumber(keyType));
		return (
			checker.getPropertiesOfType(to).every((p) => {
				const isOptional = (p.flags & SymbolFlags.Optional) !== 0;
				const expected = checker.getTypeOfSymbol(p);
				const given = checker.getTypeOfPropertyOfType(from, p.name);
				if (given === undefined)
					return (
						isOptional ||
						(index !== undefined &&
							fits(index.valueType, expected, false, depth + 1))
					);
				return (
					(isOptional ||
						!membersOf(given).some(isLeftOut) ||
						checker.isTypeAssignableTo(checker.getUndefinedType(), expected)) &&
					fits(given, expected, false, depth + 1)
				);
			}) &&
			checker
				.getIndexInfosOfType(to)
				.every(({ keyType, valueType }) =>
					[
						...indexes
							.filter((i) => !isNumber(keyType) || isNumber(i.keyType))
							.map((i) => i.valueType),
						...(has(keyType, TypeFlags.String)
							? checker.getTypeOfSymbol(checker.getPropertiesOfType(from))
							: []),
					].every((value) => fits(value, valueType, false, depth + 1)),
				)
		);
	}

	return {
		isLibrary,
		lost: (type) => find(type, (t) => bigint(t) ?? emptied(t)),
		neverRead: (type, data) =>
			find(
				type,
				(t) =>
					bigint(t) ??
					emptied(t) ??
					/^(?:Date|URL)$/.exec(libraryName(t))?.[0] ??
					(has(t, TypeFlags.ESSymbolLike)
						? "symbol"
						: isFunction(t)
							? "function"
							: undefined),
				data,
			),
		mayHoldTag: (type) =>
			find(type, (t) => (isText(t) || hasTextKey(t) ? "string" : undefined)) !==
			undefined,
		fits: (from, to) => fits(from, to, false, 0),
	};
}
