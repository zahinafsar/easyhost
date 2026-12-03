export const INSTALL_METHODS = [
  { id: "macos", label: "macOS", icon: "logo-apple", install: "curl -fsSL https://reverhost.com/install.sh | sh" },
  { id: "linux", label: "Linux", icon: "logo-linux", install: "curl -fsSL https://reverhost.com/install.sh | sh" },
  { id: "windows", label: "Windows", icon: "logo-windows", install: "irm https://reverhost.com/install.ps1 | iex" },
];

export const DEFAULT_INSTALL_METHOD = "macos";

export const usesCli = (code) => /(^|\n)rever /.test(code);

export const cliVariant = (code, method) => {
  if (method !== "windows") {
    return code;
  }
  return code.replace(/^(\s*)REVER_TOKEN=(\S+) rever/gm, (_match, indent, token) => {
    return `${indent}$env:REVER_TOKEN="${token}"; rever`;
  });
};

export const installLines = (code, method) => {
  const entry = INSTALL_METHODS.find((item) => item.id === method);
  return [entry.install, cliVariant(code, method)];
};
