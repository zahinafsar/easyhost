export const INSTALL_METHODS = [
  { id: "npm", label: "npm", icon: "logo-npm", install: "npm i -g ezhst" },
  { id: "macos", label: "macOS", icon: "logo-apple", install: "curl -fsSL https://reverhost.com/install.sh | sh" },
  { id: "linux", label: "Linux", icon: "logo-linux", install: "curl -fsSL https://reverhost.com/install.sh | sh" },
  { id: "windows", label: "Windows", icon: "logo-windows", install: "irm https://reverhost.com/install.ps1 | iex" },
];

export const DEFAULT_INSTALL_METHOD = "npm";

export const usesCli = (code) => /(^|\n)ezhst /.test(code);

export const cliVariant = (code, method) => {
  if (method !== "windows") {
    return code;
  }
  return code.replace(/^(\s*)EZHST_TOKEN=(\S+) ezhst/gm, (_match, indent, token) => {
    return `${indent}$env:EZHST_TOKEN="${token}"; ezhst`;
  });
};

export const installLines = (code, method) => {
  const entry = INSTALL_METHODS.find((item) => item.id === method);
  return [entry.install, cliVariant(code, method)];
};
