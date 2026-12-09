import { assert, describe, it } from "@effect/vitest";

import { blankComments, renderedBy } from "./jsxSpans.ts";

const CASES: ReadonlyArray<{
  readonly jsx: string;
  readonly shown: boolean;
  readonly why: string;
}> = [
  { jsx: "<p>{VALUE}</p>", shown: true, why: "a child expression" },
  {
    jsx: '<p className="a">\n  {x ? VALUE : other}\n</p>',
    shown: true,
    why: "a branch of a child expression",
  },
  { jsx: "<input placeholder={VALUE} />", shown: true, why: "a visible attribute" },
  { jsx: "<div data-version={VALUE}>text</div>", shown: false, why: "a data attribute" },
  { jsx: "<div className={VALUE}>text</div>", shown: false, why: "a class name" },
  { jsx: "<div>{open && <p>{VALUE}</p>}</div>", shown: false, why: "a nested element" },
  {
    jsx: "<ul>{items.map((item) => <li key={item}>{VALUE}</li>)}</ul>",
    shown: false,
    why: "a mapped child element",
  },
  { jsx: "<VALUE mode='in' />", shown: false, why: "the tag name" },
  {
    jsx: "<div>\n  <span>a</span>\n  {VALUE}\n</div>",
    shown: true,
    why: "a child after a closed sibling",
  },
  { jsx: "<div><span>a</span></div>\n{VALUE}", shown: false, why: "code past the closing tag" },
  {
    jsx: "<div>{a < b ? VALUE : null}</div>",
    shown: true,
    why: "a comparison inside an expression",
  },
];

describe("renderedBy", () => {
  it.each(CASES)("$why: $shown", ({ jsx, shown }) => {
    assert.strictEqual(renderedBy(jsx, 0, jsx.indexOf("VALUE")), shown);
  });

  it("blanks comments without moving any offset", () => {
    const text = "<p>{/* VALUE */}</p> // VALUE\nnext";
    const blank = blankComments(text);
    assert.strictEqual(blank.length, text.length);
    assert.notInclude(blank, "VALUE");
    assert.strictEqual(blank.indexOf("next"), text.indexOf("next"));
  });
});
