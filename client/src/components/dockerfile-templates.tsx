import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { Alert, EmptyState, Grid, HStack, InputGroup, Skeleton, Stack, Text } from "@/components/ui";
import { appsQuery } from "@/lib/queries";

export type DockerfileTemplate = { id: string; group: string; label: string; content: string };

const TEMPLATE_ICONS: Record<string, string> = {
  node: "nodejs",
  static: "html5",
  litestar: "python",
  echo: "go",
  fiber: "go",
  axum: "rust",
  "angular-spa": "angular",
  "astro-static": "astro",
};

const DARK_ICONS = ["actix", "angular", "bun", "django", "elysia", "express", "fastify", "flask", "koa", "nextjs", "rust", "symfony"];

export const TemplateIcon = ({ name, className }: { name: string; className?: string }) => {
  const icon = TEMPLATE_ICONS[name] ?? name;
  return <img src={`/templates/${icon}.svg`} alt="" className={cn("size-4 shrink-0", DARK_ICONS.includes(icon) && "dark:invert", className)} />;
};

export const TemplateGrid = ({ onSelect, disabled }: { onSelect: (template: DockerfileTemplate) => void; disabled?: boolean }) => {
  const templates = useQuery(appsQuery().dockerfileTemplates());
  const [search, setSearch] = useState("");

  if (templates.isLoading) {
    return <Skeleton className="h-64 w-full rounded-lg" />;
  }
  if (templates.error) {
    return <Alert variant="danger">{templates.error.message}</Alert>;
  }

  const query = search.trim().toLowerCase();
  const groups: { name: string; items: DockerfileTemplate[] }[] = [];
  for (const template of templates.data?.templates ?? []) {
    const haystack = `${template.label} ${template.group} ${template.id}`.toLowerCase();
    if (query && !haystack.includes(query)) {
      continue;
    }
    const group = groups.find((item) => item.name === template.group);
    if (group) {
      group.items.push(template);
    } else {
      groups.push({ name: template.group, items: [template] });
    }
  }

  return (
    <Stack gap={4} className="min-h-0">
      <InputGroup icon={Search} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search templates" aria-label="Search templates" autoFocus />
      <div className="-mx-1 h-[60vh] overflow-y-auto px-1">
        {!groups.length && <EmptyState size="sm" bordered title="No templates found" />}
        <Stack gap={6}>
          {groups.map((group) => (
            <Stack key={group.name} gap={3}>
              <HStack gap={2}>
                <Text as="span" size="sm" weight="medium">
                  {group.name}
                </Text>
                <Text as="span" size="xs" tone="muted" tabular>
                  {group.items.length}
                </Text>
              </HStack>
              <Grid cols={3} gap={3}>
                {group.items.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => onSelect(template)}
                    className="flex cursor-pointer items-center gap-3 rounded-md border border-border bg-surface px-3.5 py-3 text-left text-sm transition-colors hover:border-accent-green/60 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 dark:bg-surface-2"
                  >
                    <TemplateIcon name={template.id} className="size-5" />
                    <span className="min-w-0 truncate font-medium text-foreground">{template.label}</span>
                  </button>
                ))}
              </Grid>
            </Stack>
          ))}
        </Stack>
      </div>
    </Stack>
  );
};
