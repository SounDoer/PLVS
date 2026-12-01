import { relative } from "node:path";

const inputOwners = {
  checkbox: ["src/components/ui/checkbox.jsx", "src/components/ui/switch.jsx"],
  range: ["src/components/ui/range-input.jsx"],
};

const overlayOwners = {
  "@radix-ui/react-select": ["src/components/ui/select.jsx"],
  "@radix-ui/react-popover": ["src/components/ui/popover.jsx"],
  "@radix-ui/react-dialog": ["src/components/ui/dialog.jsx", "src/components/ui/sheet.jsx"],
};

const disabledCursor =
  /(?:^|[\s:])(?:peer-|group-)?disabled:(?:[\w-]+:)*!?cursor-(?:not-allowed|no-drop)(?=$|[!\s])/;

function staticValue(node) {
  if (node?.type === "JSXExpressionContainer") return staticValue(node.expression);
  if (node?.type === "Literal") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked;
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      title:
        "Use HoverTip for help or TruncatingLabel for clipped text. Use aria-description for a non-interactive description.",
      select: "Use the shared Select for desktop dropdowns.",
      checkbox: "Use Checkbox or Switch for desktop checkboxes.",
      range: "Use RangeInput for desktop sliders.",
      overlay: "Use the PLVS wrapper for {{source}} to preserve focus, surfaces and dismissal.",
      cursor: "Use cursor-default for disabled controls.",
    },
  },
  create(context) {
    const file = relative(context.cwd, context.filename).replaceAll("\\", "/");
    function checkCursor(node, value) {
      if (typeof value !== "string") return;
      // IconButton chooses its classes with a disabled conditional.
      const parent = node.parent;
      const disabledBranch =
        (parent.type === "ConditionalExpression" &&
          parent.consequent === node &&
          parent.test.name === "disabled") ||
        (parent.type === "LogicalExpression" &&
          parent.operator === "&&" &&
          parent.left.name === "disabled" &&
          parent.right === node);
      if (
        disabledCursor.test(value) ||
        (disabledBranch && /(?:^|\s)cursor-(?:not-allowed|no-drop)(?:\s|$)/.test(value))
      )
        context.report({ node, messageId: "cursor" });
    }
    return {
      JSXOpeningElement(node) {
        const tag = node.name.name;
        if (typeof tag !== "string" || !/^[a-z]/.test(tag)) return;
        if (tag === "select") context.report({ node, messageId: "select" });
        for (const attr of node.attributes) {
          if (attr.name?.name === "title") context.report({ node: attr, messageId: "title" });
          if (tag !== "input" || attr.name?.name !== "type") continue;
          const type = staticValue(attr.value);
          if (Object.hasOwn(inputOwners, type) && !inputOwners[type].includes(file))
            context.report({ node: attr, messageId: type });
        }
      },
      ImportDeclaration(node) {
        const source = node.source.value;
        if (!Object.hasOwn(overlayOwners, source) || overlayOwners[source].includes(file)) return;
        // Theme Preview customizes only its heading and description inside PLVS DialogContent.
        if (
          file === "src/components/theme-editor/ThemePreview.jsx" &&
          source === "@radix-ui/react-dialog" &&
          node.specifiers.every(
            (s) =>
              s.type === "ImportSpecifier" && ["Title", "Description"].includes(s.imported.name)
          )
        )
          return;
        context.report({ node: node.source, messageId: "overlay", data: { source } });
      },
      Literal(node) {
        checkCursor(node, node.value);
      },
      TemplateElement(node) {
        checkCursor(node, node.value.raw);
      },
    };
  },
};
