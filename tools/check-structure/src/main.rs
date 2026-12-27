//! Architectural linter for Rust workspaces: enforces deep modules and narrow
//! interfaces, working like `cargo check` / `cargo clippy`.

mod allow;
mod configuration;
mod format;
mod graph;
mod indexing;
mod lint;
mod model;
mod progress;
mod query;
mod scip;
mod source;
mod workspace;

use std::fmt;
use std::path::{Component, Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

use allow::AllowList;
use configuration::Configuration;
use workspace::Workspace;

pub const TOOL: &str = env!("CARGO_BIN_NAME");

#[derive(Debug)]
pub struct Error(String);

impl Error {
    pub fn new(message: impl Into<String>) -> Error {
        Error(message.into())
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

struct Options {
    scope: Option<String>,
    allow: Option<PathBuf>,
    update_allow: Option<PathBuf>,
    json: bool,
    refs: Option<query::Query>,
    no_index: bool,
    keys: bool,
    ratchet: bool,
    timings: bool,
    all_ties: bool,
    configuration: Configuration,
}

fn usage() -> String {
    format!(
        "\
usage: {TOOL} [crate_or_mod] [--allow <path> [--ratchet]] [--update-allow <path>] [--keys]
       [--format text|json]
       [--timings] [--all-ties] [--target <triple>] [-F, --features <features>] [--all-features]
       [--no-default-features]

Runs architectural lints (module-cycle, tangle, field-leak, shallow-module,
wide-directory) on the Cargo workspace. In text mode under GitHub Actions, each
error is also written as a workflow annotation.

options:
  <crate_or_mod>               check only one crate or module (e.g. my-crate)
  --allow <path>               suppress listed existing debt; new errors still fail
  --ratchet                    with --allow, fail while the list holds an entry
                               that is fixed or smaller (a circle that shrank),
                               so the debt only shrinks; not with <crate_or_mod>
  --update-allow <path>        drop the entries of <path> that are fixed; refuses,
                               writing nothing, a finding not on it; not with
                               <crate_or_mod>, which would drop the rest
  --keys                       print `<lint> <key>` for each finding, the form an
                               allowlist entry starts with, and exit 0
  --refs <file:start-end,...>   list references into and out of the changed items
  --no-index                   with --refs, exit 3 if the index is not warm
  --format text|json           choose the diagnostic format (default: text)
  --timings                    print on stderr how long the index, the model and the
                               lints took
  --all-ties                   list every tie of a circle, not the first seven

configuration, as `cargo check --workspace` takes it:
  --target <triple>            check for the target triple, not the host's
  -F, --features <features>    space or comma separated list of features to
                               activate; may be given more than once
  --all-features               activate all features of every member
  --no-default-features        do not activate the `default` feature

A run checks one configuration: the host's target with default features,
unless these flags or cargo's own configuration (`build.target`, `RUSTFLAGS`)
choose another. Code behind a `cfg` that it leaves off, such as a
`#[cfg(windows)]` module on Linux, is not checked: run once for each
configuration that matters.

A flag's value is the next word, or follows `=`: `--target=<triple>`.
"
    )
}

/// The flags, and whether each takes a value. `-F` is `--features`.
const FLAGS: [(&str, bool); 13] = [
    ("--allow", true),
    ("--refs", true),
    ("--no-index", false),
    ("--format", true),
    ("--keys", false),
    ("--ratchet", false),
    ("--timings", false),
    ("--all-ties", false),
    ("--update-allow", true),
    ("--target", true),
    ("--features", true),
    ("--all-features", false),
    ("--no-default-features", false),
];

/// Reads the command line as cargo reads its own: a flag's value is the next
/// word, or follows `=` in the flag's own (`--target=<triple>`, `-F=a,b`) or
/// `-F` (`-Fa,b`); only `--target` and `--features` may be given more than
/// once.
fn parse_arguments(arguments: &[String]) -> Result<Options, String> {
    let mut options = Options {
        scope: None,
        allow: None,
        update_allow: None,
        json: false,
        refs: None,
        no_index: false,
        keys: false,
        ratchet: false,
        timings: false,
        all_ties: false,
        configuration: Configuration::default(),
    };
    let mut given = Vec::new();
    let mut words = arguments.iter().map(String::as_str).peekable();
    while let Some(word) = words.next() {
        if !word.starts_with('-') {
            if options.scope.replace(word.to_owned()).is_some() {
                return Err(format!("unexpected argument '{word}'"));
            }
            continue;
        }
        let (flag, attached) = split_flag(word);
        let Some(&(flag, takes_value)) = FLAGS.iter().find(|(name, _)| *name == flag) else {
            return Err(format!("unexpected argument '{word}'"));
        };
        if given.contains(&flag) && !matches!(flag, "--target" | "--features") {
            return Err(format!("'{flag}' cannot be given more than once"));
        }
        given.push(flag);
        let value = match (takes_value, attached) {
            (true, Some(value)) => value,
            (true, None) => words
                .next_if(|next| !next.starts_with('-'))
                .ok_or_else(|| format!("'{flag}' needs a value"))?,
            (false, Some(value)) => return Err(format!("'{flag}' takes no value: '{value}'")),
            (false, None) => "",
        };
        let configuration = &mut options.configuration;
        match flag {
            "--allow" => options.allow = Some(PathBuf::from(value)),
            "--update-allow" => options.update_allow = Some(PathBuf::from(value)),
            "--refs" => options.refs = Some(query::Query::parse(value)?),
            "--no-index" => options.no_index = true,
            "--format" => {
                options.json = match value {
                    "text" => false,
                    "json" => true,
                    _ => return Err(format!("unknown format '{value}'; expected text or json")),
                }
            }
            "--keys" => options.keys = true,
            "--ratchet" => options.ratchet = true,
            "--timings" => options.timings = true,
            "--all-ties" => options.all_ties = true,
            "--target" => configuration.target(value)?,
            "--features" => configuration.features(value),
            "--all-features" => configuration.all_features(),
            "--no-default-features" => configuration.no_default_features(),
            _ => unreachable!("{flag} has no meaning"),
        }
    }
    if options.allow.is_some() && options.update_allow.is_some() {
        return Err("'--allow' and '--update-allow' cannot be given together".to_owned());
    }
    if options.keys && (options.allow.is_some() || options.update_allow.is_some()) {
        return Err("'--keys' only lists findings, so it takes no allowlist".to_owned());
    }
    if options.no_index && options.refs.is_none() {
        return Err("--no-index needs --refs".to_owned());
    }
    if options.refs.is_some()
        && (options.scope.is_some()
            || options.allow.is_some()
            || options.update_allow.is_some()
            || options.keys)
    {
        return Err("--refs takes no module scope, allowlist or --keys".to_owned());
    }
    if options.json && (options.keys || options.update_allow.is_some()) {
        return Err("JSON output cannot be combined with --keys or --update-allow".to_owned());
    }
    if options.ratchet && options.allow.is_none() {
        return Err("'--ratchet' needs '--allow'".to_owned());
    }

    // A list is of the whole workspace: written from a scope it would drop
    // every entry outside it, and judged by a scope it would call them fixed.
    if options.scope.is_some() && (options.ratchet || options.update_allow.is_some()) {
        return Err(
            "'--ratchet' and '--update-allow' judge the whole list, so they cannot be given a crate or module"
                .to_owned(),
        );
    }
    Ok(options)
}

/// The flag `word` names, and the value written in it: `--target=<triple>`,
/// and `-F<features>` or `-F=<features>`.
fn split_flag(word: &str) -> (&str, Option<&str>) {
    if let Some(value) = word.strip_prefix("-F") {
        let value = (!value.is_empty()).then(|| value.strip_prefix('=').unwrap_or(value));
        return ("--features", value);
    }
    match word.split_once('=') {
        Some((flag, value)) => (flag, Some(value)),
        None => (word, None),
    }
}

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if matches!(
        arguments.as_slice(),
        [help] if help == "-h" || help == "--help" || help == "help"
    ) {
        print!("{}", usage());
        return ExitCode::SUCCESS;
    }
    let options = match parse_arguments(&arguments) {
        Ok(options) => options,
        Err(message) => {
            eprintln!("{TOOL}: {message}");
            eprint!("{}", usage());
            return ExitCode::from(2);
        }
    };
    match run(options) {
        Ok(status) => status,
        Err(error) => {
            eprintln!("{TOOL}: {error}");
            ExitCode::from(2)
        }
    }
}

fn run(options: Options) -> Result<ExitCode, Error> {
    let workspace = Workspace::discover()?;
    let started = Instant::now();
    let bytes = if options.no_index {
        let cache = indexing::Cache::open(&workspace, &options.configuration)?;
        let Some(bytes) = cache.cached()? else {
            eprintln!("{TOOL}: index not warm");
            return Ok(ExitCode::from(3));
        };
        bytes
    } else {
        indexing::index(&workspace, &options.configuration)?
    };
    let indexed = started.elapsed();
    let modelling = Instant::now();
    let index =
        scip::read(&bytes).map_err(|e| Error::new(format!("rust-analyzer's index: {e}")))?;
    let model = model::build(&index, &workspace)?;
    let modelled = modelling.elapsed();
    if let Some(query) = &options.refs {
        let querying = Instant::now();
        let report = query.report(&model).map_err(Error::new)?;
        if options.timings {
            eprintln!(
                "{TOOL}: timings: index {indexed:.1?}, model {modelled:.1?}, references {:.1?}, total {:.1?}",
                querying.elapsed(),
                started.elapsed()
            );
        }
        if options.json {
            println!("{report}");
        } else {
            print!("{}", query::text(&report));
        }
        return Ok(ExitCode::SUCCESS);
    }
    let model_ready = Instant::now();
    let scope = match &options.scope {
        Some(query) => Some(
            lint::resolve_node(&model, query)
                .ok_or_else(|| Error::new(format!("{query}: no such crate or module")))?,
        ),
        None => None,
    };
    let all = lint::check(&model, scope);
    if options.timings {
        eprintln!(
            "{TOOL}: timings: index {:.1?}, model {:.1?}, lints {:.1?}, total {:.1?}",
            indexed,
            modelled,
            model_ready.elapsed(),
            started.elapsed()
        );
    }

    if options.keys {
        for diagnostic in &all {
            println!("{} {}", diagnostic.lint.name(), diagnostic.key);
        }
        return Ok(ExitCode::SUCCESS);
    }

    // A key is a directory (`src/web/`) or starts with the crate it is in; a
    // list naming none of this workspace's is another workspace's, and judging
    // it here would call every entry fixed. A directory key names one inside
    // the workspace: `../` or an absolute path exists from anywhere and says
    // nothing about which workspace this is.
    let knows = |name: &str| match name.strip_suffix('/') {
        Some(directory) => {
            let directory = Path::new(directory);
            // The workspace root's own key is `./`.
            (directory == Path::new(".")
                || directory
                    .components()
                    .all(|part| matches!(part, Component::Normal(_))))
                && workspace.root.join(directory).is_dir()
        }
        None => lint::resolve_node(&model, name).is_some(),
    };

    // Each list is read once, so one piped in (`--allow /dev/stdin`) is the
    // same list when it is checked here and when it is applied below.
    let allow = match &options.allow {
        Some(path) => Some((path, AllowList::read(path)?)),
        None => None,
    };
    let update = match &options.update_allow {
        Some(path) => Some((path, AllowList::read_or_empty(path)?)),
        None => None,
    };
    for (path, list) in allow.iter().chain(&update) {
        if list.names_nothing_known(knows) {
            return Err(Error::new(format!(
                "{} names no crate or directory of this workspace ({}); run from the \
                 workspace it lists, or, if every crate it names is gone, remove \
                 those entries by hand",
                path.display(),
                workspace.root.display()
            )));
        }
    }

    if let Some((path, list)) = update {
        return match list.updated(&all) {
            Ok(allow) => {
                allow.write(path)?;
                eprintln!(
                    "{TOOL}: wrote {} entries to {}",
                    allow.len(),
                    path.display()
                );
                Ok(ExitCode::SUCCESS)
            }
            Err(new) => {
                for diagnostic in &new {
                    eprintln!(
                        "{TOOL}: {} {} is not on the list; fix it, or add it to {} by hand \
                         with ` # ` and why it is allowed",
                        diagnostic.lint.name(),
                        diagnostic.key,
                        path.display()
                    );
                }
                eprintln!("{TOOL}: {} left unchanged", path.display());
                Ok(ExitCode::FAILURE)
            }
        };
    }

    let total = all.len();
    let (reported, stale, allow_shown) = match allow {
        Some((path, allow)) => {
            // Under a scope the findings are only some of the workspace's, so
            // an entry the scope does not reach is not one that was fixed.
            let fixed = if scope.is_some() {
                Vec::new()
            } else {
                allow.stale(&all)
            };
            let active: Vec<_> = all.into_iter().filter(|d| !allow.is_allowed(d)).collect();
            (active, fixed, Some(path.display().to_string()))
        }
        None => (all, Vec::new(), None),
    };

    let fixed_allowed = stale.len();
    if options.json {
        println!(
            "{}",
            format::json_report(
                &options.configuration,
                &reported,
                total - reported.len(),
                if options.ratchet { &stale } else { &[] },
            )
        );
    } else {
        print!(
            "{}",
            format::render(
                &format::Output::from_env(),
                &reported,
                fixed_allowed,
                allow_shown.as_deref(),
                options.all_ties
            )
        );
    }
    let tight = !options.ratchet || fixed_allowed == 0;
    if !tight && let Some(path) = &options.allow {
        eprintln!(
            "{TOOL}: {fixed_allowed} allowed entries in {} are fixed or smaller; \
             run `{TOOL} --update-allow {}` and commit it, so the debt cannot grow back",
            path.display(),
            path.display()
        );
    }
    Ok(if reported.is_empty() && tight {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(words: &[&str]) -> Result<Options, String> {
        let arguments: Vec<String> = words.iter().map(|&word| word.to_owned()).collect();
        parse_arguments(&arguments)
    }

    fn configuration(words: &[&str]) -> Configuration {
        parsed(words).unwrap().configuration
    }

    #[test]
    fn no_flags_choose_the_default_configuration() {
        let options = parsed(&["my-crate"]).unwrap();
        assert_eq!(options.scope.as_deref(), Some("my-crate"));
        assert_eq!((options.allow, options.update_allow), (None, None));
        assert!(!options.ratchet && !options.timings && !options.all_ties);
        assert!(options.configuration.is_default());
    }

    #[test]
    fn refs_accepts_several_ranges_and_reports_a_definition_without_a_span() {
        use crate::model::{ItemKind, tests::Sample};

        let options = parsed(&[
            "--refs",
            "src/lib.rs:7-7,20-21",
            "--format=json",
            "--no-index",
        ])
        .unwrap();
        assert!(options.json && options.no_index);
        let mut sample = Sample::new();
        let owner = sample.module("");
        let item = sample.item(owner, "value", ItemKind::Constant);
        sample.model.items[item.index()].definition_line = Some(20);
        let report = options.refs.unwrap().report(&sample.model).unwrap();
        let results = report["items"].as_array().unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["name"], "p::value");
        assert_eq!(results[0]["status"], "no span");
        assert!(results[0]["span"].is_null());
    }

    #[test]
    fn a_value_follows_its_flag_or_an_equals_sign_in_it() {
        let spaced = [
            "my-crate",
            "--allow",
            "a.allow",
            "--target",
            "aarch64-apple-darwin",
        ];
        let joined = [
            "--allow=a.allow",
            "--target=aarch64-apple-darwin",
            "my-crate",
        ];
        for words in [&spaced[..], &joined[..]] {
            let options = parsed(words).unwrap();
            assert_eq!(options.scope.as_deref(), Some("my-crate"));
            assert_eq!(options.allow, Some(PathBuf::from("a.allow")));
            assert_eq!(
                options.configuration.to_string(),
                "--target aarch64-apple-darwin"
            );
        }
        for words in [
            &["--update-allow", "b.allow"][..],
            &["--update-allow=b.allow"],
        ] {
            let options = parsed(words).unwrap();
            assert_eq!(options.update_allow, Some(PathBuf::from("b.allow")));
        }
    }

    #[test]
    fn features_are_written_as_cargo_takes_them() {
        let expected = configuration(&["--features", "a,b"]);
        for words in [
            &["--features", "a b"][..],
            &["--features= a , b "],
            &["--features", "a", "--features", "b"],
            &["-F", "a", "-Fb"],
            &["-F=a,b"],
        ] {
            assert_eq!(configuration(words), expected, "{words:?}");
        }
        assert!(configuration(&["--features="]).is_default());
        assert_eq!(
            configuration(&["--no-default-features", "--all-features"]).to_string(),
            "--all-features --no-default-features"
        );
    }

    #[test]
    fn two_targets_are_an_error_since_rust_analyzer_indexes_one() {
        let two = [
            "--target",
            "aarch64-apple-darwin",
            "--target=x86_64-pc-windows-msvc",
        ];
        let error = parsed(&two).err().unwrap();
        assert!(error.contains("one target per run"), "{error}");
        let same = [
            "--target",
            "aarch64-apple-darwin",
            "--target=aarch64-apple-darwin",
        ];
        assert_eq!(
            configuration(&same).to_string(),
            "--target aarch64-apple-darwin"
        );
    }

    #[test]
    fn what_cargo_would_reject_is_an_error() {
        for words in [
            &["--target"][..],
            &["--target="],
            &["--features"],
            &["--target", "--features", "a"],
            &["--all-features", "--all-features"],
            &["--no-default-features=true"],
            &["--allow", "a", "--allow", "b"],
            &["--allow", "a", "--update-allow", "b"],
            &["--keys", "--allow", "a"],
            &["--keys", "--update-allow", "a"],
            &["--ratchet"],
            &["--allow", "a", "--ratchet", "--ratchet"],
            &["my-crate", "--update-allow", "a"],
            &["my-crate", "--allow", "a", "--ratchet"],
            &["--format", "xml"],
            &["--keys", "--format=json"],
            &["--format=json", "--update-allow", "some.allow"],
            &["--refs", "a:0-1"],
            &["--refs", "a:2-1"],
            &["--refs", "a:1-1,"],
            &["--refs", "a:1-2", "--keys"],
            &["--refs", "a:1-2", "--allow", "debt"],
            &["--refs", "a:1-2", "--update-allow", "debt"],
            &["--refs", "a:1-2", "module"],
            &["--no-index"],
            &["--release"],
            &["-p", "my-crate"],
            &["my-crate", "other-crate"],
        ] {
            assert!(parsed(words).is_err(), "{words:?}");
        }
    }
}
