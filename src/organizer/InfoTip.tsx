import { useId, useState } from "react";
import { Info } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * A small (i) button whose text shows on hover, keyboard focus or a tap. For
 * the few places in the console where something needs a sentence of
 * explanation; everything else is a label or a button.
 */
export default function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          {/* A tap toggles it: touch screens have no hover. */}
          <button type="button" className="og-info" aria-label={label} aria-describedby={id} onClick={() => setOpen(o => !o)}>
            <Info size={15} aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent className="og-info-text">{children}</TooltipContent>
      </Tooltip>
      {/* Always in the page for screen readers, which don't get the hover. */}
      <span id={id} className="sr-only">{children}</span>
    </TooltipProvider>
  );
}
