import { Button } from "@/components/ui/button";
import { $ui } from "@/lib/creator/state/store";

export function FinishButton() {
  return (
    <Button className="max-md:h-11" onClick={() => $ui.setKey("dialog", "finish")}>
      Finish
    </Button>
  );
}
