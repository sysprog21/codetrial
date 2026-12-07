//! The workspace items a changed line touches and their direct references.

use std::collections::BTreeSet;
use std::fmt::Write;

use serde_json::{Value, json};

use crate::model::{FileId, Item, ItemId, ItemKind, Model, Reference};

pub struct Query {
    file: String,
    ranges: Vec<(u32, u32)>,
}

impl Query {
    pub fn parse(value: &str) -> Result<Self, String> {
        let invalid =
            || format!("invalid --refs range '{value}'; expected file:start-end[,start-end]");
        let (file, ranges) = value.rsplit_once(':').ok_or_else(invalid)?;
        let file = workspace_relative(file).ok_or_else(invalid)?;
        let ranges = ranges
            .split(',')
            .map(|range| {
                let (first, last) = range.split_once('-').ok_or_else(invalid)?;
                let first = first.parse::<u32>().map_err(|_| invalid())?;
                let last = last.parse::<u32>().map_err(|_| invalid())?;
                if first == 0 || last < first {
                    return Err(invalid());
                }
                Ok((first, last))
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self { file, ranges })
    }

    pub fn report(&self, model: &Model) -> Result<Value, String> {
        let Some(queried) = model
            .files
            .iter()
            .position(|file| file.path == self.file)
            .map(FileId::new)
        else {
            return Err(format!("--refs: {} is no indexed file", self.file));
        };
        let mut in_file: Vec<_> = model
            .items
            .iter()
            .enumerate()
            .filter(|(_, item)| item.file == Some(queried))
            .collect();
        in_file.sort_by_key(|(_, item)| (item.definition_line, &item.name));
        let mut items = Vec::new();
        for (index, item) in &in_file {
            let overlaps =
                |(start, end): (u32, u32)| self.ranges.iter().any(|&(a, b)| start <= b && a <= end);
            let Some((start, end)) = item.span else {
                if item
                    .definition_line
                    .is_some_and(|line| overlaps((line, line)))
                {
                    items
                        .push(json!({"name": name(model,item), "span": null, "status": "no span"}));
                }
                continue;
            };
            if !overlaps((start, end)) {
                continue;
            }

            // An overlapping child owns the lines it covers. Keep the parent on
            // ranges that touch its own code outside any child.
            let mut children: Vec<_> = in_file
                .iter()
                .filter_map(|(other, candidate)| {
                    let (a, b) = candidate.span?;
                    let more_specific = (a, b) != (start, end)
                        || (matches!(item.kind, ItemKind::Impl | ItemKind::Module)
                            && !matches!(candidate.kind, ItemKind::Impl | ItemKind::Module));
                    (*other != *index && more_specific && start <= a && b <= end).then_some((a, b))
                })
                .collect();
            children.sort_unstable();
            let selected = self.ranges.iter().any(|&(a, b)| {
                let mut first = a.max(start);
                let last = b.min(end);
                for &(child_start, child_end) in &children {
                    if first > last || first < child_start {
                        break;
                    }
                    first = first.max(child_end.saturating_add(1));
                }
                first <= last
            });
            if !selected {
                continue;
            }
            let mut incoming = BTreeSet::new();
            let mut outgoing = BTreeSet::new();
            let id = ItemId::new(*index);
            for reference in &model.references {
                let file = &model.files[reference.file.index()].path;
                if reference.item == id && !reference.test {
                    let holder = reference.holder.map_or_else(
                        || model.tree.display(reference.from),
                        |h| name(model, &model.items[h.index()]),
                    );
                    incoming.insert((file.as_str(), reference.line, holder));
                }
                if reference.file == queried
                    && (start..=end).contains(&reference.line)
                    && written_in(model, id, reference)
                {
                    outgoing.insert((
                        file.as_str(),
                        reference.line,
                        name(model, &model.items[reference.item.index()]),
                    ));
                }
            }
            items.push(json!({"name":name(model,item), "span":[start,end], "references_in": entries(incoming), "references_out": entries(outgoing)}));
        }
        Ok(json!({"file":self.file, "items":items}))
    }
}

/// `file` without `.` components, repeated separators or `..` that a
/// component before it cancels; `None` for an absolute path, one that leaves
/// the workspace, or none at all.
fn workspace_relative(file: &str) -> Option<String> {
    if file.starts_with('/') {
        return None;
    }
    let mut parts = Vec::new();
    for part in file.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Whether `reference` is in `item`'s own code: its holder is `item` or,
/// unless `item` is a function, an item its definition holds; for a module,
/// it is written in that module or one inside it. Code no item holds, such
/// as an `impl` block's header, belongs to every item around its line.
fn written_in(model: &Model, item: ItemId, reference: &Reference) -> bool {
    let definition = &model.items[item.index()];
    if let Some(module) = definition.module {
        return model.tree.is_within(reference.from, module);
    }
    let Some(holder) = reference.holder else {
        return true;
    };
    if definition.kind == ItemKind::Function {
        return holder == item;
    }
    std::iter::successors(Some(holder), |h| model.items[h.index()].enclosing).any(|h| h == item)
}

fn name(model: &Model, item: &Item) -> String {
    if let Some(module) = item.module {
        return model.tree.display(module);
    }
    format!("{}::{}", model.tree.display(item.owner), item.name)
}

fn entries(rows: BTreeSet<(&str, u32, String)>) -> Value {
    let total = rows.len();
    let entries: Vec<_> = rows
        .into_iter()
        .take(20)
        .map(|(file, line, holder)| json!({"file":file,"line":line,"holder":holder}))
        .collect();
    json!({"entries":entries,"total":total,"truncated":total>20})
}

pub fn text(report: &Value) -> String {
    let mut out = String::new();
    for item in report["items"].as_array().into_iter().flatten() {
        let _ = writeln!(out, "{}", item["name"].as_str().unwrap_or_default());
        if item["span"].is_null() {
            out.push_str("  no span\n");
            continue;
        }
        for direction in ["references_in", "references_out"] {
            let refs = &item[direction];
            let _ = writeln!(out, "  {direction} ({} total)", refs["total"]);
            for entry in refs["entries"].as_array().into_iter().flatten() {
                let _ = writeln!(
                    out,
                    "    {}:{} {}",
                    entry["file"].as_str().unwrap_or_default(),
                    entry["line"],
                    entry["holder"].as_str().unwrap_or_default()
                );
            }
            if refs["truncated"] == true {
                out.push_str("    truncated\n");
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::NodeKind;
    use crate::model::tests::Sample;

    fn outgoing(report: &Value, at: usize) -> Vec<&str> {
        report["items"][at]["references_out"]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["holder"].as_str().unwrap())
            .collect()
    }

    #[test]
    fn items_on_one_line_keep_their_own_outgoing_references() {
        let mut sample = Sample::new();
        let owner = sample.module("");
        let x = sample.item(owner, "X", ItemKind::Constant);
        let y = sample.item(owner, "Y", ItemKind::Constant);
        let a = sample.item(owner, "A", ItemKind::Constant);
        let b = sample.item(owner, "B", ItemKind::Constant);
        for (item, line) in [(x, 5), (y, 6), (a, 1), (b, 1)] {
            sample.model.items[item.index()].span = Some((line, line));
            sample.model.items[item.index()].definition_line = Some(line);
        }
        sample.refer(a, x);
        sample.refer(b, y);
        for reference in &mut sample.model.references {
            reference.line = 1;
        }
        let report = Query::parse("src/lib.rs:1-1")
            .unwrap()
            .report(&sample.model)
            .unwrap();
        assert_eq!(report["items"][0]["name"], "p::A");
        assert_eq!(outgoing(&report, 0), ["p::X"]);
        assert_eq!(report["items"][1]["name"], "p::B");
        assert_eq!(outgoing(&report, 1), ["p::Y"]);
    }

    #[test]
    fn a_type_counts_the_references_of_the_members_it_holds() {
        let mut sample = Sample::new();
        let owner = sample.module("");
        let target = sample.item(owner, "Target", ItemKind::Type);
        let holder = sample.item(owner, "Holder", ItemKind::Type);
        let field = sample.member(holder, owner, "Holder::value", ItemKind::Field);
        sample.model.items[target.index()].span = Some((9, 9));
        sample.model.items[holder.index()].span = Some((1, 3));
        sample.model.items[field.index()].span = Some((2, 2));
        sample.model.items[field.index()].enclosing = Some(holder);
        sample.refer(field, target);
        sample.model.references[0].line = 2;
        let report = Query::parse("src/lib.rs:1-1")
            .unwrap()
            .report(&sample.model)
            .unwrap();
        assert_eq!(report["items"][0]["name"], "p::Holder");
        assert_eq!(outgoing(&report, 0), ["p::Target"]);
    }

    #[test]
    fn an_inline_module_counts_the_references_of_the_items_it_holds() {
        let mut sample = Sample::new();
        let owner = sample.module("");
        let inner = sample.model.tree.child(owner, NodeKind::Module, "m");
        let target = sample.item(owner, "Target", ItemKind::Type);
        let module = sample.item(owner, "m", ItemKind::Module);
        let function = sample.item(inner, "f", ItemKind::Function);
        let file = sample.model.items[target.index()].file;
        sample.model.items[module.index()].module = Some(inner);
        sample.model.items[function.index()].file = file;
        for (item, span) in [(target, (9, 9)), (module, (1, 3)), (function, (2, 2))] {
            sample.model.items[item.index()].span = Some(span);
            sample.model.items[item.index()].definition_line = Some(span.0);
        }
        sample.model.references.push(Reference {
            file: file.unwrap(),
            line: 2,
            from: inner,
            holder: Some(function),
            item: target,
            copies: false,
            test: false,
        });
        let report = Query::parse("src/lib.rs:1-1")
            .unwrap()
            .report(&sample.model)
            .unwrap();
        assert_eq!(report["items"][0]["name"], "p::m");
        assert_eq!(outgoing(&report, 0), ["p::Target"]);
    }

    #[test]
    fn workspace_relative_spellings_of_a_file_agree() {
        for spelling in [
            "./src/lib.rs",
            "src/./lib.rs",
            "src//lib.rs",
            "src/x/../lib.rs",
        ] {
            let query = Query::parse(&format!("{spelling}:1-2")).unwrap();
            assert_eq!(query.file, "src/lib.rs", "{spelling}");
        }
        for outside in ["../lib.rs", "/src/lib.rs", "src/../../lib.rs", "."] {
            assert!(
                Query::parse(&format!("{outside}:1-1")).is_err(),
                "{outside}"
            );
        }
    }
}
