import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["main.js", "main.js.map", "node_modules/**", "sql-wasm.wasm", "styles.css"],
  },
  ...tseslint.configs.recommended,
);
