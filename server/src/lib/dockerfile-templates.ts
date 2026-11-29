const withEnv = (command: string) => {
  return `RUN --mount=type=secret,id=appenv,target=/run/secrets/appenv sh -c 'set -a; . /run/secrets/appenv; set +a; ${command}'`;
};

const lines = (...items: string[]) => `${items.join("\n")}\n`;

const NODE_IMAGE = "node:24-slim";

const nodeSetup = [
  "RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*",
  "ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0",
  "RUN corepack enable",
];

const nodeInstall = [
  "COPY . .",
  "RUN if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; elif [ -f yarn.lock ]; then yarn install --frozen-lockfile; elif [ -f package-lock.json ]; then npm ci; else npm install; fi",
];

const nodeBuild = (required: boolean) => {
  const run = "if [ -f pnpm-lock.yaml ]; then pnpm run build; elif [ -f yarn.lock ]; then yarn run build; else npm run build; fi";
  if (required) {
    return withEnv(run);
  }
  return withEnv(`if [ \"$(npm pkg get scripts.build)\" != \"{}\" ]; then ${run}; fi`);
};

const nodePrune = "RUN if [ -f package-lock.json ]; then npm prune --omit=dev; fi";

const nodeServer = (cmd: string, env = "") => {
  return lines(
    `FROM ${NODE_IMAGE}`,
    "WORKDIR /app",
    ...nodeSetup,
    ...nodeInstall,
    nodeBuild(false),
    `ENV NODE_ENV=production PORT=3000${env ? ` ${env}` : ""}`,
    "EXPOSE 3000",
    `CMD ${cmd}`,
  );
};

const nodeBuilt = (env: string, copy: string[], cmd: string) => {
  return lines(
    `FROM ${NODE_IMAGE} AS build`,
    "WORKDIR /app",
    ...nodeSetup,
    ...nodeInstall,
    nodeBuild(true),
    nodePrune,
    "",
    `FROM ${NODE_IMAGE}`,
    "WORKDIR /app",
    "RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*",
    `ENV NODE_ENV=production PORT=3000${env ? ` ${env}` : ""}`,
    ...copy,
    "EXPOSE 3000",
    `CMD ${cmd}`,
  );
};

const nginxConfig = (tryFiles: string, extra = "") => {
  return `RUN printf 'server {\\n  listen 3000;\\n  root /usr/share/nginx/html;\\n  index index.html;\\n${extra}  location / {\\n    try_files ${tryFiles};\\n  }\\n}\\n' > /etc/nginx/conf.d/default.conf`;
};

const spaConfig = nginxConfig("$uri $uri/ /index.html");

const siteConfig = nginxConfig("$uri $uri/ $uri.html =404", "  error_page 404 /404.html;\\n");

const NGINX_IMAGE = "nginx:1.27-alpine";

const nodeStatic = (output: string, config: string) => {
  return lines(
    `FROM ${NODE_IMAGE} AS build`,
    "WORKDIR /app",
    ...nodeSetup,
    ...nodeInstall,
    nodeBuild(true),
    `RUN mkdir -p /site && ${output}`,
    "",
    `FROM ${NGINX_IMAGE}`,
    "COPY --from=build /site /usr/share/nginx/html",
    config,
    "EXPOSE 3000",
  );
};

const pythonApp = (packages: string, cmd: string, extra: string[] = []) => {
  return lines(
    "FROM python:3.13-slim",
    "WORKDIR /app",
    "ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=3000 FORWARDED_ALLOW_IPS=* VIRTUAL_ENV=/opt/venv UV_PROJECT_ENVIRONMENT=/opt/venv UV_LINK_MODE=copy",
    "ENV PATH=/opt/venv/bin:$PATH",
    "RUN apt-get update && apt-get install -y --no-install-recommends build-essential libpq-dev && rm -rf /var/lib/apt/lists/*",
    "RUN pip install --no-cache-dir uv && uv venv /opt/venv",
    "COPY . .",
    `RUN if [ -f uv.lock ]; then uv sync --frozen --no-dev; elif [ -f requirements.txt ]; then uv pip install -r requirements.txt; elif [ -f pyproject.toml ]; then uv sync --no-dev; fi && uv pip install ${packages}`,
    ...extra,
    "EXPOSE 3000",
    `CMD ["sh", "-c", "${cmd}"]`,
  );
};

const asgiModule = "if [ -f app/main.py ]; then M=app.main:app; elif [ -f main.py ]; then M=main:app; else M=app:app; fi";

const phpBase = (extensions: string, libraries: string) => {
  return [
    "FROM php:8.4-cli",
    "WORKDIR /app",
    `RUN apt-get update && apt-get install -y --no-install-recommends git unzip ${libraries} && docker-php-ext-install ${extensions} && rm -rf /var/lib/apt/lists/*`,
    "COPY --from=composer:2 /usr/bin/composer /usr/bin/composer",
    "ENV COMPOSER_ALLOW_SUPERUSER=1",
  ];
};

const composerInstall = "composer install --no-dev --optimize-autoloader --no-interaction --prefer-dist";

const goApp = lines(
  "FROM golang:1.25-alpine AS build",
  "ENV GOTOOLCHAIN=auto CGO_ENABLED=0",
  "RUN apk add --no-cache git",
  "WORKDIR /src",
  "COPY . .",
  "RUN go mod download",
  withEnv("if ls *.go >/dev/null 2>&1; then go build -ldflags=\"-s -w\" -o /out/app .; else go build -ldflags=\"-s -w\" -o /out/app ./cmd/$(ls cmd | head -n1); fi"),
  "",
  "FROM alpine:3.22",
  "RUN apk add --no-cache ca-certificates tzdata",
  "COPY --from=build /out/app /app/app",
  "ENV PORT=3000",
  "EXPOSE 3000",
  'CMD ["/app/app"]',
);

const rustApp = lines(
  "FROM rust:1-slim-bookworm AS build",
  "RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*",
  "WORKDIR /src",
  "COPY . .",
  withEnv("if [ -f Cargo.lock ]; then cargo build --release --locked; else cargo build --release; fi && mkdir -p /out && cp \"$(find target/release -maxdepth 1 -type f -perm -u+x | head -n1)\" /out/app"),
  "",
  "FROM debian:bookworm-slim",
  "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 && rm -rf /var/lib/apt/lists/*",
  "COPY --from=build /out/app /app/app",
  "ENV PORT=3000 ROCKET_ADDRESS=0.0.0.0 ROCKET_PORT=3000",
  "EXPOSE 3000",
  'CMD ["/app/app"]',
);

export const DOCKERFILE_TEMPLATES = [
  {
    id: "node",
    group: "Node.js",
    label: "Node.js (npm start)",
    content: nodeServer('["npm", "start"]'),
  },
  {
    id: "express",
    group: "Node.js",
    label: "Express",
    content: nodeServer('["npm", "start"]'),
  },
  {
    id: "fastify",
    group: "Node.js",
    label: "Fastify",
    content: nodeServer('["npm", "start"]', "FASTIFY_ADDRESS=0.0.0.0 FASTIFY_PORT=3000"),
  },
  {
    id: "hono",
    group: "Node.js",
    label: "Hono",
    content: nodeServer('["npm", "start"]'),
  },
  {
    id: "koa",
    group: "Node.js",
    label: "Koa",
    content: nodeServer('["npm", "start"]'),
  },
  {
    id: "nestjs",
    group: "Node.js",
    label: "NestJS",
    content: nodeBuilt("", ["COPY --from=build /app ./"], '["node", "dist/main"]'),
  },
  {
    id: "adonisjs",
    group: "Node.js",
    label: "AdonisJS",
    content: nodeBuilt("HOST=0.0.0.0 LOG_LEVEL=info", ["COPY --from=build /app/build ./", "COPY --from=build /app/node_modules ./node_modules"], '["node", "bin/server.js"]'),
  },
  {
    id: "nextjs",
    group: "Node.js",
    label: "Next.js",
    content: nodeBuilt("NEXT_TELEMETRY_DISABLED=1", ["COPY --from=build /app ./"], '["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]'),
  },
  {
    id: "nuxt",
    group: "Node.js",
    label: "Nuxt",
    content: nodeBuilt("HOST=0.0.0.0", ["COPY --from=build /app/.output ./.output"], '["node", ".output/server/index.mjs"]'),
  },
  {
    id: "sveltekit",
    group: "Node.js",
    label: "SvelteKit (adapter-node)",
    content: nodeBuilt("HOST=0.0.0.0", ["COPY --from=build /app/package.json ./", "COPY --from=build /app/node_modules ./node_modules", "COPY --from=build /app/build ./build"], '["node", "build"]'),
  },
  {
    id: "react-router",
    group: "Node.js",
    label: "React Router / Remix",
    content: nodeBuilt("HOST=0.0.0.0", ["COPY --from=build /app ./"], '["npm", "start"]'),
  },
  {
    id: "astro",
    group: "Node.js",
    label: "Astro (Node adapter)",
    content: nodeBuilt("HOST=0.0.0.0", ["COPY --from=build /app/package.json ./", "COPY --from=build /app/node_modules ./node_modules", "COPY --from=build /app/dist ./dist"], '["node", "dist/server/entry.mjs"]'),
  },
  {
    id: "angular",
    group: "Node.js",
    label: "Angular SSR",
    content: nodeBuilt("", ["COPY --from=build /app ./"], '["sh", "-c", "exec node dist/*/server/server.mjs"]'),
  },
  {
    id: "bun",
    group: "Bun",
    label: "Bun (bun run start)",
    content: lines(
      "FROM oven/bun:1-alpine",
      "WORKDIR /app",
      "COPY . .",
      "RUN if [ -f bun.lock ] || [ -f bun.lockb ]; then bun install --frozen-lockfile; else bun install; fi",
      withEnv("if grep -q \"\\\"build\\\"\" package.json; then bun run build; fi"),
      "ENV NODE_ENV=production PORT=3000",
      "EXPOSE 3000",
      'CMD ["bun", "run", "start"]',
    ),
  },
  {
    id: "elysia",
    group: "Bun",
    label: "Elysia",
    content: lines(
      "FROM oven/bun:1-alpine",
      "WORKDIR /app",
      "COPY . .",
      "RUN if [ -f bun.lock ] || [ -f bun.lockb ]; then bun install --frozen-lockfile --production; else bun install --production; fi",
      "ENV NODE_ENV=production PORT=3000",
      "EXPOSE 3000",
      'CMD ["bun", "run", "src/index.ts"]',
    ),
  },
  {
    id: "fastapi",
    group: "Python",
    label: "FastAPI",
    content: pythonApp("uvicorn", `${asgiModule}; exec uvicorn $M --host 0.0.0.0 --port $PORT --proxy-headers`),
  },
  {
    id: "litestar",
    group: "Python",
    label: "Litestar",
    content: pythonApp("uvicorn", `${asgiModule}; exec uvicorn $M --host 0.0.0.0 --port $PORT --proxy-headers`),
  },
  {
    id: "flask",
    group: "Python",
    label: "Flask",
    content: pythonApp("gunicorn", "if [ -f wsgi.py ]; then M=wsgi:app; elif [ -f app.py ]; then M=app:app; else M=main:app; fi; exec gunicorn $M --bind 0.0.0.0:$PORT --workers 2"),
  },
  {
    id: "django",
    group: "Python",
    label: "Django",
    content: pythonApp(
      "gunicorn",
      "python manage.py migrate --noinput && exec gunicorn $(dirname $(ls */wsgi.py | head -n1)).wsgi --bind 0.0.0.0:$PORT --workers 2",
      [withEnv("python manage.py collectstatic --noinput || echo collectstatic skipped")],
    ),
  },
  {
    id: "streamlit",
    group: "Python",
    label: "Streamlit",
    content: pythonApp("streamlit", "exec streamlit run $(ls streamlit_app.py app.py main.py 2>/dev/null | head -n1) --server.port $PORT --server.address 0.0.0.0 --server.headless true"),
  },
  {
    id: "rails",
    group: "Ruby",
    label: "Ruby on Rails",
    content: lines(
      "FROM ruby:3.4-slim",
      "WORKDIR /app",
      "RUN apt-get update && apt-get install -y --no-install-recommends build-essential git pkg-config libpq-dev libyaml-dev && rm -rf /var/lib/apt/lists/*",
      "ENV RAILS_ENV=production BUNDLE_WITHOUT=development:test RAILS_LOG_TO_STDOUT=1 RAILS_SERVE_STATIC_FILES=1 PORT=3000",
      "COPY . .",
      "RUN bundle install",
      withEnv("if grep -qE \"^ +(propshaft|sprockets) \" Gemfile.lock; then SECRET_KEY_BASE_DUMMY=1 bundle exec rails assets:precompile; fi"),
      "EXPOSE 3000",
      'CMD ["sh", "-c", "if [ -f config/database.yml ]; then bundle exec rails db:prepare; fi && exec bundle exec rails server -b 0.0.0.0 -p $PORT"]',
    ),
  },
  {
    id: "ruby",
    group: "Ruby",
    label: "Sinatra / Rack",
    content: lines(
      "FROM ruby:3.4-slim",
      "WORKDIR /app",
      "RUN apt-get update && apt-get install -y --no-install-recommends build-essential git && rm -rf /var/lib/apt/lists/*",
      "ENV RACK_ENV=production APP_ENV=production BUNDLE_WITHOUT=development:test PORT=3000",
      "COPY . .",
      "RUN bundle install",
      "EXPOSE 3000",
      'CMD ["sh", "-c", "if bundle exec puma --version >/dev/null 2>&1; then exec bundle exec puma -b tcp://0.0.0.0:$PORT; else exec bundle exec rackup -o 0.0.0.0 -p $PORT; fi"]',
    ),
  },
  {
    id: "laravel",
    group: "PHP",
    label: "Laravel",
    content: lines(
      ...phpBase("pdo_pgsql pdo_mysql zip intl bcmath", "libzip-dev libpq-dev libicu-dev").map((line, index) => {
        if (index === 0) {
          return `${line} AS app`;
        }
        return line;
      }),
      "COPY . .",
      `RUN mkdir -p storage/framework/cache/data storage/framework/sessions storage/framework/views storage/logs bootstrap/cache && ${composerInstall}`,
      "",
      `FROM ${NODE_IMAGE} AS assets`,
      "WORKDIR /app",
      "COPY --from=app /app ./",
      withEnv("if [ -f package.json ]; then if [ -f package-lock.json ]; then npm ci; else npm install; fi && npm run build; fi; mkdir -p public/build"),
      "",
      "FROM app",
      "COPY --from=assets /app/public/build ./public/build",
      "ENV PORT=3000 PHP_CLI_SERVER_WORKERS=4 LOG_CHANNEL=stderr",
      "EXPOSE 3000",
      'CMD ["sh", "-c", "exec php artisan serve --host=0.0.0.0 --port=$PORT"]',
    ),
  },
  {
    id: "symfony",
    group: "PHP",
    label: "Symfony",
    content: lines(
      ...phpBase("pdo_pgsql pdo_mysql zip intl opcache", "libzip-dev libpq-dev libicu-dev"),
      "ENV APP_ENV=prod APP_DEBUG=0 PORT=3000 PHP_CLI_SERVER_WORKERS=4",
      "COPY . .",
      "RUN touch .env",
      withEnv(`${composerInstall} && if php bin/console list asset-map >/dev/null 2>&1; then php bin/console asset-map:compile; fi`),
      "EXPOSE 3000",
      'CMD ["sh", "-c", "exec php -S 0.0.0.0:$PORT -t public"]',
    ),
  },
  {
    id: "codeigniter",
    group: "PHP",
    label: "CodeIgniter",
    content: lines(
      ...phpBase("pdo_pgsql pgsql mysqli zip intl", "libzip-dev libpq-dev libicu-dev"),
      "ENV CI_ENVIRONMENT=production PORT=3000",
      "COPY . .",
      `RUN ${composerInstall}`,
      "EXPOSE 3000",
      'CMD ["sh", "-c", "exec php spark serve --host 0.0.0.0 --port $PORT"]',
    ),
  },
  {
    id: "php",
    group: "PHP",
    label: "PHP (built-in server)",
    content: lines(
      ...phpBase("pdo_pgsql pdo_mysql zip", "libzip-dev libpq-dev"),
      "ENV PORT=3000 PHP_CLI_SERVER_WORKERS=4",
      "COPY . .",
      `RUN if [ -f composer.json ]; then ${composerInstall}; fi`,
      "EXPOSE 3000",
      'CMD ["sh", "-c", "if [ -d public ]; then DOCROOT=public; else DOCROOT=.; fi; exec php -S 0.0.0.0:$PORT -t $DOCROOT"]',
    ),
  },
  {
    id: "go",
    group: "Go",
    label: "Go (net/http)",
    content: goApp,
  },
  {
    id: "gin",
    group: "Go",
    label: "Gin",
    content: goApp,
  },
  {
    id: "echo",
    group: "Go",
    label: "Echo",
    content: goApp,
  },
  {
    id: "fiber",
    group: "Go",
    label: "Fiber",
    content: goApp,
  },
  {
    id: "axum",
    group: "Rust",
    label: "Axum",
    content: rustApp,
  },
  {
    id: "actix",
    group: "Rust",
    label: "Actix Web",
    content: rustApp,
  },
  {
    id: "rocket",
    group: "Rust",
    label: "Rocket",
    content: rustApp,
  },
  {
    id: "rust",
    group: "Rust",
    label: "Rust (any binary)",
    content: rustApp,
  },
  {
    id: "zig",
    group: "Zig",
    label: "Zig",
    content: lines(
      "FROM debian:bookworm-slim AS build",
      "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils git && rm -rf /var/lib/apt/lists/*",
      'RUN ARCH="$(uname -m)" && FILE="zig-${ARCH}-linux-0.17.1.tar.xz" && \\',
      '    for URL in "https://zig.squirl.dev/${FILE}" "https://pkg.machengine.org/zig/${FILE}" "https://ziglang.org/download/0.17.1/${FILE}"; do \\',
      '      curl -fsSL --speed-limit 200000 --speed-time 20 -o /tmp/zig.tar.xz "$URL" && break; \\',
      "    done && \\",
      "    tar -xJf /tmp/zig.tar.xz -C /opt && rm /tmp/zig.tar.xz && \\",
      '    ln -s "/opt/zig-${ARCH}-linux-0.17.1/zig" /usr/local/bin/zig',
      "WORKDIR /src",
      "COPY . .",
      withEnv("zig build --release=fast -Dcpu=baseline && mkdir -p /out && cp -r zig-out/. /out/ && mv /out/bin/* /out/app && rmdir /out/bin"),
      "",
      "FROM debian:bookworm-slim",
      "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*",
      "WORKDIR /app",
      "COPY --from=build /out/ /app/",
      "EXPOSE 3000",
      'CMD ["/app/app"]',
    ),
  },
  {
    id: "vite",
    group: "Static",
    label: "Vite SPA (React, Vue, Svelte)",
    content: nodeStatic("cp -r dist/. /site/", spaConfig),
  },
  {
    id: "angular-spa",
    group: "Static",
    label: "Angular SPA",
    content: nodeStatic('OUT="$(ls -d dist/*/browser 2>/dev/null | head -n1)" && if [ -z "$OUT" ]; then OUT="$(ls -d dist/*/ | head -n1)"; fi && cp -r "$OUT"/. /site/', spaConfig),
  },
  {
    id: "astro-static",
    group: "Static",
    label: "Astro (static)",
    content: nodeStatic("cp -r dist/. /site/", siteConfig),
  },
  {
    id: "docusaurus",
    group: "Static",
    label: "Docusaurus",
    content: nodeStatic("cp -r build/. /site/", siteConfig),
  },
  {
    id: "gatsby",
    group: "Static",
    label: "Gatsby",
    content: nodeStatic("cp -r public/. /site/", siteConfig),
  },
  {
    id: "hugo",
    group: "Static",
    label: "Hugo",
    content: lines(
      "FROM debian:bookworm-slim AS build",
      "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git libstdc++6 && rm -rf /var/lib/apt/lists/*",
      "RUN ARCH=\"$(dpkg --print-architecture)\" && VERSION=\"$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/gohugoio/hugo/releases/latest | sed 's#.*/v##')\" && \\",
      '    curl -fsSL -o /tmp/hugo.tar.gz "https://github.com/gohugoio/hugo/releases/download/v${VERSION}/hugo_extended_${VERSION}_linux-${ARCH}.tar.gz" && \\',
      "    tar -xzf /tmp/hugo.tar.gz -C /usr/local/bin hugo && rm /tmp/hugo.tar.gz",
      "WORKDIR /src",
      "COPY . .",
      withEnv("hugo --minify --gc --destination /site"),
      "",
      `FROM ${NGINX_IMAGE}`,
      "COPY --from=build /site /usr/share/nginx/html",
      siteConfig,
      "EXPOSE 3000",
    ),
  },
  {
    id: "static",
    group: "Static",
    label: "Plain HTML",
    content: lines(`FROM ${NGINX_IMAGE}`, "COPY . /usr/share/nginx/html", siteConfig, "EXPOSE 3000"),
  },
];

export type DockerfileTemplateId = (typeof DOCKERFILE_TEMPLATES)[number]["id"];
