import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "bytecode",
    include: ["test/**/*.test.ts"],
  },
});
