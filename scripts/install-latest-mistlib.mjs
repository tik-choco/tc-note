// Used by .github/workflows/deploy.yml. Upgrades the mistlib engine and web
// wrapper to npm's `latest` only when that is NEWER than the versions pinned in
// package-lock.json, without touching the package files.
//
// Why the guard: the pins are sometimes pre-releases ahead of `latest` (e.g.
// mistlib-web 0.3.1-beta.5 / mistlib 0.7.3-beta.6 while `latest` is still 0.3.0
// / 0.7.1). Blindly installing `latest` then *downgraded* the engine to one that
// rejects our signaling config (`mode: "nostr_auto"`), so MistNode.init() failed
// and every note save on the public site showed "Couldn't save".
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isNewer } from "./semverCompare.mjs";

const WRAPPER = "@tik-choco/mistlib-web";
const ENGINE = "@tik-choco/mistlib";

const installed = (name) =>
  JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8")).version;
const npmView = (spec, field) =>
  execFileSync("npm", ["view", spec, field], { encoding: "utf8" }).trim();

const current = { wrapper: installed(WRAPPER), engine: installed(ENGINE) };
let latestWrapper = "";
let peerEngine = "";
try {
  latestWrapper = npmView(`${WRAPPER}@latest`, "version");
  peerEngine = npmView(`${WRAPPER}@latest`, `peerDependencies.${ENGINE}`);
} catch (error) {
  console.warn(`Could not query npm for the latest mistlib; keeping the pins. ${error}`);
}

if (latestWrapper && peerEngine && isNewer(latestWrapper, current.wrapper) && !isNewer(current.engine, peerEngine)) {
  console.log(`Upgrading ${WRAPPER} ${current.wrapper} -> ${latestWrapper}, ${ENGINE} ${current.engine} -> ${peerEngine}`);
  execFileSync("npm", ["install", "--no-save", `${WRAPPER}@${latestWrapper}`, `${ENGINE}@${peerEngine}`], { stdio: "inherit" });
} else {
  console.log(`Keeping pinned mistlib (latest ${WRAPPER}=${latestWrapper || "?"} engine=${peerEngine || "?"} is not newer than the pins).`);
}

for (const name of [ENGINE, WRAPPER]) console.log(name, installed(name));
