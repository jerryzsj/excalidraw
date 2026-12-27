// Keep the stdio adapter dependency-free. Each field definition produces both
// its public JSON Schema and the check run before forwarding to the editor.
export const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const object = (fields, required = Object.keys(fields), minProperties = 0) => ({
  schema: {
    type: "object",
    properties: Object.fromEntries(
      Object.entries(fields).map(([key, field]) => [key, field.schema]),
    ),
    required,
    minProperties,
    additionalProperties: false,
  },
  accepts: (value) =>
    isObject(value) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).length >= minProperties &&
    Object.entries(value).every(
      ([key, child]) =>
        Object.hasOwn(fields, key) && fields[key].accepts(child),
    ),
});
const choice = (...options) => ({
  schema: { anyOf: options.map((option) => option.schema) },
  accepts: (value) => options.some((option) => option.accepts(value)),
});
const enumeration = (...values) => ({
  schema: { enum: values },
  accepts: (value) => values.includes(value),
});
const number = (minimum, maximum, exclusive = false) => ({
  schema: {
    type: "number",
    [exclusive ? "exclusiveMinimum" : "minimum"]: minimum,
    maximum,
  },
  accepts: (value) =>
    typeof value === "number" &&
    value <= maximum &&
    (exclusive ? value > minimum : value >= minimum),
});
const string = (maxLength) => ({
  schema: {
    type: "string",
    minLength: 1,
    maxLength,
    pattern: "\\S",
    description: `Nonblank. Limit: ${maxLength} Unicode code points.`,
  },
  accepts: (value) =>
    typeof value === "string" &&
    (value.length <= maxLength ||
      (value.length <= 2 * maxLength &&
        Array.from(value).length <= maxLength)) &&
    /\S/.test(value),
});
const array = (item, minItems, maxItems) => ({
  schema: { type: "array", items: item.schema, minItems, maxItems },
  accepts: (value) =>
    Array.isArray(value) &&
    value.length >= minItems &&
    (maxItems === undefined || value.length <= maxItems) &&
    value.every(item.accepts),
});

const colorPattern =
  /^(?:[tT][rR][aA][nN][sS][pP][aA][rR][eE][nN][tT]|#(?:[a-fA-F\d]{3,4}|[a-fA-F\d]{6}|[a-fA-F\d]{8}))$/;
const color = {
  schema: { type: "string", pattern: colorPattern.source },
  accepts: (value) => typeof value === "string" && colorPattern.test(value),
};
const id = string(256);
const coord = number(-1e6, 1e6);
const common = {
  x: coord,
  y: coord,
  strokeColor: color,
  backgroundColor: color,
  strokeWidth: number(0, 100, true),
  strokeStyle: enumeration("solid", "dashed", "dotted"),
  fillStyle: enumeration("solid", "hachure", "cross-hatch", "zigzag"),
  roughness: enumeration(0, 1, 2),
  opacity: number(0, 100),
};
const size = { width: number(0, 1e6, true), height: number(0, 1e6, true) };
const text = { text: string(50000), fontSize: number(1, 512) };
const linearCoord = number(-75000, 75000);
const points = (component) => {
  const list = array(array(component, 2, 2), 2, 10000);
  return {
    schema: {
      ...list.schema,
      prefixItems: [{ const: [0, 0] }],
      contains: { not: { const: [0, 0] } },
      description:
        "Local points starting at [0,0]. Final x/y spans must each be <= 75000 for lines/arrows, <= 1000000 for freedraw.",
    },
    accepts: (value) =>
      list.accepts(value) &&
      value[0][0] === 0 &&
      value[0][1] === 0 &&
      value.some(([x, y]) => x !== 0 || y !== 0),
  };
};
const element = (type, fields, required) =>
  object({ type, ...common, ...fields }, ["type", "x", "y", ...required]);
const linear = enumeration("arrow", "line");
const segment = element(linear, { width: linearCoord, height: linearCoord }, [
  "width",
  "height",
]);
const create = choice(
  element(enumeration("rectangle", "ellipse", "diamond"), size, [
    "width",
    "height",
  ]),
  element(enumeration("text"), text, ["text"]),
  element(enumeration("freedraw"), { points: points(coord) }, ["points"]),
  element(linear, { points: points(linearCoord) }, ["points"]),
  {
    schema: {
      ...segment.schema,
      not: { properties: { width: { const: 0 }, height: { const: 0 } } },
    },
    accepts: (value) =>
      segment.accepts(value) && (value.width !== 0 || value.height !== 0),
  },
);
// A patch cannot name a type. Only the live scene can tell which variant
// applies, whether the target is bound, and what its final geometry will be.
const patch = choice(
  object({ ...common, ...size }, [], 1),
  object({ ...common, ...text }, [], 1),
  object({ ...common, points: points(coord) }, [], 1),
);
const operation = choice(
  object({ op: enumeration("create"), ref: string(128), element: create }),
  object({ op: enumeration("update"), id, patch }),
  object({ op: enumeration("delete"), id }),
);
const inputs = {
  "canvas.read": object({}),
  "canvas.getElements": object({ ids: array(id, 1) }),
  "canvas.apply": object({
    requestId: id,
    turnId: id,
    baseRevision: id,
    operations: array(operation, 1, 500),
  }),
};
const descriptions = {
  "canvas.read": "Read the current scene, revision, viewport and turn.",
  "canvas.getElements": "Read current elements by native ID.",
  "canvas.apply":
    "Apply one undoable batch during an AI turn using the turnId and revision from canvas.read. Use unique refs and target each existing ID only once. Patch fields must suit the target type and bindings. On an unconfirmed outcome read the scene before deciding what to do next.",
};
export const tools = Object.entries(inputs).map(([name, input]) => ({
  name,
  description: descriptions[name],
  // Without an explicit dialect older clients may silently ignore prefixItems.
  inputSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...input.schema,
  },
}));
export const acceptsInput = (name, args) => inputs[name].accepts(args);
