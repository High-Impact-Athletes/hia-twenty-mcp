/**
 * introspectObjects() against the two metadata shapes Twenty has shipped:
 * `isCustom` on Object and Field (1.x and earlier), and `applicationId` with
 * no `isCustom` (2.x). No network: `fetch` is replaced by a fake /metadata.
 *
 * Run: npm test
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { TwentyClient } from "../src/lib/twenty-client";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Serve /metadata from `answer(query)` and record every query sent. */
function fakeMetadata(answer: (query: string) => unknown): string[] {
  const sent: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const { query } = JSON.parse(init?.body ?? "{}") as { query: string };
    sent.push(query);
    return new Response(JSON.stringify(answer(query)), { status: 200 });
  }) as typeof fetch;
  return sent;
}

const isProbe = (query: string) => query.includes("__type");
const typesWith = (...extra: string[]) => ({
  data: {
    Object: { fields: ["id", "nameSingular", ...extra].map((name) => ({ name })) },
    Field: { fields: ["id", "name", ...extra].map((name) => ({ name })) },
  },
});
/** What a 2.x server says when asked for a field it no longer has. */
const noIsCustom = {
  errors: [{ message: 'Cannot query field "isCustom" on type "Object".' }],
};

function field(name: string, extra: Record<string, unknown> = {}) {
  return {
    node: {
      id: `f-${name}`,
      name,
      label: name,
      type: "TEXT",
      description: null,
      isActive: true,
      isNullable: true,
      isSystem: false,
      defaultValue: null,
      options: null,
      settings: null,
      ...extra,
    },
  };
}

function object(nameSingular: string, extra: Record<string, unknown>, fields: unknown[]) {
  return {
    node: {
      id: `o-${nameSingular}`,
      nameSingular,
      namePlural: `${nameSingular}s`,
      labelSingular: nameSingular,
      labelPlural: `${nameSingular}s`,
      description: null,
      icon: null,
      isActive: true,
      isSystem: false,
      ...extra,
      fields: { edges: fields },
    },
  };
}

const client = () => new TwentyClient("https://crm.test.invalid", "test-key-not-real");

test("1.x: selects isCustom and passes it through", async () => {
  const sent = fakeMetadata((query) =>
    isProbe(query)
      ? typesWith("isCustom", "applicationId")
      : {
          data: {
            objects: {
              edges: [
                object("person", { isCustom: false }, [
                  field("city", { isCustom: false }),
                  field("leadSource", { isCustom: true }),
                ]),
                object("donation", { isCustom: true }, [field("name", { isCustom: false })]),
              ],
            },
          },
        }
  );

  const schema = await client().introspectObjects();

  assert.equal(sent.length, 2);
  assert.match(sent[1], /\bisCustom\b/);
  assert.doesNotMatch(sent[1], /applicationId|currentWorkspace/);
  assert.deepEqual(
    schema.map((o) => [o.nameSingular, o.isCustom]),
    [
      ["person", false],
      ["donation", true],
    ]
  );
  assert.deepEqual(
    schema[0].fields.map((f) => [f.name, f.isCustom]),
    [
      ["city", false],
      ["leadSource", true],
    ]
  );
  assert.equal(schema[1].fields[0].isCustom, false);
});

test("2.x: never selects isCustom, derives it from the owning application", async () => {
  const sent = fakeMetadata((query) => {
    if (isProbe(query)) return typesWith("applicationId");
    if (/\bisCustom\b/.test(query)) return noIsCustom;
    return {
      data: {
        currentWorkspace: { workspaceCustomApplicationId: "app-custom" },
        objects: {
          edges: [
            object("person", { applicationId: "app-standard" }, [
              field("city", { applicationId: "app-standard" }),
              field("leadSource", { applicationId: "app-custom" }),
            ]),
            object("donation", { applicationId: "app-custom" }, [
              field("id", { applicationId: "app-custom", isSystem: true }),
              field("amount", { applicationId: "app-custom" }),
              field("donor", {
                applicationId: "app-custom",
                type: "RELATION",
                settings: { relationType: "MANY_TO_ONE", joinColumnName: "donorId" },
              }),
            ]),
          ],
        },
      },
    };
  });

  const schema = await client().introspectObjects();

  assert.doesNotMatch(sent[1], /\bisCustom\b/);
  assert.match(sent[1], /workspaceCustomApplicationId/);
  const [person, donation] = schema;
  assert.equal(person.isCustom, false);
  assert.equal(donation.isCustom, true);
  assert.deepEqual(
    person.fields.map((f) => [f.name, f.isCustom]),
    [
      ["city", false],
      ["leadSource", true],
    ]
  );
  // A custom object's system fields are not custom, as on 1.x.
  assert.deepEqual(
    donation.fields.map((f) => [f.name, f.isCustom]),
    [
      ["id", false],
      ["amount", true],
      ["donor", true],
    ]
  );
  assert.deepEqual(donation.fields[2].relation, {
    direction: "MANY_TO_ONE",
    targetObject: "donor",
    targetField: "donorId",
  });
});

test("2.x without a custom application: nothing is custom, nothing throws", async () => {
  fakeMetadata((query) =>
    isProbe(query)
      ? typesWith("applicationId")
      : {
          data: {
            currentWorkspace: { workspaceCustomApplicationId: null },
            objects: {
              edges: [object("person", { applicationId: null }, [field("city", { applicationId: null })])],
            },
          },
        }
  );

  const [person] = await client().introspectObjects();

  assert.equal(person.isCustom, false);
  assert.equal(person.fields[0].isCustom, false);
});

test("schema not readable: falls back to the isCustom query", async () => {
  const sent = fakeMetadata((query) =>
    isProbe(query)
      ? { errors: [{ message: "introspection is disabled" }] }
      : { data: { objects: { edges: [object("person", { isCustom: false }, [])] } } }
  );

  const schema = await client().introspectObjects();

  assert.match(sent[1], /\bisCustom\b/);
  assert.equal(schema[0].isCustom, false);
});
