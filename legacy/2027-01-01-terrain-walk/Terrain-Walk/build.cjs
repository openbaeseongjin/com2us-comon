const fs = require("fs"),
  path = require("path");
const base = process.env.MODULES || path.resolve("node_modules");
const app = require(path.resolve(base, "esbuild")).buildSync({
  entryPoints: ["main.js"],
  bundle: true,
  write: false,
  format: "iife",
  nodePaths: [base],
  minify: true,
  target: "es2021",
  legalComments: "inline",
});
const notice = fs.readFileSync(path.resolve(base, "three/LICENSE"), "utf8");
fs.writeFileSync(
  "../Terrain-Walk.html",
  fs
    .readFileSync("shell.html", "utf8")
    .replace(
      "/*APP*/",
      () => app.outputFiles[0].text + "\n/* " + notice + " */",
    ),
);
