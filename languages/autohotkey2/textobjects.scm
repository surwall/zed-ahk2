; Text objects for vim mode: `af`/`if`, `ac`/`ic`, `gc`, and the `]m` / `]]`
; motions.

(function_declaration
  body: (function_body (block "{" (_)* @function.inside "}"))) @function.around

(method_declaration
  body: (function_body (block "{" (_)* @function.inside "}"))) @function.around

(function_declaration) @function.around
(method_declaration) @function.around
(function_expression) @function.around
(fat_arrow_function) @function.around

(getter) @function.around
(setter) @function.around

(class_declaration
  body: (class_body) @class.inside) @class.around

(struct_declaration
  body: (struct_body) @class.inside) @class.around

; A hotkey body reads like a function for navigation purposes.
(hotkey) @function.around

(line_comment)+ @comment.around
(block_comment) @comment.around
