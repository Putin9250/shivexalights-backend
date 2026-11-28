import { randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { adminScryptOptions } from "../security.js";

const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
if (password.length < 8 || password.length > 16) {
  console.error("Use a new password between 8 and 16 characters.");
  process.exitCode = 1;
} else {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, adminScryptOptions);
  console.log(salt.toString("hex") + ":" + hash.toString("hex"));
}
