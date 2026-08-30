; Outline / symbol structure.

(class_declaration
  (class) @context
  name: (identifier) @name) @item

(struct_declaration
  (struct) @context
  name: (identifier) @name) @item

(function_declaration
  name: (identifier) @name
  head: (function_head) @context) @item

(method_declaration
  name: (identifier) @name
  head: (function_head) @context) @item

(property_declaration
  name: (identifier) @name) @item

(typed_property_declaration
  name: (identifier) @name) @item

(label
  name: (identifier) @name) @item

(hotkey
  trigger: (hotkey_trigger) @name) @item

(hotstring
  trigger: (hotstring_trigger) @name) @item
