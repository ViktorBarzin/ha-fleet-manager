import { expect, test } from "bun:test";
import { Input } from "@viktorbarzin/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { SELECT_CLASS } from "#/components/domain-picker";

// SELECT_CLASS copies the library Input's look onto a native select until
// @viktorbarzin/ui ships a NativeSelect. This fails when a library upgrade
// changes Input, so the selects cannot drift from the inputs beside them.
test("SELECT_CLASS matches the library Input, minus file and placeholder styles", () => {
	const markup = renderToStaticMarkup(<Input />);
	const inputClass = /class="([^"]*)"/.exec(markup)?.[1] ?? "";
	const expected = inputClass
		.split(" ")
		.filter((c) => !c.startsWith("file:") && !c.startsWith("placeholder:"));
	expect(SELECT_CLASS.split(" ")).toEqual(expected);
});
