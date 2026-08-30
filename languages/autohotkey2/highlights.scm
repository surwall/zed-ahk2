; Syntax highlighting for AutoHotkey v2.
;
; Adapted from the upstream `queries/highlights.scm` of
; holy-tao/tree-sitter-autohotkey, remapped onto the capture names Zed themes
; actually support.
;
; The patterns here are written to be order-insensitive: no two patterns capture
; the same range, so it does not matter whether Zed resolves ties by first or
; last match. Parent/child overlap is fine - the inner node always wins.
; See NOTES.md §5 before adding patterns.

; ---------------------------------------------------------------------------
; Comments
; ---------------------------------------------------------------------------

[
  (line_comment)
  (block_comment)
] @comment

; `;@directive ...` annotations. The inner `directive_name` stays @keyword.
(directive_comment) @comment.doc

; ---------------------------------------------------------------------------
; Directives: #Requires, #Include, #SingleInstance, ...
; ---------------------------------------------------------------------------

; Prefer @preproc, fall back to @keyword for themes without it.
(directive_name) @keyword @preproc
(include_ignore_failure) @keyword @preproc

[
  (file_or_dir_name)
  (lib_name)
  (requirement)
  (version_requirement)
  (warning_type)
  (warning_mode)
  (single_instance_mode)
  (bitness)
] @string.special

(import_directive module: (identifier) @type)
(import_directive alias: (identifier) @type)
(import_directive (export_name export: (identifier) @type))
(import_directive (export_name alias: (identifier) @type))
(module_directive name: (identifier) @type)

; ---------------------------------------------------------------------------
; Keywords
; ---------------------------------------------------------------------------

; `get` and `set` are deliberately absent: they are captured as @function via
; (getter) / (setter) below, which would otherwise tie on the same range.
[
  (if) (else) (while) (for) (loop) (until)
  (return) (break) (continue) (goto)
  (try) (catch) (finally) (throw)
  (switch) (case) (default)
  (class) (extends) (struct)
  (as) (is) (in) (unset)
  (export) (global)
] @keyword

; `static`, `local`, `global` declarations.
(scope_identifier) @keyword

; ---------------------------------------------------------------------------
; Types
; ---------------------------------------------------------------------------

(class_declaration name: (identifier) @type)
(class_declaration superclass: (identifier) @type)
(class_declaration superclass: (member_access member: (identifier) @type))

(struct_declaration name: (identifier) @type)
(struct_declaration superclass: (identifier) @type)

; Numeric struct types (v2.1): Int32, UInt64, Float64, ...
(type_specifier) @type.builtin

; ---------------------------------------------------------------------------
; Functions, methods, properties
; ---------------------------------------------------------------------------

(function_declaration name: (identifier) @function)
(function_expression name: (identifier) @function)
(method_declaration name: (identifier) @function)

(getter (get) @function)
(setter (set) @function)

(function_call function: (identifier) @function)
(call_statement function: (identifier) @function)
(function_call function: (member_access member: (identifier) @function))

(property_declaration name: (identifier) @property)
(typed_property_declaration name: (identifier) @property)
(member_access member: (identifier) @property)

; ---------------------------------------------------------------------------
; Parameters
; ---------------------------------------------------------------------------

(param_sequence (identifier) @variable.parameter)
(byref_param (identifier) @variable.parameter)
(default_param name: (identifier) @variable.parameter)
(optional_param name: (identifier) @variable.parameter)
(variadic_param name: (identifier) @variable.parameter)

; ---------------------------------------------------------------------------
; Built-in variables: `this` and the A_* automatic variables
; ---------------------------------------------------------------------------

((identifier) @variable.special
  (#eq? @variable.special "this"))

((identifier) @variable.special
  (#match? @variable.special "^[Aa]_"))

; ---------------------------------------------------------------------------
; Labels
; ---------------------------------------------------------------------------

(label name: (identifier) @label)
(goto_statement label: (identifier) @label)

; ---------------------------------------------------------------------------
; Hotkeys, hotstrings, remaps
; ---------------------------------------------------------------------------

[
  (hotkey_trigger)
  (hotstring_trigger)
  (remap_origin)
  (remap_destination)
] @constant

(hotstring_replacement) @string

; ---------------------------------------------------------------------------
; Literals
; ---------------------------------------------------------------------------

[
  (integer_literal)
  (float_literal)
  (hex_literal)
] @number

(boolean_literal) @constant.builtin

[
  (string_literal)
  (multiline_string_literal)
] @string

; Continuation-section options behave like directives rather than string content.
[
  (continuation_join)
  (continuation_ltrim)
  (continuation_ltrim_off)
  (continuation_rtrim_off)
  (continuation_allow_comments)
  (continuation_no_escape)
] @punctuation.special

; ---------------------------------------------------------------------------
; Operators and punctuation
; ---------------------------------------------------------------------------

; Some operators surface as aliased named nodes rather than as their raw token,
; so both forms are captured. Overlaps between the two are harmless because they
; resolve to the same capture.
[
  (assignment_operator)
  (bitshift_operator)
  (arrow)
] @operator

; `type_check_operation` is omitted on purpose: its operator is the `is` node,
; already captured as @keyword above.
(additive_operation operator: _ @operator)
(multiplicative_operation operator: _ @operator)
(exponent_operation operator: _ @operator)
(relational_operation operator: _ @operator)
(equality_operation operator: _ @operator)
(inequality_operation operator: _ @operator)
(logical_and_operation operator: _ @operator)
(logical_or_operation operator: _ @operator)
(bitwise_and_operation operator: _ @operator)
(bitwise_or_operation operator: _ @operator)
(bitwise_xor_operation operator: _ @operator)
(prefix_operation operator: _ @operator)
(postfix_operation operator: _ @operator)

[
  "!" "!=" "!=="
  "%" "~"
  "&" "&&" "&="
  "*" "**" "*="
  "+" "++" "+="
  "-" "--" "-="
  "." ".="
  "/" "//" "/=" "//="
  ":="
  "<" "<=" "<<" "<<="
  "=" "==" "=>"
  ">" ">=" ">>" ">>=" ">>>" ">>>="
  "?" "??" "??="
  "^" "^="
  "|" "|=" "||"
] @operator

[
  "(" ")"
  "[" "]"
  "{" "}"
] @punctuation.bracket

[
  ","
  ":"
] @punctuation.delimiter

; The hotkey / hotstring separator.
"::" @punctuation.special
