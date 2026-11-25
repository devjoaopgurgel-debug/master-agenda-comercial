'use client';

import { CircleHelp } from 'lucide-react';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover';

export function ContextHelp({
  title,
  children,
}: {
  title: string;
  children: string;
}) {
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        className="studio-help-trigger"
        aria-label={`Ajuda · ${title}`}
      >
        <CircleHelp size={16} aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        className="studio-help-content"
        align="start"
        sideOffset={7}
      >
        <PopoverTitle>{title}</PopoverTitle>
        <PopoverDescription>{children}</PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}
