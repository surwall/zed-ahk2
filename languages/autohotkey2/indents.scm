; Indentation for braced constructs. Brace-less bodies (`if x` followed by a
; single indented statement) are intentionally not handled: a rule for those
; would double-indent the braced form.

(block "}" @end) @indent
(class_body "}" @end) @indent
(struct_body "}" @end) @indent
(switch_body "}" @end) @indent
(property_declaration_block "}" @end) @indent
(object_literal "}" @end) @indent
(array_literal "]" @end) @indent
(continuation_section ")" @end) @indent

; Case bodies indent under their `case:` / `default:` label.
(case_clause) @indent
(default_clause) @indent
