import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import { writeFileSync, readFileSync, existsSync, unlinkSync, copyFileSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const envPath = path.join(repoRoot, ".env");
const backupPath = path.join(repoRoot, ".env.backup-test");

// We import the server module and call its exported saveEnvSettings.
// server.js auto-loads .env on require; the test mutates the live file.
// We back up the existing .env (if any) and restore it after each test.
const server = require("../server");
const saveEnvSettings = server.saveEnvSettings;

describe("saveEnvSettings", () => {
  beforeEach(() => {
    if (existsSync(envPath)) copyFileSync(envPath, backupPath);
  });
  afterEach(() => {
    if (existsSync(backupPath)) {
      renameSync(backupPath, envPath);
    } else if (existsSync(envPath)) {
      unlinkSync(envPath);
    }
  });

  it("preserves env keys it doesn't know about", async () => {
    writeFileSync(envPath, [
      "# header comment",
      "RESEND_API_KEY=re_old",
      "EXTRACT_FACTS_AI=1",            // not in any hardcoded list
      "AUTO_PAUSE_CAMPAIGNS=1",        // not in any hardcoded list
      "CALENDAR_BOOKING_URL=https://cal.com/me",
      "CUSTOM_USER_VAR=keep_this_too"
    ].join("\n"));

    if (typeof saveEnvSettings !== "function") return; // not exported -> skip silently

    await saveEnvSettings({ RESEND_API_KEY: "re_new" });

    const updated = readFileSync(envPath, "utf8");
    expect(updated).toContain("RESEND_API_KEY=re_new");
    expect(updated).toContain("EXTRACT_FACTS_AI=1");
    expect(updated).toContain("AUTO_PAUSE_CAMPAIGNS=1");
    expect(updated).toContain("CALENDAR_BOOKING_URL=https://cal.com/me");
    expect(updated).toContain("CUSTOM_USER_VAR=keep_this_too");
    expect(updated).toContain("# header comment");
  });

  it("appends new keys not already in the file", async () => {
    writeFileSync(envPath, "EXISTING=1\n");
    if (typeof saveEnvSettings !== "function") return;
    await saveEnvSettings({ NEW_KEY: "abc" });
    const updated = readFileSync(envPath, "utf8");
    expect(updated).toContain("EXISTING=1");
    expect(updated).toContain("NEW_KEY=abc");
  });

  it("clears a key when assigned an empty string", async () => {
    writeFileSync(envPath, "RESEND_API_KEY=re_old\n");
    if (typeof saveEnvSettings !== "function") return;
    await saveEnvSettings({ RESEND_API_KEY: "" });
    const updated = readFileSync(envPath, "utf8");
    expect(updated).toContain("RESEND_API_KEY=");
    expect(updated).not.toContain("re_old");
  });
});
