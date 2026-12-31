/**
 * Build wheels for the vendored OpenHands packages (CAPA-019).
 *
 * The packaged app launches its backends with
 * `uvx --reinstall --from <install>/resources/app/vendor/<pkg>`. A
 * directory source makes setuptools write `<pkg>.egg-info/` inside the
 * install tree on EVERY launch — which fails when the user installed to
 * a protected location (C:\Program Files). Shipping wheels means uv
 * installs without building and the install dir is never written to.
 *
 * Output: vendor/dist/*.whl — picked up by the vendor files filter in
 * electron-builder.config.mjs and consumed by buildAgentServerCommand()
 * (dev-safe.mjs) and buildAutomationCommand() (dev-with-automation.mjs),
 * which prefer wheels and fall back to the source dirs in dev.
 *
 * Run: node scripts/build-vendor-wheels.mjs   (wired into build:desktop)
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendorRoot = join(root, "vendor");
const distDir = join(vendorRoot, "dist");

const PACKAGES = [
  "openhands-sdk",
  "openhands-tools",
  "openhands-workspace",
  "openhands-agent-server",
  "openhands-automation",
];

// Prefer the same bundled uv the app ships (downloaded by download-uv.mjs)
// so wheel builds and runtime installs use one toolchain version.
const uvName = process.platform === "win32" ? "uv.exe" : "uv";
const bundledUv = join(root, "resources", "bin", uvName);
const uv = existsSync(bundledUv) ? bundledUv : uvName;

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

for (const pkg of PACKAGES) {
  const pkgDir = join(vendorRoot, pkg);
  if (!existsSync(join(pkgDir, "pyproject.toml"))) {
    console.error(`[vendor-wheels] missing pyproject.toml for ${pkg}`);
    process.exit(1);
  }
  console.log(`[vendor-wheels] building ${pkg}...`);
  const res = spawnSync(
    uv,
    ["build", "--wheel", "--out-dir", distDir, pkgDir],
    { stdio: "inherit" },
  );
  if (res.status !== 0) {
    console.error(`[vendor-wheels] uv build failed for ${pkg}`);
    process.exit(res.status ?? 1);
  }
}

const wheels = readdirSync(distDir).filter((f) => f.endsWith(".whl"));
for (const pkg of PACKAGES) {
  const prefix = `${pkg.replace(/-/g, "_")}-`;
  if (!wheels.some((w) => w.startsWith(prefix))) {
    console.error(`[vendor-wheels] no wheel produced for ${pkg}`);
    process.exit(1);
  }
}
console.log(`[vendor-wheels] OK — ${wheels.length} wheels in vendor/dist:`);
for (const w of wheels.sort()) console.log(`  ${w}`);
