"""Validate bounded Python strategy syntax and lower it to ProScript.

The supplied source is parsed into an AST and inspected node by node. It is
never evaluated, executed, imported, or compiled to executable bytecode.
"""

from __future__ import annotations

import ast
from dataclasses import dataclass
from decimal import Decimal
import math
import re
from typing import Literal, NoReturn


RUNTIME_VERSION = "python-ast-v1"

MAX_SOURCE_CHARS = 20_000
MAX_SOURCE_LINES = 400
MAX_AST_NODES = 2_000
MAX_EXPRESSION_DEPTH = 100
MAX_SERIES = 32
MAX_RULES = 16
MAX_PLOTS = 5
MAX_SHAPES = 5
MAX_LOOKBACK = 2_000

ProgramKind = Literal["strategy", "indicator"]

# Two disjoint declarations, not one permissive set. An indicator has no orders
# and no capital, so importing enter_long() into one is a mistake worth naming
# rather than a name the compiler silently ignores.
STRATEGY_SDK_NAMES = frozenset(
    {
        "strategy",
        "sma",
        "ema",
        "rsi",
        "rma",
        "highest",
        "lowest",
        "atr",
        "percentile",
        "crossover",
        "crossunder",
        "enter_long",
        "exit_long",
        "enter_short",
        "exit_short",
        "stop_loss",
        "trailing_stop",
    }
)
INDICATOR_SDK_NAMES = frozenset(
    {
        "indicator",
        "plot",
        "plot_shape",
        "sma",
        "ema",
        "rsi",
        "rma",
        "highest",
        "lowest",
        "atr",
        "percentile",
        "crossover",
        "crossunder",
    }
)
SDK_NAMES = STRATEGY_SDK_NAMES | INDICATOR_SDK_NAMES

BASE_SERIES = frozenset({"open", "high", "low", "close", "volume", "bar_index"})
INDICATOR_ARITY = {
    "sma": 2,
    "ema": 2,
    "rsi": 2,
    "rma": 2,
    "highest": 2,
    "lowest": 2,
    "atr": 1,
    "percentile": 3,
}
SHAPE_KINDS = frozenset({"triangle_up", "triangle_down", "cross"})
SHAPE_POSITIONS = frozenset({"above", "below"})
# Where a marker sits when plot_shape() does not say, by convention: a buy
# triangle under the bar, a sell triangle over it.
DEFAULT_SHAPE_POSITION = {
    "triangle_up": "below",
    "triangle_down": "above",
    "cross": "above",
}
CROSS_CALLS = frozenset({"crossover", "crossunder"})
EXPRESSION_CALLS = frozenset(INDICATOR_ARITY) | CROSS_CALLS
ORDER_CALLS = {
    "enter_long": "enter long when",
    "exit_long": "exit long when",
    "enter_short": "enter short when",
    "exit_short": "exit short when",
}
RISK_CALLS = frozenset({"stop_loss", "trailing_stop"})
SETTING_RANGES = {
    "initial_capital": (1.0, 1_000_000_000.0),
    "commission": (0.0, 25.0),
    "slippage": (0.0, 25.0),
    "position_size": (0.01, 100.0),
}
SETTING_ORDER = ("initial_capital", "commission", "slippage", "position_size")

IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
RESERVED_NAMES = frozenset(
    STRATEGY_SDK_NAMES
    | BASE_SERIES
    | {
        "initial_capital",
        "commission",
        "slippage",
        "position_size",
        "enter",
        "exit",
        "long",
        "short",
        "when",
        "and",
        "or",
        "not",
        "na",
    }
)
# Mirrors ProScript's own INDICATOR_RESERVED_NAMES: the strategy set plus the
# words the indicator grammar spends. A series named `overlay` or `plot` would
# lower to a line the downstream compiler reads as a setting, not a series.
INDICATOR_RESERVED_NAMES = frozenset(
    RESERVED_NAMES | INDICATOR_SDK_NAMES | {"overlay", "plotshape", "true", "false"}
)
RESERVED_NAMES_BY_KIND: dict[str, frozenset[str]] = {
    "strategy": RESERVED_NAMES,
    "indicator": INDICATOR_RESERVED_NAMES,
}
SDK_NAMES_BY_KIND: dict[str, frozenset[str]] = {
    "strategy": STRATEGY_SDK_NAMES,
    "indicator": INDICATOR_SDK_NAMES,
}


@dataclass(frozen=True, slots=True)
class CompilerError(ValueError):
    """A safe, source-located validation error returned to API clients."""

    message: str
    line: int | None = None
    column: int | None = None

    def __str__(self) -> str:
        return self.message

    def as_dict(self) -> dict[str, str | int | None]:
        return {"error": self.message, "line": self.line, "column": self.column}


def _raise_at(node: ast.AST, message: str) -> NoReturn:
    line = getattr(node, "lineno", None)
    zero_based_column = getattr(node, "col_offset", None)
    column = zero_based_column + 1 if isinstance(zero_based_column, int) else None
    raise CompilerError(message, line, column)


def _utf16_length(value: str) -> int:
    """Measure text as JavaScript/ProScript String.length does."""

    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def _format_number(value: int | float) -> str:
    """Return a finite decimal spelling accepted by the ProScript tokenizer."""

    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError("not a numeric constant")
    try:
        numeric = float(value)
    except (OverflowError, ValueError):
        raise ValueError("numeric constant is outside the supported range") from None
    if not math.isfinite(numeric):
        raise ValueError("numeric constant must be finite")
    # Python preserves signed floating-point zero, but ProScript's setting and
    # constant-argument grammars accept unsigned zero only. Both values are
    # semantically zero, so normalize at the lowering boundary.
    if numeric == 0:
        return "0"
    if isinstance(value, int):
        return str(value)

    rendered = format(Decimal(repr(value)), "f")
    if "." in rendered:
        rendered = rendered.rstrip("0").rstrip(".")
    return rendered or "0"


def _numeric_literal(node: ast.AST, *, allow_sign: bool = True) -> tuple[int | float, str]:
    sign = 1
    value_node = node
    if allow_sign and isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        sign = -1
        value_node = node.operand

    if (
        not isinstance(value_node, ast.Constant)
        or isinstance(value_node.value, bool)
        or not isinstance(value_node.value, (int, float))
    ):
        _raise_at(node, "Expected a finite numeric literal.")

    value = value_node.value * sign
    try:
        return value, _format_number(value)
    except ValueError as error:
        _raise_at(node, str(error).capitalize() + ".")


class _ExpressionRenderer:
    """Validate and render the deliberately small expression grammar."""

    def __init__(self, imported: frozenset[str], known_series: set[str]) -> None:
        self.imported = imported
        self.known_series = known_series

    def render(self, node: ast.AST, depth: int = 0) -> str:
        if depth > MAX_EXPRESSION_DEPTH:
            _raise_at(node, f"Expressions may be nested at most {MAX_EXPRESSION_DEPTH} levels.")

        if isinstance(node, ast.Constant):
            if isinstance(node.value, bool) or node.value is None:
                _raise_at(node, "Boolean and None constants are not supported.")
            if isinstance(node.value, str):
                _raise_at(node, "Strings are only allowed as the declaration title.")
            if not isinstance(node.value, (int, float)):
                _raise_at(node, "Only finite numeric constants are allowed in expressions.")
            try:
                return _format_number(node.value)
            except ValueError as error:
                _raise_at(node, str(error).capitalize() + ".")

        if isinstance(node, ast.Name):
            self._validate_identifier(node.id, node)
            if node.id not in self.known_series:
                _raise_at(node, f'Unknown series "{node.id}". Define it above this expression.')
            return node.id

        if isinstance(node, ast.Call):
            return self._render_call(node, depth)

        if isinstance(node, ast.BinOp):
            operators = {ast.Add: "+", ast.Sub: "-", ast.Mult: "*", ast.Div: "/"}
            operator = operators.get(type(node.op))
            if operator is None:
                _raise_at(node, "Only +, -, *, and / arithmetic operators are supported.")
            left = self.render(node.left, depth + 1)
            right = self.render(node.right, depth + 1)
            return f"({left} {operator} {right})"

        if isinstance(node, ast.BoolOp):
            if isinstance(node.op, ast.And):
                operator = "and"
            elif isinstance(node.op, ast.Or):
                operator = "or"
            else:  # pragma: no cover - all current Python BoolOp variants are above
                _raise_at(node, "Only and/or boolean operators are supported.")
            values = [self.render(value, depth + 1) for value in node.values]
            return f"({f' {operator} '.join(values)})"

        if isinstance(node, ast.UnaryOp):
            if isinstance(node.op, ast.Not):
                return f"(not {self.render(node.operand, depth + 1)})"
            if isinstance(node.op, ast.USub):
                return f"(-{self.render(node.operand, depth + 1)})"
            _raise_at(node, "Only unary - and not operators are supported.")

        if isinstance(node, ast.Compare):
            if len(node.ops) != 1 or len(node.comparators) != 1:
                _raise_at(node, "Chained comparisons are not supported.")
            operators = {
                ast.Gt: ">",
                ast.GtE: ">=",
                ast.Lt: "<",
                ast.LtE: "<=",
                ast.Eq: "==",
                ast.NotEq: "!=",
            }
            operator = operators.get(type(node.ops[0]))
            if operator is None:
                _raise_at(node, "Only numeric equality and ordering comparisons are supported.")
            left = self.render(node.left, depth + 1)
            right = self.render(node.comparators[0], depth + 1)
            return f"({left} {operator} {right})"

        if isinstance(node, ast.Attribute):
            _raise_at(node, "Attribute access is not allowed.")
        if isinstance(node, ast.Subscript):
            _raise_at(node, "Subscript access is not allowed.")
        if isinstance(node, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            _raise_at(node, "Comprehensions are not allowed.")
        if isinstance(node, ast.Lambda):
            _raise_at(node, "Lambda expressions are not allowed.")
        if isinstance(node, ast.NamedExpr):
            _raise_at(node, "Assignment expressions are not allowed.")

        _raise_at(node, f"{type(node).__name__} expressions are not supported.")

    def _render_call(self, node: ast.Call, depth: int) -> str:
        if isinstance(node.func, ast.Attribute):
            _raise_at(node.func, "Attribute access is not allowed.")
        if not isinstance(node.func, ast.Name):
            _raise_at(node.func, "Only direct calls to imported indicator functions are allowed.")

        name = node.func.id
        self._validate_identifier(name, node.func)
        if name not in EXPRESSION_CALLS:
            _raise_at(node.func, f'Calls to "{name}" are not allowed in expressions.')
        if name not in self.imported:
            _raise_at(node.func, f'Import "{name}" from procharting before using it.')
        if node.keywords:
            _raise_at(node, f"{name}() accepts positional arguments only.")

        expected = INDICATOR_ARITY.get(name, 2)
        if len(node.args) != expected:
            suffix = "" if expected == 1 else "s"
            _raise_at(node, f"{name}() requires exactly {expected} positional argument{suffix}.")

        constant_arguments: dict[int, str] = {}
        if name in INDICATOR_ARITY:
            length_position = 0 if name == "atr" else 1
            self._validate_lookback(node.args[length_position])
            if name == "percentile":
                rank, rendered_rank = _numeric_literal(node.args[2])
                if not 0 <= rank <= 1:
                    _raise_at(node.args[2], "percentile() rank must be between 0 and 1.")
                # Render the validated literal directly. In particular, a
                # Python `-0.0` AST is a UnaryOp; rendering that structurally
                # would produce `(-0)`, which ProScript correctly rejects as a
                # non-constant percentile rank even though it equals zero.
                constant_arguments[2] = rendered_rank

        rendered_args = [
            constant_arguments.get(index) or self.render(argument, depth + 1)
            for index, argument in enumerate(node.args)
        ]
        return f"{name}({', '.join(rendered_args)})"

    @staticmethod
    def _validate_identifier(name: str, node: ast.AST) -> None:
        if not IDENTIFIER.fullmatch(name):
            _raise_at(node, "Only ASCII identifiers are supported.")
        if "__" in name:
            _raise_at(node, "Dunder names are not allowed.")

    @staticmethod
    def _validate_lookback(node: ast.AST) -> None:
        length, _ = _numeric_literal(node)
        if isinstance(length, float) and not length.is_integer():
            _raise_at(node, "Indicator lengths must be whole numbers.")
        if not 1 <= length <= MAX_LOOKBACK:
            _raise_at(node, f"Indicator lengths must be between 1 and {MAX_LOOKBACK}.")


class _Compiler:
    def __init__(self, tree: ast.Module, kind: ProgramKind = "strategy") -> None:
        self.tree = tree
        self.kind = kind
        self.sdk_names = SDK_NAMES_BY_KIND[kind]
        self.reserved_names = RESERVED_NAMES_BY_KIND[kind]
        self.imported = self._collect_imports()
        self.known_series = set(BASE_SERIES)
        self.series_names_lower = set(BASE_SERIES)
        self.output: list[str] = []
        self.declaration_seen = False
        self.enter_seen = False
        self.series_count = 0
        self.rule_count = 0
        self.risk_seen: set[str] = set()
        self.plotted: set[str] = set()
        self.shaped: set[str] = set()

    def compile(self) -> str:
        previous_line: int | None = None
        for statement in self.tree.body:
            if previous_line == statement.lineno:
                _raise_at(statement, "Only one top-level statement is allowed per line.")
            previous_line = statement.lineno

            if isinstance(statement, (ast.Import, ast.ImportFrom)):
                continue
            if isinstance(statement, ast.Assign):
                self._compile_assignment(statement)
                continue
            if isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call):
                self._compile_top_level_call(statement.value)
                continue
            self._reject_statement(statement)

        if not self.imported:
            raise CompilerError("Import the required SDK names from procharting.")
        if not self.declaration_seen:
            raise CompilerError(f"Add exactly one {self.kind}() declaration.")
        if self.kind == "indicator":
            if not self.plotted and not self.shaped:
                raise CompilerError("Add at least one plot() or plot_shape() statement.")
        elif not self.enter_seen:
            raise CompilerError("Add at least one enter_long() or enter_short() rule.")
        return "\n".join(self.output)

    def _collect_imports(self) -> frozenset[str]:
        imported: set[str] = set()
        for statement in self.tree.body:
            if isinstance(statement, ast.Import):
                _raise_at(statement, 'Only "from procharting import ..." imports are allowed.')
            if not isinstance(statement, ast.ImportFrom):
                continue
            if statement.level != 0 or statement.module != "procharting":
                _raise_at(statement, 'Only "from procharting import ..." imports are allowed.')
            if not statement.names:
                _raise_at(statement, "Import at least one ProCharting SDK name.")
            for alias in statement.names:
                if alias.asname is not None:
                    _raise_at(statement, "Import aliases are not allowed.")
                if alias.name not in self.sdk_names:
                    if alias.name in SDK_NAMES:
                        _raise_at(
                            statement,
                            f'"{alias.name}" is not part of the ProCharting {self.kind} SDK.',
                        )
                    _raise_at(statement, f'"{alias.name}" is not part of the ProCharting SDK.')
                if alias.name in imported:
                    _raise_at(statement, f'"{alias.name}" is imported more than once.')
                imported.add(alias.name)
        return frozenset(imported)

    def _emit(self, line: int, statements: list[str]) -> None:
        while len(self.output) < line - 1:
            self.output.append("")
        self.output.extend(statements)

    def _compile_assignment(self, statement: ast.Assign) -> None:
        if len(statement.targets) != 1 or not isinstance(statement.targets[0], ast.Name):
            _raise_at(statement, "Assignments require exactly one simple name target.")
        target = statement.targets[0]
        _ExpressionRenderer._validate_identifier(target.id, target)
        lowered_name = target.id.lower()
        if lowered_name in self.reserved_names or lowered_name in self.series_names_lower:
            _raise_at(target, f'"{target.id}" is reserved or already defined.')
        if self.series_count >= MAX_SERIES:
            article = self._article().capitalize()
            _raise_at(
                statement, f"{article} {self.kind} may define at most {MAX_SERIES} series."
            )

        expression = _ExpressionRenderer(self.imported, self.known_series).render(statement.value)
        self._emit(statement.lineno, [f"{target.id} = {expression}"])
        self.known_series.add(target.id)
        self.series_names_lower.add(lowered_name)
        self.series_count += 1

    def _compile_top_level_call(self, call: ast.Call) -> None:
        if isinstance(call.func, ast.Attribute):
            _raise_at(call.func, "Attribute access is not allowed.")
        if not isinstance(call.func, ast.Name):
            _raise_at(call.func, "Only direct ProCharting SDK calls are allowed.")
        name = call.func.id
        _ExpressionRenderer._validate_identifier(name, call.func)
        if name not in self.sdk_names:
            if name in SDK_NAMES:
                _raise_at(
                    call.func,
                    f'Calls to "{name}" are not allowed in {self._article()} {self.kind}.',
                )
            _raise_at(call.func, f'Calls to "{name}" are not allowed.')
        if name not in self.imported:
            _raise_at(call.func, f'Import "{name}" from procharting before using it.')

        if name == self.kind:
            self._compile_declaration_call(call)
            return
        if self.kind == "indicator":
            if name not in {"plot", "plot_shape"}:
                _raise_at(call, f"{name}() may only be used inside a series expression.")
            if not self.declaration_seen:
                _raise_at(call, f"Call indicator() before {name}().")
            if name == "plot":
                self._compile_plot_call(call)
            else:
                self._compile_plot_shape_call(call)
            return
        if name not in ORDER_CALLS and name not in RISK_CALLS:
            _raise_at(call, f"{name}() may only be used inside a series expression.")
        if not self.declaration_seen:
            _raise_at(call, "Call strategy() before order or risk-management calls.")
        if name in ORDER_CALLS:
            self._compile_order_call(name, call)
        else:
            self._compile_risk_call(name, call)

    def _article(self) -> str:
        return "an" if self.kind == "indicator" else "a"

    def _compile_declaration_call(self, call: ast.Call) -> None:
        if self.declaration_seen:
            _raise_at(call, f"Only one {self.kind}() declaration is allowed.")
        if len(call.args) != 1:
            _raise_at(call, f"{self.kind}() requires one positional string title.")
        rendered_title = self._render_title(call.args[0])

        if self.kind == "indicator":
            emitted = [f"indicator {rendered_title}", *self._indicator_settings(call)]
        else:
            emitted = [f"strategy {rendered_title}", *self._strategy_settings(call)]
        self._emit(call.lineno, emitted)
        self.declaration_seen = True

    def _render_title(self, title_node: ast.expr) -> str:
        if not isinstance(title_node, ast.Constant) or not isinstance(title_node.value, str):
            _raise_at(title_node, f"The {self.kind} title must be a string literal.")
        raw_title = title_node.value
        if not raw_title.isprintable():
            _raise_at(title_node, f"The {self.kind} title cannot contain control characters.")
        title = raw_title.strip()
        if not title:
            _raise_at(title_node, f"The {self.kind} title cannot be empty.")
        if _utf16_length(title) > 80:
            _raise_at(title_node, f"The {self.kind} title is limited to 80 characters.")
        if '"' not in title:
            return f'"{title}"'
        if "'" not in title:
            return f"'{title}'"
        _raise_at(title_node, f"The {self.kind} title cannot contain both quote styles.")

    def _indicator_settings(self, call: ast.Call) -> list[str]:
        """Render indicator() keywords. `overlay` is the only one, and it is a bool.

        Booleans are rejected everywhere else in this grammar, so the literal is
        read here rather than through the expression renderer.
        """

        settings: list[str] = []
        for keyword in call.keywords:
            if keyword.arg is None:
                _raise_at(keyword, "Expanded **keyword arguments are not allowed.")
            if keyword.arg != "overlay":
                _raise_at(keyword, f'Unknown indicator() setting "{keyword.arg}".')
            if settings:
                _raise_at(keyword, '"overlay" is configured more than once.')
            value = keyword.value
            if not isinstance(value, ast.Constant) or not isinstance(value.value, bool):
                _raise_at(value, "overlay must be True or False.")
            settings.append(f"overlay = {'true' if value.value else 'false'}")
        return settings

    def _strategy_settings(self, call: ast.Call) -> list[str]:
        settings: dict[str, str] = {}
        for keyword in call.keywords:
            if keyword.arg is None:
                _raise_at(keyword, "Expanded **keyword arguments are not allowed.")
            if keyword.arg not in SETTING_RANGES:
                _raise_at(keyword, f'Unknown strategy() setting "{keyword.arg}".')
            if keyword.arg in settings:
                _raise_at(keyword, f'"{keyword.arg}" is configured more than once.')
            value, rendered = _numeric_literal(keyword.value)
            minimum, maximum = SETTING_RANGES[keyword.arg]
            if not minimum <= value <= maximum:
                _raise_at(
                    keyword.value,
                    f"{keyword.arg} must be between {_format_number(minimum)} and {_format_number(maximum)}.",
                )
            suffix = "" if keyword.arg == "initial_capital" else "%"
            settings[keyword.arg] = f"{keyword.arg} = {rendered}{suffix}"
        return [settings[name] for name in SETTING_ORDER if name in settings]

    def _compile_plot_call(self, call: ast.Call) -> None:
        if call.keywords or len(call.args) != 1:
            _raise_at(call, "plot() requires exactly one positional series name.")
        if len(self.plotted) >= MAX_PLOTS:
            _raise_at(call, f"An indicator can plot at most {MAX_PLOTS} series.")

        argument = call.args[0]
        # ProScript's `plot` takes a bare series name, never an expression, so an
        # inline `plot(ema(close, 9))` has to name its series first.
        if not isinstance(argument, ast.Name):
            _raise_at(argument, "plot() takes a defined series name, not an expression.")
        _ExpressionRenderer._validate_identifier(argument.id, argument)
        if argument.id not in self.known_series:
            _raise_at(argument, f'Unknown series "{argument.id}". Define it above this plot.')
        lowered_name = argument.id.lower()
        if lowered_name in self.plotted:
            _raise_at(argument, f'Series "{argument.id}" is already plotted.')

        self._emit(call.lineno, [f"plot {argument.id}"])
        self.plotted.add(lowered_name)

    def _compile_plot_shape_call(self, call: ast.Call) -> None:
        """Lower plot_shape(series, shape=..., position=...) to `plotshape`.

        The series is a condition, not a value: the marker is drawn on the bars
        where it is finite and non-zero. String literals are rejected everywhere
        else in this grammar, so the two keywords are read here directly, the
        way indicator()'s bool `overlay` is.
        """

        if len(call.args) != 1:
            _raise_at(call, "plot_shape() requires exactly one positional series name.")
        if len(self.shaped) >= MAX_SHAPES:
            _raise_at(call, f"An indicator can draw at most {MAX_SHAPES} shapes.")

        argument = call.args[0]
        if not isinstance(argument, ast.Name):
            _raise_at(argument, "plot_shape() takes a defined series name, not an expression.")
        _ExpressionRenderer._validate_identifier(argument.id, argument)
        if argument.id not in self.known_series:
            _raise_at(argument, f'Unknown series "{argument.id}". Define it above this plot_shape.')
        lowered_name = argument.id.lower()
        if lowered_name in self.shaped:
            _raise_at(argument, f'Series "{argument.id}" already has a shape.')

        shape: str | None = None
        position: str | None = None
        for keyword in call.keywords:
            if keyword.arg is None:
                _raise_at(keyword, "Expanded **keyword arguments are not allowed.")
            if keyword.arg not in {"shape", "position"}:
                _raise_at(keyword, f'Unknown plot_shape() setting "{keyword.arg}".')
            value = keyword.value
            if not isinstance(value, ast.Constant) or not isinstance(value.value, str):
                _raise_at(value, f"{keyword.arg} must be a string literal.")
            if keyword.arg == "shape":
                if shape is not None:
                    _raise_at(keyword, '"shape" is configured more than once.')
                if value.value not in SHAPE_KINDS:
                    _raise_at(
                        value,
                        'shape must be "triangle_up", "triangle_down", or "cross".',
                    )
                shape = value.value
            else:
                if position is not None:
                    _raise_at(keyword, '"position" is configured more than once.')
                if value.value not in SHAPE_POSITIONS:
                    _raise_at(value, 'position must be "above" or "below".')
                position = value.value

        if shape is None:
            _raise_at(call, 'plot_shape() requires a shape= keyword.')
        if position is None:
            position = DEFAULT_SHAPE_POSITION[shape]

        self._emit(call.lineno, [f"plotshape {argument.id} {shape} {position}"])
        self.shaped.add(lowered_name)

    def _compile_order_call(self, name: str, call: ast.Call) -> None:
        if call.keywords or len(call.args) != 1:
            _raise_at(call, f"{name}() requires exactly one positional condition.")
        if self.rule_count >= MAX_RULES:
            _raise_at(call, f"A strategy may define at most {MAX_RULES} order rules.")
        condition = _ExpressionRenderer(self.imported, self.known_series).render(call.args[0])
        self._emit(call.lineno, [f"{ORDER_CALLS[name]} {condition}"])
        self.rule_count += 1
        if name.startswith("enter_"):
            self.enter_seen = True

    def _compile_risk_call(self, name: str, call: ast.Call) -> None:
        if call.keywords or len(call.args) != 1:
            _raise_at(call, f"{name}() requires exactly one positional value.")
        if name in self.risk_seen:
            _raise_at(call, f"{name}() may only be configured once.")

        argument = call.args[0]
        if isinstance(argument, ast.Constant) or (
            isinstance(argument, ast.UnaryOp) and isinstance(argument.op, ast.USub)
        ):
            value, rendered = _numeric_literal(argument)
            if value <= 0:
                _raise_at(argument, f"{name}() percentage must be greater than zero.")
            rendered_value = f"{rendered}%"
        elif isinstance(argument, ast.BinOp) and isinstance(argument.op, ast.Mult):
            multiple, rendered_multiple = _numeric_literal(argument.left)
            if multiple <= 0:
                _raise_at(argument.left, f"{name}() multiple must be greater than zero.")
            if not isinstance(argument.right, ast.Name):
                _raise_at(argument.right, f"{name}() must multiply a number by a defined series.")
            _ExpressionRenderer._validate_identifier(argument.right.id, argument.right)
            if argument.right.id not in self.known_series:
                _raise_at(argument.right, f'Unknown series "{argument.right.id}".')
            rendered_value = f"{rendered_multiple} * {argument.right.id}"
        else:
            _raise_at(argument, f"{name}() expects a percentage or number * defined_series.")

        self._emit(call.lineno, [f"{name} = {rendered_value}"])
        self.risk_seen.add(name)

    @staticmethod
    def _reject_statement(statement: ast.stmt) -> NoReturn:
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            _raise_at(statement, "Functions and classes are not allowed.")
        if isinstance(statement, (ast.For, ast.AsyncFor, ast.While)):
            _raise_at(statement, "Loops are not allowed.")
        if isinstance(statement, (ast.With, ast.AsyncWith, ast.Try)):
            _raise_at(statement, "Context managers and exception handlers are not allowed.")
        _raise_at(
            statement,
            "Only ProCharting imports, simple series assignments, and SDK calls are allowed.",
        )


def _compile(source: str, kind: ProgramKind) -> str:
    """Compile a bounded Python source string into ProScript source."""

    if not isinstance(source, str):
        raise CompilerError("source must be a string.")
    # The surrounding service and downstream compiler are JavaScript, where
    # astral Unicode characters occupy two UTF-16 code units. Enforce the same
    # measurement so emoji cannot bypass the shared source-size contract.
    if _utf16_length(source) > MAX_SOURCE_CHARS:
        raise CompilerError(f"Source is limited to {MAX_SOURCE_CHARS:,} characters.")
    # CPython treats bare CR as a physical newline too. Count it as such so a
    # CR-only source cannot bypass the line cap and produce out-of-range source
    # locations or an oversized ProScript program.
    if len(re.split(r"\r\n|\r|\n", source)) > MAX_SOURCE_LINES:
        raise CompilerError(f"Source is limited to {MAX_SOURCE_LINES} lines.")

    try:
        tree = ast.parse(source, mode="exec", feature_version=(3, 12))
    except SyntaxError as error:
        message = error.msg or "Invalid Python syntax."
        if not message.endswith("."):
            message += "."
        raise CompilerError(message, error.lineno, error.offset) from None
    except (UnicodeError, ValueError):
        raise CompilerError("Source contains invalid characters.") from None

    try:
        node_count = sum(1 for _ in ast.walk(tree))
    except RecursionError:
        raise CompilerError("The syntax tree is too deeply nested.") from None
    if node_count > MAX_AST_NODES:
        raise CompilerError(f"Source is limited to {MAX_AST_NODES:,} syntax nodes.")

    try:
        result = _Compiler(tree, kind).compile()
    except RecursionError:
        raise CompilerError("The syntax tree is too deeply nested.") from None

    # Parenthesized lowering can be slightly longer than the original Python.
    # Never report a successful compile that the downstream ProScript compiler
    # must reject for exceeding the same source-size contract.
    if _utf16_length(result) > MAX_SOURCE_CHARS:
        raise CompilerError(
            f"Compiled {kind} is limited to {MAX_SOURCE_CHARS:,} characters; simplify expressions or names."
        )
    if result.count("\n") + 1 > MAX_SOURCE_LINES:
        raise CompilerError(
            f"Compiled {kind} is limited to {MAX_SOURCE_LINES} lines; remove blank lines or settings."
        )
    return result


def compile_strategy(source: str) -> str:
    """Compile a bounded Python strategy source string into ProScript source."""

    return _compile(source, "strategy")


def compile_indicator(source: str) -> str:
    """Compile a bounded Python indicator source string into ProScript source."""

    return _compile(source, "indicator")
