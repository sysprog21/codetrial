//! One ephemeral app-server turn over newline-delimited JSON on stdio.

use super::{Failure, MAX_OUTPUT, holds_required, json_object};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::Instant;

/// Runs the already bounded app server and accepts one terminal, structured
/// answer.
pub(super) fn judgment(
    mut command: Command,
    model: &str,
    prompt: &str,
    schema: &Value,
    deadline: Instant,
) -> Result<Value, Failure> {
    if Instant::now() >= deadline {
        return Err(Failure::Timeout);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command
        .spawn()
        .map_err(|_| Failure::Unavailable("could not start"))?;
    match Peer::open(&mut child, deadline).and_then(|peer| peer.turn(model, prompt, schema)) {
        Ok(answer) => match crate::child::wait_until(&mut child, deadline) {
            Ok(Some(status)) if status.success() => Ok(answer),
            Ok(Some(status)) => Err(Failure::Exited(status.code())),
            Ok(None) => Err(Failure::Timeout),
            Err(_) => Err(Failure::Exited(None)),
        },
        Err(failure) => {
            crate::child::kill_group(&mut child);
            let _reaped = child.wait();
            Err(failure)
        }
    }
}

struct Peer {
    input: Sender<Value>,
    output: Receiver<Result<Option<Vec<u8>>, Failure>>,
    written: Receiver<()>,
    deadline: Instant,
}

impl Peer {
    fn open(child: &mut Child, deadline: Instant) -> Result<Self, Failure> {
        let mut stdin = child.stdin.take().ok_or(Failure::Exited(None))?;
        let stdout = child.stdout.take().ok_or(Failure::Exited(None))?;
        let (input, messages) = mpsc::channel::<Value>();
        let (report, output) = mpsc::channel();
        let (whole, written) = mpsc::channel();
        let broken = report.clone();
        std::thread::spawn(move || {
            for message in messages {
                if writeln!(stdin, "{message}").is_err() {
                    let _reported = broken.send(Err(Failure::Exited(None)));
                    return;
                }
            }
            let _whole = whole.send(());
        });

        // The byte ceiling applies even to a peer writing continuously without
        // a newline.
        std::thread::spawn(move || {
            let limit = u64::try_from(MAX_OUTPUT)
                .unwrap_or(u64::MAX)
                .saturating_add(1);
            let mut reader = BufReader::new(stdout.take(limit));
            let terminal = loop {
                let mut line = Vec::new();
                match reader.read_until(b'\n', &mut line) {
                    Ok(0) => break Ok(None),
                    Ok(_) if reader.get_ref().limit() == 0 => break Err(Failure::Overflow),
                    Ok(_) if line.last() != Some(&b'\n') => break Err(Failure::Malformed),
                    Ok(_) => {
                        if report.send(Ok(Some(line))).is_err() {
                            return;
                        }
                    }
                    Err(_) => break Err(Failure::Exited(None)),
                }
            };
            let _reported = report.send(terminal);
        });
        Ok(Self {
            input,
            output,
            written,
            deadline,
        })
    }

    fn send(&self, message: Value) -> Result<(), Failure> {
        self.input.send(message).map_err(|_| Failure::Exited(None))
    }

    fn request(&self, id: u64, method: &str, params: Value) -> Result<Value, Failure> {
        self.send(json!({"id": id, "method": method, "params": params}))?;
        loop {
            let message = self.next()?;
            if let Some(response_id) = message.get("id") {
                if response_id != id || message.get("method").is_some() {
                    return Err(Failure::Malformed);
                }
                if message.get("error").is_some() {
                    return Err(Failure::Exited(None));
                }
                return message
                    .get("result")
                    .filter(|v| v.is_object())
                    .cloned()
                    .ok_or(Failure::Malformed);
            }
            if !background(&message) {
                return Err(Failure::Malformed);
            }
        }
    }

    fn next(&self) -> Result<Value, Failure> {
        receive(&self.output, self.deadline)?.ok_or(Failure::Exited(None))
    }

    fn turn(self, model: &str, prompt: &str, schema: &Value) -> Result<Value, Failure> {
        let initialized = self.request(
            1,
            "initialize",
            json!({
                "clientInfo": {"name": "codetrial", "version": env!("CARGO_PKG_VERSION")},
                "capabilities": {"experimentalApi": true}
            }),
        )?;
        if initialized["userAgent"].as_str().is_none() {
            return Err(Failure::Malformed);
        }
        self.send(json!({"method": "initialized"}))?;
        let account = self.request(2, "account/read", json!({"refreshToken": false}))?;
        if account["account"]["type"] != "chatgpt" {
            return Err(Failure::Unavailable("not logged in to ChatGPT"));
        }
        let thread = self.request(
            3,
            "thread/start",
            json!({
                "model": model,
                "modelProvider": "openai",
                "approvalPolicy": "never",
                "sandbox": "read-only",
                "ephemeral": true,
                "environments": [],
                "dynamicTools": [],
                "allowProviderModelFallback": false
            }),
        )?;
        if thread["model"] != model || thread["modelProvider"] != "openai" {
            return Err(Failure::Unavailable("model changed"));
        }
        if thread["thread"]["ephemeral"] != true
            || thread["approvalPolicy"] != "never"
            || thread["sandbox"]["type"] != "readOnly"
        {
            return Err(Failure::Unavailable("unexpected thread settings"));
        }
        if thread
            .get("instructionSources")
            .is_some_and(|sources| sources.as_array().is_none_or(|paths| !paths.is_empty()))
        {
            return Err(Failure::Unavailable("unexpected instruction source"));
        }
        let thread_id = id(&thread["thread"])?;
        let started = self.request(
            4,
            "turn/start",
            json!({
                "threadId": thread_id,
                "environments": [],
                "input": [{"type": "text", "text": prompt}],
                "outputSchema": schema
            }),
        )?;
        if started["turn"]["status"] != "inProgress" {
            return Err(Failure::Exited(None));
        }
        let turn_id = id(&started["turn"])?;
        let answer = holds_required(self.completed_turn(thread_id, turn_id)?, schema)?;

        // EOF closes the app server. A late request, excess output or failed
        // exit still invalidates the turn, even after the final message was
        // received.
        drop(self.input);
        while let Some(message) = receive(&self.output, self.deadline)? {
            if !background(&message) {
                return Err(Failure::Malformed);
            }
        }
        before(&self.written, self.deadline)?;
        Ok(answer)
    }

    fn completed_turn(&self, thread_id: &str, turn_id: &str) -> Result<Value, Failure> {
        let mut answer = None;
        loop {
            let message = self.next()?;
            if background(&message) {
                continue;
            }
            if message.get("id").is_some() {
                return Err(Failure::Malformed);
            }
            let params = &message["params"];
            if params["threadId"] != thread_id {
                return Err(Failure::Malformed);
            }
            let method = message["method"].as_str().ok_or(Failure::Malformed)?;
            match method {
                "turn/started" | "turn/completed" => {
                    let turn = &params["turn"];
                    if id(turn)? != turn_id {
                        return Err(Failure::Malformed);
                    }
                    if method == "turn/completed" {
                        if turn["status"] != "completed" || !turn["error"].is_null() {
                            return Err(Failure::Exited(None));
                        }
                        let mut snapshot = None;
                        for item in turn["items"].as_array().ok_or(Failure::Malformed)? {
                            completed_item(item, &mut snapshot)?;
                        }
                        if snapshot.is_some() && snapshot != answer {
                            return Err(Failure::Malformed);
                        }
                        break;
                    }
                }
                _ if params["turnId"] != turn_id => return Err(Failure::Malformed),
                "error" if params["willRetry"] == true => {}
                "error" => return Err(Failure::Exited(None)),
                "item/started" | "item/completed" => {
                    let item = &params["item"];
                    if method == "item/completed" {
                        completed_item(item, &mut answer)?;
                    } else {
                        check_item(item)?;
                    }
                }
                "item/agentMessage/delta"
                | "item/reasoning/summaryPartAdded"
                | "item/reasoning/summaryTextDelta"
                | "item/reasoning/textDelta"
                | "thread/tokenUsage/updated"
                | "turn/moderationMetadata"
                | "model/verification"
                | "model/safetyBuffering/updated" => {}
                _ => return Err(Failure::Malformed),
            }
        }
        answer.ok_or(Failure::Malformed)
    }
}

fn id(object: &Value) -> Result<&str, Failure> {
    object["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or(Failure::Malformed)
}

fn check_item(item: &Value) -> Result<(), Failure> {
    id(item)?;
    match item["type"].as_str() {
        Some("agentMessage" | "reasoning" | "userMessage") => Ok(()),
        _ => Err(Failure::Malformed),
    }
}

fn completed_item(item: &Value, answer: &mut Option<Value>) -> Result<(), Failure> {
    check_item(item)?;
    if item["type"] != "agentMessage" {
        return Ok(());
    }
    if answer.is_some() {
        return Err(Failure::Malformed);
    }
    let text = item["text"].as_str().ok_or(Failure::Malformed)?;
    let phase = &item["phase"];
    if phase == "commentary" || phase == "partial_answer" {
        return Ok(());
    }
    if !phase.is_null() && phase != "final_answer" {
        return Err(Failure::Malformed);
    }
    *answer = Some(json_object(text)?);
    Ok(())
}

fn background(message: &Value) -> bool {
    if message.get("id").is_some() {
        return false;
    }
    match message["method"].as_str() {
        Some("account/updated") => message["params"]["authMode"] == "chatgpt",
        Some(
            "remoteControl/status/changed"
            | "warning"
            | "account/rateLimits/updated"
            | "thread/started"
            | "thread/status/changed"
            | "thread/readState/changed"
            | "thread/closed",
        ) => true,
        _ => false,
    }
}

fn receive(
    output: &Receiver<Result<Option<Vec<u8>>, Failure>>,
    deadline: Instant,
) -> Result<Option<Value>, Failure> {
    before(output, deadline)??
        .map(|line| serde_json::from_slice(&line).map_err(|_| Failure::Malformed))
        .transpose()
}

fn before<T>(receiver: &Receiver<T>, deadline: Instant) -> Result<T, Failure> {
    let remaining = deadline
        .checked_duration_since(Instant::now())
        .ok_or(Failure::Timeout)?;
    receiver
        .recv_timeout(remaining)
        .map_err(|error| match error {
            RecvTimeoutError::Timeout => Failure::Timeout,
            RecvTimeoutError::Disconnected => Failure::Exited(None),
        })
}

#[cfg(test)]
#[path = "../../tests/unit/second_opinion/codex_protocol.rs"]
mod tests;
