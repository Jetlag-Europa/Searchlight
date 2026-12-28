// Minimal DOM + React render harness for component tests without jsdom/happy-dom.
// Import this module before anything that imports react-dom.
import { act, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { vi } from "vitest";

import { FakeEventSource, memoryStorage } from "./browserFakes";

export { act, FakeEventSource };

export const focused = { node: null as FakeNode | null };

export class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  attributes = new Map<string, string>();
  style = { setProperty() {}, removeProperty() {} };
  nodeValue: string | null = null;
  value = "";
  inert?: boolean;
  constructor(
    public nodeType: number,
    public nodeName: string,
    public ownerDocument: FakeNode | null,
    public namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {}
  get tagName() {
    return this.nodeName;
  }
  get disabled() {
    return this.attributes.has("disabled");
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }
  get nextSibling() {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get parentElement() {
    return this.parentNode;
  }
  get options() {
    return this.childNodes.filter((n) => n.nodeName === "OPTION");
  }
  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(value: string) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value) this.appendChild(text(this.ownerDocument, value));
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
  contains(node: FakeNode | null): boolean {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  getRootNode = () => this.ownerDocument ?? this;
  setAttribute = (name: string, value: unknown) => void this.attributes.set(name, String(value));
  setAttributeNS = (_ns: string, name: string, value: unknown) => this.setAttribute(name, value);
  getAttribute = (name: string) => this.attributes.get(name) ?? null;
  hasAttribute = (name: string) => this.attributes.has(name);
  removeAttribute = (name: string) => void this.attributes.delete(name);
  removeAttributeNS = (_ns: string, name: string) => this.removeAttribute(name);
  addEventListener(..._args: unknown[]) {}
  removeEventListener(..._args: unknown[]) {}
  focus() {
    focused.node = this;
  }
  blur() {}
  scrollTo() {}
  *walk(): Generator<FakeNode> {
    for (const child of this.childNodes) {
      yield child;
      yield* child.walk();
    }
  }
}

const text = (doc: FakeNode | null, value: string) =>
  Object.assign(new FakeNode(3, "#text", doc), { nodeValue: value });

class FakeDocument extends FakeNode {
  documentElement = this.createElement("html");
  head = this.createElement("head");
  body = this.createElement("body");
  activeElement: FakeNode | null = this.body;
  defaultView: unknown = null;
  visibilityState = "visible";
  byId = new Map<string, FakeNode>();
  events = new EventTarget();
  constructor() {
    super(9, "#document", null);
    this.appendChild(this.documentElement).appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) {
    return new FakeNode(1, tag.toUpperCase(), this);
  }
  createElementNS = (ns: string, tag: string) => new FakeNode(1, tag, this, ns);
  createTextNode = (value: string) => text(this, value);
  getElementById = (id: string) => this.byId.get(id) ?? null;
  addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
    this.events.addEventListener(...args);
  }
  removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>) {
    this.events.removeEventListener(...args);
  }
  dispatchEvent = (event: Event) => this.events.dispatchEvent(event);
  querySelector = () => null;
}

export const document = new FakeDocument();
export const window = Object.assign(new EventTarget(), {
  document,
  HTMLIFrameElement: class {},
  location: { href: "", origin: "http://localhost", pathname: "", search: "", hash: "" },
  history: { replaceState: vi.fn() },
});
document.defaultView = window;
export const ls = memoryStorage(new Map(), { spy: true });
export const ss = memoryStorage(new Map(), { spy: true });

/** Resets the fake page to `path` with empty storage and DOM. */
export const resetPage = (path = "/") => {
  Object.assign(window.location, { href: `http://localhost${path}`, pathname: path, search: "" });
  ls.data.clear();
  ss.data.clear();
  document.body.textContent = "";
  document.byId.clear();
  document.activeElement = document.body;
  focused.node = null;
  FakeEventSource.reset();
};

Object.assign(globalThis, {
  window,
  document,
  localStorage: ls,
  sessionStorage: ss,
  EventSource: FakeEventSource,
  IS_REACT_ACT_ENVIRONMENT: true,
});

let roots: Root[] = [];
let createRootFn: typeof import("react-dom/client").createRoot | undefined;

/** Lets pending microtasks, macrotasks and React updates settle. */
export const settle = (ticks = 20) =>
  act(async () => {
    for (let i = 0; i < ticks; i++) await new Promise((resolve) => setImmediate(resolve));
  });

export const render = async (element: ReactElement) => {
  createRootFn ??= (await import("react-dom/client")).createRoot;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRootFn(container as unknown as Element);
  roots.push(root);
  await act(async () => root.render(element));
  await settle();
  return container;
};

export const unmountAll = async () => {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
  document.body.textContent = "";
  focused.node = null;
};

export const nodes = (tag: string, under: FakeNode = document.body) =>
  [...under.walk()].filter((n) => n.nodeName === tag);
export const pageText = () => document.body.textContent;
export const buttons = () => nodes("BUTTON").map((n) => n.textContent);
export const button = (matches: (text: string) => boolean) => {
  const node = nodes("BUTTON").find((n) => matches(n.textContent));
  if (!node) throw new Error("no such button");
  return node;
};
export const findButton = (label: string, under?: FakeNode) =>
  nodes("BUTTON", under).find((n) => n.textContent.trim() === label);

export const props = (node: unknown) =>
  Object.entries(node as object).find(([key]) => key.startsWith("__reactProps$"))![1] as Record<
    string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any
  >;

export const fire = async (node: unknown, handler: string, event: unknown = {}) => {
  await act(async () => void props(node)[handler](event));
  await settle();
};

export const click = async (matches: (text: string) => boolean) => {
  const node = button(matches);
  await act(async () => props(node).onClick({ currentTarget: node }));
  await settle();
};

export const clickButton = async (label: string) => {
  const node = findButton(label);
  if (!node || node.disabled) throw new Error(`Button "${label}" unavailable`);
  await fire(node, "onClick");
};
