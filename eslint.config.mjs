import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const config = [
  ...nextVitals,
  ...nextTs,
  {
    // react is a sandbox dependency, not a root one, so "detect" cannot find it.
    settings: { next: { rootDir: "sandbox/" }, react: { version: "19.3" } },
  },
  {
    ignores: ["**/node_modules/**", "**/.next/**", "**/next-env.d.ts", "**/coverage/**"],
  },
];

export default config;
