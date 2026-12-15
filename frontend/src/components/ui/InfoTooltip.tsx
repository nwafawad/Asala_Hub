'use client';

import React, { useState } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { HelpCircle } from 'lucide-react';

interface InfoTooltipProps {
  content: string;
  title?: string;
  className?: string;
  position?: 'top' | 'bottom' | 'left' | 'right';
}

export const InfoTooltip: React.FC<InfoTooltipProps> = ({
  content,
  title,
  className = '',
  position = 'bottom',
}) => {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root open={isOpen} onOpenChange={setIsOpen}>
        <Tooltip.Trigger
          type="button"
          aria-label={title || 'More information'}
          className={`inline-flex shrink-0 items-center justify-center rounded-full p-1 max-sm:size-11 max-sm:-me-2.5 text-muted-foreground/70 hover:text-primary hover:bg-primary/10 transition-colors cursor-pointer ${className}`}
          onClick={event => {
            // A tap has no hover. Keep the hint open until focus moves or the user taps outside.
            event.preventDefault();
            setIsOpen(true);
          }}
        >
          <HelpCircle className="size-4" />
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side={position}
            sideOffset={8}
            collisionPadding={12}
            className="z-50 w-64 max-w-[var(--radix-tooltip-content-available-width)] p-3 rounded-xl bg-popover text-popover-foreground border border-border shadow-xl"
          >
            {title && <div className="font-bold text-xs text-foreground mb-1">{title}</div>}
            <p className="text-[11px] text-muted-foreground leading-relaxed">{content}</p>
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
};
