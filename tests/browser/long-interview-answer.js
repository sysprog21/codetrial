/// A faithful reply and tool trace for `checkpointId`, built from the answer
/// key, which no worker sees.
export function answerFor(bundle, checkpointId) {
  const { schedule, answer_key: answerKey } = bundle;
  const cp = schedule.checkpoints.find((c) => c.checkpoint_id === checkpointId);
  const key = answerKey.checkpoints.find(
    (c) => c.checkpoint_id === checkpointId,
  );
  const byId = new Map(answerKey.facts.map((f) => [f.id, f]));
  const phrase = (fact) => {
    if (fact.match.mode === "rubric")
      return fact.match.concepts.map((c) => c[0]).join(", ");
    return fact.match.tokens[0];
  };
  const text = [
    key.nonce,
    ...key.element_fact_ids.map(
      (id) => `${id.replace(/_/g, " ")}: ${phrase(byId.get(id))}`,
    ),
  ].join(". ");
  const tools = key.tools ?? [key.tool];
  const calls = tools.map((need, i) => ({
    call_id: `call-${checkpointId}-${i + 1}`,
    name: need.name,
    at_s: Math.max(need.not_before_s, cp.stimulus_end_s) + 1,
    ok: true,
    result_text: need.result_fact_ids
      .map((id) => phrase(byId.get(id)))
      .join("\n"),
  }));
  return {
    checkpoint_id: checkpointId,
    reply: {
      text,
      started_at_s: cp.stimulus_end_s + 5,
      completed: true,
      interrupted: false,
      tool_call_ids: calls.map((c) => c.call_id),
    },
    tool_calls: calls,
  };
}
