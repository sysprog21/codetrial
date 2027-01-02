# Recording contract

## Provisioning status

Not provisioned. Before `CODETRIAL_RECORDING_ENABLED` can be introduced, an
operator records the following values outside the repository and runs
`./scripts/recording-provision-check.sh` with them in its environment:

| Environment variable | Required value |
|---|---|
| `CODETRIAL_RECORDING_PROJECT` | Google Cloud project that owns the staging bucket |
| `CODETRIAL_RECORDING_GCS_BUCKET` | Private staging bucket name |
| `CODETRIAL_RECORDING_DRIVE_ID` | Platform-owned Shared Drive ID |
| `CODETRIAL_RECORDING_SERVICE_ACCOUNT_JSON` | Service-account key JSON, supplied from a secret store |
| `CODETRIAL_RECORDING_IAM_AUDITOR_JSON` | Different service-account key with read authority to audit the project, every ancestor policy, bucket, and Shared Drive |
| `CODETRIAL_RECORDING_TEMPLATE_BASE_URL` | Public HTTPS origin that will serve `/recording/index.html` |

Record the LiveKit Cloud project ID, service-account principal, its exact roles,
the bucket lifecycle-policy date, Shared Drive creation date, and all role-grant
dates in the private operations record. Do not put IDs or key material in this
repository.

Grant the workload service account exactly these data-plane roles, scoped only
to the named resources: `roles/storage.objectAdmin` on the staging bucket and
the `organizer` member role on the dedicated Shared Drive. The former permits
object list/read/write/delete but not bucket administration; the latter is
needed to create reader permissions and delete the delivered artifact. Do not
grant it a project-wide Storage role, Workspace administrator privilege, or any
other Shared Drive membership.

The staging bucket must enable Uniform Bucket-Level Access; legacy bucket and
default-object ACLs are not an auditable least-privilege boundary. The checker
reads that setting, and the lifecycle rule beside it, from the bucket resource
as the JSON API returns it, which is why it asks gcloud for the raw form: the
standardised form renames both fields and would refuse a bucket that is
configured correctly.

The checker authenticates the independent auditor first and refuses a delivery
account other than the dedicated
`codetrial-recording@<project-id>.iam.gserviceaccount.com` identity, an
unreadable project, folder, or organization policy, a delivery grant at any
ancestor scope, anything other than the exact bucket-scoped Storage role, a
one-day Delete lifecycle rule carrying any filter beside the age, a bucket
owned by a different project than the one whose ancestors it just walked, or
anything other than one active organizer membership on the Shared Drive. It
then authenticates the delivery account to prove its own bucket and Drive
access, and fetches the recording template from the public, globally-routable
HTTPS origin.

A one-day Delete rule is not on its own a promise that anything is deleted, so
five more bucket settings are read beside it. Soft delete is the one that fires
by default: Cloud Storage retains soft-deleted objects for a configured window
and a lifecycle Delete moves an object into exactly that state, so a bucket
created without turning it off keeps every recording restorable long after the
rule has run. `softDeletePolicy.retentionDurationSeconds` must be present and
`0`. Absent is refused rather than read as off, because whether disabling the
policy omits the field or reports a zero is not something the checker can
settle from outside, and an audit whose point is that soft delete is off must
not report success without having seen it off.

Three settings defer the Delete rather than forbid it, which comes to the same
thing when the promise is a day: a `retentionPolicy`, whose locked form cannot
be shortened afterwards at all; `objectRetention` in `Enabled` mode; and
`defaultEventBasedHold`, which puts a hold on every object written from then
on. Per-object holds and per-object retention do not appear in the bucket
resource and so are not visible to this check. Object Versioning is refused
last, because it makes deleting an object write a noncurrent version instead of
ending it: the lifecycle rule reaches those versions only on a second pass, and
`delete_object` in `src/recording/delivery.rs` sends no `generation`, so
versioning turns the server's own authoritative delete into an archive.

The Shared Drive audit reads every active permission on the drive, not only the
rows naming the delivery account, which is what it did for as long as "exactly
one active organizer" was a claim about that one address rather than about the
drive. Every member must be an individually named user: `group`, `domain`,
`anyone` and any type Google adds later are refused together, because this
drive stages candidate recordings and nothing else, so its membership has to be
something the audit can read out. Named human members are not refused.

The audit then descends into the drive, because the drive's membership was
never where a recording gets overshared. It pages `files.list` to a ceiling of
twenty pages and reads the permissions on every file. A permission that is not
a named user is refused outright: that is the link share. A permission that is
a named user is separated by `permissionDetails` into one this file carries
from somewhere above it, which is somebody else's audit, and one somebody made
on this recording.

`inherited` is what separates them, not `permissionType` alone. A grant made on
the drive surfaces as a `member` entry, but a grant made on a folder *inside*
the drive surfaces on every file under it as a `file` entry that carries
`inherited`, so reading `permissionType` alone let one folder share read as a
direct grant on every child at once. An inherited entry is skipped here because
the folder that owns it is listed by the same `files.list` and audited in its
turn, where the grant is its own and is not inherited. The role compared is the
entry's own, not the permission's top-level one: a grantee holding both a drive
membership and a grant on this file gets a single merged top-level role whose
meaning Drive does not document, and every own entry is compared rather than
the first, so the verdict does not turn on the order of an array.

The delivery path makes exactly one shape of a direct grant, an expiring reader
for the candidate, so a direct grant in any other role is refused as a person
given standing access to somebody's interview. The expiry is checked too, not
just the role: a reader carrying no readable `expirationTime` is refused,
because a reader that never lapses is a standing copy of an interview and the
permission expiring is what covers the gap if the deletion is late. The bound is
an upper one, the contract's twenty-four hours plus five minutes of slack,
because this audit compares a stamp written on the delivery host against the
auditor host's own clock and an exact ceiling would refuse a correctly
provisioned drive over a second of skew. A grant whose expiry has already
passed confers nothing and is not refused: Drive does not document how promptly
it drops a lapsed permission from this listing, and refusing over one would fail
a drive for having done the right thing.

A permission with no details at all is read as direct, since the field is
populated on shared-drive items and its absence is not a thing to resolve in the
passing direction. A `permissionDetails` that is not a list of objects is
refused rather than traversed, because an audit that dies on a traceback reports
that it broke rather than what the drive is carrying.

A file whose permissions do not fit one page is refused rather than paged, on
the rule the membership listing already carries: a listing whose end has not
been seen is not an exactness claim, and a link share on page two used to pass
as a complete answer. The twenty-page ceiling on the file listing is a bound
this audit imposes, and a staging drive holding two thousand files under a
24-hour retention rule is itself the finding.

Two more grants are read, and both are policies nothing else here would show.
The delivery account's own resource policy must carry no binding naming a live
principal: `roles/iam.serviceAccountTokenCreator`,
`roles/iam.serviceAccountUser`, either key-admin role and `setIamPolicy` on the
resource all let their holder
mint tokens for the recording identity, which is neither a bucket role nor an
ancestor role and appears in neither read. Tombstoned `deleted:` members are
ignored, so an account whose stray grant was removed passes. And the bucket
must set `publicAccessPrevention` to `enforced` rather than leave it
`inherited`: inherited is safe only when an ancestor organization policy
enforces prevention, this check does not read that policy, and the remedy is
one setting on the bucket that is strictly safer than what it replaces.

Uniform bucket-level access is read as enabled rather than as irreversible. It
can be turned back off within ninety days of being set, and that window is open
on every bucket this check sees on the day it is provisioned, so the lock time
is printed and not refused.

The template is proved by status and by content. `curl --fail` exits 0 on a 3xx
when nothing follows the redirect, so a redirecting origin used to satisfy this
step without the template ever being fetched, and a 200 serving some other page
satisfied it too. The checker reads the status code, requires `200`, and looks
for the `id="recording-ready"` element the template declares, which is how
`scripts/recording-integration.sh` has proved the same origin since it was
written. The two supplied keys and short-lived access-token headers live
only in a private temporary directory, are removed from child-process
environments where they are not needed, and do not replace a developer's active
`gcloud` account.

An indirect grant is refused rather than resolved. A role reaching the delivery
account through allUsers, a group, a domain or a principal set cannot be ruled
in or out without a directory lookup this script does not make, so it stops and
names the binding. Most organizations carry at least one group binding
somewhere in the ancestor chain, so expect this to fire on a real project and
to need a decision: either grant that role directly, or accept a directory
lookup as a new dependency of the audit. It is deliberately not a warning,
because a gate that reports exact least privilege after skipping a binding it
could not read is the failure this whole check exists to avoid.

### Recording 1 staging run

Do not create a billable resource until every cell in this record is filled by
the recording operations lead. It records owners and references, never keys,
OAuth tokens, or raw media. The current `UNFILLED` values are an intentional
stop condition, not defaults or estimates.

| Field | Recorded value |
|---|---|
| Budget approver name | **UNFILLED — stop** |
| Approval date | **UNFILLED — stop** |
| Pricing-source URL | **UNFILLED — stop** |
| Per-60-second-run estimate | **UNFILLED — stop** |
| Google Cloud billing account and project | **UNFILLED — stop** |
| LiveKit Cloud organization and region | **UNFILLED — stop** |
| Workspace domain | **UNFILLED — stop** |
| Key custodian | **UNFILLED — stop** |
| Naming prefix | **UNFILLED — stop; use `codetrial-recording-staging-<date>`** |
| Public template HTTPS origin | **UNFILLED — stop** |
| DNS owner | **UNFILLED — stop** |
| TLS owner | **UNFILLED — stop** |
| IAM-audit observer and read authority | **UNFILLED — stop; must not be the delivery service account** |

Once filled, record the LiveKit project ID, bucket name, Drive ID, grant dates,
template curl result, and the deletion-run acceptance JSON in the private
operations record named here. Do not commit credentials, raw media, or OAuth
material with this document.

### Naming, without the identifiers

The identifiers stay in the private operations record, but their shape does not,
because later code has to recognize a wrong one:

| Thing | Shape |
|---|---|
| Google Cloud project | `codetrial-recording-<environment>` |
| Workload service account | `codetrial-recording@<project-id>.iam.gserviceaccount.com` |
| Staging bucket | `<project-id>-recording-staging` |
| LiveKit Cloud project | Its own project, sharing nothing with the interview projects in `config/codetrial.env.*` |

## Fixed paths

These values have exactly one owner in code, `src/recording/contract.rs`, and
`tests/recording_contract.rs` fails if this document stops naming them. Do not
respell them anywhere else.

- Webhook route: `POST /api/recording/webhook`
- Template path: `/recording/index.html`
- GCS object path: `{prefix}/{recording_id}.mp4`
- Twirp service: `livekit.Egress`
- Twirp methods: `StartRoomCompositeEgress`, `StopEgress`

`recording_id` is CodeTrial's own identifier, 22 characters of `[A-Za-z0-9_-]`
from `accounts::random_token(16)`. It is not the LiveKit `egress_id` and not the
Drive file id: it is the one value that survives all three and keys the
duplicate search in Drive.

## The provider API

LiveKit Cloud speaks Twirp over HTTPS at the project host, reached the same way
`src/livekit.rs` already reaches `livekit.RoomService`: the configured `wss://`
URL with its scheme swapped for `https://`, then
`/twirp/{service}/{method}`.

```text
POST {https base}/twirp/livekit.Egress/StartRoomCompositeEgress
POST {https base}/twirp/livekit.Egress/StopEgress
Authorization: Bearer {JWT}
Content-Type: application/json
```

The JWT is the same HS256 shape `src/token.rs` already mints, with a video
grant of `{"room": "<room name>", "roomRecord": true}`. Room-scoped: a token
that can record every room in the project is not a credential a per-interview
request needs.

### Two casings, one provider

This is the part that costs a day if it is discovered at integration time.

| Direction | Field naming | Why |
|---|---|---|
| Twirp request | snake_case (`room_name`) | twirp's generated JSON serializer sets protobuf field names |
| Twirp response | snake_case (`egress_id`) | same serializer |
| Webhook body | lowerCamelCase (`egressInfo`, `egressId`) | `webhook/url_notifier.go` calls `protojson.Marshal` directly, whose default does not set `UseProtoNames` |

Requests are forgiving, which is what hides the mistake: protojson accepts
either casing on the way in. Only the reply and the webhook show the
difference, and a field read under the wrong name is absent rather than an
error. `tests/fixtures/recording/` carries both casings as bytes so this cannot
be re-litigated from memory.

Every protobuf `int64` crosses protojson as a JSON *string*. `createdAt`,
`startedAt`, `endedAt`, `duration` and `size` are all quoted. A consumer typing
them as numbers gets null.

### Encoding

`advanced` rather than `preset`, because the product ceiling is 2 Mbps and
`H264_720P_30` is LiveKit's 3 Mbps profile.

| Field | Value |
|---|---|
| `width` / `height` | 1280 / 720 |
| `framerate` | 30 |
| `video_codec` | `H264_MAIN` |
| `video_bitrate` | 2000 (kbps) |
| `audio_codec` | `AAC` |
| `audio_bitrate` | 128 (kbps) |

`AAC` and not the `OPUS` default: an MP4 `EncodedFileOutput` needs it.

The file output writes straight to the staging bucket through
`file_outputs[].gcp`, with `disable_manifest` set. CodeTrial never holds the
media: there is no upload route, and the bytes go from Egress to GCS without
passing through this process.

### The custom template

`custom_base_url` is `{CODETRIAL_RECORDING_TEMPLATE_BASE_URL}/recording/index.html`
and carries no query string of its own. Egress appends `url`, `token` and
`layout`, and the template reads its room credentials from those parameters.
The join token is minted by Egress, not by CodeTrial, so its lifetime is the
provider's to set.

The page is `web/recording/index.html` with `web/recording/recording.js` and
`web/recording/recording.css` beside it, served by the same static fallback as
the rest of `web/`. It is not the candidate's page and it is not signed in.

The candidate is found by elimination: not the interviewer, which is `isAgent`
in `web/lib.js` and nothing restated here; not the recorder, which is a hidden
participant or one whose identity begins `EG_`; and publishing a track whose
source is `Camera`, because a screen share is video too and is not a face. Every
subscription goes through that one selector, so "the candidate" cannot come to
mean "whoever published video first".

An observer cannot be mistaken for the candidate: observer tokens carry
`canPublish: false`, so an observer publishes no camera for the rule to pick.

A track that goes away is detached, which clears its element rather than leaving
a candidate who left recorded as a frozen last frame for the rest of the
interview. The elements the SDK minted go with it; the camera element in the
layout does not, because a rejoining candidate needs something to attach to.

Egress records what the page plays, so every audio track in the room except the
recorder's is attached to an element. The camera element is muted, so the
candidate's voice arrives once rather than twice. Audio that is subscribed and
never attached is audio the file does not have, which reads back as an interview
where the candidate answers questions nobody can hear.

`#recording-ready` carries `data-ready`, `false` until the room is joined and
the candidate's camera is attached, and it moves once. A frame recorded before
that is a frame of an empty layout, and nothing downstream can tell the
difference. At the same moment the page logs
`START_RECORDING` to the console, and it logs `END_RECORDING` when the room
disconnects, so a finished interview does not pay for a black tail until the
provider's timeout. Those two exact strings on the console are the signal:
Egress watches Chrome's console output, there is no injected callback, and a
page that waited for one would never start the recording it was loaded for.

The policy the template loads under names the recording project's LiveKit
origin, both schemes, for the same reason the pool's projects are named: the SDK
opens the signaling socket at `wss://` and then calls the same host over HTTPS.
A blocked socket records a page that never joined a room, which looks exactly
like an interview nobody spoke in.

## Webhook authentication

LiveKit signs the request body, not the request line. The full rule, taken from
`livekit/protocol`'s `webhook/verifier.go`:

1. The `Authorization` header is a bare HS256 JWT. There is no `Bearer` prefix.
2. `iss` is the LiveKit API key. It selects the secret, so it is read before
   anything is verified, and nothing else in the token may be trusted until the
   signature checks out.
3. The signature is HMAC-SHA256 over `base64url(header).base64url(claims)` with
   the project API secret, base64url without padding.
4. `exp` is five minutes after issue. A token with no `exp` is refused.
   `nbf` is LiveKit's own clock at issue. Both bounds allow 60 seconds of
   clock skew, matching upstream's `tokenLeeway` in `auth/verifier.go`: a
   token is accepted until a minute past `exp` and from a minute before `nbf`.
   Without it, a server whose clock trails LiveKit's refuses the webhook, and
   that refusal is never resent (see below).
5. `sha256` is `base64(SHA-256(body))` in standard base64, with padding. A
   URL-safe decoder rejects most real digests.
6. `Content-Type` is `application/webhook+json`, which upstream chose so that a
   receiver checks the signature before parsing.

Failure response: `401` with `{"error":"webhook_signature_invalid"}` and no
detail about which step failed. The reason is logged, never returned: telling a
caller apart "wrong secret" from "wrong digest" hands them a probe.

`verify_livekit_webhook` in `src/token.rs` is the only implementation.

There is no separate webhook secret, and there must not be one. LiveKit signs
with the project's own API key and secret, so verification uses
`CODETRIAL_RECORDING_LIVEKIT_API_KEY`/`_SECRET` when the override is set and
the room's provider credentials otherwise. A `CODETRIAL_RECORDING_WEBHOOK_SECRET`
key would be a value an operator believed was checked while nothing checked it.

### Delivery is at-least-once

LiveKit's sender is `go-retryablehttp` with its default retry policy, so it
retries only a `429`, a `5xx` other than `501`, and a connection error. Any
other refusal, the `401` above included, is not resent: the event is lost. A
retry resends the original request: the same body and the same `Authorization`
header, so `createdAt` and the signature are unchanged (`send` in
`livekit/protocol`'s `webhook/url_notifier.go` signs once and hands the request
to the client). The token it carries was issued at the first attempt, and the
default budget of four retries, each wait capped at 30 seconds and each attempt
at 10, ends inside its five-minute `exp`, which the 60-second leeway above only
widens. Dedup keys on the event `id`. Not on the signature, not on a hash of
the body, and not on `egressId`, which repeats across `egress_started`,
`egress_updated` and `egress_ended` for the same recording. A hash would catch
an identical resend, and it would miss an event delivered again under a new
`createdAt`, which the duplicate fixture models.

Events this pipeline reacts to: `egress_started`, `egress_updated`,
`egress_ended`, `room_finished`. Everything else is acknowledged and dropped.

## The lifecycle

Eight states. `RecordingState::may_become` in `src/recording/provider.rs` is
the only implementation of this table, and any transition absent from both is a
bug, with two exceptions given after it.

| From | May become | Because |
|---|---|---|
| `starting` | `recording`, `finalizing`, `failed` | the row is written before the provider is called, so a process that dies during that call leaves evidence rather than nothing; a stop can arrive before the start is confirmed |
| `recording` | `finalizing`, `transferring`, `failed` | the provider can finish without being asked, at a duration limit or when the room ends, and refusing that transition threw the file away |
| `finalizing` | `transferring`, `failed` | a recording that ended with no file is finished and has nothing to move |
| `transferring` | `ready`, `failed` | |
| `ready` | `deleted`, `cleanup_failed` | |
| `failed` | `deleted`, `cleanup_failed` | a failed recording can still have left bytes in the staging bucket |
| `cleanup_failed` | `deleted` | terminal for the pipeline and an alert for a person |
| `deleted` | nothing | |

Every state may become itself. A duplicate webhook and a stop asked for twice
both request a transition that has already happened, and the answer to that is a
no-op rather than a refusal.

First, the delivery queue moves a `failed` recording whose reason is
`drive_failed` back to `transferring` when it claims a retry. That move is
guarded in the queue's own statement and kept out of this table on purpose,
because a table entry would make every failure reopenable ("The delivery queue"
gives the guard).

Second, a `cleanup_failed` row can stay in that state but advance to
`tombstone_failed` in `delete_error`. This counts as a move and emits
`recording_cleanup_failed` once, even if later sweeps fail again.

`starting` is written before the provider request and the egress id is
written after it. That order is the whole point: the other one loses a recording
that exists whenever the process dies between the call and the write.

Consent is re-read inside the same statement that decides whether to start. A
candidate who withdrew between the token and this moment has a room they may
join and a recording that must not begin, and this is the only place that window
closes.

### Duplicate delivery

`recording_events` is the ledger, keyed on the LiveKit event id, with an
`applied_at` that separates "seen" from "dealt with". An event that was claimed
and not applied comes back on redelivery: deleting the claim on failure was the
first answer and it had a hole, because the delete could itself fail. The ledger
is pruned after seven days, long after LiveKit has given up retrying.

An event naming an egress id this server has not written down yet is answered
`503` rather than acknowledged, because it is the only notice that job will ever
get.

### Stops that did not take

`failed` is terminal, so once a recording is there no state will ever say that
its Egress job is still running. `stopped_at` is what says it: a row with an
egress id, no `stopped_at`, and a state the provider should not be running under
is a job that has not agreed to end, and every sweep asks again until it does.
It is written when a stop succeeds and when an `egress_ended` webhook arrives,
because the job is over either way. A stop LiveKit refuses with
`failed_precondition` counts as one that succeeded: that is its answer for a job
already ending or over, which is all the sweep can learn once `egress_ended` is
lost. `not_found` stays a refusal, since a key for another project gets it about
a job that is still running. An `egress_updated` carrying
`EGRESS_ACTIVE` writes nothing: marking a running job stopped would tell the
sweep to stop watching it.

"Should the provider be running" is not the same question as "does the pipeline
still owe this recording work", and `finalizing` is where they differ. Two cases
made the distinction necessary:

- A candidate withdraws consent, the row moves to `failed`, and the stop request
  fails. Without `stopped_at` the recording keeps running with nothing left to
  notice.
- A stop arrives before the start response does, so the row reaches `finalizing`
  with no egress id to name. When the id lands, the job attached to it has
  already been asked to stop, and the pipeline being "active" is not a reason to
  leave it running.

### Ending

Normal end is the LiveKit `room_finished` webhook, which moves the recording to
`finalizing`. `finalizing` may become itself, so a repeated delivery changes
nothing. The browser sends no end of its own. The file arrives with the
`egress_ended` that Egress sends, which also completes the recording if
`room_finished` was lost. If `egress_ended` is lost, whether or not
`room_finished` arrived, the row is left to the sweeper below, which fails it as
`abandoned` once the bound for its state has passed.

Consent withdrawal is not a normal end. The recording is not finished, it is
abandoned: it goes to `failed` with reason `consent_withdrawn` and the file it
produced is scheduled for deletion. The withdrawal is written down before the
provider is told, because the other order loses the withdrawal when the stop
fails. If the row names no egress id, the provider is first asked for the room's
job, as below; while it cannot answer, the row is left to the sweep.

The withdrawal and the end of the recording are two writes, so the process can
die, or the database fail, between them. Every sweep therefore starts with the
active recordings whose interview has withdrawn consent, and ends them the same
way whatever their age, the delivery queue or the kill switch say. A row that
names no egress id may still have a job, from a start whose answer was lost, so
the provider is asked first and that job is written on the row and stopped. While
the provider cannot answer, the row waits for the next sweep, for at most fifteen
minutes after consent was withdrawn. Counted from the withdrawal and not from
the row's last write, which withdrawing does not touch: a start whose answer was
lost long before would otherwise not wait at all, and the row would end naming
no job for anything to stop. The stale rule below leaves a withdrawn row to this
pass for the same reason.

### Retries and the sweeper

Three retries after the first attempt: one minute, then five, then fifteen. The
first attempt is not a retry, and the route that makes it does not count one
when the provider refuses; counting it made the first retry five minutes out.
Running out of retries is its own ending, `provider_start_failed`, rather than
waiting for the stale rule: a provider that refused every time is a different
thing from nobody having said anything, and the reason has to say which. The
room is asked once more before that ending, since the last answer can be the
lost one, and a job it has is adopted. While the provider cannot answer, the row
waits for the next sweep, for at most fifteen minutes.

Every retry asks the provider what it already has for the room before starting
anything. A start that succeeded and whose id this side never wrote down leaves
a job nothing knows about, and starting again would make a second: two bills,
two files, and neither stoppable by a candidate withdrawing consent. Not knowing
is not permission to start a second one, so a failed reconciliation spends a
retry rather than starting. The claim that takes a retry reads consent again, as
the first attempt does.

The sweeper runs at startup and every minute after. At startup because a process
that died mid-interview left rows no request will ever touch again; repeatedly
because a schedule checked less often than its own first step is a different
schedule. A row in an active state whose `updated_at` has not moved for its own
bound is stopped and failed with reason `abandoned`, except a row the delivery
queue still holds work for, which is the queue's to finish unless the kill
switch is set. A pass can spend minutes on provider calls after it reads its
rows, so a row written since that read is left for the next pass. A row that
names no job, because its room finished before a lost start was found, is asked
about before it is failed, and while the provider cannot answer it waits for the
next sweep, for at most fifteen minutes past its bound. A job its room still has is this recording's when it
writes the file named by the recording's id, and only such a job is named on the
row and stopped. A job that names no file and is on no other row may be this
recording's or another's, so it is left running, and the row is not failed until
that job leaves the room's list, however long that takes.

The bound is fifteen minutes for every state except `recording`, which gets
`CODETRIAL_RECORDING_MAX_MINUTES` plus five. `recording` is the one state with
no periodic signal: LiveKit sends `egress_updated` on a status change and not as
a heartbeat, so a healthy forty-minute interview touches its row once at the
start and not again. Untouched is not unfinished, and a recording that has been
running for forty minutes is a recording. What it cannot legitimately do is
outlive the maximum this server configured.

A webhook proves which project sent it and not which project owns the room it
names, so an event is applied only when the key that signed it is the key
`ProviderPool::for_room` routes that room to. Without that check any configured
project could end another project's recording by naming its room.

`CODETRIAL_RECORDING_KILL_SWITCH` refuses new starts inside the same statement
that would have created them, and the next sweep stops everything already
running with reason `kill_switch` and a structured line on stderr, except a
recording whose consent was withdrawn, which keeps that reason. A row that names
no job is asked about first, with the same fifteen-minute bound. A switch that
can be raced is not a kill switch.

## Failures, and what a person does about them

Every failure is a code in `recordings.error` (cleanup uses
`recordings.delete_error`) and a recovery in
`Failure::recovery`. "Failed" is not an instruction: a candidate whose recording
never produced anything can start another, and a candidate whose file exists and
could not be delivered cannot, because telling them to retry would be telling
them to be recorded twice.

| Code | State | Cause | Recovery |
|---|---|---|---|
| `provider_start_failed` | `failed` | the provider refused every attempt | `start_again`, after retries at 1, 5 and 15 minutes |
| `abandoned` | `failed` | nothing said what happened and the row went stale | `start_again` |
| `partial_output` | `failed` | `EGRESS_COMPLETE` with no file, or a file of no bytes | `start_again` |
| `egress_failed` | `failed` | the provider gave up | `start_again` |
| `egress_aborted` | `failed` | the provider abandoned the job | `start_again` |
| `egress_limit_reached` | `failed` | the project ran out of its allowance | `wait_for_operator` |
| `tombstone_failed` | `cleanup_failed` | the media was deleted and the row could not be updated | `clear_the_row_by_hand` |
| `drive_failed` | `transferring`, `failed`, `cleanup_failed`, `deleted` | delivery failed before cleanup | `retry_delivery` before cleanup, `null` after deletion |
| `consent_withdrawn` | `failed` | consent was taken back | `none` |
| `kill_switch` | `failed` | an operator turned recording off | `wait_for_operator` |
| `cleanup_failed` | `cleanup_failed` | the media outlived the attempt to delete it | `delete_by_hand` |

A completion with nothing in it is not a completion. `EGRESS_COMPLETE` whose
file result is missing, unnamed, or zero bytes is how a truncated recording
arrives, and sending it through the transfer shared a zero-byte video with a
candidate. The size is parsed from a string, because `int64` crosses protojson
that way and a numeric one is a shape this pipeline never receives.

A delivery that loses its row cleans up after itself only when the winning state
is final. A `transferring` row the sweep fails keeps a `drive_failed` it already
carries so that its delivery can still be retried, and deleting the staged
object out from under that would leave a recording whose recovery is "retry the
delivery" with nothing left to deliver. Not knowing the winner is not
permission to delete either.

With consent in place, the sweep fails a `transferring` row only under the kill
switch or when no queue row names it. It first queues every `transferring` row it finds without
one, so the second case takes an insert that failed. Outside the kill
switch a row that already says `drive_failed` keeps it, because overwriting it
with `abandoned` would change the recovery from "retry the delivery" to "record
again", for a recording whose media may still exist, and a row with no reason is
failed as `abandoned`. Under the kill switch every row it fails takes
`kill_switch`, whatever reason it held.

`retry_delivery` is performed by the delivery queue. A delivery failure is not
terminal at once, and that is the point: the bytes are still in the staging
bucket, so while attempts remain the recording stays `transferring` with
`drive_failed` recorded and `retries` counted, and the worker tries again by
itself. After the third attempt it is `failed` with `drive_failed`, and once
that is written it is tried again only when an operator queues it. "The delivery
queue" below gives the claim, the attempt budget and the reopen guard.

The staged object path is written to the row before anything remote happens.
It is derivable from the recording id, but the deletion path reads it from the
row, and a delivery that ended anywhere except success used to leave that column
empty: the bytes stayed in the bucket with nothing naming them. A delivery that
cannot write it down makes no remote call at all.

Drive creates the file's metadata first. The delivery writes its ID as
`drive_file_id` and sets `drive_upload_pending` before sending any bytes.
A retry uses that file ID and sends bytes only while the upload is pending.
Uploaded files recorded by older versions need no update. After Drive
confirms the upload, the delivery clears the flag before starting the
share. A crash between Drive accepting the share and the write that
records it can leave a permission without a handle. Deleting the file
removes its permissions, so retention still reaches it.
A recorded `drive_permission_id` is kept with its `drive_permission_expires_at`
while that deadline lies after `min_grant_expiry(now)`
(`now + RETENTION_SECONDS - DELIVERY_CLAIM_SECONDS`, twenty-three hours of the
twenty-four-hour retention window) and no later than `now + RETENTION_SECONDS`,
so a grant made by a build with a longer retention does not outlive the current
one. Any other recorded grant, one whose `drive_permission_expires_at` is null
included, is moved in place to `now + RETENTION_SECONDS` through Drive's
`permissions.update`, and the new deadline is written back to
`drive_permission_expires_at`. The delivery sets that column to null before it
sends the update, so a crash or a lost answer cannot leave a deadline Drive no
longer holds for a retry to reuse, and a delivery that no longer owns the row at
that write sends no update. A new grant takes the same update before its
deadline is recorded, as "Google Drive delivery" describes. Drive drops a grant
once its `expirationTime` passes. When the update of a grant an earlier attempt
recorded answers `404`, the delivery clears `drive_permission_id` and
`drive_permission_expires_at`, only while it still holds the claim, the row
still names that permission and consent is present, and makes a fresh grant
whose deadline is read from the clock after that answer. Drive answers `404` for
a missing file as well, and the delivery does not tell the two apart, since only
the wording of Drive's message would. The fresh share of a missing file meets
the same `404` and fails the attempt, so the recording still ends `drive_failed`
when its attempts run out. Any other refusal leaves `drive_permission_id` with a
null deadline, and fails the attempt while the delivery still owns the row.

The write that marks the row `ready` reads the clock again, inside its
transaction, and requires `drive_permission_expires_at` to be after it. A grant
that expired since the share step fails the attempt, and the retry extends or
replaces it, so no row becomes `ready` with a deadline already past.

The claim fences the row, not Drive, so a worker whose claim lapsed can leave
the two disagreeing in either direction:

- Drive earlier than the row. Its `PATCH` was already out and lands after its
  successor's, so Drive holds the earlier `expirationTime` while the row and
  `GET /api/recordings/{id}` report the later one. A `POST` already out does the
  same where Drive lets it move the deadline of a permission the user already
  holds.
- Drive later than the row. It stalled before it read the clock for a fresh
  share, and its `POST` asks for a later `expirationTime` than its successor
  recorded, which takes effect under the same condition. Its own write to the
  row is refused, and its cleanup keeps the permission, because a row with
  consent names it. Drive then grants access after the deadline the row reports,
  and if the retention deletion is late, the permission outlives that deadline
  instead of covering the gap. A `PATCH` does not ask for a later deadline than
  the successor's: the worker reads the clock before the write that clears the
  deadline, which needs the claim, and the successor reads it after taking that
  claim over.

The window is open because the share step runs after `UPLOAD_DEADLINE`, so a
worker can send a Drive mutation after its claim lapsed; a read-back before
`finish_delivery` would not close it, since the late request can land after the
read. #1074 tracks putting the share step under a claim-bounded deadline as
well, so that no worker starts a share or an extension after its claim lapsed.
That closes the second case, and narrows the first to one request in flight at
the deadline.

The delivery also takes Drive's answer to the `PATCH` on trust: any `2xx` counts
as moved, and it does not read back the `expirationTime` Drive stored. No test
here runs that request against a Shared Drive, which deliveries use. If Drive
answered `2xx` there and kept the earlier deadline, the row would report one
Drive does not hold. Asking for `fields=expirationTime` and failing the attempt
when it differs from the deadline sent would close this; nothing does yet.

Each Drive handle is written while the row is still `transferring` with
active consent. If a withdrawal prevents the file ID from being stored, the
worker deletes the metadata without sending media. If the ID was stored,
retention can delete the destination even during a final chunk write. That
rests on an assumption about Drive this repository does not test: a
resumable session opened to update an existing file fails once the file is
deleted, rather than creating it again.

`revoke_and_delete` is one call covering three remote operations and records no
progress between them, so a revoke that succeeded and a delete that failed
cannot be resumed step by step. A retry repeats all three, which is why each
has to be idempotent.

### Status

`GET /api/interviews/{id}/recording` answers the owner with the recording id,
the state, the error code, the recovery, and the retry count. `404` for an
interview with no recording, for somebody else's, and for a server that records
nothing; those are one answer because telling them apart enumerates other
people's interviews.

A server that records nothing answers a status request exactly as one with no
such recording does, which is exactly how it answers somebody else's. Three
states, one reply: telling them apart is a way to learn about other people's
interviews and about this deployment.

It returns no Drive file id and no permission id: those are handles to media,
and a status route that returned them would be a way to reach a recording
without the permission that governs it. The `recordingId` it does return derives
the staged object name, which is not a capability, because the bucket is private
and reaching it needs the service account.

The error code goes through `Failure::parse` on the way out, so only an
enumerated value can reach a client. The column is written by this crate today,
and a route that echoed whatever was in it is one refactor away from handing
back a provider's error body.

### Audit

One structured line on stderr per event, through `recording::audit`. JSON
because it is read by whatever collects logs rather than by a person scrolling.
Every value is a string, counts included, so the schema has one shape, and every
value is bounded.

Nothing here writes a candidate's name, address, or room. A deletion record that
named an address would outlive the deletion it recorded, so `recording_deleted`
carries an id and who asked. The one field this cannot promise about is `error`,
which is a provider's own message on a failure line, or the database's after
what a delivery step could not read or write: it is bounded and it is not
parsed, and these lines belong wherever the provider's own logs belong.

| Event | Fields beyond `recording_id` |
|---|---|
| `recording_failed` | `reason`, `recovery` |
| `recording_delivery_failed` | `step`, `error`, `reason`, `recovery` |
| `recording_delivery_reopened` | `reason` (`drive_failed`) |
| `recording_delivery_reopen_refused` | `reason` (`drive_failed`), `by` (`operator`) |
| `recording_delivery_lost` | `step` |
| `recording_ready` | |
| `recording_deleted` | `by` |
| `recording_deletion_deferred` | `by`, `reason` (`drive_create_unsettled`) |
| `recording_cleanup_failed` | `step`, `error`, `reason`, `action`, and `media` when the bytes were already gone |
| `recording_killed` | `reason`, `recovery` |
| `recording_abandoned` | `state`, `reason`, `recovery`, `age_seconds` |
| `recording_still_running` | `error`, `action` |
| `recording_stop_refused` | `error`, and `step` where a route asked |
| `recording_stop_not_recorded` | `error`; the transition itself failed, so no provider call was made |

Every line that reports a state change is written after that change and only by
the caller that made it. Two sweepers can read the same row, and one of them
moved nothing.

`recording_cleanup_failed` names the action for the operator. If the media
could not be deleted, the action is `delete_by_hand`. If the media is gone
but the tombstone could not be written, it is `clear_the_row_by_hand`.

## The replay

A recording is an MP4 and a transcript; a replay is what the candidate was
looking at while it happened. The two are delivered together and stored apart,
because one is media a provider owns and the other is small enough to keep and
cheap enough to serve.

One envelope, version 1:

```json
{ "v": 1, "kind": "transcript", "at": 1770000000000, "payload": { } }
```

`at` is the browser's clock in milliseconds. It is what the replay is played
back against, and it is never what orders anything: `seq`, allocated by the
server, is the ordering.

| `kind` | Producer | Replaces the last one |
|---|---|---|
| `transcript` | what was said | no |
| `editor` | the code and its language | yes |
| `board` | what was drawn since the last one | no |
| `tests` | a run's results | no |
| `stage` | the clock and the interview phase | yes |
| `avatar` | what Jim is doing | yes |
| `lifecycle` | what the recording is doing | yes |

"Replaces the last one" is what makes a late join one snapshot plus the events
after it, rather than every keystroke since the interview began.

### Limits

| Limit | Value | Why |
|---|---|---|
| One payload | 64 KiB | a full screen of code is a few KiB; this is room for a pathological one and a refusal for anything that is not an event |
| One string inside a payload | 16 KiB | a shape limit, not a size one: anything arriving as one enormous string is not what the producer is for |
| Events per interview | 5000 | one every half second for forty minutes |
| Bytes per interview | 8 MiB | more replay than an interview produces |

Every byte limit above is UTF-8 bytes. The payload limit measures the serialized
payload; the string limit measures the value itself, before JSON escaping.
Sixteen thousand four-byte characters are the entire event budget spent on one
field, so counting characters was counting the wrong thing, and escaping can
still double a string of quotes on the way into JSON, which is what the payload
limit is for.

An event is processed in three steps, and the order is the rule:

1. Overlong strings are cut, on a character boundary, and media values are
   replaced. Both are transformations of a value the producer is allowed to
   send, so a code snapshot at the limit becomes a prefix and the event is kept.
   That alters the value, which is worth saying plainly.
2. The payload is measured. This is the size of what a producer may send.
3. Secret keys are stripped and the payload is measured again. Removal is last
   and does not buy room: a megabyte arriving under a key that happens to be
   redacted is a megabyte, and nothing unredacted is ever retained.

The two per-interview limits are whichever comes first, and both exist so that a
stuck producer costs a bounded amount rather than the disk. Over either,
`POST /api/interviews/{id}/events` answers `413 replay_quota_exceeded` and sets
`recordings.quota_exceeded`; the recording itself is not failed, because a
replay that stopped growing is still a recording worth keeping. An interview
whose recording never started has no row to flag, and the refusal stands
anyway: the producer is told the ceiling was reached, and there is no replay to
review without a recording to review it beside.

### Ingest

`POST /api/interviews/{id}/events`, signed in, with `{"events": [...]}`.

| Answer | When |
|---|---|
| `200 {"firstSeq", "lastSeq"}` | stored, and those are the numbers they were given |
| `400 replay_envelope_invalid` | not the envelope, not this version of it, or a batch with nothing in it |
| `400 replay_kind_unknown` | a kind nothing renders |
| `413 replay_event_too_large` | one payload over 64 KiB |
| `413 replay_batch_too_large` | over 32 events, or over 256 KiB of body |
| `413 replay_quota_exceeded` | the interview is at one of its two ceilings |
| `404 recording_not_found` | no such interview, not this account's, consent withdrawn, or its recording deleted |
| `404 recording_not_enabled` | this server records nothing |

A batch is all of its events or none. A batch that stored its first half and
refused its second would be a replay with a hole in it, and the producer has no
way to learn which half survived, so validation of every event happens before
the first insert and the inserts share one `IMMEDIATE` transaction.

Withdrawn consent closes ingest for good, and closes it in the same shape as an
id that was never this account's. A browser that buffered events before the
withdrawal will try to flush them afterwards, and consent that stops the video
while the replay keeps growing is not withdrawal. What is already stored is the
deletion path's to remove, not ingest's, with one exception: an interview that
has no recording has no deletion to wait for, so withdrawing consent removes its
replay in the same transaction.

A deleted recording closes ingest the same way. The deletion removes the
replay, and a batch that arrives after it would store candidate material
that retention already gave up, so it is answered as an id that was never
this account's. The check runs inside the batch's write transaction, so a
batch lands before the deletion or is refused after it.

Cross-account is `404` rather than `403`, the same as everywhere else an
interview id arrives from a browser: an account that does not own an interview
should not learn that it exists.

Sequences are allocated inside the insert itself:

```sql
INSERT INTO replay_events (...)
SELECT ?1, COALESCE((SELECT MAX(seq) FROM replay_events WHERE interview_id = ?1), -1) + 1, ...
RETURNING seq
```

A `SELECT MAX(seq)` followed by an `INSERT` has a gap two writers land in, and
reading `MAX(seq)` back after the insert can return the other writer's row
rather than this one's. `RETURNING` is what makes the number the server
allocated the number the caller is told.

### The snapshot

Nothing is stored to produce it and there is no cadence to configure. The four
replaceable kinds already are the snapshot: the newest event of each is the
whole state of that kind, so a snapshot is the replay with the superseded frames
dropped, computed at the read. A periodic snapshot written to a second table
would be a copy that can disagree with the events it was made from.

A late join is therefore the snapshot plus everything after `seq`, concatenated.
`GET /api/recordings/{id}/events` and the template's replay read, both below,
serve it, answering `{"seq", "quotaExceeded", "events": [...]}`;
`quotaExceeded` says the replay stopped growing at its quota, so its tail is
missing. The ceiling and the rows under it are read in one transaction, so a
writer landing between two statements cannot put an event in the snapshot that
the caller is about to ask for again.

### The template's replay read

The recording template holds no session cookie. It holds the join token Egress
minted for it, which is signed with the LiveKit project's own secret, and that
secret is one this server has. So the template authorizes with the token:

    GET /api/recording/replay[?after=<seq>]
    Authorization: <the join token, bare, no Bearer prefix>

The token is verified rather than parsed: signature against the project's
secret, `exp` and `nbf` (with the webhook's minute of leeway), `roomJoin` true, and the room it names. The key that
signed it has to belong to the project that owns that room, the same rule the
webhook route applies. The room then names the recording, which names the
interview, which is whose replay is returned.

The rule this enforces, stated plainly, is that a participant of a room other
than the pages this server serves may read that room's replay. A candidate's
join token and an observer token are refused by their identity, because a
pinned development room is handed from one interview to the next and a token
kept from an earlier one names it too. Egress chooses the recorder's identity,
so the check turns away the identities this server mints rather than requiring
the recorder's. A credential handed to anyone else, a reviewer's viewing token
among them, would have to narrow this check first. Whether the Egress token carries a
distinguishing grant, `hidden` or `recorder`, that this check could require is
not known: it can only be read from a token LiveKit issues to a real Egress, and
no check here records one.

`after` chooses the shape. Absent or negative is the snapshot; a sequence number
is everything after it, superseded frames included, because a reader carrying on
from a snapshot is replaying and a frame it never saw is not one to skip. Both
answer with the same body, so the template's loop parses one thing.

The template awaits its first read before starting the loop, which is what makes
"one complete snapshot, then ordered events" true rather than hoped for, and
then schedules each next read 500 ms after the last one landed rather than on an
interval, so a slow answer cannot stack up behind a request still out.

A refused or expired replay does not stop the recording: the camera and the
interviewer's voice are still worth the file. It does stop the polling, on
`401`, `403`, `404` and `410`, because an expired replay does not un-expire and
a credential this route refused stays refused for the life of the job.

Each read is abandoned after four seconds. A request that hangs answers neither
way, and the first read is what the recording waits on, so one stalled
connection would otherwise hold the interview at an empty layout for good.

A `500`, a dropped connection or an abandoned read is a bad moment rather than
an answer. It is
retried, and it does not count as a snapshot: a recording that started on the
first dropped request would open with the empty layout the snapshot exists to
prevent. Ten seconds after the page opened it records anyway, because a replay
that never answers must not hold the interview either. Ten seconds on the clock
rather than a count of attempts: with a four second abort behind each one, a
count would be a minute and a half of an interview nobody is recording.

The Jim panel carries fallback markup rather than an empty mount. The VRM model
is not published in this repo, so without it every recording would show a blank
box where the interviewer should be.

### What the producers send

The payload shapes the template renders, and therefore what the producers in
`web/interview.js` have to emit. Unknown kinds are ignored rather than refused,
so a producer from a later deploy does not stop a recording.

| Kind | Payload | Rendered as |
|---|---|---|
| `stage` | `{title, meta, remainingSeconds, avatarId?}` | the problem heading, clock, and supported Jim appearance |
| `editor` | `{code, language}` | the code panel, as text |
| `board` | `{ops, checkpoint?, surface?}`, each op `{op: "stroke", color, width, points}`, `{op: "text", text, color, x, y, fontSize}` or `{op: "undo" \| "redo" \| "clear"}`; `checkpoint` is a completed REACTO phase id; `surface: "example"` accompanies the coding editor | the drawing, redrawn from every op so far, with completed phases named in the replay |
| `tests` | `{passed, failed, total}` | one line, red if anything failed |
| `avatar` | `{state}`, one of `speaking`, `thinking`, `listening` | Jim's expression and label |
| `transcript` | `{speaker, text}` | nothing here; the replay page renders it |
| `lifecycle` | `{state}` | nothing here |

`avatarId` names a descriptor in `web/avatar/model.js`, never a URL or a hash
supplied by the replay. Every new stage event restates the selected ID so a
late snapshot retains it. The recording template starts its avatar once, on
the first stage row, and retains any expression received before that row.
An empty first snapshot downloads no model. A legacy stage row without the
field selects the original Jim; an unsupported value keeps the voice-only
panel. A refused replay or bootstrap timeout still permits camera and audio
recording under the existing readiness policy, without a model download.
This optional presentation field uses the existing version-1 envelope and
does not change retention, consent, payload limits or event ordering.

Text operations contain confirmed labels only. Draft entry, movement, scaling,
color changes and cancellation are not recorded. Text uses the board's fixed
1600 x 1000 coordinates, Arial with a sans-serif fallback (12-128 board
pixels), and a line height of 1.25 times the font size. Rendering uses the
same centered font box as the draft textarea, so confirmation preserves the
glyph position. Only explicit newlines break lines; resizing the viewer does
not reflow text. Input is limited to 500 UTF-16 code units and
20 lines, with CRLF and CR normalized to LF. Each label shares the stroke
history as one item; erasing overlays it with background-colored strokes.
System font rasterization may differ across platforms. Older viewers that do
not support text operations cannot faithfully replay these newer recordings.

The producers live in `web/interview.js`, one call site per kind, all of them
through `recordReplay`: one answer to "is this server recording" and one place
the replay stops when the server says it has heard enough. Events are batched to
the server's own limit of thirty two and flushed every second, and a batch that
fails is dropped rather than retried, because a queue that grew through an
outage would deliver a burst of stale state on top of the newer state that had
already arrived. A `413` or a `404` stops the producers for the rest of the
interview: over quota and withdrawn consent both mean everything after this is
refused.

The board is the one kind that does not restate itself, and that is what makes
a whiteboard interview replayable at all. One board exported as an image is
over a hundred kilobytes, which is past the per-payload ceiling on its own and
would spend the whole per-interview budget on a handful of frames; the same
board as the strokes that drew it is a few kilobytes and arrives as operations,
so any moment of the interview can be redrawn rather than the few that could be
photographed. `web/whiteboard.js` is the one model: the candidate draws on it,
the replay page and this template rebuild from it, and a stroke it refuses
while drawing is a stroke it refuses coming back off the wire.

When the interviewer banks a REACTO phase, the browser adds a board event even
if no stroke changed. That event names the phase and therefore freezes the
current point in the operation journal for review. The same moment is exported
as a JPEG with the phase id in its byte-stream header. The agent retains one
image per phase for the report model, so clearing the live board cannot erase
the Example or Approach evidence that came before it. Replay stores no JPEG:
it rebuilds each checkpoint from the operations it already has.

Cadence is where the per-interview budget goes. The editor rides the debounce
the agent's `code_update` already uses; the board rides the same settle that
sends the interviewer their image, batched so no event outgrows the per-payload
ceiling; the transcript is one event per spoken turn rather than per chunk; the clock is restated every fifteen seconds, because
every second would be twenty-seven hundred events for a number the viewer can
read off the video; and the interviewer's state is sent on the change rather
than on the participant event that happened to carry it.

`CODETRIAL_REPLAY_VERSION` travels through `/runtime-config.js` for the same
reason the consent version does: a second spelling of it in the page would have
every event refused.

The code panel is written with `textContent`. This is the candidate's own code
rendered into a page a recorder screenshots sixty times a second, and markup in
it would be markup in the recording.

Jim is rendered locally rather than subscribed: the interviewer publishes audio
and no video, so the face in the file is the template's own VRM render, its
mouth driven by the amplitude of that audio and its expression by the replay's
`avatar` events.

### Redaction

Removed, not refused. A producer that accidentally carried a token should still
deliver the transcript line beside it, and refusing the whole event would lose
the interview in order to protect it.

- Any key containing `token`, `secret`, `password`, `credential`,
  `authorization`, `apikey`, `privatekey`, `bearer`, `jwt` or `cookie`, at any
  depth. Matched on a lowercased key with `-` and `_` removed, because the
  browser writes `apiKey`, `x-api-key` and `private_key` and a list of exact
  names would let every one of them through.

  `session` is deliberately not on that list: it would take `sessionId` and
  `sessionName` with it, and the session cookie is `HttpOnly` and unreachable
  from any producer.
- Any string that begins, after leading whitespace, with `data:` or `blob:`,
  replaced with `[media removed]`. Whitespace is skipped because a browser that
  wrote `" data:image/png..."` wrote a data URL.
  The direct `text` field of a `text` operation in a board event's `ops` array
  is exempt when it is at most 500 UTF-16 code units: labels are painted as
  literal text, never loaded as URLs. Other fields, nested values and event
  kinds retain the media rule, and secret-key removal still applies.
  Media outside that literal-text field remains forbidden: the video is the provider's,
  delivered under a permission that expires, and a frame smuggled into an event
  outlives it.

This is a key check and a media check, and it does not read values. A bearer
token in the middle of a transcript line, or a signed URL inside a test result,
survives it. The producers are first-party and none of them handle credentials,
and a value-scanning rule would cost false positives on ordinary code and prose
for a case none of them can reach.

Redaction runs where the value stops being the candidate's and starts being this
server's, before anything is stored. A payload that reaches storage unredacted
is one nothing later can un-store.

### `replay_events`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `interview_id` | TEXT | no | `interviews(id)`, `ON DELETE CASCADE` |
| `seq` | INTEGER | no | server-allocated, monotonic per interview |
| `kind` | TEXT | no | one of the seven above |
| `at` | INTEGER | no | the browser's clock |
| `payload` | TEXT | no | redacted JSON |
| `bytes` | INTEGER | no | the payload's size, so the quota is a sum rather than a scan |
| `received_at` | INTEGER | no | this server's clock |

`(interview_id, seq)` is the primary key, so no two events can claim one
position. It does not rule out a gap: only the server allocating the number does
that, and the key is what makes the allocation's answer durable.

`CHECK`s carry the rest of the shape: `seq`, `at` and `bytes` are non-negative
and `kind` is one of the seven. A row that fails one has no meaning for this
table, whoever wrote it.

`ON DELETE CASCADE`, unlike `recordings`. Nothing here is a handle to media
somewhere else, so losing these rows loses only what they say.

## The delivery queue

Between a recording that has a file and a candidate who can read it. One row per
recording that still owes a delivery, and none for one that does not: success
deletes the row and giving up deletes it too, because `recordings.state` and
`recordings.error` are where an outcome lives and a queue that kept its own
history would be a second answer that can disagree.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `recording_id` | TEXT | no | primary key, `recordings(id)` `ON DELETE CASCADE` |
| `attempts` | INTEGER | no | incremented by the claim, not by the outcome |
| `run_after` | INTEGER | no | when this row is next due |
| `claimed_at` | INTEGER | yes | null while nobody holds it |
| `claim` | TEXT | yes | the token that claim was taken under |
| `error` | TEXT | yes | the last failure, for an operator reading the queue |
| `created_at`, `updated_at` | INTEGER | no | epoch seconds |

The claim is the whole concurrency story. A worker claims a row before it
touches Drive, so two workers cannot both see no `drive_file_id`, both upload,
and leave the loser's file in the Shared Drive with nothing naming it and
nothing able to delete it. The claim and the attempt count move in the same
statement as the selection, inside an `IMMEDIATE` transaction.

A recording the delivery queue still owes work on is not stale, whatever its
`updated_at` says: the sweeper skips every recording with a queue row, claimed
or not. An upload runs for up to half an hour and touches nothing while it does,
so without that the sweeper fails it mid-transfer and the worker then deletes
the file it had just uploaded. The kill switch still takes it, because a kill
switch that waited for an upload is not one.

A claim older than an hour is reclaimable, because the worker holding it may
have died with the process. An hour rather than a few minutes: a claim that
expires under a running upload is how two workers end up uploading at once,
which is the thing the claim exists to prevent, and a forty-five minute
interview is a few hundred megabytes that finish inside it on any link worth
recording over.

Every later write names the claim it was made under, and a write that finds the
row is no longer its own does nothing rather than treating it as a failure. A
worker whose claim expired mid-upload would otherwise delete or reschedule the
row its replacement is holding, or fail a recording somebody else is halfway
through delivering and take the file with it.

The transition to `transferring` and the queue insert are two writes, so a
process that dies between them leaves a recording that owes a delivery and a
queue that has never heard of it. The sweeper repairs that: any `transferring`
recording the queue does not know about is queued, before the same sweep reads
its stale rows rather than after, because a restart longer than the stale window
leaves exactly such a row and the other order fails the recording it had just
queued a delivery for. That is cheaper than a wider
transaction across two modules, and it is the sweep that already exists to find
work nothing is moving.

Three attempts, at zero, one minute and five. The first is the delivery itself.
An attempt may send a Drive create request whose answer it never reads, and
Drive can finish that file afterwards. So the attempt writes
`drive_create_sent_at` on the recording as the last step before the request
goes out, after its duplicate search found nothing, in the same write that
checks the row is still `transferring` with consent and names no file, and
clears it when it records the file ID. A token or search that fails sends no
create and writes no time, so its retry waits only the backoff. A create Drive
answered with a client error (a 4xx) made no file, and neither did one whose
token could not be had, so the attempt clears the time it wrote and its retry
also waits only the backoff; a timeout, a lost connection, an answer that
cannot be read or a server error (a 5xx) may still have made the file, and
keeps the time. It records the ID only
while the row still carries the time it wrote: a worker whose claim lapsed
under a clock step, answered after its replacement sent a create of its own,
deletes the file it was answered with rather than end the wait on the
replacement's create. While that time is less
than `DELIVERY_CLAIM_SECONDS` old the claim does not hand the delivery out
again, because the retry's own search before creating would race the file, and
a deletion does not search for it either (below). One rule on every path: the
wait is the recording's, not the queue row's, so it holds after the last
attempt has dropped the row, and a failed attempt releases its claim like any
other.
After the third the recording is `failed` with `drive_failed` and the queue row
is deleted, in one transaction and only under the worker's own claim. If the
database refuses that write, the worker logs it and the row stays, so the
delivery is tried again each time the claim expires, until the write succeeds.
One transaction, because a recording still `transferring` with an empty queue is
exactly what the sweeper's repair looks for, and the retry an operator is supposed to authorize
would happen by itself. The row is gone because a queue row nobody will attempt
again is work that never happens and the sweeper would eventually abandon the
recording with a less useful reason.

A `308` is read for the bytes the session says it holds, and the header has to
be exactly `bytes=0-n` within the object's size. Anything else is a header this
code cannot act on, and guessing at it moves the offset past bytes that were
never stored, which finishes a file with a hole in it.

`retry_delivery`, the recovery `drive_failed` names, is an operator inserting a
queue row by hand. The worker reopens a `drive_failed` recording when it claims
one, guarded in the statement rather than in the transition table: "failed for
this one reason" is not a state the table has, and giving it one would make every
other failure re-openable too. When the database fails to write the reopen, the
claim is left to expire rather than released, since releasing would delete the
queue row and the retry with it. The bytes never left the staging bucket, which is
why this is a delivery to retry rather than an interview to record again.
The sweeper and the worker run side by side, so a deletion claims its row
before it deletes anything, by writing `expires_at` on a row in `ready`,
`failed` or `cleanup_failed`, and the reopen refuses a row with an
`expires_at`. Whichever write lands first wins: a deletion that finds the row
reopened leaves its file to the retry, and a retry that finds it claimed leaves
it to the deletion. The reopen also refuses a row whose interview has withdrawn
consent, in the same statement: withdrawal makes the row due for deletion at
once, and a retry would share a recording the candidate has taken consent back
from.

Enqueueing happens where a recording reaches `transferring`, and only when that
transition moved the row. A webhook LiveKit sent twice must not become two
deliveries; the queue's `ON CONFLICT DO NOTHING` is the second half of that
rather than the first.

## Google Drive delivery

All calls carry `supportsAllDrives=true`. Without it the API pretends a Shared
Drive file does not exist, which surfaces as a 404 on a file that was just
created.

Metadata creation uses a filename derived only from the recording ID.

```text
POST https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id
{
  "name": "<filename>",
  "parents": ["<shared drive id>"],
  "mimeType": "video/mp4",
  "appProperties": {"codetrial_recording_id": "<recording_id>"}
}
```

Once the ID is stored, the delivery opens a resumable session with
`PATCH /upload/drive/v3/files/<file_id>?uploadType=resumable&supportsAllDrives=true&fields=id`.
The session URI comes back in the `Location` header, and the bytes are `PUT` to
it with `Content-Range`. If the metadata creation reply is lost before the ID
is stored, only an empty file can be left behind. The recording ID in
`appProperties.codetrial_recording_id` lets a retry adopt that file and lets
retention look it up without an ID on the row:

```text
GET https://www.googleapis.com/drive/v3/files
  ?q=appProperties has { key='codetrial_recording_id' and value='<recording_id>' }
  &corpora=drive&driveId=<shared drive id>
  &includeItemsFromAllDrives=true&supportsAllDrives=true
```

Chunks are `UPLOAD_CHUNK_BYTES`, eight megabytes, which is a multiple of the
256 KiB the protocol requires and small enough that one chunk is the memory a
delivery costs. A retryable answer, `429`, `500`, `502`, `503` or `504`, and a dropped
connection are both handled by asking the session what it actually holds and
carrying on from there, out of a budget of eight for the whole upload. A budget
for the transfer rather than a count per chunk: per chunk is the shape that
looks right and is unbounded, because a session that keeps reporting the same
offset hands back a chunk to re-send and a counter that starts again with each
one never runs out. Everything else is an answer rather than a hiccup, and
attempts beyond the budget belong to the delivery queue, because a retry a
worker cannot see is a retry nobody can bound.

One upload runs for at most half an hour: reading the handles, the duplicate
lookup, creating the file's metadata, sending the media and the writes that
record each step. This is bounded below the queue's claim window. The file is
reserved on the row before any bytes are sent, so a second worker reuses that
file rather than making another, and two workers that race to reserve one keep
the winner's and delete the loser's. Retention does not lean on the claim for
a file the row does not name: it searches for one only once the create the row
last sent is `DELIVERY_CLAIM_SECONDS` old, a time written before the request
goes out. A lost race's cleanup runs after the deadline, so the deadline
cannot cut it off and leave the loser's file behind. A worker whose claim
lapsed leaves alone the grant a row with consent present still names, when that
row is `ready`, when it is `transferring`, since the successor read that grant
from the row and finishes with it, or when `reopen_delivery` can bring it back,
which takes `failed` with `drive_failed` and no deletion begun: its retry reuses
the grant without asking Drive while the recorded deadline holds. While a
`transferring` row, or a `failed` one a retry can bring back, has consent
present and names no grant yet, the worker leaves its grant on the row's file
alone as well: the successor or the retry shares the same file with the same
user, Drive hands it the same permission ID, and the update that follows the
share moves that grant to the deadline the row records. A grant nobody records
expires by itself. A grant with a different ID from the one the row names is
revoked. A `failed` row no retry can bring back, such as one an operator
expired, keeps none either: the worker deletes the staged object and whatever it
made, the grant included. A withdrawn row keeps no grant in any state, a `ready`
one included, so the worker revokes at once the grant it made or extended.

Each range has to come back `206` with the length it asked for, checked before
the body is read and again after. A proxy that ignores `Range` answers `200`
with the whole object, and buffering that is however many gigabytes the
recording is rather than the one chunk this delivery is supposed to cost; a
chunked answer with no length is refused for the same reason.

A `401` clears the cached token. It is the one answer that says the credential
is wrong whatever the local clock thinks, and without clearing it every attempt
in the queue's schedule would reuse the same rejected token.

The permission's expiry is read off the clock at the share rather than when the
delivery was queued. A grant the delivery makes or extends runs for the whole
twenty-four hours from that reading, and an upload that took forty minutes would
otherwise hand the candidate twenty-three hours and twenty minutes of it. A
retry that reuses the grant an earlier attempt recorded guarantees less: that
grant has more than `RETENTION_SECONDS - DELIVERY_CLAIM_SECONDS` left at the
share, which is twenty-three hours of the twenty-four. So a delivered recording
is readable for more than twenty-three hours from its share step, and a retry
that finds no more than that left extends or replaces the grant instead, as
"Failures, and what a person does about them" describes.

An interrupted media update leaves the file ID on the row. A retry can open a
new session on the same file, and retention can delete it without a lookup.
For an unnamed file, the delivery and retention use the same duplicate search.
Drive can answer the search with an empty page and a token for the next one, so
the search follows the tokens, ten pages at most. If no file was found and more
pages remain at the limit or Drive reports incomplete results, the search
fails. A delivery then fails as on any Drive error. Retention still deletes the
staged object, but keeps `gcs_object` on the row and leaves it `cleanup_failed`,
so the next pass searches again.

Reader permission, with expiry, and the update that sets its deadline after a
share or extends it on a retry:

```text
POST https://www.googleapis.com/drive/v3/files/{fileId}/permissions
  ?supportsAllDrives=true&sendNotificationEmail=false
{
  "role": "reader",
  "type": "user",
  "emailAddress": "<verified GitHub email>",
  "expirationTime": "<RFC 3339, 24 hours out>"
}

PATCH https://www.googleapis.com/drive/v3/files/{fileId}/permissions/{permissionId}
  ?supportsAllDrives=true
{
  "expirationTime": "<RFC 3339, 24 hours out>"
}
```

A delivery follows the `POST` with the `PATCH`, with the same `expirationTime`,
before it records a deadline. The user may already hold a permission on the file
that no row names, left by a worker that lost its claim or crashed before it
could record one. Google does not document what `permissions.create` does to the
`expirationTime` of a permission that user already holds. In one manual test on
2026-12-19, with a file in My Drive, a second `POST` for the same user answered
with the same permission ID and moved the `expirationTime` to the later value it
asked for. A Shared Drive, which deliveries use, was not tested, so the delivery
does not rely on it: the `POST` settles the permission ID, and the `PATCH`
settles the deadline. Between the two the delivery writes `drive_permission_id`
with a null `drive_permission_expires_at`, so the permission can be revoked, and
a retry after a crash or a refused `PATCH` extends it instead of reusing it. A
delivery that no longer owns the row at that write stops there, without the
`PATCH`. A `404` to the `PATCH` clears both fields and fails the attempt, and
the next one shares again. Any other refusal of a `PATCH`, after a share or on a
retry, fails the attempt while the delivery still owns the row. If it does not,
the lost race's cleanup decides about the permission, so a withdrawal that came
while Drive was asked still revokes it at once.

`expirationTime` is accepted on this permission because it is a `user`
permission with the `reader` role on a file, less than a year out, which is the
whole restriction list Drive documents. It is defence in depth rather than the
retention mechanism: the deletion at expiry is what actually removes the media,
and the permission expiring is what covers the gap if a deletion is late.

A cleanup that deletes a file this delivery uploaded also clears the row's
`drive_file_id`, `drive_permission_id` and `drive_permission_expires_at`, when
the whole cleanup succeeded. If the file deletion worked and the staging
deletion did not, the row still names a file that is gone; that row is one whose
recording has already moved on, which is the only reason this cleanup runs, so
nothing will read the handle again. A handle naming a file that is gone
is worse than no handle: a later attempt reads it, skips the upload, and tries
to share something that is not there.

A permission is always named with the file it is on. Drive cannot revoke one
without that, and the file a delivery is revoking on is not always a file it may
delete: an attempt that reused an earlier upload and then granted its own
permission has to take back the grant and leave the file.

Revocation and deletion, in that order:

```text
DELETE https://www.googleapis.com/drive/v3/files/{fileId}/permissions/{permissionId}?supportsAllDrives=true
DELETE https://www.googleapis.com/drive/v3/files/{fileId}?supportsAllDrives=true
```

## The history routes

What a candidate reads about their own interviews, all three signed in and all
three scoped to the account.

| Route | Answer |
|---|---|
| `GET /api/recordings` | one page, newest first, plus `nextCursor` |
| `GET /api/recordings/{id}` | one recording's state, dates and recovery |
| `GET /api/recordings/{id}/events` | its replay: snapshot, review or tail |

The signed-in `GET /api/session` response includes a boolean
`recordingAvailable`. It is `true` when the server has a recorder and the
signed-in account has a verified email address. The field describes whether
the account can make a recording now, not whether it has existing recordings.
An account without a verified email can still open `/replay` while signed in to
view its existing recordings. The signed-out response omits the field. Clients
can use the session response alone to decide whether to show the lobby's
recordings link: show it only when the session confirms sign-in and the field
is `true`.

The events route has three shapes and two query parameters. Absent or negative
`after` is the snapshot, which keeps the newest row of each replaceable kind and
drops what it replaced. A sequence number is the tail, which drops nothing.
`avatar=history` on the snapshot selects the review read: the snapshot with the
collapse narrowed to the kinds that restate a whole value, `editor` and `stage`,
so the `avatar` and `lifecycle` transition histories survive. The replay page
needs the first to compute the response window described under Integrity
evidence in `docs/integrity-evidence.md`, and the second to say that a window
overlapped a break. The interview no longer has a Pause button, so nothing
writes a `lifecycle` `paused` or `resumed` row now, but a recording saved
before it was removed keeps them, and the replay still reads them: without
those rows a break renders as thinking time. It is the one
parameter the recording template's own read does not accept, because a template
joining late wants Jim's current state and not the history of it. It applies to
the snapshot only: the tail collapses nothing already, so a request carrying
both is answered as the tail it asked for.

The review read costs one row per `avatar` or `lifecycle` transition more than
the snapshot does, which a 45-minute interview keeps to a few hundred short
rows. The browser writes an `avatar` row only on a change and the server
deduplicates the state it publishes, so a turn the interviewer takes is two
rows, one for the speaking and one for the listening after it. How often it can
take one unprompted is bounded by whichever of `SILENCE_COOLDOWN_S`,
`REVIEW_INTERVAL_S` and `TEST_REACTION_COOLDOWN_S` applies, the last being the
tightest at 20 seconds.

Paged by cursor, `<created_at>.<id>`, rather than by offset. A cursor that does
not parse is `400 cursor_invalid` rather than a silent first page, which would
read as a list that repeats itself. An offset shifts
under a row being inserted or deleted, which here means an interview appearing
twice or not at all while somebody scrolls their own history. One more row than
a page is read, which is how "is there another page" is answered without a
second query.

None of these return an object path, a Drive file id or a permission id. Those
are handles to media, and a history page needs to say whether a recording exists
and until when, not where it is kept. The room name is absent for the same
reason: it is a credential's subject.

A deleted or expired recording is `410` on both the detail and the events, with
`recording_deleted` and `replay_expired` respectively: one was taken away and
the other waited too long, and they are different things to the person asking.
That holds for all three shapes of the events read, including the review read:
`gone_response` runs before any of them and `replay_view` checks the deadline
again inside its own transaction, so a widened read is not a way past a deadline
that closed the route beside it.
Cross-account is `404` on all three, because an account that does not own a
recording should not learn it exists.

## Retention and deletion

A recording's media is deleted when its twenty-four hours are up, and
immediately when the candidate withdrew consent. Withdrawal has no deadline
because nothing set one: the recording may never have been delivered.

One case waits. A row that names no Drive file and whose
`drive_create_sent_at` is less than `DELIVERY_CLAIM_SECONDS` (3600 s) old sent a
create whose answer it never recorded, and Drive may still finish that file.
The staged object goes at once, but the search for the file and the tombstone
wait until that time is `DELIVERY_CLAIM_SECONDS` old, whichever path the
delivery ended on: a live worker, a retry in its backoff, or a last attempt
whose queue row is gone. An hour is many times the client's own request
timeout, Drive documents no time by which it finishes a create the client
stopped waiting for, and it is the longest a withdrawal waited before; counted
from the request, it is spent only where a create was sent and may have
landed. A row whose delivery stopped before sending a create does not wait,
nor does one whose create Drive refused with a client error, which clears the
time it wrote, and neither does one whose create answered after the
withdrawal: the delivery that lost the row
deletes the file it was answered with and clears the time it wrote, and only
that time, so a deletion waits on no create that is already settled. The pass
that starts the wait deletes the staged object, clears `gcs_object` (the
create's time is what says a search is owed now) and writes
`recording_deletion_deferred`, once; the passes after it do not select the
row, so they call no provider and write nothing until the wait ends, and the pass that ends it deletes the
object's derived path again.

Withdrawal is read from two places, because they say it at different moments. A
withdrawal during the interview fails the recording with `consent_withdrawn`;
one after delivery leaves a `ready` row the transition table will not move, and
the interview's `consent_withdrawn_at` is the only place that says stop.

Deletion is four steps, in this order, each written down as it succeeds:

1. Revoke the reader permission, then clear `drive_permission_id` and
   `drive_permission_expires_at`.
2. Delete the Shared Drive file, then clear `drive_file_id` and reset
   `drive_upload_pending`. A row that staged its object and names no file
   may still have one after a lost metadata creation reply or an upload by
   an older version. The duplicate search looks up the file by recording ID
   once the row's last create is no longer waited on (above). The staged
   object can go while the search is pending, and its handle stays until the
   search runs unless a sent create's time records the search instead.
   A search that fails still lets step 3 delete
   the object, but not clear `gcs_object`: the column is what says a search is
   still owed, and the next pass repeats the delete, which counts a missing
   file as deleted.
3. Delete the staged object, then clear `gcs_object`. A row that never staged
   has no `gcs_object`, and the object is deleted at the path its id derives; a
   missing file counts as deleted.
4. Tombstone the row, which deletes the interview's replay events in the same
   write.

Any step that fails leaves the recording in `cleanup_failed` with the handles it
could not remove still on the row, and the ones it did remove gone. That is what
makes the next attempt a resumption rather than a repeat: a second revoke on a
permission that is already gone is a call that fails forever. The row is the
progress, and every step is idempotent by construction, because a handle that is
null is a step nothing repeats. The one exception is the staged object of a row
that never staged: its handle is null from the start, and the object is
deleted at the path its id derives on every pass, so a deletion needs the
storage credentials even for a row that never had media.

A step whose remote call worked and whose handle could not be cleared is
reported as a failure too. The next pass repeats that step, which answers `404`
and counts as done; what an operator reading `cleanup_failed` learns is that the
database is the thing that is broken.

A recording whose Egress job was never confirmed stopped is not due, however old
it is. Tombstoning gives up the room name, which is the only thing the orphan
sweep has to stop that job with, and a job nobody can stop keeps writing media
into a bucket the deletion has just emptied. The orphan sweep stops it first and
the next retention pass takes the row. The tombstone asks the same in its own
write, because a start the provider was still answering when consent was
withdrawn can name its job after the deletion claimed the row: the deletion
then stops short of the tombstone, the row keeps its room name and its claim,
and the pass after the sweep's stop deletes what the job wrote meanwhile.

A recording is only due while it is `ready`, `failed` or `cleanup_failed`. One
still `transferring` is being uploaded, and withdrawal moves it out of that
state on its own. Besides withdrawal and an `expires_at` that has come, a
failed row with no `expires_at` is due the retention window after its last
failure when it may have left a Drive file: its error is `drive_failed`, or it
holds a `drive_file_id` or a `gcs_object` whatever its error. The kill switch
replaces `drive_failed` on a delivery whose upload already left a file, and a
staged object says a delivery got as far as uploading, which may have left a
file whose id the row never learned. That window is
also how long an operator has to retry the delivery before the deletion pass
takes the file, the address and the replay, and a retry that fails again starts
it over. A `cleanup_failed` row with no `expires_at` is due at once, because the
failed deletion may have overwritten the original error. A failed row with none of
these, one that failed some other way before any delivery staged it, has no deadline
at all: its staged object is the bucket's lifecycle rule to collect, which is
why that rule is provisioned rather than optional. A deletion claims its row
before it deletes anything by writing `expires_at`, now unless the row already
had one ("The delivery queue" says why), so a row whose deletion did not finish
stays due on every later pass.

`cleanup_failed` is an alert, not a state anything retries silently. It is also
picked up by the next retention pass, so an outage that ends means the deletion
finishes on its own; what it will not do is quietly stop trying.

Cleanup writes its failure code to `delete_error`, leaving the original
delivery failure in `error`. The status route reports `delete_error` first.

A deleted recording keeps the historical failure code, but the interview
status route returns `null` for recovery. The detail route returns HTTP 410.

For Drive failures after the upgrade, the worker logs a refused retry of
an operator-expired recording before or after the sweeper tombstones it.
Withdrawal takes precedence until the tombstone fixes the deletion reason.
On older `cleanup_failed` or `deleted` rows where cleanup overwrote
`drive_failed`, `delete_error` is NULL and the original cause is lost.
The worker drops those retries without an audit line.

The worker consumes a refused retry in the transaction that checks its cause.
It logs at most one line per retry, only after commit. A failed queue
deletion leaves the retry for the next worker. A crash between commit and
logging or a failed write to stderr loses the line.

The tombstone keeps `deleted_at`, `deleted_by`, `error` and `delete_error`.
The worker reads the original delivery failure from `error`. The row gives up
`recipient_email`, `room_name`, `gcs_object`, `drive_file_id`,
`drive_permission_id` and `drive_permission_expires_at`. `tombstone` clears the
deadline, while the schema's `CHECK` covers the address and the locators: an
address kept forever against a file that is gone is the opposite of what
retention means, and the `CHECK` refuses the half-tombstone that would keep
them. `deleted_by` is `expiry`, `consent_withdrawn` or `operator`.

The replay goes with the media. A replay is the interview without the video, so
keeping it after the file is deleted keeps the interview. Ingest already refuses
after a withdrawal; this is what removes what was already stored.

Tombstones are kept indefinitely. They are a few hundred bytes saying a deletion
happened, which is the record an audit asks for, and they carry nothing that
describes a person.

Deleting an account means deleting its recordings first. The composite foreign
key into `interviews` is `RESTRICT` and does not soften once `deleted_at` is
set, so an account delete cascades into `interviews` and fails there.

Two things outside this repository are the operator's, both provisioned in the
list above: the GCS lifecycle rule on the staging bucket, which is the backstop
for objects this pipeline never got to delete, and the Shared Drive policy that
has to permit an expiring reader permission.

`scripts/recording-cleanup.sh` is the operator entrypoint. With no arguments it
lists what is due and changes nothing. `--expire ID...` brings named recordings'
deadlines forward and writes `deleted_by = 'operator'` on them, so the sweeper
deletes their media on its next pass and the tombstone says a person asked
rather than that a deadline arrived. That is the third value `deleted_by` takes,
and this is what produces it.

### Disposable acceptance-retention trigger

The credentialed Recording 1 run must not change the production retention
constant. For its isolated staging database, run
`./scripts/recording-cleanup.sh --db "$CODETRIAL_DB_PATH" --expire "$CODETRIAL_RECORDING_ID"`
after delivery, with the server and its normal sweeper running. This writes the
test row's deadline forward and labels the tombstone `operator`; it does not
delete media itself. The delivery/cleanup harness then polls that exact Drive
file and GCS object until both are absent. A back-dated row is an equivalent
fixture-only trigger, but a global `RETENTION_SECONDS` override is not: it
would change unrelated staging rows and no longer proves the named recording's
cleanup path.

The credentialed harness records one lifecycle document, not three unrelated
passes. After the media phase has written it, run the delivery and cleanup
phases with `CODETRIAL_RECORDING_RECIPIENT_EMAIL` set to the verified recipient
address for delivery, and `CODETRIAL_DB_PATH` set to the isolated staging
database for cleanup. Each phase asks only for what it reads: delivery opens no
database, and cleanup judges no reader permission, because by the time cleanup
runs that grant is meant to have lapsed. It finds exactly one
`<recording_id>.mp4` in the Shared Drive and reads that recipient's single
reader permission, whose expiry must still be active and be no more than 24
hours from verification. That reader must also be the file's only one: counting
the recipient's permissions alone would call a file with a second reader on it
a correctly scoped delivery. The server sets the expiry from its post-upload
clock; comparing it to Drive's earlier `createdTime` would reject valid 24-hour
grants. Cleanup success means both the exact Drive file and GCS object return
HTTP 404 after the server-owned sweeper runs; any other status remains a
failure.

The completed document is judged by `cargo test --test recording_integration --
--ignored lifecycle_acceptance`, which runs only with
`CODETRIAL_RECORDING_INTEGRATION=1` and
`CODETRIAL_RECORDING_LIFECYCLE_ACCEPTANCE=1` set. Both are opt-in because a
media-only pass has no Drive file or cleanup result to judge yet.

The `-- --ignored` is not optional. The test carries `#[ignore]` so that an
ordinary gate run reports it as ignored rather than as passed: it used to return
early when its variables were unset, which meant the suite counted one passing
test whether or not it had judged anything. Without the flag the filter now
matches nothing and the run exits 0 having done nothing, which is the failure
the ignore was added to stop, wearing a different hat.

The script does not talk to Drive or GCS itself, because a second
implementation of a deletion is a second thing that can be wrong about what it
deleted. A marked recording is deleted by the running server, and with no server
running nothing is deleted until there is one, which the script says rather than
implying otherwise.

Copies a candidate or an interviewer already downloaded are outside this
pipeline's control. The consent notice discloses that rather than promising a
deletion nothing here can perform.

## The database

One database, the one at `CODETRIAL_DB_PATH`. Its default is `codetrial.db` in
the directory the config file was read from, so it stays with the installation
rather than with whatever directory the server was started in.
`interviewlab.db` at the repo root is a pre-rename leftover and is not migrated.

Schema changes are appended to `ACCOUNT_MIGRATIONS` in
`src/accounts/schema.rs` and
`ACCOUNT_SCHEMA_VERSION` is bumped. `migrate` reads `PRAGMA user_version`, runs
only the entries after it inside one `IMMEDIATE` transaction, and stamps the new
version, so a migration runs once or not at all. There is no down migration and
no rollback test, because there is nothing to roll back to.

A database stamped with a version above the one the binary knows is refused
rather than opened. Running today's queries against tomorrow's tables is the
failure that has no symptom until it has a bad one.

So an upgrade is one-way. Schema 16 added `drive_upload_pending` and
`drive_create_sent_at`, schema 17 only an index over the size of replay events,
and schema 18 adds `drive_permission_expires_at`; once a build at 18 has opened
a database, a build from before it refuses that database, and going back means
restoring a copy taken before the upgrade.

### `recordings`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | TEXT | no | `recording_id`, primary key, 22 chars from `random_token(16)` |
| `account_id` | INTEGER | no | with `interview_id`, a composite key into `interviews(account_id, id)`, `ON DELETE RESTRICT` |
| `interview_id` | TEXT | no | UNIQUE; one interview is one recording |
| `room_name` | TEXT | yes | the LiveKit room this recorded; cleared when tombstoned |
| `idempotency_key` | TEXT | no | UNIQUE; a retried start must not become a second Egress job |
| `egress_id` | TEXT | yes | null until the provider answers; unique among non-null values |
| `gcs_object` | TEXT | yes | `{prefix}/{recording_id}.mp4`, once staged |
| `drive_file_id` | TEXT | yes | stored after metadata creation, before sending media |
| `drive_upload_pending` | INTEGER | no | 1 when the file has been reserved and its upload has not been confirmed, otherwise 0 |
| `drive_create_sent_at` | INTEGER | yes | when a Drive create was sent whose file ID the row has not recorded; cleared when the ID that create answered with is recorded (a file a later search found leaves it as it was), Drive refused the create with a client error, the file is given up, or a delivery that lost the row deleted the file its create answered with, null on rows from before schema 16 |
| `drive_permission_id` | TEXT | yes | set when the reader permission is granted |
| `drive_permission_expires_at` | INTEGER | yes | the Drive grant's expiry, written once Drive confirms it and copied into `expires_at` when the row becomes `ready`; null on rows from before schema 18 and until Drive confirms the deadline of a new grant, and a retry extends both; a `CHECK` refuses it on a row with no `drive_permission_id` |
| `recipient_email` | TEXT | yes | the verified address the file was shared with, copied at start; cleared when tombstoned |
| `state` | TEXT | no | the lifecycle state; the transition table above is its authority |
| `error` | TEXT | yes | a short machine code, never a provider message |
| `retries` | INTEGER | no | default 0 |
| `duration_seconds` | INTEGER | yes | from the provider, once the recording ends |
| `created_at`, `updated_at` | INTEGER | no | epoch seconds |
| `started_at`, `ended_at`, `ready_at` | INTEGER | yes | each null until it happens |
| `expires_at` | INTEGER | yes | the retention deadline |
| `stopped_at` | INTEGER | yes | when the provider agreed to stop; an egress id with no `stopped_at` is a job still running |
| `deleted_at` | INTEGER | yes | when the media was deleted |
| `delete_error` | TEXT | yes | the cleanup failure code, retained after the sweeper tombstones the recording |
| `quota_exceeded` | INTEGER | no | default 0; set when the replay hit a ceiling and stopped growing |
| `deleted_by` | TEXT | yes | `expiry`, `consent_withdrawn`, or `operator` |

Two `CHECK`s state one rule in both directions:

```sql
CHECK (deleted_at IS NOT NULL
       OR (room_name IS NOT NULL AND recipient_email IS NOT NULL))
CHECK (deleted_at IS NULL
       OR (room_name IS NULL AND recipient_email IS NULL
           AND gcs_object IS NULL AND drive_file_id IS NULL
           AND drive_permission_id IS NULL))
```

A recording that exists must know which room it recorded and who it is for. A
recording that has been deleted must have given up both, and every locator for
bytes that are gone. `NOT NULL` states the first half and cannot state the
second, and a tombstone that quietly kept a candidate's address would be a
deletion that deleted the wrong thing. `egress_id` and the tombstone fields
stay: they are what a later audit is answered from.

The foreign key is composite rather than two independent references. Two
references can disagree: each would be satisfied, and the row would attach one
account's recording to another account's interview. There is no separate
reference to `users`, because it would add nothing; an account cannot be deleted
without cascading through `interviews`, and that is where the refusal happens.
`interviews` therefore carries a unique index on `(account_id, id)`, which is
what a composite foreign key needs on the parent side.

Indexes: `recordings_by_account`, a partial unique index
`recordings_by_egress` over non-null `egress_id`, and a partial
`recordings_by_expiry` over rows that have a deadline and are not yet deleted.

The foreign key is `RESTRICT`, not `CASCADE`. Nothing here holds media; what it
holds is the handles, and deleting the row that says a file exists is how the
file becomes unreachable and undeletable. Deleting an account cascades into
`interviews`, that cascade reaches this `RESTRICT`, and the whole delete fails.

Removing the row stays an explicit step: `RESTRICT` does not soften once
`deleted_at` is set, so whatever deletes accounts has to delete their recordings
first. `sweep_expired_sessions` already excludes accounts that own one, in one
transaction with its session delete, because otherwise it would fail the
statement rather than skip the row, after the sessions had already gone.

`recipient_email` is a copy rather than a lookup: the account's verified address
can change afterwards, and the permission that was granted did not.

`id` is declared `TEXT PRIMARY KEY NOT NULL`, saying the same thing twice on
purpose. SQLite permits NULL in any primary key that is not an INTEGER rowid
alias, and permits several of them, so `PRIMARY KEY` alone is not the constraint
it reads as. `interviews.id` and `reports.id` carry the same hole and keep it:
nothing inserts a NULL id, and rebuilding a table another table's foreign key
already points at costs more than a hole no code path reaches.

### `interviews`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `id` | TEXT | no | primary key |
| `account_id` | INTEGER | no | `users(id)`, `ON DELETE CASCADE` |
| `consent_version` | TEXT | no | the wording that was shown |
| `consent_at` | INTEGER | no | when it was agreed to |
| `consent_withdrawn_at` | INTEGER | yes | set once, by `DELETE /api/interviews/{id}/consent` |
| `room_name` | TEXT | yes | claimed once by `/api/token`; one consent is one room |

A partial unique index on `(account_id, consent_version)` over rows with no room
and no withdrawal keeps one pending interview per account and wording, so a
reload reuses it rather than inserting another. Creation reads pending consent
and checks the per-account quota inside an immediate transaction, so another
connection cannot claim that row or spend the remaining quota between the read
and the insert.

## Fixtures

`tests/fixtures/recording/` is generated by
`scripts/gen-recording-fixtures.mjs`, and `scripts/test.sh` runs it with
`--check`. Do not hand-edit: the webhook bodies are compact and newline-free
because the signature covers exactly the bytes on disk, and an editor that adds
a trailing newline invalidates every signature in `webhook-cases.json`.

`webhook-cases.json` carries one case per distinguishable rejection, including
the one a signature alone cannot catch: a body swapped underneath a valid
signature.

## Cost

Not yet checked. Before `CODETRIAL_RECORDING_ENABLED` is turned on in
production, record here the date checked, the pricing page used, the
per-interview estimate for LiveKit Cloud transcoding/egress plus GCS plus
Drive, and who approved it. LiveKit Cloud's included 60 transcode-minutes are a
test budget, not a production allowance.


## Reciprocal audio artifacts

Reciprocal practice uses a separate opt-in audio path described in
[the reciprocal runbook](peer-interviews.md). It does not use this document's
single-candidate recording consent, email delivery, GCS staging or Shared Drive
permissions. No cloud recording resource is provisioned by this change.

Both fixed GitHub-verified members explicitly confirm the same immutable
`saveTranscript` and `saveAudio` choices plus the silent-observer notice before
capture. Saving audio is offered only with a configured private
`CODETRIAL_PEER_AUDIO_DIR`; Unix directories require 0700 and files use 0600.
Only the two members may read a completed WAV. Neither an invite nor presence
in the authenticated roster is recording consent. The observer cannot publish
tracks and starts capture only once the real round is active.

The WAV has two 16 kHz PCM channels, one per fixed member identity, aligned by
capture timestamp. A session is bounded to two hours when audio saving is
configured. Partial files are removed when their writer is dropped. Completed
artifacts expire 24 hours after completion; HTTP reads enforce expiry before
background deletion. Deletion retries retain a durable pending marker.

Either member may stop/delete the shared audio copy. The endpoint first blocks
new reads and future ready transitions, then waits for the observer to close
its writer and unlinks saved and partial files. A late capture finish cannot
resurrect the record. Already downloaded copies cannot be recalled. Deleting
saved audio does not cancel the separately agreed temporary AI transcription
and end-only suggestions; cancelling the session stops the interview.

Transcripts are separately selectable and withdrawable. When not selected,
raw text exists only in bounded observer memory until the same session's
suggestions finish. Raw audio is never written by the recorder without audio
saving. Suggestions can remain for 24 hours regardless of these two raw saving
choices, but do not retain verbatim transcript evidence when text saving was
not selected. A process restart can lose unselected evidence and must not
fabricate or regenerate it from another session.
