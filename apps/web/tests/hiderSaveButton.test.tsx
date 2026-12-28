import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// vaul's drawer renders nothing while closed, so render the Options drawer's
// contents inline.
vi.mock("@/components/ui/drawer", () => {
  const Inline = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Drawer: Inline,
    DrawerContent: Inline,
    DrawerHeader: Inline,
    DrawerTitle: Inline,
    DrawerTrigger: Inline,
  };
});
// Every dialog in the drawer is closed, and DialogContent reads `document`
// as it renders.
vi.mock("@/components/ui/dialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/dialog")>()),
  DialogContent: () => null,
}));

import { OptionDrawers } from "@/components/OptionDrawers";
import {
  autoSave,
  hiderMode,
  questionModified,
  questions,
  save,
  unsavedChanges,
} from "@/lib/context";

afterEach(() => {
  autoSave.set(true);
  hiderMode.set(false);
});

it.each([
  ["shows with auto-save off", false, true, 1],
  ["hides with auto-save on, where edits apply at once", true, true, 0],
  ["hides outside hider mode", false, false, 0],
])("the hider location Save button %s", (_, auto, hiding, saveButtons) => {
  autoSave.set(auto);
  if (hiding) hiderMode.set({ latitude: 51.92, longitude: 4.48 });
  const html = renderToStaticMarkup(<OptionDrawers />);
  // The hider location editor's latitude field.
  expect(html.includes('value="51.92"')).toBe(hiding);
  expect(html.match(/>Save<\/button>/g)?.length ?? 0).toBe(saveButtons);
});

describe("unsaved changes with auto-save off", () => {
  it("are marked by an edit and cleared by Save", () => {
    autoSave.set(false);
    questionModified();
    expect(unsavedChanges.get()).toBe(true);
    // A hider position (a teammate's, or Hider mode toggled) doesn't save the answers.
    hiderMode.set({ latitude: 52, longitude: 4 });
    expect(unsavedChanges.get()).toBe(true);
    save();
    expect(unsavedChanges.get()).toBe(false);
  });

  it("are saved by turning auto-save on", () => {
    autoSave.set(false);
    questionModified();
    const held = questions.get();
    autoSave.set(true);
    expect(questions.get()).not.toBe(held);
    expect(unsavedChanges.get()).toBe(false);
  });

  it("aren't marked with auto-save on", () => {
    questionModified();
    expect(unsavedChanges.get()).toBe(false);
  });
});
