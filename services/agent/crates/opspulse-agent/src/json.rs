//! Minimal, dependency-free JSON writer (std-only).
//!
//! Produces deterministic, pretty-printed JSON with correct string escaping so
//! the CLI output can be piped straight into `jq` or a policy auditor.

/// Escapes a Rust string into a JSON string literal (including the quotes).
pub fn escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('"');
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// A tiny ordered JSON object builder.
pub struct Object {
    fields: Vec<(String, String)>,
}

impl Object {
    pub fn new() -> Self {
        Self { fields: Vec::new() }
    }

    /// Inserts a pre-rendered JSON value under `key`.
    pub fn raw(mut self, key: &str, value: String) -> Self {
        self.fields.push((key.to_string(), value));
        self
    }

    pub fn str(self, key: &str, value: &str) -> Self {
        self.raw(key, escape(value))
    }

    pub fn bool(self, key: &str, value: bool) -> Self {
        self.raw(key, value.to_string())
    }

    pub fn num(self, key: &str, value: u64) -> Self {
        self.raw(key, value.to_string())
    }

    pub fn arr(self, key: &str, items: &[String]) -> Self {
        self.raw(key, format!("[{}]", items.join(", ")))
    }

    /// Renders the object with two-space indentation.
    pub fn render(&self) -> String {
        if self.fields.is_empty() {
            return "{}".to_string();
        }
        let mut out = String::from("{\n");
        for (i, (k, v)) in self.fields.iter().enumerate() {
            out.push_str("  ");
            out.push_str(&escape(k));
            out.push_str(": ");
            out.push_str(v);
            if i + 1 < self.fields.len() {
                out.push(',');
            }
            out.push('\n');
        }
        out.push('}');
        out
    }
}

impl Default for Object {
    fn default() -> Self {
        Self::new()
    }
}

/// Renders a JSON array of already-rendered object strings.
pub fn array_of(items: &[String]) -> String {
    if items.is_empty() {
        return "[]".to_string();
    }
    let mut out = String::from("[\n");
    for (i, item) in items.iter().enumerate() {
        out.push_str("  ");
        out.push_str(&item.replace('\n', "\n  "));
        if i + 1 < items.len() {
            out.push(',');
        }
        out.push('\n');
    }
    out.push(']');
    out
}
