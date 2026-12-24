import { fixupPluginRules } from "@eslint/compat";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";
import base from "./base.js";

const reactPlugin = fixupPluginRules(react);

export default tseslint.config(...base, {
  plugins: { react: reactPlugin, "react-hooks": reactHooks },
  settings: { react: { version: "detect" } },
  rules: {
    ...react.configs.recommended.rules,
    ...react.configs["jsx-runtime"].rules,
    ...reactHooks.configs.recommended.rules,
    "react/prop-types": "off",
  },
});
