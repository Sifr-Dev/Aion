import { execFileSync } from "node:child_process";
const out = execFileSync("node", ["src/index.js", "--version"], { encoding: "utf8" });