const path = require("path");

/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  rootDir: __dirname,
  preset: "ts-jest",
  testEnvironment: "node",
  roots: ["<rootDir>/services/api/src"],
  testMatch: ["**/__tests__/**/*.test.ts"],
  transform: {
    "^.+\\.tsx?$": ["ts-jest", { tsconfig: path.join(__dirname, "tsconfig.test.json") }],
  },
  moduleFileExtensions: ["ts", "tsx", "js", "json"],
  clearMocks: true,
  setupFiles: ["<rootDir>/jest.env.js"],
  // First-request tests (401 fast-rejects) blow the 5s default under parallel
  // workers on a loaded machine; CI and isolated runs pass in <4s. 15s keeps
  // local full-suite runs honest without masking real hangs.
  testTimeout: 15000,
};
