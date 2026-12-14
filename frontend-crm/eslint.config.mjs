// @ts-check

import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // `scripts/`: herramientas de Node fuera del proyecto TypeScript (p. ej. el detector de desbordes).
  { ignores: ["dist/**", "coverage/**", "node_modules/**", "*.config.mjs", "scripts/**"] },
  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // Se declaran los dos proyectos: la aplicación excluye los .spec.ts
        // (los compila tsconfig.spec.json, que es el que trae los tipos de
        // Jasmine), así que con projectService a secas el linter no
        // encontraría las pruebas.
        project: ["./tsconfig.json", "./tsconfig.spec.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/prefer-nullish-coalescing": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
    },
  }
);
