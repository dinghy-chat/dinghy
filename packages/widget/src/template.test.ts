import { describe, expect, test } from "vitest";
import {
  knownVariable,
  renderTemplate,
  savedReplyText,
  templateParts,
  templateProblems,
  unfilledTags,
} from "./template.ts";

const values: Record<string, unknown> = {
  firstName: "Ada",
  "attributes.plan": "pro",
  "attributes.seats": 12,
  empty: "",
};
const lookup = (path: string) => values[path];

describe("renderTemplate", () => {
  test("fills variables and runs the filters in order", () => {
    expect(renderTemplate("Hi {{ firstName }}, on {{attributes.plan|upcase}}", lookup)).toBe(
      "Hi Ada, on PRO",
    );
    expect(renderTemplate("{{ attributes.seats }} seats", lookup)).toBe("12 seats");
    expect(renderTemplate('{{ nickname | default: "there" | upcase }}', lookup)).toBe("THERE");
    expect(renderTemplate("{{ firstName | downcase | append: '!' }}", lookup)).toBe("ada!");
  });

  test("quoted pipes stay inside filter arguments during validation and rendering", () => {
    const text = `{{ firstName | prepend: "it's | " | append: ' | "end"' | upcase }}`;
    expect(templateProblems(text, knownVariable("match"))).toEqual([]);
    expect(renderTemplate(text, lookup)).toBe(`IT'S | ADA | "END"`);
    expect(templateProblems("{{ firstName | append: ' | }}", knownVariable("match"))).toHaveLength(
      1,
    );
  });

  test("prepend and append leave an empty value empty", () => {
    expect(renderTemplate('Bonjour{{ firstName | prepend: " " }},', lookup)).toBe("Bonjour Ada,");
    expect(renderTemplate('Bonjour{{ empty | prepend: " " }},', lookup)).toBe("Bonjour,");
    expect(renderTemplate('{{ missing | append: "?" }}', lookup)).toBe("");
  });

  test("leaves a tag that does not read as it is", () => {
    expect(renderTemplate("{{ firstName | shout }}", lookup)).toBe("{{ firstName | shout }}");
  });
});

describe("templateProblems", () => {
  const knows = (path: string) => path === "firstName";

  test("names unknown variables, unknown filters and missing arguments", () => {
    expect(templateProblems("Hi {{ firstName | default: 'you' }}", knows)).toEqual([]);
    expect(templateProblems("{{ nickname }}", knows)).toEqual([
      { kind: "unknownVariable", path: "nickname" },
    ]);
    expect(templateProblems("{{ firstName | shout }}", knows)).toEqual([
      { kind: "unknownFilter", filter: "shout" },
    ]);
    expect(templateProblems("{{ firstName | default }}", knows)).toEqual([
      { kind: "filterArgument", filter: "default", takesArgument: true },
    ]);
    expect(templateProblems("{{ firstName | upcase: 'x' }}", knows)).toEqual([
      { kind: "filterArgument", filter: "upcase", takesArgument: false },
    ]);
    expect(templateProblems("{{ }}", knows)).toEqual([{ kind: "noVariable", tag: "{{ }}" }]);
  });
});

describe("knownVariable", () => {
  test("reads the contact, its attributes, and data or event properties by trigger", () => {
    const match = knownVariable("match");
    expect(["firstName", "timeZone", "attributes.plan"].every(match)).toBe(true);
    expect(match("data.plan")).toBe(false);
    expect(knownVariable("api")("data.plan")).toBe(true);
    expect(knownVariable("event")("event.properties.rows")).toBe(true);
    expect(match("nickname")).toBe(false);
  });
});

describe("templateParts", () => {
  test("splits a text into its words and its tags, each with the variable it reads", () => {
    expect(templateParts('Hi {{ firstName | default: "there" }}, {{ 1x }}!')).toEqual([
      { kind: "text", text: "Hi " },
      { kind: "tag", tag: '{{ firstName | default: "there" }}', path: "firstName" },
      { kind: "text", text: ", " },
      { kind: "tag", tag: "{{ 1x }}", path: null },
      { kind: "text", text: "!" },
    ]);
  });
});

describe("a saved reply", () => {
  const ada = {
    name: "Ada Lovelace",
    email: "ada@example.com",
    userId: null,
    language: "en",
    country: null,
    timeZone: null,
    attributes: { plan: "pro", seats: 3 },
  };

  test("takes the contact's fields and attributes, with the filters", () => {
    expect(
      savedReplyText(
        "Hi {{ firstName }}, {{ attributes.plan | upcase }} has {{ attributes.seats }} seats.",
        ada,
      ),
    ).toBe("Hi Ada, PRO has 3 seats.");
    const unnamed = { ...ada, name: null };
    expect(savedReplyText('Hi {{ firstName | default: "there" }}', unnamed)).toBe("Hi there");
  });

  test("reads no other value of the contact's object", () => {
    expect(savedReplyText("{{ attributes.constructor }}", ada)).toBe("");
  });

  test("keeps and names a tag that no contact fills", () => {
    const text = "Use {{ firstname }} or {{ user.name }} in {{ firstName }}'s template";
    expect(savedReplyText(text, ada)).toBe(
      "Use {{ firstname }} or {{ user.name }} in Ada's template",
    );
    expect(unfilledTags(text)).toEqual(["{{ firstname }}", "{{ user.name }}"]);
  });
});
