package com.waifucave.moss.phone.ui.openui

import kotlin.math.*

internal typealias CodeFunction = (Double) -> Double

// The same arithmetic grammar as the desktop grapher, with no scripting.
private class MathReader(val tokens: List<String>) {
    var position = 0
    fun read(minimum: Int): CodeFunction {
        val token = tokens[position++]
        var left: CodeFunction = when (token) {
            "x" -> { x -> x }
            "pi" -> { _ -> PI }
            "+", "-" -> {
                val f = read(3)
                val unary: CodeFunction = { x -> if (token == "-") -f(x) else f(x) }
                unary
            }
            "(", "sin", "cos", "tan", "log", "exp", "sqrt", "abs" -> {
                if (token != "(") require(tokens[position++] == "(")
                val f = read(1)
                require(tokens[position++] == ")")
                val call: CodeFunction = { x ->
                    val y = f(x)
                    when (token) {
                        "sin" -> sin(y)
                        "cos" -> cos(y)
                        "tan" -> tan(y)
                        "log" -> ln(y)
                        "exp" -> exp(y)
                        "sqrt" -> sqrt(y)
                        "abs" -> abs(y)
                        else -> y
                    }
                }
                call
            }
            else -> {
                val n = token.toDouble()
                require(n.isFinite())
                val constant: CodeFunction = { n }
                constant
            }
        }
        while (position < tokens.size) {
            val op = tokens[position]
            val rank = when (op) { "^" -> 3; "*", "/" -> 2; "+", "-" -> 1; else -> 0 }
            if (rank < minimum) break
            position++
            val a = left
            val b = read(if (op == "^") rank else rank + 1)
            left = { x ->
                val l = a(x)
                val r = b(x)
                if (!l.isFinite() || !r.isFinite()) Double.NaN
                else when (op) { "^" -> l.pow(r); "+" -> l+r; "-" -> l-r; "*" -> l*r; else -> l/r }
            }
        }
        return left
    }
}

private val tokenPattern = Regex("""(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[a-z]+|\S""")
internal fun codeExpression(source: String): CodeFunction? {
    if (source.length > 200) return null
    return runCatching {
        val parser = MathReader(tokenPattern.findAll(source).map { it.value }.toList())
        parser.read(1).takeIf { parser.position == parser.tokens.size }
    }.getOrNull()
}

internal fun codeNotation(tex: String): String {
    var text = tex
    for ((key, value) in mapOf("times" to "×", "cdot" to "·", "pm" to "±", "pi" to "π", "theta" to "θ", "alpha" to "α", "beta" to "β", "leq" to "≤", "geq" to "≥", "infty" to "∞", "sum" to "∑", "int" to "∫")) {
        text = text.replace("\\$key",value)
    }
    text = text.replace(Regex("""([_^])(\{[+\-0-9]+\}|[0-9])""")) { match ->
        val glyphs = if (match.groupValues[1] == "^") "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻" else "₀₁₂₃₄₅₆₇₈₉₊₋"
        match.groupValues[2].trim('{','}').map { glyphs["0123456789+-".indexOf(it)] }.joinToString("")
    }
    repeat(8) {
        val before = text
        text = text.replace(Regex("""\\sqrt\{([^{}]+)\}"""), "√($1)")
            .replace(Regex("""\\frac\{([^{}]+)\}\{([^{}]+)\}"""), "($1)⁄($2)")
        if (before == text) return text
    }
    return text
}
