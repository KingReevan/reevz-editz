//! Putting any text, such as a Windows path, inside an FFmpeg filter.
//!
//! A filter's option value is read twice: once as part of the whole filter graph, where `\ ' [ ]
//! , ;` are special, and once as the option's value, where `\ ' :` are. So it is escaped for the
//! value first, then that is escaped for the graph.

/// `value`, written so a filter option reads it back exactly.
pub fn filter_value(value: &str) -> String {
    let inner = backslash(value, &['\\', '\'', ':']);
    backslash(&inner, &['\\', '\'', '[', ']', ',', ';'])
}

fn backslash(text: &str, special: &[char]) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    for c in text.chars() {
        if special.contains(&c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_for_the_value_then_the_graph() {
        // Checked against FFmpeg 8.1, which reads these back as the original paths.
        assert_eq!(filter_value("C:/plain/model.bin"), r"C\\:/plain/model.bin");
        assert_eq!(filter_value("C:/no such dir/it's,m [1].bin"), r"C\\:/no such dir/it\\\'s\,m \[1\].bin");
    }
}
