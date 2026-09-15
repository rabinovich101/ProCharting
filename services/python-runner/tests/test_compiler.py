from __future__ import annotations

import unittest

from python_runner.compiler import (
    MAX_PLOTS,
    MAX_SHAPES,
    MAX_SOURCE_CHARS,
    MAX_SOURCE_LINES,
    CompilerError,
    compile_indicator,
    compile_strategy,
)


FULL_IMPORT = """from procharting import (
    strategy, sma, ema, rsi, rma, highest, lowest, atr, percentile,
    crossover, crossunder, enter_long, exit_long, enter_short, exit_short,
    stop_loss, trailing_stop,
)"""


class CompilerTests(unittest.TestCase):
    def assert_compile_error(self, source: str, contains: str) -> CompilerError:
        with self.assertRaises(CompilerError) as caught:
            compile_strategy(source)
        self.assertIn(contains.lower(), caught.exception.message.lower())
        return caught.exception

    def test_happy_path_lowers_complete_strategy(self) -> None:
        source = f"""{FULL_IMPORT}

strategy("EMA momentum", initial_capital=10_000, commission=0.1, slippage=0.05, position_size=75)
fast = ema(close, 12)
slow = ema(close, 26)
momentum = rsi(close, 14)
range14 = atr(14)
enter_long(crossover(fast, slow) and momentum > 50)
exit_long(crossunder(fast, slow) or momentum < 40)
stop_loss(2 * range14)
trailing_stop(3)
"""
        output = compile_strategy(source)

        self.assertIn('strategy "EMA momentum"', output)
        self.assertIn("initial_capital = 10000", output)
        self.assertIn("commission = 0.1%", output)
        self.assertIn("slippage = 0.05%", output)
        self.assertIn("position_size = 75%", output)
        self.assertIn("fast = ema(close, 12)", output)
        self.assertIn("enter long when (crossover(fast, slow) and (momentum > 50))", output)
        self.assertIn("exit long when (crossunder(fast, slow) or (momentum < 40))", output)
        self.assertIn("stop_loss = 2 * range14", output)
        self.assertIn("trailing_stop = 3%", output)

    def test_source_lines_are_preserved_without_strategy_expansion(self) -> None:
        source = """from procharting import strategy, ema, crossover, enter_long

strategy("Line mapping")
fast = ema(close, 12)
enter_long(crossover(close, fast))"""
        lines = compile_strategy(source).splitlines()
        self.assertEqual(lines[0], "")
        self.assertEqual(lines[1], "")
        self.assertEqual(lines[2], 'strategy "Line mapping"')
        self.assertEqual(lines[3], "fast = ema(close, 12)")
        self.assertEqual(lines[4], "enter long when crossover(close, fast)")

    def test_all_supported_expressions_lower(self) -> None:
        source = f"""{FULL_IMPORT}
strategy("Expressions")
a = sma(close, 10)
b = rma(close, 4)
c = highest(high, 20) - lowest(low, 20)
d = percentile(volume, 30, 0.8)
e = (a + b * 2) / -3
enter_short(not crossover(a, b) and (e <= d or c != 0))
exit_short(crossunder(a, b))"""
        output = compile_strategy(source)
        self.assertIn("d = percentile(volume, 30, 0.8)", output)
        self.assertIn("e = ((a + (b * 2)) / (-3))", output)
        self.assertIn("enter short when", output)

    def test_percentile_rank_matches_proscript_constant_semantics(self) -> None:
        prefix = """from procharting import strategy, percentile, enter_long
strategy("Percentile")
"""
        for rank, expected in (("0", "0"), ("-0.0", "0"), ("0.5", "0.5"), ("1", "1")):
            with self.subTest(rank=rank):
                output = compile_strategy(
                    prefix
                    + f"level = percentile(close, 20, {rank})\n"
                    + "enter_long(close > level)"
                )
                self.assertIn(f"level = percentile(close, 20, {expected})", output)
                self.assertNotIn("percentile(close, 20, (", output)

        for rank in ("close", "1 / 2", "+0.5", "-0.1", "1.1"):
            with self.subTest(rank=rank):
                self.assert_compile_error(
                    prefix
                    + f"level = percentile(close, 20, {rank})\n"
                    + "enter_long(close > level)",
                    "numeric literal" if rank in {"close", "1 / 2", "+0.5"} else "between 0 and 1",
                )

    def test_subset_imports_are_allowed_but_used_calls_must_be_imported(self) -> None:
        valid = """from procharting import strategy, enter_long
strategy("Minimal")
enter_long(close > open)"""
        self.assertIn("enter long when", compile_strategy(valid))

        invalid = """from procharting import strategy, enter_long
strategy("Missing import")
x = ema(close, 5)
enter_long(x > close)"""
        self.assert_compile_error(invalid, 'import "ema"')

    def test_syntax_error_has_location(self) -> None:
        error = self.assert_compile_error("from procharting import strategy\nstrategy(", "was never closed")
        self.assertEqual(error.line, 2)
        self.assertIsNotNone(error.column)

    def test_imports_are_strict(self) -> None:
        cases = (
            ("import os", "only"),
            ("from os import system", "only"),
            ("from .procharting import strategy", "only"),
            ("from procharting import strategy as s", "aliases"),
            ("from procharting import *", "not part"),
            ("from procharting import strategy, print", "not part"),
            (
                "from procharting import strategy\nfrom procharting import strategy",
                "more than once",
            ),
        )
        for source, message in cases:
            with self.subTest(source=source):
                self.assert_compile_error(source, message)

    def test_malicious_calls_and_access_are_rejected(self) -> None:
        prefix = "from procharting import strategy, enter_long\nstrategy(\"Unsafe\")\n"
        cases = (
            ("open('/etc/passwd')", 'calls to "open"'),
            ("x = open('/etc/passwd').read()", "attribute access"),
            ("x = (1).__class__", "attribute access"),
            ("x = close[0]", "subscript access"),
            ("x = __builtins__", "dunder"),
            ("__secret = close", "dunder"),
            ("x = (lambda: 1)()", "direct calls"),
        )
        for statement, message in cases:
            with self.subTest(statement=statement):
                self.assert_compile_error(prefix + statement + "\nenter_long(close > open)", message)

    def test_functions_loops_and_comprehensions_are_rejected(self) -> None:
        prefix = "from procharting import strategy, enter_long\nstrategy(\"Unsafe\")\n"
        cases = (
            ("def exploit():\n    return 1", "functions"),
            ("class Exploit:\n    pass", "classes"),
            ("for x in range(3):\n    pass", "loops"),
            ("while close:\n    pass", "loops"),
            ("x = [item for item in range(3)]", "comprehensions"),
            ("async def exploit():\n    await run()", "functions"),
        )
        for statement, message in cases:
            with self.subTest(statement=statement):
                self.assert_compile_error(prefix + statement + "\nenter_long(close > open)", message)

    def test_invalid_constants_and_operators_are_rejected(self) -> None:
        prefix = "from procharting import strategy, enter_long\nstrategy(\"Invalid\")\n"
        cases = (
            ("x = True", "boolean"),
            ("x = None", "boolean"),
            ("x = 'text'", "strings"),
            ("x = 1e309", "finite"),
            ("x = close % 2", "only +"),
            ("x = +close", "unary"),
            ("enter_long(low < close < high)", "chained"),
            ("enter_long(close is open)", "numeric equality"),
        )
        for statement, message in cases:
            with self.subTest(statement=statement):
                self.assert_compile_error(prefix + statement + "\nenter_long(close > open)", message)

    def test_strategy_validation(self) -> None:
        imports = "from procharting import strategy, enter_long\n"
        cases = (
            (imports + "strategy(123)\nenter_long(close > open)", "string literal"),
            (imports + "strategy('   ')\nenter_long(close > open)", "cannot be empty"),
            (
                imports + "strategy('x', initial_capital=0)\nenter_long(close > open)",
                "between 1",
            ),
            (
                imports + "strategy('x', commission=26)\nenter_long(close > open)",
                "between 0",
            ),
            (
                imports + "strategy('x', unsupported=1)\nenter_long(close > open)",
                "unknown",
            ),
            (
                imports + "strategy('x')\nstrategy('y')\nenter_long(close > open)",
                "only one",
            ),
        )
        for source, message in cases:
            with self.subTest(message=message):
                self.assert_compile_error(source, message)

    def test_calls_before_strategy_and_missing_entry_are_rejected(self) -> None:
        before = """from procharting import strategy, enter_long
enter_long(close > open)
strategy("Late")"""
        self.assert_compile_error(before, "before order")

        missing = """from procharting import strategy, exit_long
strategy("No entry")
exit_long(close < open)"""
        self.assert_compile_error(missing, "at least one")

    def test_series_and_risk_validation(self) -> None:
        prefix = """from procharting import strategy, atr, enter_long, stop_loss
strategy("Risk")
atr14 = atr(14)
enter_long(close > open)
"""
        self.assert_compile_error(prefix + "stop_loss(atr14 * 2)", "numeric literal")
        self.assert_compile_error(prefix + "stop_loss(2 * missing)", "unknown series")
        self.assert_compile_error(prefix + "stop_loss(0)", "greater than zero")
        self.assert_compile_error(prefix + "stop_loss(2)\nstop_loss(3)", "only be configured once")

        duplicate = """from procharting import strategy, enter_long
strategy("Duplicate")
signal = close
signal = open
enter_long(signal > 0)"""
        self.assert_compile_error(duplicate, "already defined")

    def test_indicator_contract_is_validated(self) -> None:
        prefix = "from procharting import strategy, ema, percentile, enter_long\nstrategy('Indicators')\n"
        cases = (
            ("x = ema(close)\n", "exactly 2"),
            ("x = ema(close, 0)\n", "between 1"),
            ("x = ema(close, 1.5)\n", "whole numbers"),
            ("x = ema(source=close, length=5)\n", "positional"),
            ("x = percentile(close, 10, 1.1)\n", "between 0 and 1"),
        )
        for definition, message in cases:
            with self.subTest(definition=definition):
                self.assert_compile_error(prefix + definition + "enter_long(close > open)", message)

    def test_character_line_and_node_limits(self) -> None:
        self.assert_compile_error("#" * (MAX_SOURCE_CHARS + 1), "20,000")
        self.assert_compile_error("#" + chr(0x1F4C8) * 10_000, "20,000")
        self.assert_compile_error("\n" * MAX_SOURCE_LINES, "400 lines")
        self.assert_compile_error("\r" * MAX_SOURCE_LINES, "400 lines")

        # Every assignment contributes several AST nodes, reaching the node cap
        # while remaining below both text limits.
        many_assignments = "\n".join(
            f"v{i} = close + open + high + low" for i in range(MAX_SOURCE_LINES - 1)
        )
        self.assertLess(len(many_assignments), MAX_SOURCE_CHARS)
        self.assert_compile_error(many_assignments, "syntax nodes")

    def test_compiled_output_cannot_exceed_proscript_limit(self) -> None:
        # Parentheses inserted during lowering increase output size. Keep the
        # Python below all input limits while crossing ProScript's 20k cap.
        expression = "+".join(["close"] * 70)
        long_name = "x" * 16_000
        definitions = [f"{long_name}={expression}"]
        definitions.extend(f"v{index}={expression}" for index in range(5))
        source = (
            "from procharting import strategy, enter_long\n"
            "strategy('Output limit')\n"
            + "\n".join(definitions)
            + "\nenter_long(close > open)"
        )
        self.assertLess(len(source), MAX_SOURCE_CHARS)
        self.assert_compile_error(source, "compiled strategy is limited")

    def test_signed_zero_settings_lower_to_valid_proscript(self) -> None:
        source = """from procharting import strategy, enter_long
strategy("Zero", commission=-0.0, slippage=-0.0)
enter_long(close > open)"""
        output = compile_strategy(source)
        self.assertIn("commission = 0%", output)
        self.assertIn("slippage = 0%", output)
        self.assertNotIn("-0", output)

    def test_non_ascii_control_characters_in_title_are_rejected(self) -> None:
        source = """from procharting import strategy, enter_long
strategy("unsafe\u0085title")
enter_long(close > open)"""
        self.assert_compile_error(source, "control characters")

    def test_title_limit_matches_proscript_utf16_length(self) -> None:
        imports = "from procharting import strategy, enter_long\n"
        emoji = chr(0x1F4C8)
        valid = imports + f"strategy('{emoji * 40}')\nenter_long(close > open)"
        self.assertIn("strategy", compile_strategy(valid))

        invalid = imports + f"strategy('{emoji * 41}')\nenter_long(close > open)"
        self.assert_compile_error(invalid, "limited to 80")

    def test_non_string_source_is_rejected(self) -> None:
        error = self.assert_compile_error(None, "must be a string")  # type: ignore[arg-type]
        self.assertIsNone(error.line)


INDICATOR_IMPORT = """from procharting import (
    indicator, plot, sma, ema, rsi, rma, highest, lowest, atr, percentile,
    crossover, crossunder,
)"""


class IndicatorCompilerTests(unittest.TestCase):
    def assert_compile_error(self, source: str, contains: str) -> CompilerError:
        with self.assertRaises(CompilerError) as caught:
            compile_indicator(source)
        self.assertIn(contains.lower(), caught.exception.message.lower())
        return caught.exception

    def test_happy_path_lowers_complete_indicator(self) -> None:
        source = f"""{INDICATOR_IMPORT}

indicator("EMA ribbon", overlay=True)
fast = ema(close, 9)
slow = ema(close, 21)
plot(fast)
plot(slow)
"""
        output = compile_indicator(source)
        self.assertIn('indicator "EMA ribbon"', output)
        self.assertIn("overlay = true", output)
        self.assertIn("fast = ema(close, 9)", output)
        self.assertIn("plot fast", output)
        self.assertIn("plot slow", output)

    def test_overlay_defaults_to_absent_rather_than_guessed(self) -> None:
        source = """from procharting import indicator, rsi, plot
indicator("Strength")
strength = rsi(close, 14)
plot(strength)"""
        self.assertNotIn("overlay", compile_indicator(source))

    def test_overlay_false_opens_an_oscillator_pane(self) -> None:
        source = """from procharting import indicator, rsi, plot
indicator("Strength", overlay=False)
strength = rsi(close, 14)
plot(strength)"""
        self.assertIn("overlay = false", compile_indicator(source))

    def test_overlay_must_be_a_boolean_literal(self) -> None:
        source = """from procharting import indicator, plot
indicator("Strength", overlay=1)
plot(close)"""
        self.assert_compile_error(source, "overlay must be true or false")

    def test_unknown_indicator_setting_is_rejected(self) -> None:
        source = """from procharting import indicator, plot
indicator("Strength", precision=2)
plot(close)"""
        self.assert_compile_error(source, 'unknown indicator() setting "precision"')

    def test_base_series_may_be_plotted_directly(self) -> None:
        source = """from procharting import indicator, plot
indicator("Close")
plot(close)"""
        self.assertIn("plot close", compile_indicator(source))

    def test_plot_requires_a_series_name_not_an_expression(self) -> None:
        source = """from procharting import indicator, ema, plot
indicator("Ribbon")
plot(ema(close, 9))"""
        self.assert_compile_error(source, "defined series name")

    def test_unknown_plot_series_is_rejected(self) -> None:
        source = """from procharting import indicator, plot
indicator("Ribbon")
plot(fast)"""
        error = self.assert_compile_error(source, 'unknown series "fast"')
        self.assertEqual(error.line, 3)

    def test_duplicate_plot_is_rejected(self) -> None:
        source = """from procharting import indicator, ema, plot
indicator("Ribbon")
fast = ema(close, 9)
plot(fast)
plot(fast)"""
        self.assert_compile_error(source, "already plotted")

    def test_plot_count_is_capped(self) -> None:
        lines = ["from procharting import indicator, ema, plot", 'indicator("Ribbon")']
        for index in range(MAX_PLOTS + 1):
            lines.append(f"s{index} = ema(close, {index + 2})")
        for index in range(MAX_PLOTS + 1):
            lines.append(f"plot(s{index})")
        self.assert_compile_error("\n".join(lines), f"at most {MAX_PLOTS} series")

    def test_declaration_is_required(self) -> None:
        source = """from procharting import indicator, plot
plot(close)"""
        self.assert_compile_error(source, "call indicator() before plot()")

    def test_at_least_one_plot_is_required(self) -> None:
        source = """from procharting import indicator, plot
indicator("Ribbon")"""
        error = self.assert_compile_error(source, "at least one plot() or plot_shape()")
        self.assertIsNone(error.line)

    def test_plot_shape_lowers_with_an_explicit_position(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
fast = ema(close, 9)
hit = close > fast
plot_shape(hit, shape="triangle_up", position="above")"""
        self.assertIn("plotshape hit triangle_up above", compile_indicator(source))

    def test_plot_shape_position_defaults_to_the_shape_convention(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
fast = ema(close, 9)
up = close > fast
down = close < fast
plot_shape(up, shape="triangle_up")
plot_shape(down, shape="triangle_down")"""
        lowered = compile_indicator(source)
        self.assertIn("plotshape up triangle_up below", lowered)
        self.assertIn("plotshape down triangle_down above", lowered)

    def test_plot_shape_alone_satisfies_the_output_requirement(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
fast = ema(close, 9)
hit = close > fast
plot_shape(hit, shape="cross")"""
        self.assertIn("plotshape hit cross above", compile_indicator(source))

    def test_plot_shape_requires_a_shape_keyword(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
fast = ema(close, 9)
plot_shape(fast)"""
        self.assert_compile_error(source, "requires a shape= keyword")

    def test_unknown_shape_is_rejected(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
fast = ema(close, 9)
plot_shape(fast, shape="wedge")"""
        self.assert_compile_error(source, "shape must be")

    def test_unknown_shape_position_is_rejected(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
fast = ema(close, 9)
plot_shape(fast, shape="cross", position="left")"""
        self.assert_compile_error(source, "position must be")

    def test_unknown_plot_shape_setting_is_rejected(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
fast = ema(close, 9)
plot_shape(fast, shape="cross", colour="red")"""
        self.assert_compile_error(source, 'unknown plot_shape() setting "colour"')

    def test_plot_shape_requires_a_series_name_not_an_expression(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
plot_shape(ema(close, 9), shape="cross")"""
        self.assert_compile_error(source, "defined series name")

    def test_duplicate_plot_shape_is_rejected(self) -> None:
        source = """from procharting import indicator, ema, plot_shape
indicator("Markers")
fast = ema(close, 9)
plot_shape(fast, shape="cross")
plot_shape(fast, shape="triangle_up")"""
        self.assert_compile_error(source, "already has a shape")

    def test_plot_shape_count_is_capped(self) -> None:
        lines = ["from procharting import indicator, ema, plot_shape", 'indicator("Markers")']
        for index in range(MAX_SHAPES + 1):
            lines.append(f"s{index} = ema(close, {index + 2})")
        for index in range(MAX_SHAPES + 1):
            lines.append(f'plot_shape(s{index}, shape="cross")')
        self.assert_compile_error("\n".join(lines), f"at most {MAX_SHAPES} shapes")

    def test_plots_and_shapes_are_capped_separately(self) -> None:
        lines = ["from procharting import indicator, ema, plot, plot_shape", 'indicator("Markers")']
        for index in range(MAX_PLOTS):
            lines.append(f"s{index} = ema(close, {index + 2})")
        for index in range(MAX_SHAPES):
            lines.append(f"m{index} = close > s{index}")
        for index in range(MAX_PLOTS):
            lines.append(f"plot(s{index})")
        for index in range(MAX_SHAPES):
            lines.append(f'plot_shape(m{index}, shape="cross")')
        lowered = compile_indicator("\n".join(lines))
        self.assertEqual(lowered.count("plotshape "), MAX_SHAPES)

    def test_only_one_declaration_is_allowed(self) -> None:
        source = """from procharting import indicator, plot
indicator("One")
indicator("Two")
plot(close)"""
        self.assert_compile_error(source, "only one indicator() declaration")

    def test_strategy_sdk_names_are_not_importable(self) -> None:
        source = """from procharting import indicator, plot, enter_long
indicator("Ribbon")
plot(close)"""
        self.assert_compile_error(source, "not part of the procharting indicator sdk")

    def test_strategy_calls_are_rejected_even_when_unimported(self) -> None:
        source = """from procharting import indicator, plot
indicator("Ribbon")
stop_loss(3)
plot(close)"""
        self.assert_compile_error(source, 'calls to "stop_loss" are not allowed in an indicator')

    def test_indicator_grammar_words_are_reserved_series_names(self) -> None:
        for name in ("overlay", "plot", "indicator", "true"):
            source = f"""from procharting import indicator, ema, plot
indicator("Ribbon")
{name} = ema(close, 9)
plot(close)"""
            self.assert_compile_error(source, "reserved or already defined")

    def test_indicator_names_stay_available_to_strategies(self) -> None:
        source = """from procharting import strategy, ema, enter_long
strategy("Plot names are free here")
plot = ema(close, 9)
enter_long(close > plot)"""
        self.assertIn("plot = ema(close, 9)", compile_strategy(source))

    def test_indicator_sdk_names_are_not_importable_by_a_strategy(self) -> None:
        source = """from procharting import strategy, plot, enter_long
strategy("Ribbon")
enter_long(close > open)"""
        with self.assertRaises(CompilerError) as caught:
            compile_strategy(source)
        self.assertIn("not part of the ProCharting strategy SDK", caught.exception.message)

    def test_title_rules_match_the_strategy_declaration(self) -> None:
        self.assert_compile_error(
            """from procharting import indicator, plot
indicator("   ")
plot(close)""",
            "cannot be empty",
        )
        self.assert_compile_error(
            """from procharting import indicator, plot
indicator(12)
plot(close)""",
            "must be a string literal",
        )


if __name__ == "__main__":
    unittest.main()
