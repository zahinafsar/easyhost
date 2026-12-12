import { readdirSync, readFileSync, statSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { inline, renderMarkdown } from "./markdown.mjs";
import { buildPages } from "./pages.mjs";

export const SITE = "https://reverhost.com";
export const UPDATED = "2026-12-10";
export const UPDATED_LABEL = new Date(UPDATED).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export const SLACK_URL = "https://join.slack.com/t/reverhost/shared_invite/zt-4jgeipuc2-HyC0v7r5S0XXKTxb69hpaQ";

export const FOOTER_COLUMNS = [
  {
    title: "Products",
    links: [
      ["/products/app-hosting", "App hosting"],
      ["/products/postgres", "Postgres database"],
      ["/products/storage", "S3 storage"],
      ["/products/custom-domains", "Custom domains"],
      ["/languages", "Dockerfile templates"],
      ["/products/cli", "rever CLI"],
      ["/studio", "rever studio"],
      ["/products/agent-skill", "Agent skill"],
      ["/products/ai-builder", "AI Builder"],
      ["/products/team-members", "Team members"],
      ["/pricing", "Pricing and limits"],
    ],
  },
  {
    title: "Languages",
    links: [
      ["/languages/nodejs", "Node.js"],
      ["/languages/bun", "Bun"],
      ["/languages/python", "Python"],
      ["/languages/go", "Go"],
      ["/languages/ruby", "Ruby"],
      ["/languages/php", "PHP"],
      ["/languages/rust", "Rust"],
      ["/languages/zig", "Zig"],
      ["/languages", "All languages"],
    ],
  },
  {
    title: "Frameworks",
    links: [
      ["/free-nextjs-hosting", "Next.js"],
      ["/free-nuxt-hosting", "Nuxt"],
      ["/free-express-hosting", "Express"],
      ["/free-nestjs-hosting", "NestJS"],
      ["/free-fastapi-hosting", "FastAPI"],
      ["/free-django-hosting", "Django"],
      ["/free-laravel-hosting", "Laravel"],
      ["/free-rails-hosting", "Rails"],
      ["/free-gin-hosting", "Gin"],
      ["/free-axum-hosting", "Axum"],
      ["/frameworks", "All frameworks"],
    ],
  },
  {
    title: "Guides",
    links: [
      ["/guides/deploy-nextjs-with-ai-agents", "Deploy with AI agents"],
      ["/guides/write-a-dockerfile", "Write a Dockerfile"],
      ["/guides/build-time-environment-variables", "Build-time env vars"],
      ["/guides/deploy-python-with-postgres", "Python with Postgres"],
      ["/guides/deploy-rust-or-go-binary", "Rust or Go binary"],
      ["/guides/nextjs-prisma-postgres", "Next.js with Prisma"],
      ["/migrate/postgres", "Move a Postgres database"],
      ["/migrate/storage", "Move S3 files"],
      ["/guides/custom-domain-cloudflare", "Cloudflare custom domain"],
      ["/guides", "All guides"],
    ],
  },
  {
    title: "Switch from",
    links: [
      ["/vercel-alternative", "Vercel"],
      ["/render-alternative", "Render"],
      ["/railway-alternative", "Railway"],
      ["/heroku-alternative", "Heroku"],
      ["/fly-alternative", "Fly.io"],
      ["/alternatives", "All comparisons"],
    ],
  },
  {
    title: "Resources",
    links: [
      ["/docs", "Documentation"],
      ["/docs/cli", "CLI reference"],
      ["/docs/mcp", "MCP server"],
      ["/errors", "Deployment errors"],
      ["/skill.md", "skill.md"],
      ["/llms.txt", "llms.txt"],
      [SLACK_URL, "Slack community"],
    ],
  },
];

export const FOOTER_LEGAL = [
  ["/contact", "Contact"],
  ["/privacy", "Privacy policy"],
  ["/terms", "Terms and conditions"],
];

export const absolute = (path) => {
  if (path === "/") {
    return `${SITE}/`;
  }
  return `${SITE}${path}`;
};

export const jsonLd = (page) => {
  const breadcrumb = page.crumbs.map((crumb, position) => {
    return { "@type": "ListItem", position: position + 1, name: crumb.name, item: absolute(crumb.path) };
  });
  const organization = { "@type": "Organization", name: "Reverhost", url: `${SITE}/` };
  const graph = [
    {
      "@type": "TechArticle",
      headline: page.h1,
      description: page.description,
      url: absolute(page.path),
      image: `${SITE}/og.png`,
      datePublished: UPDATED,
      dateModified: UPDATED,
      author: organization,
      publisher: { ...organization, logo: `${SITE}/icon-512.png` },
      mainEntityOfPage: absolute(page.path),
    },
    { "@type": "BreadcrumbList", itemListElement: breadcrumb },
  ];
  if (page.faq.length > 0) {
    graph.push({
      "@type": "FAQPage",
      mainEntity: page.faq.map((item) => {
        return {
          "@type": "Question",
          name: item.q,
          acceptedAnswer: { "@type": "Answer", text: item.a.replaceAll("`", "") },
        };
      }),
    });
  }
  return JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replaceAll("<", "\\u003c");
};

const SITEMAP_RULES = {
  core: { changefreq: "monthly", priority: 0.9 },
  indexes: { changefreq: "weekly", priority: 0.9 },
  products: { changefreq: "monthly", priority: 0.8 },
  hosting: { changefreq: "monthly", priority: 0.8 },
  frameworks: { changefreq: "monthly", priority: 0.8 },
  alternatives: { changefreq: "monthly", priority: 0.8 },
  languages: { changefreq: "monthly", priority: 0.8 },
  "dockerfile-guides": { changefreq: "monthly", priority: 0.7 },
  "cli-reference": { changefreq: "monthly", priority: 0.7 },
  "migration-guides": { changefreq: "yearly", priority: 0.7 },
  "domain-guides": { changefreq: "yearly", priority: 0.7 },
  "database-guides": { changefreq: "monthly", priority: 0.6 },
  "env-guides": { changefreq: "monthly", priority: 0.6 },
  errors: { changefreq: "yearly", priority: 0.6 },
  legal: { changefreq: "yearly", priority: 0.3 },
};


export const STATIC_PAGES = ["/", "/docs", "/free-nextjs-hosting", "/free-postgres-hosting", "/vercel-alternative", "/studio", "/docs/mcp", "/guides/deploy-nextjs-with-ai-agents", "/contact"];

const GENERATED_FILES = ["/sitemap.xml", "/llms.txt", "/llms-index.json", "/skill.md"];
const NAV_LINKS = ["/", "/frameworks", "/guides", "/docs"];
const BANNED_CHARACTERS = new RegExp("[\\u2014\\u2190-\\u21ff]");
const root = process.cwd();
const limitsFile = path.join(root, "..", "server", "src", "lib", "limits.ts");
const plansFile = path.join(root, "..", "server", "src", "lib", "plans.ts");
const tokensFile = path.join(root, "..", "server", "src", "lib", "tokens.ts");
const templatesFile = path.join(root, "..", "server", "src", "lib", "dockerfile-templates.ts");

export const readTemplates = () => {
  const code = stripTypeScriptTypes(readFileSync(templatesFile, "utf8")).replace(/^export /gm, "");
  const templates = new Function(`${code}\nreturn DOCKERFILE_TEMPLATES;`)();
  if (!Array.isArray(templates) || templates.length === 0) {
    throw new Error(`${templatesFile} does not define DOCKERFILE_TEMPLATES`);
  }
  return templates;
};

export const readLimits = () => {
  const source = readFileSync(limitsFile, "utf8");
  const limits = {};
  for (const [, key, value] of source.matchAll(/(\w+):\s*(\d+)/g)) {
    limits[key] = Number(value);
  }
  for (const key of ["concurrentBuilds", "aiPromptsPerDay"]) {
    if (limits[key] === undefined) {
      throw new Error(`${limitsFile} does not define ${key}`);
    }
  }
  const product = (key) => {
    const match = new RegExp(`${key}:\\s*([\\d_\\s*]+),`).exec(source);
    if (!match) {
      throw new Error(`${limitsFile} does not define ${key}`);
    }
    return match[1].split("*").reduce((total, part) => total * Number(part.trim().replaceAll("_", "")), 1);
  };
  const MB = 1024 * 1024;
  limits.appMemoryMb = product("appMemoryBytes") / MB;
  limits.appCpus = product("appNanoCpus") / 1e9;
  limits.maxImageGb = product("maxImageBytes") / (MB * 1024);
  const plans = readFileSync(plansFile, "utf8");
  const block = (name) => {
    const match = new RegExp(`export const ${name}: Plan = \\{([^}]*)\\}`).exec(plans);
    if (!match) {
      throw new Error(`${plansFile} does not define ${name}`);
    }
    return match[1];
  };
  const pick = (source, pattern, name) => {
    const match = pattern.exec(source);
    if (!match) {
      throw new Error(`${plansFile} does not define ${name}`);
    }
    return Number(match[1]);
  };
  const size = (source, key, name) => {
    const match = new RegExp(`${key}:\\s*(\\d+)\\s*\\*\\s*(MB|GB)`).exec(source);
    if (!match) {
      throw new Error(`${plansFile} does not define ${name}.${key}`);
    }
    return `${match[1]} ${match[2]}`;
  };
  const builds = (source, name) => {
    if (/buildMinutesPerMonth:\s*null/.test(source)) {
      return null;
    }
    return pick(source, /buildMinutesPerMonth:\s*(\d+)/, `${name}.buildMinutesPerMonth`);
  };
  const plan = (name) => {
    const source = block(name);
    const buildMinutes = builds(source, name);
    let buildsLabel = "Unlimited build minutes";
    if (buildMinutes !== null) {
      buildsLabel = `${buildMinutes} build minutes per month`;
    }
    return {
      name: /name:\s*"([^"]+)"/.exec(source)?.[1],
      price: pick(source, /price:\s*(\d+)/, `${name}.price`),
      apps: pick(source, /apps:\s*(\d+)/, `${name}.apps`),
      databases: pick(source, /databases:\s*(\d+)/, `${name}.databases`),
      buckets: pick(source, /buckets:\s*(\d+)/, `${name}.buckets`),
      db: size(source, "dbBytes", name),
      storage: size(source, "storageBytes", name),
      buildMinutes,
      buildsLabel,
      buildSpeedup: pick(source, /buildSpeedup:\s*(\d+)/, `${name}.buildSpeedup`),
      support: /support:\s*true/.test(source),
      source,
    };
  };
  limits.free = plan("FREE");
  limits.pro = plan("PRO");
  limits.enterprise = plan("ENTERPRISE");
  for (const item of [limits.free, limits.pro, limits.enterprise]) {
    if (!item.name) {
      throw new Error(`${plansFile} defines a plan without a name`);
    }
  }
  const free = limits.free.source;
  const tokens = readFileSync(tokensFile, "utf8");
  const tokenConst = (name) => {
    const match = new RegExp(`const ${name} = ([\\d._]+);`).exec(tokens);
    if (!match) {
      throw new Error(`${tokensFile} does not define ${name}`);
    }
    return Number(match[1].replaceAll("_", ""));
  };
  limits.tokenUsd = tokenConst("TOKEN_USD");
  limits.minTokenPurchase = tokenConst("MIN_PURCHASE_TOKENS");
  limits.maxTokenPurchase = tokenConst("MAX_PURCHASE_TOKENS");
  limits.sleepHours = pick(free, /sleepAfterMinutes:\s*(\d+)/, "FREE.sleepAfterMinutes") / 60;
  if (limits.sleepHours === 1) {
    limits.sleepLabel = "1 hour";
  } else {
    limits.sleepLabel = `${limits.sleepHours} hours`;
  }
  for (const item of [limits.pro, limits.enterprise]) {
    if (!/sleepAfterMinutes:\s*null/.test(item.source)) {
      throw new Error(`${plansFile}: the marketing site expects paid plans to have sleepAfterMinutes null (always on)`);
    }
  }
  return limits;
};

const plural = (count, one, many) => {
  if (count === 1) {
    return `${count} ${one}`;
  }
  return `${count} ${many}`;
};

export const planFeatures = (plan, limits) => {
  let sleep = "Apps always on";
  if (plan === limits.free) {
    sleep = `Apps sleep after ${limits.sleepLabel} without traffic`;
  }
  const features = [
    plural(plan.apps, "app", "apps"),
    `${plural(plan.databases, "Postgres database", "Postgres databases")}, ${plan.db} each`,
    `${plural(plan.buckets, "storage bucket", "storage buckets")}, ${plan.storage} each`,
    plan.buildsLabel,
    sleep,
  ];
  if (plan.buildSpeedup > 1) {
    features.splice(4, 0, `${plan.buildSpeedup}x faster builds`);
  }
  if (plan.support) {
    features.push("24/7 technical support");
  }
  return features;
};

const walk = (dir) => {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      return walk(full);
    }
    return [full];
  });
};

const pageHtml = (page) => {
  const faq = page.faq.map((item) => inline(item.a)).join("\n");
  const crumbs = page.crumbs.map((crumb) => `<a href="${crumb.path}">`).join("");
  const tiles = (page.tiles ?? []).map((tile) => `<a href="${tile.href}">`).join("");
  return `${inline(page.lead)}\n${renderMarkdown(page.body).html}\n${faq}\n${crumbs}\n${tiles}`;
};

const validate = (pages) => {
  const problems = [];
  const findDuplicates = (field) => {
    const seen = new Map();
    for (const page of pages) {
      if (seen.has(page[field])) {
        problems.push(`Duplicate ${field} on ${page.path} and ${seen.get(page[field])}`);
      }
      seen.set(page[field], page.path);
    }
  };
  findDuplicates("path");
  findDuplicates("title");
  findDuplicates("description");

  const publicDir = path.join(root, "public");
  const assets = new Set(walk(publicDir).map((file) => `/${path.relative(publicDir, file).split(path.sep).join("/")}`));
  const known = new Set([...STATIC_PAGES, ...GENERATED_FILES, ...pages.map((page) => page.path)]);
  const footerLinks = [...FOOTER_COLUMNS.flatMap((column) => column.links), ...FOOTER_LEGAL].map(([href]) => href).filter((href) => href.startsWith("/"));
  const inbound = new Map();

  for (const page of pages) {
    if (STATIC_PAGES.includes(page.path)) {
      problems.push(`${page.path} would overwrite a hand-written page`);
    }
    const linked = [...pageHtml(page).matchAll(/href="(\/[^"#?]*)/g)].map((match) => match[1]);
    for (const target of linked) {
      if (!known.has(target) && !assets.has(target) && target !== `${page.path}.md`) {
        problems.push(`${page.path} links to missing page ${target}`);
      }
    }
    for (const target of [...linked, ...footerLinks, ...NAV_LINKS]) {
      if (target !== page.path) {
        inbound.set(target, (inbound.get(target) ?? 0) + 1);
      }
    }
    if (BANNED_CHARACTERS.test(renderPageMarkdown(page)) || BANNED_CHARACTERS.test(page.title + page.description)) {
      problems.push(`${page.path} contains an em dash or arrow`);
    }
    const icons = [page.icon, ...(page.tiles ?? []).map((tile) => tile.src)].filter(Boolean);
    for (const icon of icons) {
      if (!assets.has(icon)) {
        problems.push(`${page.path} uses missing icon ${icon}`);
      }
    }
    if (page.description.length > 180) {
      problems.push(`${page.path} description is ${page.description.length} characters`);
    }
    if (!SITEMAP_RULES[page.family]) {
      problems.push(`SITEMAP_RULES in marketing/src/seo/site.mjs has no entry for family ${page.family}`);
    }
  }

  for (const href of footerLinks) {
    if (!known.has(href) && !assets.has(href)) {
      problems.push(`Footer links to missing page ${href}`);
    }
  }

  for (const page of pages) {
    if (!inbound.has(page.path)) {
      problems.push(`${page.path} has no inbound links`);
    }
  }

  if (problems.length > 0) {
    throw new Error(`Marketing build failed with ${problems.length} problems:\n${problems.join("\n")}`);
  }
};

export const limitVars = (limits) => {
  const vars = {
    sleepLabel: limits.sleepLabel,
    appMemoryMb: limits.appMemoryMb,
    appCpus: limits.appCpus,
    maxImageGb: limits.maxImageGb,
    aiPromptsPerDay: limits.aiPromptsPerDay,
  };
  for (const [prefix, plan] of [["free", limits.free], ["pro", limits.pro], ["enterprise", limits.enterprise]]) {
    vars[`${prefix}Name`] = plan.name;
    vars[`${prefix}Price`] = plan.price;
    vars[`${prefix}Apps`] = plan.apps;
    vars[`${prefix}Databases`] = plan.databases;
    vars[`${prefix}Buckets`] = plan.buckets;
    vars[`${prefix}Db`] = plan.db;
    vars[`${prefix}Storage`] = plan.storage;
    vars[`${prefix}Builds`] = plan.buildsLabel;
  }
  return vars;
};

export const fillLimits = (text, limits) => {
  const vars = limitVars(limits);
  return text.replace(/\{\{(\w+)\}\}/g, (match, key) => {
    if (vars[key] === undefined) {
      throw new Error(`Unknown limit placeholder ${match}`);
    }
    return String(vars[key]);
  });
};

const fillDeep = (value, limits) => {
  if (typeof value === "string") {
    return fillLimits(value, limits);
  }
  if (Array.isArray(value)) {
    return value.map((item) => fillDeep(item, limits));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillDeep(item, limits)]));
  }
  return value;
};

let cached;

export const sitePages = () => {
  if (!cached) {
    const limits = readLimits();
    cached = fillDeep(buildPages(limits, readTemplates()), limits);
    validate(cached);
  }
  return cached;
};

export const renderPageMarkdown = (page) => {
  const faq = page.faq.map((item) => `### ${item.q}\n\n${item.a}`).join("\n\n");
  let faqSection = "";
  if (faq) {
    faqSection = `\n\n## Frequently asked questions\n\n${faq}`;
  }
  const body = page.body.replace(/^```\[(\w+)\][ \t]*/gm, "```$1 ");
  return `# ${page.h1}\n\n${page.lead}\n\n${body}${faqSection}\n`;
};

export const sitemapXml = () => {
  const entries = [
    ...STATIC_PAGES.map((pagePath) => {
      if (pagePath === "/") {
        return { path: pagePath, changefreq: "monthly", priority: 1 };
      }
      return { path: pagePath, ...SITEMAP_RULES.core };
    }),
    ...sitePages().map((page) => {
      return { path: page.path, ...SITEMAP_RULES[page.family] };
    }),
  ].sort((a, b) => b.priority - a.priority || a.path.localeCompare(b.path));
  const urls = entries
    .map((item) => `  <url><loc>${absolute(item.path)}</loc><lastmod>${UPDATED}</lastmod><changefreq>${item.changefreq}</changefreq><priority>${item.priority.toFixed(1)}</priority></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
};

export const llmsIndexJson = () => {
  return JSON.stringify(
    sitePages().map((page) => {
      return { path: page.path, markdown: `${page.path}.md`, family: page.family, title: page.h1, description: page.description, lastmod: UPDATED };
    }),
  );
};

export const llmsTxt = () => {
  const head = fillLimits(readFileSync(path.join(root, "src", "seo", "llms.md"), "utf8").trimEnd(), readLimits());
  return `${head}

## Generated guides

Every generated page has a Markdown copy at the same path with \`.md\` appended. The full list is at ${SITE}/llms-index.json.

- [Languages](${SITE}/languages): Starter Dockerfiles and hosting notes for Node.js, Bun, Python, Go, Ruby, PHP, Rust and Zig
- [Frameworks](${SITE}/frameworks): Guides for each framework
- [Guides](${SITE}/guides): Dockerfiles, build-time env vars, databases, storage and domains
- [Products](${SITE}/products): What is included
- [Pricing and limits](${SITE}/pricing): Every limit and AI Token prices
- [CLI reference](${SITE}/docs/cli): One page per command
- [Deployment errors](${SITE}/errors): Error messages and fixes
- [Migration guides](${SITE}/migrate): Moving apps and data to Reverhost
`;
};
