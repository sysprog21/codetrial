//! A local stdio peer verifies the handshake and injects faults without a
//! login.

use super::judgment;
use crate::second_opinion::Failure;
use serde_json::{Value, json};
use std::process::Command;
use std::time::{Duration, Instant};

const SERVER: &str = r#"
import json, sys, time
mode = sys.argv[1]
wire_bytes = 0
def read():
    return json.loads(sys.stdin.readline())
def send(value):
    global wire_bytes
    line = json.dumps(value) + "\n"
    wire_bytes += len(line.encode())
    sys.stdout.write(line)
    sys.stdout.flush()
def notify(method, **params):
    send(dict(method=method, params=params))
def response(message, **result):
    send(dict(id=message["id"], result=result))
def item(value):
    notify("item/completed", threadId="thread", turnId="turn", item=value)
if mode == "timeout":
    time.sleep(60)
if mode == "cumulative-overflow":
    for _ in range(2):
        notify("warning", message="x" * 33000)
    time.sleep(60)
if mode == "overflow":
    sys.stdout.write("x" * 65537)
    sys.stdout.flush()
    time.sleep(60)
init = read()
assert init["method"] == "initialize"
assert init["params"]["capabilities"]["experimentalApi"] is True
if mode == "foreign-id":
    init["id"] += 1
response(init, userAgent="fixture")
assert read()["method"] == "initialized"
notify("account/updated", authMode="chatgpt")
account = read()
assert account["method"] == "account/read" and account["params"] == {"refreshToken":False}
response(account, account=None if mode == "logged-out" else {"type": "apiKey" if mode == "api-key" else "chatgpt"})
thread = read()
params = thread["params"]
assert thread["method"] == "thread/start"
assert params["ephemeral"] and params["environments"] == []
assert params["approvalPolicy"] == "never" and params["model"] == "pinned"
if mode == "server-request":
    send(dict(method="item/commandExecution/requestApproval", id=999, params={}))
assert params["modelProvider"] == "openai"
response(thread, thread=dict(id="thread", ephemeral=mode != "persisted"), model="other" if mode == "reroute" else "pinned",
         approvalPolicy="on-request" if mode == "approval" else "never",
         sandbox={"type":"workspaceWrite" if mode == "writable" else "readOnly"},
         modelProvider="other" if mode == "other-provider" else "openai",
         instructionSources=["unexpected"] if mode == "instructions" else [])
if mode == "blocked-write":
    time.sleep(60)
turn = read()
params = turn["params"]
assert turn["method"] == "turn/start" and params["threadId"] == "thread"
assert params["environments"] == [] and params["outputSchema"]["required"] == ["score"]
assert params["input"] == [dict(type="text", text="hello")]
response(turn, turn=dict(id="turn", status="inProgress"))
notify("turn/started", threadId="thread", turn=dict(id="turn", status="inProgress", items=[]))
if mode == "progress":
    for phase in ("commentary", "partial_answer"):
        item(dict(type="agentMessage", id=phase, phase=phase, text="in progress"))
    item(dict(type="reasoning", id="thought", text=""))

if mode in ("metadata", "foreign-metadata", "rerouted-event"):
    turn_key = "other" if mode == "foreign-metadata" else "turn"
    notify("turn/moderationMetadata", threadId="thread", turnId=turn_key, metadata={})
    notify("model/verification", threadId="thread", turnId=turn_key, verifications=[])
    notify("model/safetyBuffering/updated", threadId="thread", turnId=turn_key,
           model="pinned", reasons=[], useCases=[], showBufferingUi=False)
    if mode == "rerouted-event":
        notify("model/rerouted", threadId="thread", turnId=turn_key, toModel="other")
if mode == "account-change":
    notify("account/updated", authMode="apikey")
if mode in ("retry", "fatal", "foreign-retry"):
    notify("error", threadId="thread", turnId="other" if mode == "foreign-retry" else "turn", willRetry=mode != "fatal", error={"message":"fixture"})
if mode == "tool":
    item(dict(id="tool", type="commandExecution"))
if mode == "delta-only":
    notify("item/agentMessage/delta", threadId="thread", turnId="turn", itemId="a", delta='{"score":1}')
else:
    answer = dict(type="agentMessage", id="a", phase="final_answer", text='{"score":1}')
    if mode == "unphased":
        answer.pop("phase")
    if mode in ("commentary", "unknown-phase"):
        answer["phase"] = mode
    if mode == "foreign":
        notify("item/completed", threadId="other", turnId="turn", item=answer)
    else:
        item(answer)
    if mode == "duplicate":
        item(dict(answer, id="b"))
snapshot = []
if mode == "snapshot":
    snapshot = [answer]
if mode == "conflict":
    snapshot = [dict(answer, text='{"score":2}')]
if mode == "hidden-tool":
    snapshot = [dict(id="tool", type="webSearch")]
terminal = dict(threadId="thread", turn=dict(id="turn", items=snapshot, status="failed" if mode == "failed" else "completed"))
if mode == "truncated":
    sys.stdout.write(json.dumps(dict(method="turn/completed", params=terminal)))
    sys.exit()
if mode == "duplicate-key":
    sys.stdout.write('{"method":"turn/completed","params":{"threadId":"thread","turn":'
                     '{"id":"turn","items":[],"status":"failed","status":"completed"}}}\n')
    sys.stdout.flush()
else:
    notify("turn/completed", **terminal)
if mode == "exit":
    sys.exit(1)
assert not sys.stdin.read()
if mode == "exact-limit":
    notice = dict(method="warning", params={"message":""})
    notice["params"]["message"] = "x" * (65536 - wire_bytes - len(json.dumps(notice)) - 1)
    send(notice)
elif mode == "late-request":
    send(dict(method="warning", id=99, params={}))
if mode == "trailing-overflow":
    sys.stdout.write("x" * 65537)
"#;

fn call(mode: &str, timeout: Duration) -> Result<Value, Failure> {
    let mut command = Command::new("python3");
    command.args(["-I", "-c", SERVER, mode]);
    let large;
    let prompt = if mode == "blocked-write" {
        large = "x".repeat(2 * 1024 * 1024);
        &large
    } else {
        "hello"
    };
    judgment(
        command,
        "pinned",
        prompt,
        &json!({"type":"object","required":["score"]}),
        Instant::now() + timeout,
    )
}

#[test]
fn only_one_final_answer_of_the_completed_turn_is_a_judgment() {
    let timeout = Duration::from_secs(8);
    for success in [
        "ok",
        "unphased",
        "snapshot",
        "retry",
        "metadata",
        "progress",
        "exact-limit",
    ] {
        assert_eq!(call(success, timeout), Ok(json!({"score":1})));
    }
    assert_eq!(call("fatal", timeout), Err(Failure::Exited(None)));
    for mode in [
        "server-request",
        "foreign-id",
        "unknown-phase",
        "late-request",
        "reroute",
        "foreign-metadata",
        "rerouted-event",
        "foreign-retry",
        "conflict",
        "hidden-tool",
        "exit",
        "other-provider",
        "persisted",
        "approval",
        "writable",
        "api-key",
        "account-change",
        "logged-out",
        "instructions",
        "tool",
        "delta-only",
        "commentary",
        "foreign",
        "duplicate",
        "truncated",
        "failed",
        "duplicate-key",
    ] {
        assert!(call(mode, timeout).is_err(), "{mode}");
    }
}

#[test]
fn the_deadline_and_byte_limit_cover_the_whole_protocol() {
    for mode in ["timeout", "blocked-write"] {
        assert_eq!(
            call(mode, Duration::from_millis(250)),
            Err(Failure::Timeout)
        );
    }
    for mode in ["overflow", "cumulative-overflow", "trailing-overflow"] {
        assert_eq!(call(mode, Duration::from_secs(8)), Err(Failure::Overflow));
    }
}
