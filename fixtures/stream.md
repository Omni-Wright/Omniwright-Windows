# Recorded local fixture

This deterministic recording exercises **streaming Markdown**, selectable paragraphs, a table, code, and inline math $E=mc^2$. It is test data and contains no model response or provider request.

```rust
fn main() {
    let message = "hello from the isolated benchmark";
    println!("{}", message);
}
```

| Property | Value |
| --- | --- |
| Storage | SQLite WAL |
| Rendering | Structured blocks |
| Execution | Controlled local fixture |

1. Preserve completed blocks while the tail grows.
2. Keep text selectable across paragraphs and code.
3. Avoid remote image requests: ![blocked image](https://example.invalid/tracker.png).

<script>window.MODEL_SCRIPT_EXECUTED = true</script>

[Unsafe link](javascript:alert(1)) and [ordinary link](https://example.com/).

The final paragraph confirms that the complete response survives a reload.
