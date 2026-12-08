import { useState } from "react";
import { CheckIcon, ChevronDownIcon, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { InputGroup } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

type SearchSelectProps = {
  id?: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
  disabled?: boolean;
  loading?: boolean;
};

export const SearchSelect = ({ id, value, options, onChange, placeholder, searchPlaceholder, emptyText, disabled, loading = false }: SearchSelectProps) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const filtered = options.filter((option) => option.toLowerCase().includes(needle));

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setQuery("");
    }
  };

  const pick = (option: string) => {
    onChange(option);
    changeOpen(false);
  };

  const pickFirst = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (filtered[0]) {
        pick(filtered[0]);
      }
    }
  };

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger
        id={id}
        disabled={disabled}
        className="flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-surface px-3.5 text-sm text-foreground transition-[border-color,box-shadow] outline-none focus-visible:border-accent-green/60 focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-surface-2"
      >
        <span className={cn("truncate", !value && "text-muted-foreground")}>{value || placeholder}</span>
        {loading && <Spinner tone="muted" />}
        {!loading && <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground opacity-60" />}
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} matchTriggerWidth className="rounded-lg p-1.5">
        <InputGroup icon={Search} autoFocus placeholder={searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={pickFirst} />
        <div className="mt-1.5 max-h-64 overflow-y-auto overscroll-contain" onWheel={(event) => event.stopPropagation()} onTouchMove={(event) => event.stopPropagation()}>
          {filtered.length === 0 && <div className="px-2.5 py-2 text-sm text-muted-foreground">{emptyText}</div>}
          {filtered.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => pick(option)}
              className="relative flex w-full cursor-pointer items-center rounded-sm py-2 pr-8 pl-2.5 text-left text-sm outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground"
            >
              <span className="truncate">{option}</span>
              {option === value && <CheckIcon className="absolute right-2.5 size-4 text-accent-green" />}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
};
