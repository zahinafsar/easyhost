import { createHighlighterCoreSync } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import bash from "shiki/langs/bash.mjs";
import css from "shiki/langs/css.mjs";
import docker from "shiki/langs/docker.mjs";
import dotenv from "shiki/langs/dotenv.mjs";
import go from "shiki/langs/go.mjs";
import html from "shiki/langs/html.mjs";
import ini from "shiki/langs/ini.mjs";
import javascript from "shiki/langs/javascript.mjs";
import json from "shiki/langs/json.mjs";
import jsx from "shiki/langs/jsx.mjs";
import php from "shiki/langs/php.mjs";
import powershell from "shiki/langs/powershell.mjs";
import prisma from "shiki/langs/prisma.mjs";
import python from "shiki/langs/python.mjs";
import ruby from "shiki/langs/ruby.mjs";
import rust from "shiki/langs/rust.mjs";
import sql from "shiki/langs/sql.mjs";
import svelte from "shiki/langs/svelte.mjs";
import toml from "shiki/langs/toml.mjs";
import tsx from "shiki/langs/tsx.mjs";
import typescript from "shiki/langs/typescript.mjs";
import vue from "shiki/langs/vue.mjs";
import yaml from "shiki/langs/yaml.mjs";
import zig from "shiki/langs/zig.mjs";
import githubDark from "shiki/themes/github-dark.mjs";
import githubLight from "shiki/themes/github-light.mjs";

const highlighter = createHighlighterCoreSync({
  themes: [githubLight, githubDark],
  langs: [bash, css, docker, dotenv, go, html, ini, javascript, json, jsx, php, powershell, prisma, python, ruby, rust, sql, svelte, toml, tsx, typescript, vue, yaml, zig],
  engine: createJavaScriptRegexEngine(),
});

const EXTENSIONS = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  json: "json",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  zig: "zig",
  php: "php",
  toml: "toml",
  yaml: "yaml",
  yml: "yaml",
  sh: "bash",
  ps1: "powershell",
  sql: "sql",
  prisma: "prisma",
  svelte: "svelte",
  vue: "vue",
  html: "html",
  css: "css",
  conf: "ini",
  ini: "ini",
  astro: "html",
};

const PLAIN_FILES = new Set([".dockerignore", ".gitignore", "Procfile", "requirements.txt", "go.mod", "Gemfile"]);

export const languageFor = (label = "") => {
  const name = label.trim().split("/").pop();
  if (!name) {
    return "bash";
  }
  if (/powershell/i.test(name)) {
    return "powershell";
  }
  if (name.startsWith("Dockerfile")) {
    return "docker";
  }
  if (name.startsWith(".env")) {
    return "dotenv";
  }
  if (name === "Gemfile") {
    return "ruby";
  }
  if (PLAIN_FILES.has(name)) {
    return "text";
  }
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const language = EXTENSIONS[name.slice(dot + 1).toLowerCase()];
    if (language) {
      return language;
    }
    return "text";
  }
  return "bash";
};

const escapeHtml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export const highlight = (code, language = "bash") => {
  if (language === "text") {
    return escapeHtml(code);
  }
  const { tokens } = highlighter.codeToTokens(code, { lang: language, themes: { light: "github-light", dark: "github-dark" }, defaultColor: false });
  return tokens
    .map((line) => {
      return line
        .map((token) => {
          const style = Object.entries(token.htmlStyle ?? {})
            .map(([key, value]) => `${key}:${value}`)
            .join(";");
          if (!style) {
            return escapeHtml(token.content);
          }
          return `<span style="${style}">${escapeHtml(token.content)}</span>`;
        })
        .join("");
    })
    .join("\n");
};
