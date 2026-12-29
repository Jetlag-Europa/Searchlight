import { useStore } from "@nanostores/react";

import { ItemCard } from "@/components/creator/map/ItemCard";
import { hasSelection, onlySelected } from "@/components/creator/map/items";
import { SelectionBar } from "@/components/creator/map/SelectionBar";
import { $ui } from "@/lib/creator/state/store";

/** What can be done with what is selected: a card for one item, a bar for several. */
export function SelectionCard() {
  const { selection, tool } = useStore($ui, { keys: ["selection", "tool"] });
  if (tool.id === "move" || !hasSelection(selection)) return null;
  const only = tool.id === "lasso" ? null : onlySelected(selection);
  return only ? <ItemCard key={only.uid} {...only} /> : <SelectionBar selection={selection} />;
}
