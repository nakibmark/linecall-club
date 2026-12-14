import { describe, expect, it } from "vitest";
import { appUrl } from "@/lib/messaging/notify";

const vercel = {
  VERCEL_PROJECT_PRODUCTION_URL: "sample-tennis.vercel.app",
  VERCEL_BRANCH_URL: "sample-tennis-git-feature-team.vercel.app",
  VERCEL_URL: "courtcall-abc123-team.vercel.app",
};

describe("appUrl", () => {
  it("uses localhost when nothing is set", () => {
    expect(appUrl({})).toBe("http://localhost:3000");
  });

  it("uses the production domain in production", () => {
    expect(appUrl({ ...vercel, VERCEL_ENV: "production" })).toBe("https://sample-tennis.vercel.app");
  });

  it("keeps preview links on the preview, preferring the branch URL", () => {
    expect(appUrl({ ...vercel, VERCEL_ENV: "preview" })).toBe("https://sample-tennis-git-feature-team.vercel.app");
    expect(appUrl({ ...vercel, VERCEL_ENV: "preview", VERCEL_BRANCH_URL: undefined })).toBe(
      "https://courtcall-abc123-team.vercel.app",
    );
  });

  it("lets APP_URL override, without a trailing slash", () => {
    expect(appUrl({ ...vercel, VERCEL_ENV: "preview", APP_URL: "https://courtcall.example/" })).toBe(
      "https://courtcall.example",
    );
  });

  it("ignores an empty APP_URL", () => {
    expect(appUrl({ ...vercel, VERCEL_ENV: "production", APP_URL: "" })).toBe("https://sample-tennis.vercel.app");
  });
});
