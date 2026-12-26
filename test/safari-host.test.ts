import { expect, it } from "vitest";
import { requireSafariDesktop } from "./runtime/safari-host";

it("requires a dedicated desktop even for direct Safari runs and local CI shells", () => {
  expect(() => requireSafariDesktop({})).toThrow("Mac mini");
  expect(() => requireSafariDesktop({ CI: "true", BROWSER: "safari", LINECALL_SAFARI_DESKTOP: "0" })).toThrow("visible desktop");
  expect(() => requireSafariDesktop({ LINECALL_SAFARI_DESKTOP: "1" })).not.toThrow();
});
