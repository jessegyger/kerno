# Parameters, Variables & Expressions Specification

> **Goal:** Every number in the application can be a formula. Users and AI agents can type `width/2 - 3mm` anywhere a number is expected, define named variables, and reference dimensions of sketches and features, with units checked, cycles caught, and renames that never break anything.

Part of [ARCHITECTURE.md](../ARCHITECTURE.md) §6.

---

## 1. Where Expressions Are Accepted

**Everywhere a number is entered:**
* Tool dialogs and pill inputs (distance, angle, radius, count, …)
* On-canvas dimension badges and gizmo value entry (start typing while dragging)
* Sketch dimensions (driving)
* Parameter table
* Virtual numeric keypad on tablets (has `+ − × ÷ ( )`, unit keys, and a parameter picker)
* AI/API commands (`"distance": "wall * 2"`)
* Command palette quick entry (`extrude 20mm`)

A plain number is just the simplest expression. Input fields show the **evaluated value** live under the expression while typing, and errors inline with the offending span underlined.

---

## 2. Parameter Kinds

| Kind | Where defined | Name example | Notes |
| :--- | :--- | :--- | :--- |
| **User parameter** | Parameter table | `width`, `wall`, `hole_count` | Name, expression, unit kind, comment, favourite flag |
| **Sketch dimension** | Created by dimensioning in a sketch | `d1`, `d2` (auto) → renamable to `slot_len` | Driving dims are parameters; reference dims are read-only values |
| **Feature parameter** | Any numeric field of a feature | `Extrude1.distance`, `Fillet2.radius` | Addressable by `FeatureName.field` |
| **Built-in constant** | System | `pi`, `e`, `tau` | Read-only |

All parameter kinds live in **one unified dependency graph** together with features (ARCHITECTURE §4.3).

```typescript
interface Parameter {
  id: ParamId;                 // prm_…  stable, never reused
  name: string;                // display name, unique within document, renamable
  expr: string;                // stored form with ID references, e.g. "{prm_a1} * 2 + 3mm"
  unitKind: UnitKind;          // "length" | "angle" | "count" | "scalar" | "area" | "volume" | "boolean"
  comment?: string;
  favorite?: boolean;
  group?: string;              // optional folder in the table
}
```

---

## 3. Units

### 3.1 Internal representation
* Every evaluated value is a `Quantity { value: number; dim: Dimension }` where `Dimension` is a vector of exponents over base dimensions **length** and **angle** (plus dimensionless). Area = length², volume = length³.
* Internal base units: **mm** and **rad** (ARCHITECTURE §5.1).

### 3.2 Supported unit literals
| Kind | Units |
| :--- | :--- |
| Length | `um` (`µm`), `mm`, `cm`, `m`, `in` (`"`), `ft` (`'`), `yd`, `mil`, `thou` |
| Angle | `deg` (`°`), `rad`, `grad`, `turn` |
| Area / volume | Derived (`mm^2`, `in^3`, …) |

Imperial composite forms are accepted: `1' 6"`, `3 3/8 in`, `3-3/8"` (parsed as sum of terms).

### 3.3 Bare numbers
* A bare number in a **length** field uses the document's default length unit; in an **angle** field, degrees (configurable).
* Inside an expression, a bare number is **dimensionless**, except when the entire expression is a single bare number (then the field default applies). `width + 5` is therefore an error with a quick-fix ("did you mean `5 mm`?"). This avoids silent unit bugs.
* Trigonometric functions take angles: `sin(30)` treats a bare argument as the default angle unit, with a lint hint to write `sin(30deg)`.

### 3.4 Dimensional analysis
* `+`, `−`, comparisons: operands must have equal dimension.
* `*`, `/`: dimensions combine (`length * length = area`).
* `^`: exponent must be dimensionless; the base dimension is raised (integer exponents only for dimensioned bases).
* Functions declare signatures (`sqrt(area) → length`, `atan2(length, length) → angle`).
* The final result must match the field's `unitKind`; mismatches are errors with a clear message ("expected a length, got an angle").

---

## 4. Grammar

Pratt (precedence-climbing) parser, hand-written, no dependencies.

```ebnf
expression   = ternary ;
ternary      = logic_or [ "?" expression ":" expression ] ;
logic_or     = logic_and { "||" logic_and } ;
logic_and    = comparison { "&&" comparison } ;
comparison   = additive [ ( "==" | "!=" | "<" | "<=" | ">" | ">=" ) additive ] ;
additive     = multiplicative { ( "+" | "-" ) multiplicative } ;
multiplicative = unary { ( "*" | "/" | "%" ) unary | implicit_unit } ;
unary        = [ "-" | "+" | "!" ] power ;
power        = postfix [ "^" unary ] ;                 (* right-associative *)
postfix      = primary [ unit ] ;                      (* 5mm, (a+b)in *)
primary      = number | identifier | member | call | "(" expression ")" ;
member       = identifier "." identifier ;             (* Extrude1.distance, Sketch1.d3 *)
call         = identifier "(" [ expression { "," expression } ] ")" ;
number       = digits [ "." digits ] [ ( "e" | "E" ) [ "+" | "-" ] digits ] | fraction ;
fraction     = digits "/" digits ;                     (* only directly before an imperial unit: 3/8in *)
identifier   = letter { letter | digit | "_" } ;
```

* `×` and `÷` are accepted as aliases for `*` and `/` (tablet keypad).
* Decimal separator is always `.` in stored form; locale-specific input (`,`) is normalized at the input field.
* Whitespace is insignificant except inside composite imperial literals.

### 4.1 Functions
| Category | Functions |
| :--- | :--- |
| Arithmetic | `abs`, `min(…)`, `max(…)`, `clamp(x, lo, hi)`, `round(x[, step])`, `floor(x[, step])`, `ceil(x[, step])`, `sign`, `mod(a, b)` |
| Powers | `sqrt`, `cbrt`, `pow(a, b)`, `exp`, `ln`, `log10`, `log2`, `hypot(…)` |
| Trig | `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2(y, x)` (inverse trig returns angles) |
| Conversion | `deg(x)`, `rad(x)`, `toUnit(x, "in")` (display helper; value unchanged) |
| Logic | `if(cond, a, b)` (alias of ternary) |

`round(x, step)` with units: `round(13.7mm, 0.5mm) = 13.5mm`. Useful for manufacturing increments.

### 4.2 Reserved words
`pi`, `e`, `tau`, `true`, `false`, all function names, and all unit literals cannot be used as parameter names. Names are case-sensitive; names differing only by case trigger a warning.

---

## 5. Storage: By ID, Displayed By Name

* **Stored form** replaces every reference with a stable ID token: `{prm_8f2a} * 2 + {feat_91c0.distance} - 3mm`.
* **Display form** substitutes current names: `width * 2 + Extrude1.distance - 3mm`.
* Parsing user input converts names → IDs; unknown names are errors with "create parameter `foo`?" quick-fix.
* **Renaming** a parameter or feature therefore updates every expression automatically, with zero rewriting of stored data.
* Deleting a parameter that is in use is blocked (list of users shown) unless the user chooses "replace with value" or "replace with another parameter".

---

## 6. Evaluation

* Expressions are compiled to a small AST once and evaluated with IEEE-754 doubles, no `eval`, no `Function`, no access to JS globals.
* **Order:** the parameter graph is evaluated first (topological order), then features in timeline order (feature fields can reference earlier features' fields and any parameter).
* **Determinism:** functions that affect geometry use a single, shared math implementation. Values that influence topology (counts, booleans) are computed with exact integer semantics where possible.
* **Validation per field kind:**
  * `count`: must evaluate to an integer ≥ the field's minimum (e.g. pattern count ≥ 1). Non-integers are errors, not silently rounded (use `round()` explicitly).
  * `length` for distances: field declares whether negative values are allowed (negative extrude distance = flip direction) or forbidden (radius).
  * `angle`: field declares range and wrapping behaviour.
* **Errors** (all with source span and message): parse error, unknown identifier, unit mismatch, division by zero, domain error (`sqrt(-1)`, `acos(2)`), non-integer count, out-of-range, cycle.

---

## 7. Dependencies & Cycles

* Every expression contributes edges to the unified graph: `param → param`, `feature.field → param`, `feature.field → otherFeature.field`, `sketchDim → param`.
* **Reference dimensions** (non-driving, measured) can be read by expressions, but any expression that reads a measured value creates a dependency on the **feature that produces the geometry**. If that feature (directly or indirectly) depends on the expression, it's a cycle.
* A feature may only reference fields of features **earlier** in the timeline (or in its own sketch). Forward references are rejected.
* **Cycle detection** runs on every edit (Tarjan SCC). The error message shows the full path: `width → Sketch1.d3 → Extrude1.distance → width`.
* Changing a parameter triggers regen from the **earliest** dependent feature (ARCHITECTURE §8.2).

---

## 8. Parameter Table UI

* Columns: name, expression, evaluated value (in display units), unit kind, comment, used-by count, favourite.
* Sketch dimensions and feature parameters appear in collapsible sections; favourites are pinned at the top and also shown in a compact floating panel for quick tweaking.
* Inline editing with the same expression input (live value, errors, autocomplete of names/functions/units).
* "Used by" opens a list that highlights dependent features in the timeline and viewport.
* Scrubbing: drag horizontally on a value to change it, regen live (throttled; preview pipeline).
* Import/export parameters as CSV/JSON (for spreadsheets and design tables later).

---

## 9. API Surface

| Command / Query | Purpose |
| :--- | :--- |
| `param.create({ name, expr, unitKind, comment? })` | Create user parameter |
| `param.set({ param, expr })` | Change expression (by ID or name) |
| `param.rename({ param, name })` | Rename (all references follow) |
| `param.delete({ param, replaceWith? })` | Delete, optionally replacing uses |
| `param.list()` / `param.get(param)` | Query current values, units, users |
| `expr.evaluate({ expr, unitKind })` | Dry-run evaluate an expression in document context (for AI and input fields) |
| `expr.dependencies({ target })` | Upstream/downstream dependency listing |

---

## 10. Future-Ready (designed for, not in v1)

* **Configurations / design tables:** a table of parameter sets selecting variants of the same part.
* **Cross-document parameters** for assemblies (`{doc:…/prm_…}` tokens).
* **String parameters** for engraved text features.
* **Conditional suppression:** feature `suppressed` driven by a boolean expression.

---

## 11. Test Plan

* Parser: every grammar rule, precedence, associativity, imperial composite literals, locale normalization.
* Units: dimensional algebra table tests; all conversions round-trip within 1e-12 relative.
* Evaluation: domain errors, integer counts, ranges, ternaries.
* Storage: name↔ID round-trip; rename and delete flows.
* Cycles: generated random graphs (fast-check) with known cycles must always be detected; acyclic graphs never flagged.
* Determinism: same document evaluates bit-identically in Node and browsers.
