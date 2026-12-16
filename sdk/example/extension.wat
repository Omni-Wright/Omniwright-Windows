(module
  (import "env" "memory" (memory 64 64))
  (func (export "run") (param $command i32) (param $length i32) (result i32)
    (local.get $length)))
