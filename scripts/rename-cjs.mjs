import fs from "node:fs";
import path from "node:path";

const dir = path.resolve("dist-electron");
if (fs.existsSync(dir)) {
  // Rewrite local require("./foo") -> require("./foo.cjs") and rename .js -> .cjs
  const jsFiles = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
  for (const file of jsFiles) {
    const full = path.join(dir, file);
    let content = fs.readFileSync(full, "utf8");
    content = content.replace(/require\((['"])(\.\/[^'"]+?)(?<!\.cjs)\1\)/g, 'require($1$2.cjs$1)');
    const cjsPath = full.replace(/\.js$/, ".cjs");
    fs.writeFileSync(cjsPath, content, "utf8");
    fs.unlinkSync(full);
  }
}
