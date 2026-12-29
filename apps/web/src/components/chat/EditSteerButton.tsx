import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { use } from "react";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

/** Steers sent in a row share the first one's label, so each has its own button. */
export function EditSteerButton({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const { onEditSteer, editSteerBlockedReason } = use(TimelineRowCtx);
  const gt = useGT();
  const { message } = row;
  if (
    onEditSteer === undefined ||
    row.projectedItem?.item.status !== "pending" ||
    (message.inputIntent !== "steer" && message.inputIntent !== "promoted_queued_to_steer") ||
    resolveUserMessagePresentation(message).attribution !== null
  ) {
    return null;
  }
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label={editSteerBlockedReason ?? gt`Edit in the composer`}
    >
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Edit in the composer`}
        disabled={editSteerBlockedReason !== null}
        onClick={() => onEditSteer(message.id)}
      >
        <PencilIcon />
      </Button>
    </SharedTooltipTrigger>
  );
}
