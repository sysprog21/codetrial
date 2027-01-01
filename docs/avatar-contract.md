# Avatar contract

Jim's browser-rendered avatar. Presentation only: Gemini Live, LiveKit audio and
transcription, barge-in, and interviewer behavior are unchanged by anything here.
No rendered frame is published as a LiveKit track, sent to the server, or stored.

Related documents: [third-party notices](../THIRD-PARTY-NOTICES.md) for library
licenses; the [model license record](../web/vendor/avatar/LICENSE-jim-vrm.txt)
for the model's grant and attribution; `web/vendor/avatar/README.md` for
reproducible bundle sources.

## Status

Shipping. The renderer, behavior mapping, and fallback are in the repo. The
models are not: the browser fetches the selected model from its commit-pinned
URL. The repo carries a closed registry of IDs, labels, URL/hash pairs and
license records in `web/avatar/model.js`.

### Supported appearances

The preflight offers `jim` (Jim's original Seed-san appearance, the default)
and `jim-business-male-04` (Rocketbox-derived Jim). Both represent the same
interviewer. The labels describe a younger engineer (default) and a middle-aged
senior engineer. Appearance and voice remain independent. A hint below
the appearance selector suggests Puck for the original appearance and Charon
for Rocketbox. Changing appearance updates this advice only; it never changes
the voice selection, including Default or Random, or the operator's configured
voice.

Opening the audio check fetches the selected model's bytes and renderer module
in parallel when CSS permits the avatar to be shown. After the bytes pass their
size and SHA-256 checks, it builds WebGL, parses the model and draws one covered
warmup frame. The warmup uses zero animation delta without starting the live
renderer clock. There is no continuous render loop during preflight. Preparation and startup
share `avatarDisplayable()` in `web/avatar/stage.js`, so a hidden compact layout
starts neither download nor renderer. Changing appearance while displayable
cancels the old preparation and starts the new one; a completed download remains
eligible for the supported-model cache. The stage coordinates prefetch selection
and cancellation with the renderer it owns. During preflight, its existing
width observer also watches this CSS display state: becoming displayable
prepares the current choice, and becoming hidden releases its download and
model without deleting supported cache entries. Start
unsubscribes before recording setup and preserves its selected preparation; a
failed setup resumes observation. After setup it rechecks CSS display before
committing the model to the live stage. If hidden, it aborts any unconsumed
prefetch, releases its bytes and disposes the preflight model; an unfinished
parse is disposed when it settles. If Start commits a choice without a matching
prefetch while hidden, widening later loads it through the ordinary byte loader.
Start reuses the selected model or its pending preparation without downloading,
parsing or constructing a second context, even when cache storage is unavailable
or its write is still pending. Parsed source bytes are released. A slow or
failed download does not hold up the room join; the interview continues by
voice while the avatar loads or falls back to the neutral panel.
Cancelling byte preparation releases the stage immediately, even when a cache
operation has yet to settle. A late result cannot replace the current model.
Selecting a model whose preparation was aborted, including by its deadline,
starts a new download and builds the preview again.
Ending the interview cancels any queued avatar download and releases its
prepared bytes. An actual page unload stops prefetching. A page kept in the
browser's back-forward cache retains its prefetch for restoration. A first-draw failure releases the
model and leaves the neutral fallback.
An import cannot be cancelled, and the browser's glTF parser cannot be forced to
settle. Replaced parses are therefore allowed to finish and disposed before a
replacement allocates WebGL. Start never waits for that work to join the room.

The Start action commits and locks the appearance before awaiting local
recording setup. A setup failure that returns to preflight unlocks the choice.
Hide/Show and a stage that becomes wide enough later retain the committed ID.
There is no in-interview model switch, upload or caller-provided URL.

The registry owns the URL, SHA-256 and byte count as one immutable descriptor.
Only an ID crosses the replay boundary; an unknown ID is not a model source. Neither
model selection nor model loading changes Gemini input, voice, assessment or
the token endpoint's metadata.

The supported artifact sizes are checked against each descriptor and the download
ceiling by the offline model tests:

| Model ID | Size |
|---|---|
| `jim` | 10,917,800 bytes |
| `jim-business-male-04` | 3,524,024 bytes |

The Rocketbox model is VRM 1.0, 6,147 triangles, two materials
and two embedded 1024x1024 PNGs. It uses only `VRMC_vrm` and
`KHR_materials_specular`, with no compression or runtime physics. Its SHA-256
is `d78146bc5edb21fce98d31d17127a2199a276f6f60396242dd432501fd922aef`.
The source is Microsoft Rocketbox revision
`0943055db6ec570bcef9f2c8b41c9e5467c808f9`, `Business_Male_04`; the model
license record preserves all seven source hashes, the full MIT notice and
the actual embedded VRM metadata. Geometry cropping, texture/material work
and the `aa` deformation were completed offline before publishing the VRM.
The v3 artifact retains ten morph targets. Its `relaxed`/`happy` presets bind
mouth corners, cheeks and outer brows together, with reduced listening eyelid
droop; the existing state weights scale those bindings. The jaw/blink shapes
and global mouth-amplitude mapping are unchanged by this asset update.

## Original model

| Field | Value |
|---|---|
| Source | Fetched by the browser from the pinned URL in `web/avatar/model.js` |
| SHA-256 | `624d0d554bc205bbdc33e22a68a2c3c20edebb3e573011ead8878a65e5329b23` |
| Spec version | VRM 1.0 |
| Triangles | 45,058 |
| Materials | 17 |
| Texture resolution | 1024x1024 maximum |
| glTF extensions | `VRMC_vrm`, `VRMC_springBone`, `VRMC_node_constraint`, `VRMC_materials_mtoon`, `KHR_materials_unlit`, `KHR_texture_transform`, `KHR_materials_emissive_strength` |

See the [model license record](../web/vendor/avatar/LICENSE-jim-vrm.txt) for the
model's source, attribution, and license terms.

### Where this deviates from the budget, and why that was accepted

17 materials against a budget of 1 to 3, and `VRMC_springBone` physics against
"minimal physics." The model's grant is recorded in the
[model license record](../web/vendor/avatar/LICENSE-jim-vrm.txt).

Revisit the budget when a commissioned model exists, not before. If render cost
becomes a problem, measure it first.

### Requirements on any replacement

Budget for a commissioned replacement: upper body only, 1 to 3 materials, 512
to 1024 px textures, minimal physics, 5 to 15 MB.

The 5 MB planning figure is advisory. The supported Rocketbox appearance is
smaller.

`MODEL_MAX_BYTES` in `web/avatar/model.js` caps every descriptor at 15 MiB.
The browser refuses a declared `Content-Length` above the selected descriptor's
`bytes` before reading the body. It stops reading if an incoming chunk would
push the total over that size and requires the completed body to match the exact
size before hashing it.

After checking the response headers, the reader allocates one buffer of the
descriptor's size per attempt. It copies each chunk into that buffer and releases
the chunk. The stream can already have delivered the chunk that crossed the limit.
The total memory cost also includes a copy when `store` builds a `Response` on
the way to the cache. The fetch uses `LOAD_TIMEOUT_MS` as an abort deadline, which
bounds a response that keeps sending data below the ceiling.

The delivered VRM must be uncompressed glTF: no `KHR_draco_mesh_compression`,
no `KHR_texture_basisu`, no `EXT_meshopt_compression`. The vendored bundle
registers no decoder for any of them, and `GLTFLoader` rejects outright with
"no DRACOLoader instance provided" rather than degrading. This matters because
a 5 to 15 MB budget is exactly the pressure that pushes an author toward Draco
or KTX2, and discovering it at delivery time would mean re-vendoring the bundle
with three more decoders for one model. The shipped model satisfies this.

Document the replacement's source, license, attribution requirements, and
redistribution rights in the
[model license record](../web/vendor/avatar/LICENSE-jim-vrm.txt).

## Dependencies

The renderer uses the vendored bundle at `web/vendor/avatar/three-vrm.js`.
Its components, licenses, and reproducible source details are listed in
[the third-party notices](../THIRD-PARTY-NOTICES.md).

### Why a bundle instead of an import map

`@pixiv/three-vrm` and `GLTFLoader.js` import `three` by bare specifier. A
browser resolves that only through an import map, import maps cannot be loaded
from a `src` URL, and so one would have to be inlined into
`web/interview.html`. `src/web/policy.rs` sets `script-src 'self'` with no
`'unsafe-inline'` and no nonce, so an inline import map would be blocked, and
the alternative is loosening the page's script policy for a build-time
convenience. Bundling resolves the specifiers at vendor time and leaves the CSP
alone.

The same reasoning applies to `web/recording/index.html`, which renders the
avatar too: it reaches the same vendored bundle and has no import map.

## Fallback contract

`#jim-avatar` carries `data-avatar-state`, and that attribute is the contract.
`web/avatar/avatar.js` owns the value; `web/styles.css` owns the appearance.

| State | Meaning | What the candidate sees |
|---|---|---|
| `loading` | the page is asking whether a model exists | neutral panel |
| `ready` | a VRM is loaded and rendering | the canvas |
| `unavailable` | no model, no WebGL, a load failure, a load timeout, or a failed draw | neutral panel, with the reason in `#jim-avatar-note` |
| `degraded` | Jim's audio was arriving late, or the live render budget was exceeded | the box is removed and the yellow presence banner explains |
| `stopped` | the interview ended, the room was left, or the candidate hid the avatar | the box is removed when the candidate hid it; neutral panel when the interview ended or the room was left |

Only `ready` hides the neutral panel, so a state nobody has invented yet
degrades to the panel rather than to an empty box.
Returning to `loading` restores the neutral voice-only note. A previous
unavailable message applies only to the failed attempt.

Every failure lands on `unavailable`: an unreachable model, a browser with no
WebGL, bytes that miss the pin, a corrupt model, and a host that accepts the
connection and then hangs are one path, not five. `LOAD_TIMEOUT_MS` is 60000 ms.
Each network load uses it as an abort deadline, shared by its first attempt and
one ordinary retry for a transport failure, a short completed body or a digest
mismatch. The retry bypasses the browser's HTTP cache and can refresh it with
the new response. Both attempts must pass the same size and digest checks.

Each model construction has two bounded phases, starting during preflight when
the stage is displayable. Byte preparation
has `prepareTimeoutMs`, by default twice `timeoutMs` (120000 ms): enough for the
remaining prefetch and one recovery load, while also bounding stalled cache
operations. Once verified bytes are available, a separate `timeoutMs` (60000 ms)
starts before renderer setup. It covers any unfinished module import, WebGL
setup and parsing. An attempt therefore has a configured budget of up to
180000 ms. A ready preflight model has no load timer left running. Start keeps
the deadlines of a preparation already in progress rather than rebuilding it.
A transport failure is retained during preflight and permits one new live
attempt at Start, including if the failure arrives after Start. That new attempt
gets its own preparation and rendering timers. The previous 180000 ms total
from Start is not an aggregate cap across both attempts: an initial preparation
still pending at Start can use up to its remaining 120000 ms before a recovery
attempt's 180000 ms. These timers bound waiting, not an uncooperative parser's
cleanup; replacement still waits for the previous context to be released.

A timeout aborts the stage's load signal; Hide and leaving do the same. A loader
without a separate preparation callback, including the recording page, keeps
the single 60000 ms timer over its entire download and render operation.

## How the model gets there

`web/avatar/model.js` owns both halves of every supported pin, the URL and the
hash. The interview builds the selected model during the audio check and hands
that instance to the live stage at Start. Without preflight preparation, including on the
recording page, the loader downloads the selected model when rendering starts.
Start permits one fresh load when a dropped connection or an expired deadline
interrupts byte prefetching, including when the failure arrives while Start is
waiting. Each load keeps its own retry and timeout limits. The fresh load still
verifies every byte before rendering.
That is a separate file from the renderer on purpose: none of it touches
Three.js, `web/avatar/vrm.js` is the one file that does, and the split is what
lets `node --test` drive the cache branches and the pin without a browser.

Both cached and downloaded bytes must match the descriptor's exact size and
SHA-256 before rendering. Both are read through the same size ceiling, so an
oversized cached entry is refused before it is read whole. A cached entry that
fails either check is deleted and re-fetched; one that storage fails to read is
left in place and the model is downloaded. The renderer is handed the verified `ArrayBuffer`
through `GLTFLoader.parseAsync`, so no URL it could re-fetch ever reaches it.

Verified bytes come before the WebGL context. The interview warms the renderer
bundle during a displayable preflight, even if the model later fails to
download, to take that import off the post-Start path. The recording page and
other non-prefetched loads still fetch bytes before importing the renderer.

Before the context, because a timeout can request cancellation but cannot force
a stalled storage operation or an uncooperative loader to settle. A context
allocated before that await could hold one of the browser's ~16 contexts under
a neutral panel whose whole claim is that no canvas exists. A load that completes late is disposed by
`createAvatar`; one that never completes is not. `loadVrm` takes bytes rather
than a URL, so this ordering is a property of its signature and not of the
order somebody wrote two statements in.

The tempting objection is that a browser with no WebGL now pays for the
download before finding out in milliseconds that it cannot render. That is the
trade: an unreachable model is the common failure and a missing WebGL context
is the rare one.

Verification has no fallback. A browser with no `crypto.subtle`, which means an
insecure context, gets the neutral panel rather than 11 MB of unverified
third-party geometry. Storage does have one: reading `globalThis.caches` can
throw where storage is denied, `caches.open` rejects in Firefox private
browsing and `cache.put` rejects once 11 MB will not fit. All of those describe
a browser that can still download and render the model perfectly. Those failures are swallowed and cost a download next time. The
cache is named after the hash, so a model swap can never read a stale entry,
and opening it deletes superseded caches under the same prefix. All currently
supported hashes are retained, so selecting another supported model does not
evict the first one's cache.

The pinned URL is `raw.githubusercontent.com`, which is a git host and not a
CDN. It is rate limited, it answers `cache-control: max-age=300`, and a
commit-pinned path survives a force-push but not a repo rename or deletion. In
exchange the release binary is 11 MB smaller and the bytes are never
redistributed by this project. A deployment that cannot accept a third-party
runtime dependency during an interview should serve every supported model from
its own origin. Update every `url` in `SUPPORTED_MODELS` in `web/avatar/model.js`
and `AVATAR_MODEL_ORIGIN` in `src/web/policy.rs` together. The current CSP permits
one avatar origin, so all descriptors must use that origin. Serving models from
several origins would also require listing each origin in the CSP.

Keep each descriptor's `sha256` and `bytes` paired with the file served at
its URL. Update the model license record with the new artifact locations and
preserve the upstream source and license evidence. Two tests in
`tests/browser/avatar-model.test.js` check the registry: one compares every
descriptor's origin with the actual CSP setting, and the other checks full
commit pins for the shipped GitHub URLs. Both run in the `node --test` lane.
Neither fetches the asset. A pull request that changes `web/avatar/model.js`,
`web/avatar/avatar.js`, whose `LOAD_TIMEOUT_MS` bounds the download, or
`scripts/audit-avatar.mjs` also runs the scanner in the `audit` job of
`check.yml`, which downloads every descriptor's URL and checks its size and
SHA-256 with `modelBytes`, so a pin that does not match the served file, or a
deadline too short to fetch it, fails that pull request.

## Behavior

Phase 1 reads only `lk.agent.state`, the three values LiveKit already publishes:
`listening`, `thinking`, `speaking`. An unrecognized state falls back to
`listening`. `questioning`, `encouraging`, and `challenging` wait for
`src/agent.rs` to publish a documented `lk.avatar.state`; inventing them in the
browser would be the avatar guessing at the interviewer's intent.

| Constant | Value | Why |
|---|---|---|
| `ANALYSER_FFT_SIZE` | 512 | ~10.7 ms at 48 kHz |
| `ANALYSER_WINDOW` | 5 frames | smooths syllable gaps without lagging speech |
| `MOUTH_OPEN_THRESHOLD` | 0.04 | below this is room tone |
| `MOUTH_FULL_AMPLITUDE` | 0.32 | above this the jaw is already open |
| `BLINK_INTERVAL_MS` | 4200 | |
| `BLINK_DURATION_MS` | 140 | |
| `BREATH_PERIOD_MS` | 4000 | |
| `BREATH_AMPLITUDE` | 0.02 | radians of head pitch |
| `GAZE_BOUND` | 0.35 rad | |
| `HEAD_TILT_BOUND` | 0.12 rad | the head follows the eyes at a third of the travel |
| `TRANSITION_MS` | 200 | a time constant, not a deadline: ~63% applied after one, visually done at three |

Blink and breath are deterministic functions of the clock, which is the only
reason a fake-clock test can assert them exactly. A random blink interval would
look better and prove nothing.

The mouth is driven by an analyser on Jim's own track, built with
`createMediaStreamSource(new MediaStream([track.mediaStreamTrack]))`.
`createMediaElementSource` is the obvious call and the wrong one: it returns
silence for a MediaStream-backed element, so the mouth would never open and
nothing would say why. The candidate's microphone is never observed.

The analyser is built only for a track whose participant passes `isAgent`, and
torn down only for that same track. `playRemoteAudio` fires for every remote
audio track, so without the first guard the mouth followed whichever arrived
first, and without the second any other participant leaving killed lip sync for
the rest of the session.

The mouth is not eased at all. The analyser already averages `ANALYSER_WINDOW`
frames, and running that through the transition filter as well put two lags
between Jim's voice and his jaw. Only the state-driven channels, which change in
steps, are eased.

Audio drives the jaw, and the gate defaults to open. `setMouth` used to be
gated on `setSpeaking(true)` having been called, and `setSpeaking` is only ever
called from `updateAgentState`, which returns early when it cannot find the
agent participant. One stale "Waiting" pill and Jim sat through an entire
interview talking with his mouth shut, which reads to a candidate as an
interviewer they cannot converse with. Agent state may mute the mouth; it may
not be required to un-mute it. Anything that must be inferred from a channel
that can go silent belongs on the side of the default that fails visible.

The mouth closes immediately, without easing, on any of: the agent leaving the
`speaking` state, which is what barge-in looks like from here; Jim's track being
unsubscribed; the report appearing; the room being left. A jaw easing shut while
the candidate has the floor reads as Jim talking over them.

`prefers-reduced-motion: reduce` drops the blink, the breathing, and the easing
between states. It keeps the mouth, because that is a speech cue rather than
decoration.

## Interfaces

`createAvatar({ mount, loadModel, prepareModel, now, timeoutMs, prepareTimeoutMs, reducedMotion, onState })`
exposes four behavior calls, `setMouth(value)`, `setGaze(target)`,
`setExpression(state)`, and `setSpeaking(value)`, plus `frame(at)`, `warmup(at)`,
`destroy()`, `ready`, `settled`, `state()`, and `frames()` for lifecycle. There is no
generic avatar interface and no 2D adapter; add one when a second renderer
exists, not before.

`setGaze` is an override that outlives the next `setExpression`. Passing null
hands the eyes back to the agent state. `setExpression` used to reassign the
gaze from the state table, which silently discarded every `setGaze`.

`onState` fires synchronously inside the same call that writes
`data-avatar-state`. Anything deriving UI from the phase must use it rather than
the `ready` promise, which resolves a microtask later and still fires after a
`destroy()`.

`onState(next, error)` includes the load failure only for `unavailable`, so the
stage can distinguish a recoverable preflight download from other failures.

The optional `prepareModel(signal)` returns the verified bytes under the
preparation deadline. `loadModel(signal, bytes)` then runs under the rendering
deadline. Without `prepareModel`, `loadModel(signal)` runs under the single load
deadline. The live stage supplies the selected prefetch's preparation and render
callbacks; the recording page uses the single loader.

`loadModel` resolves to `{ apply(pose), warmup(pose), dispose(), frames() }`.
`warmup` is optional for injected models; the VRM renderer draws it with zero
animation delta. `createAvatar.warmup(at)` uses that draw without starting the
live clock, while `frame(at)` keeps the ordinary live update.
When either draw throws, `createAvatar` disposes the model, moves to
`unavailable` and returns null, so the live stage and the recording page stop
their loops. A failed draw is not retried.
One `apply` per
frame with the whole pose beats eight setters: the frame reaches the renderer
atomically, and a test can assert it by value. The pose is
`{ mouth, blink, gaze: {x, y}, headTilt: {x, y}, breath, expression, agentState }`,
where `expression` is a weight per preset name, every weight is in 0..1, and
every angle is inside the bounds above.

`expression` is a map rather than a `{name, weight}` pair because a single
shared weight applied the incoming preset at the outgoing one's value during a
transition, and cut the outgoing one to zero instead of fading it. Writing every
preset every frame is also what lets the renderer forget which one it set last.

The timeout races the load; it cannot cancel it. Any model the avatar does not
adopt, whether because the timeout won or because `destroy()` came first, is
disposed when it eventually arrives. Without that it keeps a WebGL context, and
a page gets about 16.

`web/avatar/vrm.js` is the only first-party file that imports Three.js, and
`tests/browser/avatar.test.js` asserts that. If `web/avatar/avatar.js` ever
imports it, the node tests stop being able to run at all.

## Placement and pose

Each descriptor in `web/avatar/model.js` owns `framingDropM`, the vertical
distance below the head bone that the camera aims at. Original Jim keeps
0.08 m; Rocketbox uses 0 m to leave room above its crown. Camera distance
remains 1.0 m and vertical field of view remains 28 degrees for both. The
ordinary and preflight loaders pass the selected descriptor's value to
`loadVrm`, including the recording page's ordinary load. Replay events carry
only the supported model ID, never caller-provided camera settings.

The avatar floats over the editor's top-right (`#jim-stage`, fixed), not in the
sidebar. The sidebar already carries the problem, timer, status pill, captions,
controls and the Meet panel; adding a face made it crowded, and the point of the
avatar is that the candidate glances at it while working, so it belongs where
their eyes already are. Its top follows the toolbar on show rather than a
constant: `interview.js` measures the bottom of the editor's toolbar, or the
whiteboard's in whiteboard mode, and keeps it in `--jim-stage-top`, re-measuring
through a `ResizeObserver`, so a toolbar that wraps to a second row moves the
stage down with it, and the toolbar's controls (Run tests in the editor, the
drawing tools at the board) stay visible at every width the avatar is shown. The
stylesheet's `4.25rem` is only the fallback before that first measurement.
While the editor is active, the floating stage lets clicks pass through
to it. The stage controls and captions take pointer events themselves.
Below 1200px wide, beside an editor panel too narrow for the avatar, or over an
expanded Example drawing, the stage turns compact: the avatar and Hide avatar
are hidden, the card is smaller so it covers less of the code and the drawing,
and the captions move to the bottom corner.

An expanded drawing that leaves no strip beside it wide enough for a readable
card, as below 1024px wide or at a large root font, docks the card instead in a
row of its own under the editor, so it covers nothing of the drawing. The page
scrolls as needed. The whole docked card takes pointer events and scrolls
on its own, with the captions first.
When the card docks or the sidebar moves above it, the page scrolls just
enough to keep a focused card control in view. Resizing the window with the
card already docked does the same.
Content changes inside the card scroll only the card. A pen stroke returns
focus to the drawing unless the volume slider in the open Audio controls
has focus. The slider keeps focus so the arrow keys still adjust the volume.
When focus moves within the page from a control to the card itself or outside
the card, the card scrolls back to the captions without changing the reader's
place inside the caption bar.
Switching tabs or windows keeps the focused control in view on return.
If Jim starts speaking in the meantime, the turn button disappears.
If that button had focus, the card shows the captions again.
Its height cap is `40dvh` or the minimum height of the caption bar plus the
card's padding and borders, whichever is greater. This keeps Jim's newest
line in view without scrolling the card. The editor leaves room for that cap
and the row reserves it even when a shorter caption replaces a long one.
This keeps the drawing still under the pointer at the end of the page.
The card floats above the ending wait so the closing captions stay readable.
During the wait the whole compact card takes pointer events so it can scroll.
The report covers the card and makes it inert. Shrinking the drawing restores
the floating card.

The default sidebar shrinks to leave the expanded drawing a 30rem editor.
When even the 17.5rem sidebar and 30rem editor cannot fit beside the
divider, the drawing stacks below the sidebar.
Expansion and focus moved off the hidden divider bring the editor into view;
ordinary resizing preserves the reader's scroll position.

Move stage switches the floating stage or card to the opposite window edge
at the same height. While docked, it moves the card between the two ends of
its row below the editor. If the card fills the row, Move stage disappears
until there is room to move again. The chosen side is preserved.
The visible label is a short "Move" with an arrow. The button shares Hide
avatar's row in a wide font, keeping the full stage at its usual height. At a
larger default font size Hide avatar wraps below it and adds a row.
The accessible name says which edge the next press goes to. A mouse click
keeps editor focus. Enter and Space keep focus on the button. Whether a tap
keeps editor focus and the on-screen keyboard on iOS Safari is untested.
The editor keeps its full width on both sides, with the caret
and scroll position unchanged: the stage floats over the code rather than
reserving room beside it, and moving it reveals what it covered. On the left it
covers part of the sidebar instead, which the candidate chose and one press
undoes. The card's width is in pixels and the sidebar's in rem, so with a small
root font and a narrow sidebar it also reaches the editor's line numbers, as it
reaches the code on the right. An expanded Example drawing gives the strip it
kept free on the right back, and keeps free on the left only the part the card
reaches past the sidebar. On a phone, the floating card spans the bottom
edge and hides the stage controls. Only that floating card adds space past
the end of the page equal to the height it covers, so the last rows and the
caret can scroll above it. A stage too tall for the window scrolls with the
page under the toolbar and adds no such room.

The side is kept across a reload in session storage, because a reload is also
how the page recovers after a crash or a dropped connection: after a reload the
stage is back on the side the candidate left it before the setup check closes,
and the button's name follows. Any other navigation clears it and starts on the
right edge, including the next interview the lobby opens in the same tab, as
does a new tab or a browser that blocks session storage. The side is layout
state only; it is not sent to the agent and does not reach the report.

Every VRM loads in a T-pose and the format ships no idle animation, so
`loadVrm` drops the upper arms once at load. This is model-independent: without
it any model stands in frame with its arms straight out. It does not help a
model whose arms are rigged props driven by `VRMC_node_constraint`, because
those constraints are applied inside `vrm.update()`, after and on top of these
rotations. Seed-san's robot arms are exactly that case, which is one more entry
in the cost column for a borrowed mascot.

### Captions

`#captions-bar` lives inside `#jim-stage`, under the avatar. It grows to fit
its text, with `max-height: min(40dvh, 20rem)`. When docked, its minimum of
three caption lines plus `0.5rem` takes precedence. The bar scrolls when a
Jim turn outgrows it. Its head, `.captions-head`, holds the "Live CC:" label
and the Unclear button and is sticky on the bar's own surface, so a bar pinned
to the end of a long turn still shows both without the candidate scrolling up.

A Jim turn is never windowed: from the first revealed character to the last,
the bar holds the whole turn so far, so a long question keeps its opening
sentence while the rest is still typing out. A completed Jim turn is displayed
in full, without `CAPTION_MAX_CHARS` truncation or an idle timeout. It stays
until the candidate's next transcribed speech or an edit that changes the code
text. Speech replaces it with the candidate's caption; a code text change hides
the bar. Clicking or focusing the editor and switching languages preserve Jim's
caption. A new Jim turn replaces the previous one. Ending the interview
(whether the candidate clicks End, the timer expires, or the agent sends
an `interview_ending` control notice before its wrap-up) retires the
active interviewer or candidate turn and any caption stream already opened
before the end, stops reveal and idle timers, and hides the bar and
Unclear button while preserving recorded Unclear marks. Jim's closing
lines still show as a new turn on the lifted stage during the evaluation
wait. Because the ending overlay opens before the wrap-up turn on an
agent-initiated end as well, the Skip button is available during Jim's
goodbye and pressing it cuts the goodbye short along with report
generation.

While a Jim turn reveals, the bar follows its newest words. Only the
candidate's scrolling changes that: scrolling up to reread stops the follow,
and scrolling back to the end resumes it, with or without a tick in between.
The bar's own size does not: a bar that shrinks under the reveal, as it does
when the ending wait opens, grows taller under a candidate who stopped the
follow, or hides after idling out keeps the follow it had. Docking or
floating the card preserves that choice too. A completed line that was
following stays at its end as the bar changes size, even though no reveal
tick remains. A reader who scrolled up keeps their offset as far as the new
range allows.

The bar's last resting position is recorded by each tick and by the scroll
listener. A later position counts as the candidate's scroll unless the
browser's clamp explains it: the smaller of the recorded position and the
bar's current bottom, which is also where a bar that shrank, grew taller or hid
ends up. Jim's own ticks therefore never read as a scroll, and a candidate's
scroll still counts when its event is queued behind Jim's next tick, because
the tick checks the bar before writing. While the bar holds the candidate's
caption, nothing done to it changes Jim's follow, including the clamp when it
replaces Jim's text. Every new turn follows from its first tick, wherever the
candidate left the last one and even if that scroll's event is still queued,
and that first tick puts a short opening at the top.

Keeping the last turn lets the candidate reread a hint or follow-up question
while thinking, without switching away from the problem. The Transcript tab
still keeps every turn.

The Transcript tab follows its newest turn with the checks in
`web/scroll-follow.js` that the bar uses. A new turn, or a turn still growing,
keeps the panel at its end until the candidate scrolls up, and scrolling back
to the end resumes the follow. Unlike the bar, a new turn does not restart a
follow the candidate stopped, since the earlier turns stay on the panel to
reread. The empty state before the first turn is not followed, and scrolling it
does not stop the follow. While the Problem tab is open the panel is hidden and
has no range, so nothing that happens then changes the follow; opening the
Transcript tab shows the end if the panel was following, and the place the
candidate left otherwise. Only the panel scrolls, never the page. While it
follows, the panel turns off the browser's scroll anchoring, whose move when
rows rewrap would otherwise read as the candidate's scroll; paused, that
anchoring is what keeps the line being reread in place. A resize while it
follows, which fires no scroll event, keeps the panel at its end.

When the Transcript panel holds turns and the reader is away from its end, a
"Jump to latest" button appears below the panel in a transparent action row,
without a separate footer or background strip. The row remains the same size
while the button is hidden, so the button never covers transcript text and
showing or hiding it changes neither the panel's size nor its scroll range. The
panel is reachable with Tab before the button, so a keyboard reader can scroll
through earlier turns before reaching the action.
The button uses the same end check and resumes the existing follow,
scrolling only the panel over 200 ms with an ease-out. Reduced motion returns
immediately, and a reader's scroll interrupts the animation. A scroll event
queued before activation does not cancel the return. Returning to the end
hides the button; if it held focus, focus moves to the panel without scrolling
the page. The button stays hidden while the Problem tab is open, before the
first turn, or at its end, including when its content does not overflow.

An "Unclear" button beside the "Live CC:" label marks the Jim turn on screen,
and pressing it again unmarks it. It shows only while a Jim turn is on screen,
and once `MAX_UNCLEAR_LINES` (10) turns are marked it is disabled on any turn
not already marked. Jim is not told about a mark. When the report is saved,
the marked turns are resolved to their transcript text and stored as
`unclearLines` in the history entry, outside the report and its request. The
account copy keeps every mark: `MAX_REPORT_BYTES` (384 KiB) sits above the
largest entry the page can save, every report field and mark at its bound,
counting each character at the most it can cost once serialized. The
report and its Markdown export list them, and the export tags them in the
transcript. A report reopened from Past attempts or a replay keeps the list,
but its export has no transcript to tag. A saved `improvementPlan` row carries
`weaknessIndex`, its position among the coding then communication
improvements, when an earlier improvement shows the same text, as two can once
the page strips a character that told them apart. A page built before the
field matches rows by shown text alone, so it drops the second of two rows
with the same shown text.

Jim captions reveal gradually, even after final text arrives, because
generation can finish while audio is still queued. An edit during the reveal
is remembered for that Jim segment: its final text finishes revealing, then
the bar hides without another edit. While revealing, Jim captions keep the
`CAPTION_IDLE_HIDE_MS` timeout, refreshed by pacing updates. Candidate captions
keep their 160-character window and 12 s timeout. The "Listening..."
placeholder also keeps its 12 s timeout.

When the agent ends the interview it sends an `interview_ending` control packet
on the `control` topic (`{"type": "interview_ending", "reason": "<reason>"}`)
before its wrap-up turn. Once the interview is ending (whether from End, timer
expiry, or `interview_ending`), the browser drops untagged interviewer text
streams, shows no candidate captions, and shows only interviewer segments
carrying the `codetrial.closing` stream attribute set to `"true"`. The agent's
transcript writer sets `codetrial.closing` to `"true"` only on interviewer (Jim)
segments queued after its closing barrier; candidate segments never carry it.
The barrier goes in just before the farewell prompt when Jim's previous turn has
ended. When that turn is still generating, it goes in only once the turn ends
and its late-transcript grace passes or the farewell's first audio arrives, so
a farewell transcript that comes before its audio loses its opening, and a
farewell behind a stale generating flag goes out untagged and does not show.
Before sending the farewell, wrap-up drains any in-flight turn or owed reply
and its late-transcript grace (bounded by `WRAP_UP_WAIT` plus
`LATE_TRANSCRIPT_GRACE`, so total wrap-up wait before report generation can
reach roughly 18 s instead of 8 s when a farewell follows). If a turn that
already produced output or is still playing outlasts the drain window, that
long final turn replaces the farewell and wrap-up returns without sending one.

A stream with `lk.transcription_final` set to `"true"` must be read
successfully to its end before its turn can be retained. Once the reveal
reaches the end, the full turn stays without an idle timeout. A broken text
stream leaves partial captions temporary. The reveal uses a fixed rate;
audio playout timing is independent. Updates for already dismissed or
replaced Jim segment IDs are ignored. Final copies of earlier candidate turns
do not dismiss Jim's current turn.

A longer interim update to the same candidate segment can pause Jim's
interim reveal without retiring it. Jim's next update can resume the reveal.
A new candidate segment or a candidate response after Jim's final retires
Jim's segment.

## Checks

`node --test tests/browser/avatar.test.js tests/browser/captions.test.js`
covers avatar behavior with a fake clock, a fake mount, and a fake model.
Caption tests use a fake clock and actual page functions to cover retention,
dismissal, final-stream handling, and editor input, and a bar laid out like
`#captions-bar` (clamped, hideable, optionally with the fractional bottom of a
zoomed page, and queuing a scroll event for every change of scrollTop, whoever
caused it) to cover when the reveal follows.
`node --test tests/browser/scroll-follow.test.js tests/browser/render.test.js`
covers the two shared checks and the Transcript tab's follow, with a panel laid
out like `#transcript-panel`.
These checks cannot see WebGL, a canvas, or a layout, and no assertion in them
should claim to.

`node --test tests/browser/editor-pipeline.test.js` runs Chromium against the
interview page. It checks caption retention during editor focus, caret
movement, and language switches, plus a long reveal following its newest
words, a candidate's scroll position surviving an update to the same turn, a
new turn following its reveal after the last one was left midway, a tick that
runs in the same task as a candidate's scroll leaving it in place, and the head
staying in view while the bar is pinned to the end of a long turn.

`node --test tests/browser/transcript-follow.test.js` runs Chromium against the
interview page at 1280x720 and 900x700, adding turns by running the tests
with no room joined. It checks that the empty state keeps its heading in view,
that new turns keep the Transcript tab at its end without scrolling the page,
that scrolling up stops the follow and scrolling back resumes it, that a resize
across the 1024px breakpoint keeps the end in view and a paused reader's line
in place, and that the tab opens at the end, or where the candidate left it,
after turns arrived behind the Problem tab.

`BROWSER_CHECK_FLOW=avatar ./scripts/browser-check.sh` is the only check that
runs the renderer. It asserts the mount leaves `loading` and then asserts
whichever branch it landed on. The `ready` branch reads a frame counter the
page exposes as `window.__codetrialAvatarFrames` and requires it to advance,
because a canvas that exists proves nothing about a loop that runs; an earlier
version sampled `toDataURL` once, never took a second sample, and compared the
first against a length threshold.

`connect-src` must contain `blob:`, asserted in `tests/web.rs`. GLTFLoader
mints a `blob:` URL per embedded texture and `ImageBitmapLoader` reads it with
`fetch`, which `connect-src` governs, so without it every texture in the model
fails and the avatar degrades to the neutral panel with no stated reason. No
other check can catch this until a model ships.

## Privacy

No face or voice data is collected for avatar control. The analyser reads Jim's
synthesized speech, never the candidate's microphone, and no candidate emotion
is inferred or persisted. The model and every animation stay in static browser
assets. Render work is capped at one canvas.

## Accessibility and the render loop

The canvas is `role="img"` with the label "Jim, the AI interviewer". It carried
`aria-hidden="true"` while it had no name, which was the right answer then: an
unlabeled canvas announced to a screen reader is worse than a hidden one. A
picture of a person whose whole useful content is "this is the interviewer"
needs one sentence, not a live region. The one live region on the stage is
`#jim-avatar-status`, a visually hidden `role="status"` that speaks when the
candidate hides the avatar. A manual Hide leaves focus on the button, which now
reads Show avatar, so the same key brings the avatar back and the status region
is what announces the change. An automatic retirement is announced by the
presence banner, an alert region, and the status region stays silent, so the
change is read once. While the wait for the report is up the sidebar holding
the banner is inert but the stage is not, since Jim may still be saying his
closing lines, so the status region carries it there instead. It hides the
button; if the button held focus, focus moves to the stage, since the box that
would have held a note is removed. A stage turning compact hides the button
too, and moves focus from it to the stage the same way.

The render loop stops scheduling frames while the document is hidden, the stage
is compact (below the breakpoint, beside a narrow editor panel, or over an
expanded Example drawing), or the preflight overlay covers it. One covered
warmup draw is allowed once the selected model is ready; it is not charged to
the live render budget. It starts
again on `visibilitychange`, when a `ResizeObserver` on the mount sees it widen,
and when the page reports the preflight closed (`setStageCovered(false)`). The
stage is `inert` while covered, so nothing on it can be reached by keyboard
under the overlay. While running it draws 30 frames a second on average,
whatever the display refresh rate. Browsers already throttle
`requestAnimationFrame` in a background tab, so what this buys is the analyser
read and the humanoid
update stopping too. There is one door into the loop, `resumeAvatar`, which
refuses to open a second one and refuses to open any while the model is still
loading: `createAvatar` returns before the model has arrived, and a visibility
change during that window would otherwise start a loop that poses nothing.

The media contract is unchanged by any of this. No first-party script captures a
canvas stream, the only tracks published are the candidate's microphone and
camera, and the recording template renders the same avatar from the same
vendored bundle rather than subscribing to a second one.

Every replay `stage` payload includes the committed `avatarId`, including
clock updates, because each stage snapshot replaces its predecessor. The
recording template waits for its first stage row before downloading a model;
a valid but empty first replay snapshot does not imply the original model.
Legacy stage rows without the field select the original Jim. An unsupported
ID leaves the voice-only fallback. The first stage commits the recording's
choice, and subsequent stage rows never trigger another model load. If replay
is unavailable, camera and audio recording proceed under the existing
readiness rules without guessing an appearance.

### Rendering under load

The live interview retires the avatar for the rest of the page session on
either of two signals. This policy belongs to the live stage, not the recording
renderer.

- **Late audio.** Every two seconds while frames are being drawn, the stage
  reads Jim's inbound audio stats (`getRTCStatsReport()` on his LiveKit track)
  and computes the jitter-buffer delay accrued in that window,
  `Δ jitterBufferDelay / Δ jitterBufferEmittedCount`. Two consecutive windows
  above 200 ms retire the avatar. A window with no audio emitted, as in a
  silent stretch, is no evidence either way; a window with nothing drawn, or a
  new receiver, starts the count again. This is the quantity the problem was
  measured in on a CPU-bound Windows laptop: 75-104 ms with the avatar hidden
  and 172-1187 ms with it drawn, and a 30 fps cap with a lower pixel ratio left
  page fps at 38-57 while Jim's audio was still hundreds of milliseconds late,
  which no frame metric can see. Network jitter that persists retires the
  avatar too, which is intended: when Jim is already late, decoration goes
  first.
- **Render budget.** Two consecutive visible windows, each lasting at least two
  seconds and closing at ten drawn frames or four seconds, whichever comes
  first. A window is overloaded when more than half its time went to gaps past
  45 ms between frames, or when more than half its synchronous draws took over
  8 ms. Cadence is judged by time because counting slow frames missed a page
  frozen in bursts: three quick frames and a 1.5 s stall, repeated, is 94%
  stalled with only a quarter of its frames slow. Cost is judged by frames so
  that one shader compilation or long task, however long, cannot decide on its
  own. One window was not enough: the first one after the preflight lands on
  the page joining the room and publishing its tracks, which is start-up work
  rather than sustained load. With the four-second close, a page frozen by
  rendering is retired within about ten seconds however slow or bursty its
  frames are. Hidden tabs, the preflight overlay and the narrow layout pause
  the loop and reset the window, and the playout watch stops with it: its timer
  runs only while frames are drawn, and a stats answer that arrives after a
  pause or a track replacement is discarded.

Retiring the avatar cancels its frame callback, stops the stats poll, disposes
the model and releases its audio analyser and context. Jim's audio playback and
captions continue, the avatar box is removed so it stops covering the editor,
and the presence banner (yellow, lowest rank) explains the change. The banner
shows it once, for ten seconds from when it is first on show, because it is
news rather than a fault and the banner is an alert region that would otherwise
announce it again each time a higher owner cleared. It stays off
rather than repeatedly testing whether rendering can compete with audio again.
The console records which signal fired and the number that decided it, as
`codetrial avatar_playout_delayed 412ms` or `codetrial avatar_budget_exceeded
stalled=62% expensive=8%`, since the thresholds above are calibrated on one
reported machine and real sessions are how they get checked.

The Hide avatar button gives the candidate the same voice-only path at any
time once the preflight has closed, including while the model is still
loading. Hiding, or leaving, during the load aborts the download and stops
before the renderer is imported or a WebGL context is built, so the CPU the
candidate asked for is not spent on a model that would only be disposed. After
a Hide the box is removed, announced through the status region, and the button offers Show avatar, which loads the model and reattaches
Jim's current audio analyser. A Hide that lands during the parse cannot stop
it, because the renderer and its WebGL context already exist by then, so Show
waits for that parse to settle and its model to be disposed before it starts
another load; toggling never runs two parses or two contexts at once. This
candidate-controlled hide/show cycle does not change the automatic retirement
rule above: an avatar retired for late audio or render pressure stays off for
the rest of the interview.

The Windows/Chrome CPU-stress experiment described above remains the end-to-end
validation for jitter-buffer delay; deterministic tests cover both signals, the
fallback and its lifecycle.
