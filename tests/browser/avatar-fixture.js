import assert from "node:assert/strict";
import { modelBytes } from "../../web/avatar/model.js";
import { withFetch } from "./source.js";

export const AVATAR_PIN = {
  url: "https://fixture.invalid/model.vrm",
  sha256: "0".repeat(64),
  bytes: 11,
};

/// The error the real avatar loader raises for `respond`. The classes that
/// decide whether Start recovers are private to model.js, so a test gets one
/// by failing a download.
export function avatarDownloadFailure(respond, deadline) {
  return withFetch(respond, () =>
    modelBytes(AVATAR_PIN, null, deadline).then(
      () => assert.fail("the download must fail"),
      (error) => error,
    ),
  );
}
