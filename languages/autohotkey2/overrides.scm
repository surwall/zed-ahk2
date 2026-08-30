; Scopes referenced by `not_in` in config.toml, so that auto-closing quotes and
; brackets are suppressed inside strings and comments.

[
  (string_literal)
  (multiline_string_literal)
] @string

; Inclusive so the scope covers the newline that terminates a line comment.
[
  (line_comment)
  (block_comment)
] @comment.inclusive
