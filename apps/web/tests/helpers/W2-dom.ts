// Just enough of the DOM for react-dom to render a component (there is no DOM
// library here). Importing this module installs it on globalThis, so it must
// be imported before React (W2-render does that).
import { vi } from "vitest";

import { FakeEventSource, memoryStorage } from "./W2-fakes";

export { FakeEventSource };

export class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  attributes = new Map<string, string>();
  style = { setProperty() {}, removeProperty() {} };
  nodeValue: string | null = null;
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
  focus() {}
  blur() {}
  // Every node below, in document order.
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
  // The elements map.astro gives an id.
  byId = new Map<string, FakeNode>();
  // The document's own listeners (focus leaving a field) are real.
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
  // Dialogs look for the map's modal container.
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
export const ls = memoryStorage();
export const ss = memoryStorage();

// Puts the page at `path` with empty storage and no elements.
export const resetPage = (path: string) => {
  Object.assign(window.location, { href: `http://localhost${path}`, pathname: path, search: "" });
  ls.data.clear();
  ss.data.clear();
  document.body.textContent = "";
  document.byId.clear();
  document.activeElement = document.body;
  FakeEventSource.last = null;
};

Object.assign(globalThis, {
  window,
  document,
  localStorage: ls,
  sessionStorage: ss,
  EventSource: FakeEventSource,
  IS_REACT_ACT_ENVIRONMENT: true,
});
