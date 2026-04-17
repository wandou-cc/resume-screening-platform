import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
	globalIgnores(["dist/**", "out/**", "build/**", "node_modules/**"])
]);
