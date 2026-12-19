// Renders React components into the W2-dom stand-in, and finds and presses
// what they rendered. Import this before anything that loads React.
import "./W2-dom";

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { document, type FakeNode } from "./W2-dom";

export * from "./W2-dom";
export { act };

let roots: Root[] = [];

// Lets every pending request, timer-free promise chain and React update run.
export const settle = () =>
  act(async () => {
    for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
  });

// Renders `element` into a new container on the page.
export const render = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  roots.push(root);
  await act(async () => root.render(element));
  await settle();
  return container;
};

export const unmountAll = async () => {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
  document.body.textContent = "";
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

// The React props of a rendered element.
export const props = (node: unknown) =>
  Object.entries(node as object).find(([key]) => key.startsWith("__reactProps$"))![1] as Record<
    string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any
  >;

// Calls a rendered element's React handler, as the browser's event would.
export const fire = async (node: unknown, handler: string, event: unknown = {}) => {
  await act(async () => void props(node)[handler](event));
  await settle();
};

// Taps the button whose text matches, and waits for what the tap does.
export const click = async (matches: (text: string) => boolean) => {
  const node = button(matches);
  await act(async () => props(node).onClick({ currentTarget: node }));
  await settle();
};
