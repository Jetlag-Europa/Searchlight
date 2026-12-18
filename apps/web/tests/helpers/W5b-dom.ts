// Just enough DOM for React to render components into, and to find and
// press what they render. Import it before anything that loads react-dom.
import { act, type ReactElement } from "react";
import type { Root } from "react-dom/client";

class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  attrs = new Map<string, string>();
  style = {};
  value = "";
  constructor(
    public nodeType: number,
    public nodeName: string,
    public ownerDocument: FakeNode | null,
    public nodeValue: string | null = null,
  ) {}
  get tagName() {
    return this.nodeName;
  }
  get options() {
    return this.childNodes.filter((n) => n.nodeName === "OPTION");
  }
  get disabled() {
    return this.attrs.has("disabled");
  }
  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(text: string) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (text) this.appendChild(new FakeNode(3, "#text", this.ownerDocument, text));
  }
  appendChild(child: FakeNode) {
    return this.insertBefore(child, null);
  }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    child.parentNode?.removeChild(child);
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeNode) {
    this.childNodes = this.childNodes.filter((n) => n !== child);
    child.parentNode = null;
    return child;
  }
  setAttribute(name: string, value: unknown) {
    this.attrs.set(name, String(value));
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  addEventListener() {}
  removeEventListener() {}
  focus() {
    focused.node = this;
  }
  *walk(): Generator<FakeNode> {
    for (const child of this.childNodes) {
      yield child;
      yield* child.walk();
    }
  }
}

export const focused = { node: null as FakeNode | null };
const document = Object.assign(new FakeNode(9, "#document", null), {
  body: null as unknown as FakeNode,
  defaultView: null as unknown,
  createElement: (tag: string) => new FakeNode(1, tag.toUpperCase(), document),
  createElementNS: (_: string, tag: string) => new FakeNode(1, tag, document),
  createTextNode: (text: string) => new FakeNode(3, "#text", document, text),
});
document.body = document.createElement("body");
document.defaultView = { document, location: { search: "" }, HTMLIFrameElement: class {} };
Object.assign(globalThis, {
  window: document.defaultView,
  document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

export const settle = () =>
  act(async () => {
    for (let i = 0; i < 15; i++) await new Promise((r) => setImmediate(r));
  });

let root: Root | null = null;
export async function render(element: ReactElement) {
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
  await act(async () => root!.render(element));
  await settle();
}
export async function unmount() {
  await act(async () => root?.unmount());
  root = null;
  document.body.textContent = "";
}

export const pageText = () => document.body.textContent;
export const nodes = (name: string, under: FakeNode = document.body) =>
  [...under.walk()].filter((n) => n.nodeName === name);
export const findButton = (label: string, under?: FakeNode) =>
  nodes("BUTTON", under).find((n) => n.textContent.trim() === label);

/** Calls the React `handler` prop of `node` with `event`, then lets React settle. */
export async function fire(node: FakeNode | undefined, handler: string, event?: unknown) {
  const props = Object.entries(node ?? {}).find(([k]) => k.startsWith("__reactProps$"))?.[1];
  await act(async () => (props as Record<string, (e: unknown) => void>)[handler](event));
  await settle();
}
export async function clickButton(label: string) {
  const button = findButton(label);
  if (!button || button.disabled) throw new Error(`Button "${label}" unavailable`);
  await fire(button, "onClick");
}
