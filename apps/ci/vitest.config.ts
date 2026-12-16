import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "ci",
    include: ["test/**/*.test.ts"],
    // These tests run real git in a temporary repository. On Windows each git call can take a
    // second or more (antivirus scans new files), so the defaults of 5 and 10 seconds are too short.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
