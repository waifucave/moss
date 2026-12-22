package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.openui.*
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CodeRepliesTest {
    @Test fun everyDesktopComponentAndPosition() {
        val file = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .map { File(it, "packages/core/src/agents/code-answers.md") }.first { it.isFile }
        val names = mutableSetOf<String>()
        for (line in file.readText().substringBefore("## Built-in Functions").lines().filter { ") — " in it }) {
            val name = line.substringBefore('(')
            val props = line.substringAfter('(').substringBefore(") — ").split(',').filter { it.isNotBlank() }
                .map { it.substringBefore(':').trim().removeSuffix("?") }
            names.add(name)
            assertEquals(name, props, CodeLibrary.library.component(name)?.props)
        }
        assertEquals(66, names.size)
        assertEquals(names, CodeLibrary.library.componentNames.toSet())
        assertEquals(24, VisualLibrary.library.componentNames.size)
        assertNull(VisualLibrary.library.component("Badge"))
    }

    @Test fun arithmeticAndNotation() {
        assertEquals("10", convertedAmount("12,50", .8))
        assertEquals("", convertedAmount("", .8))
        val f = codeExpression("x^2")!!
        val g = codeExpression("2*x+3")!!
        for (x in listOf(-1.0,3.0)) assertEquals(f(x),g(x),.0001)
        assertFalse(codeExpression("1/x")!!(0.0).isFinite())
        assertNull(codeExpression("sin("))
        assertEquals("x₁ = (-b + √(b²-4ac))⁄(2a)", codeNotation("""x_1 = \frac{-b + \sqrt{b^2-4ac}}{2a}"""))
        assertEquals("√(x²)", codeNotation("\\sqrt{x^2}"))
    }
}
