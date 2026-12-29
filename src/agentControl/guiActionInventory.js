// Test-side discovery. Read the GUI before consulting any Agent Control declarations.
import { parse } from "@babel/parser";

const interactive =
  /^(button|input|textarea|select|a|Button|DragHandle|Switch|Slider|Checkbox|Select|IconAction|IconButton|MenuItem|DropdownMenuItem|AddButton|LinkButton|RowAction|ManagementIconAction|ConfirmDialog|TabButton|MenuRow|ResetAction|SettingsSelect|CopyTextButton)$/;
const event =
  /^on(Click|DoubleClick|Select|Change|Input|ValueChange|CheckedChange|Press|Submit|Confirm|Retry|Action|Reset|Remove|Reorder|Save|Rename|Add|ContextMenu|Drop)$/;
const role =
  /^(button|menuitem|menuitemradio|menuitemcheckbox|slider|switch|checkbox|combobox|radio|link|tab|option)$/;
// A short semantic key instead of locations, CSS or serialized JSX. Dynamic labels
// describe one declaration even when a component renders hundreds of rows.
function label(node) {
  switch (node?.type) {
    case "StringLiteral":
    case "JSXText":
      return node.value.trim();
    case "Identifier":
      return node.name;
    case "JSXExpressionContainer":
      return label(node.expression);
    case "ArrowFunctionExpression":
      return label(node.body);
    case "CallExpression":
    case "OptionalCallExpression":
      return (
        label(node.callee) +
        (node.arguments[0]?.type === "StringLiteral" ? " " + node.arguments[0].value : "")
      );
    case "MemberExpression":
    case "OptionalMemberExpression":
      return label(node.property);
    case "TemplateLiteral":
      return node.quasis
        .map((q) => q.value.raw)
        .join("*")
        .trim();
    case "BinaryExpression":
      return [label(node.left), label(node.right)].filter(Boolean).join(" ");
    case "LogicalExpression":
      return label(node.right);
    case "ConditionalExpression":
      return [label(node.consequent), label(node.alternate)].filter(Boolean).join("/");
    case "BlockStatement": {
      // Event bookkeeping often precedes the actual operation.
      const steps = node.body.map(label).filter(Boolean);
      const actions = steps.filter(
        (name) => name !== "preventDefault" && name !== "stopPropagation"
      );
      return (actions.length ? actions : steps).join(">");
    }
    case "IfStatement":
      return [label(node.consequent), label(node.alternate)].filter(Boolean).join("/");
    case "ExpressionStatement":
      return label(node.expression);
    default:
      return "";
  }
}

const tagName = (node) => node.name.name ?? node.name.property?.name;
export function discoverActions(source) {
  const actions = [];

  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "JSXElement") {
      const tag = tagName(node.openingElement);
      const props = Object.fromEntries(
        node.openingElement.attributes.filter((a) => a.name).map((a) => [a.name.name, a.value])
      );

      const handlers = Object.keys(props).filter((key) => event.test(key));
      if (!handlers.length)
        handlers.push(
          ...["onPointerDown", "onMouseDown", "onKeyDown"].filter((key) => key in props)
        );
      if (handlers.length || interactive.test(tag) || role.test(label(props.role))) {
        const hint =
          ["data-ui-target", "aria-label", "ariaLabel", "label", "title", "placeholder"]
            .map((k) => label(props[k]))
            .find(Boolean) || node.children.map(label).find(Boolean);
        const callback = handlers
          .sort()
          .map((k) => label(props[k]) || k)
          .join("+");
        actions.push([tag, hint, callback].filter(Boolean).join(":").trim());
      }
    }
    if (
      node.type === "CallExpression" &&
      node.callee.name === "menuItem" &&
      node.arguments[2]?.type !== "NullLiteral"
    )
      actions.push("tray:" + label(node.arguments[0]) + ":" + label(node.arguments[2]));
    for (const child of Object.values(node)) if (child?.type || Array.isArray(child)) visit(child);
  }
  visit(parse(source, { sourceType: "module", plugins: ["jsx"] }).program);
  return actions;
}

// Compare multisets. Even a second, identically labelled operation with the
// same handler must be accounted for. An absent declaration retires its row.
export function auditActions(observed, owners, exceptions, commands, handlers) {
  const problems = [];
  const used = new Set();
  for (const file of new Set([...Object.keys(observed), ...Object.keys(owners)])) {
    const remaining = [...(observed[file] ?? [])];
    for (const [route, ...keys] of owners[file] ?? []) {
      const where = file + " " + keys.join(", ");
      if (!keys.length) problems.push(where + "empty ownership row");
      if (route.startsWith("@")) {
        if (!Object.hasOwn(exceptions, route) || !exceptions[route]?.trim())
          problems.push(where + " unexplained " + route);
        used.add(route);
      } else {
        for (const id of route.split("+")) {
          const entry = commands.get(id);
          if (!entry?.wireMethod || typeof handlers[entry.wireMethod]?.run !== "function")
            problems.push(where + " missing command or handler " + id);
        }
      }
      for (const key of keys) {
        const i = remaining.indexOf(key);
        if (i < 0) problems.push(file + " stale " + route + " for " + key);
        else remaining.splice(i, 1);
      }
    }
    for (const key of remaining) problems.push(file + " unclassified " + key);
  }
  for (const id of Object.keys(exceptions))
    if (!used.has(id)) problems.push("Unused exception " + id);
  return problems;
}
