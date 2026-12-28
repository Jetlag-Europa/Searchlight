import { Button } from "@/components/ui/button";
import { $ui } from "@/lib/creator/state/store";

export function FinishButton() {
  return <Button onClick={() => $ui.setKey("dialog", "finish")}>Finish</Button>;
}
